import { once } from "node:events";
import { mkdtemp, copyFile, mkdir, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createTestHarness } from "wrangler";
import { afterEach, describe, expect, it } from "vitest";
import { cloudflareAdapters } from "../src/adapters/cloudflare/bindings";
import { SingleFlightScheduler } from "../src/adapters/node-vps/scheduler";
import { FileSnapshotCache } from "../src/adapters/node-vps/snapshot-cache";
import { SqliteStorageAdapter } from "../src/adapters/node-vps/sqlite";
import type { SnapshotCacheAdapter, StorageAdapter } from "../src/core/adapters";
import { parseStatusConfig, readSiteSettings, seedStatusConfig, siteSettingsStatement } from "../src/core/config";
import type { Env } from "../src/runtime";
import { queuePublicSnapshot, reconcilePublicSnapshot } from "../src/snapshot-publication";
import worker from "../src/worker";

const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
const bindings = fileURLToPath(new URL("../src/adapters/cloudflare/bindings.ts", import.meta.url));
const directories: string[] = [];
const at = "2026-11-28T14:00:00.000Z";

async function scratch() {
  const directory = await mkdtemp(join(tmpdir(), "status-platform-test-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

async function copyMigrations(directory: string, last: number) {
  await mkdir(directory, { recursive: true });
  const files = (await readdir(migrations)).filter((name) => Number(name.slice(0, 4)) <= last);
  await Promise.all(files.map((file) => copyFile(join(migrations, file), join(directory, file))));
}

async function seedLegacyComponent(database: StorageAdapter) {
  await database.batch([
    database.prepare(`INSERT INTO status_components (id, slug, name, description, signal_mode, display_order, created_at, updated_at)
      VALUES ('legacy-id', 'legacy', 'Legacy', '', 'MANUAL', 1, ?, ?)`).bind(at, at),
    database.prepare(`INSERT INTO status_daily_rollups (component_id, day, operational_seconds, uptime_percent, policy_version)
      VALUES ('legacy-id', '2026-11-28', 300, 72.4, 'v1')`),
  ]);
}

async function expectLegacyComponent(database: StorageAdapter) {
  expect(await database.prepare(`SELECT c.id, c.activated_at, r.uptime_percent, r.policy_version
    FROM status_components c JOIN status_daily_rollups r ON c.id = r.component_id WHERE c.slug = 'legacy'`).first()).toEqual({
    id: "legacy-id", activated_at: at, uptime_percent: 72.4, policy_version: "v1",
  });
}

async function exerciseStorageContract(database: StorageAdapter) {
  const initial = parseStatusConfig(`brand: { name: First Brand }
groups: [{ slug: products, name: Products }]
components: [{ slug: widget, name: Widget, group: products }]
`);
  await seedStatusConfig(database, initial, new Date(at));
  const { locale, timezone, defaultTheme, palette } = initial;
  await database.batch([siteSettingsStatement(database, {
    locale, timezone, defaultTheme, palette, brand: { name: "Edited Brand", subtitle: "" },
  }, at, true)]);
  await seedStatusConfig(database, initial, new Date(at));
  expect((await readSiteSettings(database)).brand.name).toBe("Edited Brand");
  expect(await database.prepare(`SELECT c.name, c.activated_at, c.automatic_state, g.name AS group_name
    FROM status_components c JOIN status_component_groups g ON g.id = c.group_id WHERE c.slug = ?`).bind("widget").all()).toMatchObject({
    results: [expect.objectContaining({ name: "Widget", activated_at: at, automatic_state: "OPERATIONAL", group_name: "Products" })],
  });

  await expect(database.batch([
    database.prepare("UPDATE status_site_settings SET brand_name = 'Should roll back'"),
    database.prepare("INSERT INTO status_admin_bootstrap VALUES (1, 'missing', ?)").bind(at),
  ])).rejects.toThrow();
  expect((await readSiteSettings(database)).brand.name).toBe("Edited Brand");

  const additional = parseStatusConfig("groups: [{slug: pending, name: Pending}]");
  const rejectedAudit = database.prepare("INSERT INTO status_admin_bootstrap VALUES (1, 'missing', ?)").bind(at);
  await expect(seedStatusConfig(database, additional, new Date(at), rejectedAudit)).rejects.toThrow();
  expect(await database.prepare("SELECT id FROM status_component_groups WHERE slug = 'pending'").first()).toBeNull();
}

async function makeWranglerFixture(directory: string, last: number) {
  const migrationsDir = join(directory, "sql");
  await copyMigrations(migrationsDir, last);
  await writeFile(join(directory, "worker.ts"), `
import { cloudflareAdapters, cloudflareScheduler } from ${JSON.stringify(bindings)};
export default {
  fetch: async (request, env) => {
    const { cache } = cloudflareAdapters(env.STATUS_DB, env.STATUS_SNAPSHOTS);
    return Response.json(await cache.get("scheduled", "json"));
  },
  scheduled: (event, env, ctx) => {
    const { cache } = cloudflareAdapters(env.STATUS_DB, env.STATUS_SNAPSHOTS);
    ctx.waitUntil(cloudflareScheduler.dispatch(event.scheduledTime, async (at) => {
      await cache.put("scheduled", JSON.stringify({ at }));
    }));
  }
};
`);
  const configPath = join(directory, "wrangler.json");
  await writeFile(configPath, JSON.stringify({
    name: "status-adapter-local",
    main: "worker.ts",
    compatibility_date: "2026-07-08",
    d1_databases: [{ binding: "STATUS_DB", database_name: "status-adapter-local", database_id: "33403dee-1700-4988-8b94-739d229bea70", migrations_dir: "sql" }],
    kv_namespaces: [{ binding: "STATUS_SNAPSHOTS", id: "27f4103d908b439992ecc505397928a1" }],
    triggers: { crons: ["*/5 * * * *"] },
  }));
  return { configPath, migrationsDir };
}

describe("status platform adapters", () => {
  it("serves separately configured brands through shared SSR and JSON from independent canonical stores", async () => {
    for (const [name, locale, timezone, accent] of [
      ["Northern Observatory", "en", "Europe/London", "#20724A"],
      ["Estúdio Aurora", "pt-BR", "America/Sao_Paulo", "#6845AB"],
    ]) {
      const directory = await scratch();
      const database = new SqliteStorageAdapter(join(directory, "status.sqlite"));
      try {
        const yaml = `brand: { name: ${name}, logoLight: /brand/day.svg, logoDark: /brand/night.svg }
locale: ${locale}
timezone: ${timezone}
palette: { accent: "${accent}" }`;
        database.migrate(migrations);
        await seedStatusConfig(database, parseStatusConfig(yaml));
        const env: Env = {
          STATUS_DB: database,
          STATUS_SNAPSHOTS: new FileSnapshotCache(directory),
          STATUS_CONFIG: yaml,
          ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
        };
        await queuePublicSnapshot(env);
        await reconcilePublicSnapshot(env);
        const html = await worker.fetch(new Request("https://status.example.com/"), env);
        const summary = await worker.fetch(new Request("https://status.example.com/api/v1/summary.json"), env);
        expect(html.status).toBe(200);
        expect(summary.status).toBe(200);
        const markup = await html.text();
        expect(markup).toContain(`lang="${locale}"`);
        expect(/<title>([^<]+)<\/title>/.exec(markup)?.[1]).toContain(name);
        expect(markup).toContain("/brand/day.svg");
        expect(markup).toContain("/brand/night.svg");
        expect(await summary.json()).toMatchObject({ brand: { name, locale, timezone, palette: { accent } } });
      } finally {
        database.close();
      }
    }
  });

  it("migrates fresh and legacy SQLite once, keeps history, and checks the writable WAL state", async () => {
    const directory = await scratch();
    const legacy = join(directory, "legacy");
    await copyMigrations(legacy, 2);
    const path = join(directory, "status.sqlite");
    const database = new SqliteStorageAdapter(path);
    try {
      expect(database.isHealthy()).toBe(false);
      database.migrate(legacy);
      await seedLegacyComponent(database);
      database.migrate(migrations);
      database.migrate(migrations);
      await expectLegacyComponent(database);
      await exerciseStorageContract(database);
      expect(database.isHealthy()).toBe(true);

      const lock = new DatabaseSync(path);
      try {
        lock.exec("BEGIN IMMEDIATE");
        expect(database.isHealthy()).toBe(false);
      } finally {
        lock.close();
      }
      expect(database.isHealthy()).toBe(true);
    } finally {
      database.close();
    }
    const fresh = new SqliteStorageAdapter(join(directory, "fresh.sqlite"));
    try {
      fresh.migrate(migrations);
      await exerciseStorageContract(fresh);
      expect(fresh.isHealthy()).toBe(true);
    } finally {
      fresh.close();
    }
  });

  it("migrates fresh and legacy Miniflare D1 with real bindings, including KV and a cron dispatch", async () => {
    const fullCount = Math.max(...(await readdir(migrations)).filter((name) => name.endsWith(".sql")).map((name) => Number(name.slice(0, 4))));
    const legacy = await makeWranglerFixture(await scratch(), 2);
    const fresh = await makeWranglerFixture(await scratch(), fullCount);
    const server = createTestHarness({ workers: [{ configPath: legacy.configPath }] });
    try {
      await server.listen();
      const worker = server.getWorker<{ STATUS_DB: StorageAdapter; STATUS_SNAPSHOTS: SnapshotCacheAdapter }>();
      await worker.applyD1Migrations("STATUS_DB");
      const env = await worker.getEnv();
      const { storage } = cloudflareAdapters(env.STATUS_DB, env.STATUS_SNAPSHOTS);
      await seedLegacyComponent(storage);
      await copyMigrations(legacy.migrationsDir, fullCount);
      await worker.applyD1Migrations("STATUS_DB");
      await worker.applyD1Migrations("STATUS_DB");
      await expectLegacyComponent(storage);
      await exerciseStorageContract(storage);

      const result = await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date(at) });
      expect(result.outcome).toBe("ok");
      const response = await worker.fetch("/");
      expect(await response.json()).toEqual({ at: Date.parse(at) });
    } finally {
      await server.close();
    }

    const freshServer = createTestHarness({ workers: [{ configPath: fresh.configPath }] });
    try {
      await freshServer.listen();
      const worker = freshServer.getWorker<{ STATUS_DB: StorageAdapter }>();
      await worker.applyD1Migrations("STATUS_DB");
      await exerciseStorageContract((await worker.getEnv()).STATUS_DB);
    } finally {
      await freshServer.close();
    }
  }, 60_000);
});

describe("status publication runtimes", () => {
  it("publishes the real Worker cron revision through D1, Durable Objects, and KV", async () => {
    const directory = await scratch();
    const assets = join(directory, "assets");
    await mkdir(assets);
    await writeFile(join(assets, "status-client.js"), "");
    const configPath = join(directory, "wrangler.json");
    await writeFile(configPath, JSON.stringify({
      name: "status-platform-cron",
      main: fileURLToPath(new URL("../src/worker.tsx", import.meta.url)),
      compatibility_date: "2026-07-08",
      assets: { directory: assets, binding: "ASSETS" },
      d1_databases: [{
        binding: "STATUS_DB", database_name: "status-platform-cron", database_id: "8379c1d9-37ef-401b-8b56-180939c98233",
        migrations_dir: migrations,
      }],
      kv_namespaces: [{ binding: "STATUS_SNAPSHOTS", id: "d56c3880cef14c97aebc67b90e4a2366" }],
      durable_objects: { bindings: [{ name: "STATUS_PUBLICATION", class_name: "StatusPublication" }] },
      migrations: [{ tag: "status-publication-v1", new_sqlite_classes: ["StatusPublication"] }],
      vars: {
        STATUS_CONFIG: "brand: { name: Local Worker proof }\ncomponents: [{ slug: portal, name: Portal }]\n",
        STATUS_UPTIME_POLICY: "v2",
      },
    }));
    const server = createTestHarness({ workers: [{ configPath }] });
    try {
      await server.listen();
      const running = server.getWorker();
      await running.applyD1Migrations("STATUS_DB");
      const scheduled = await running.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date() });
      expect(scheduled.outcome).toBe("ok");

      const { STATUS_DB: db, STATUS_SNAPSHOTS: cache } = await running.getEnv() as {
        STATUS_DB: StorageAdapter; STATUS_SNAPSHOTS: SnapshotCacheAdapter;
      };
      const revision = await db.prepare("SELECT revision, promoted_at FROM status_snapshot_revisions ORDER BY revision DESC LIMIT 1")
        .first<{ revision: number; promoted_at: string | null }>();
      expect(revision?.promoted_at).toBeTruthy();
      expect(await cache.get("status:snapshot:slot-a", "json")).toMatchObject({ revision: revision?.revision });
      expect(await cache.get("status:snapshot:published", "json")).toBeNull();
      expect(await running.listDurableObjectIds("STATUS_PUBLICATION")).toHaveLength(1);

      const response = await running.fetch("/api/v1/components.json");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ components: [{ slug: "portal" }] });
      const summary = await running.fetch("/api/v1/summary.json");
      expect(summary.status).toBe(200);
      expect(await summary.json()).toMatchObject({ brand: { name: "Local Worker proof" } });
    } finally {
      await server.close();
    }
  }, 60_000);

  it("keeps a complete cache through concurrent writes and process restart, without persisting TTL entries", async () => {
    const directory = await scratch();
    let time = 0;
    const cache = new FileSnapshotCache(directory, () => time);
    await cache.put("revision:1", JSON.stringify({ version: 1 }));
    await cache.put("ratelimit", "1", { expirationTtl: 3 });
    expect(await cache.get("ratelimit", "text")).toBe("1");
    time += 3_000;
    expect(await cache.get("ratelimit", "text")).toBeNull();
    await Promise.all([
      cache.put("revision:2", JSON.stringify({ version: 2 })),
      cache.put("revision:3", JSON.stringify({ version: 3 })),
    ]);

    const recovered = new FileSnapshotCache(directory);
    expect(await recovered.get("revision:1", "json")).toEqual({ version: 1 });
    expect(await recovered.get("revision:3", "json")).toEqual({ version: 3 });
    expect(await recovered.get("ratelimit", "text")).toBeNull();
    const files = await readdir(directory);
    expect(files).toHaveLength(3);
    expect(files.every((file) => /^snapshot\.[a-f0-9]{64}\.json$/.test(file))).toBe(true);
    const contents = await Promise.all(files.map(async (file) => JSON.parse(await readFile(join(directory, file), "utf8")) as { version: number }));
    expect(contents.map((file) => file.version).sort()).toEqual([1, 2, 3]);
  });

  it("runs one job at a time and waits for it during shutdown", async () => {
    const scheduler = new SingleFlightScheduler();
    const events = new EventTarget();
    const calls: number[] = [];
    const job = async (at: number) => {
      calls.push(at);
      await once(events, "release");
    };
    const first = scheduler.dispatch(1, job);
    const overlapping = scheduler.dispatch(2, job);
    const drained = scheduler.stop();
    expect(overlapping).toBe(first);
    await Promise.resolve();
    expect(calls).toEqual([1]);
    events.dispatchEvent(new Event("release"));
    await drained;
    await scheduler.dispatch(3, async (at) => { calls.push(at); });
    expect(calls).toEqual([1, 3]);
  });

  it("prunes retired revision files while retaining the last two complete snapshots and rollout fallback", async () => {
    const directory = await scratch();
    const cache = new FileSnapshotCache(directory);
    for (const version of ["legacy", "retired", "previous", "head"]) {
      await cache.put(`status:snapshot:${version}`, JSON.stringify({ version }));
    }
    await cache.put("status:snapshot:current", "legacy");
    const old = new Date(Date.now() - 2 * 3_600_000);
    await Promise.all((await readdir(directory)).map((file) => utimes(join(directory, file), old, old)));
    await cache.put("status:snapshot:recent", JSON.stringify({ version: "recent" }));
    await cache.put("status:snapshot:published", JSON.stringify({ head: "head", previous: "previous", revision: 4 }));

    const rebooted = new FileSnapshotCache(directory);
    expect(await rebooted.get("status:snapshot:retired", "json")).toBeNull();
    for (const version of ["legacy", "previous", "head", "recent"]) {
      expect(await rebooted.get(`status:snapshot:${version}`, "json")).toEqual({ version });
    }
  });
});
