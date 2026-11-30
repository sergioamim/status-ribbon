import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SqliteStorageAdapter } from "../src/adapters/node-vps/sqlite";
import { allowsLocalBootstrap, createFirstAdmin, loginAdmin, matchTotp, readAdminSession } from "../src/admin-auth";
import { pendingPublication, queuePublicSnapshot, reconcilePublicSnapshot } from "../src/snapshot-publication";
import { createMaintenance, createOverride, loadSnapshot, publishSnapshot, recordObservation, type D1Database, type Env } from "../src/runtime";
import { parseIncidentFile, seedIncidentFiles, serializeIncidentFile } from "../src/admin-content";
import { parseStatusConfig, seedStatusConfig } from "../src/core/config";
import worker from "../src/worker";

const accounts = {
  username: "operator",
  email: "operator@example.test",
  password: "example-password-test-only",
};
const origin = "https://status.test";
const endpoint = (path: string) => origin + path;
let folder: string;
let db: D1Database;
let release: () => void | Promise<void>;
const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
let env: Env;
let cache: Map<string, string>;

function form(path: string, fields: Record<string, string>) {
  return new Request(endpoint(path), { method: "POST", headers: { Origin: origin }, body: new URLSearchParams(fields) });
}
const cookiePair = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";

describe.each(["SQLite WAL", "Miniflare D1"] as const)("Status native administration on %s", (adapter) => {
beforeEach(async () => {
  if (adapter === "Miniflare D1") {
    const mf = new Miniflare({ workers: [{ config: {
      name: "status-admin-tests", compatibilityDate: "2026-10-01",
      manifest: { mainModule: "test.mjs", modules: { "test.mjs": { type: "esm", contents: "export default { fetch() { return new Response(null); } }" } } },
      env: { STATUS_DB: { type: "d1", id: "status-admin" } },
    } }] });
    release = () => mf.dispose();
    const database = await mf.getD1Database("STATUS_DB");
    for (const file of (await readdir(migrations)).filter(file => file.endsWith(".sql")).sort()) {
      const statements = unstable_splitSqlQuery(await readFile(join(migrations, file), "utf8"));
      await database.batch(statements.map(sql => database.prepare(sql)));
    }
    db = database as D1Database;
  } else {
    folder = await mkdtemp(join(tmpdir(), "status-admin-tests-"));
    const sqlite = new SqliteStorageAdapter(join(folder, "status.sqlite"));
    release = async () => { sqlite.close(); await rm(folder, { recursive: true, force: true }); };
    sqlite.migrate(migrations);
    db = sqlite;
  }
  cache = new Map();
  env = {
    STATUS_DB: db,
    STATUS_BOOTSTRAP_TOKEN: "test-bootstrap-value",
    STATUS_SNAPSHOTS: {
      get: async <T>(key: string, type?: "json" | "text") => {
        const raw = cache.get(key);
        return raw == null ? null : (type === "json" ? JSON.parse(raw) : raw) as T;
      },
      put: async (key, value) => { cache.set(key, value); },
    },
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
  };
}, 30_000);
afterEach(async () => { await release?.(); });

  it("fails closed without a token and creates only one administrator under concurrent bootstrap", async () => {
    const request = new Request(endpoint("/admin/setup"));
    await expect(createFirstAdmin(request, { ...env, STATUS_BOOTSTRAP_TOKEN: undefined }, accounts)).resolves.toBe("denied");
    const local = { ...env, STATUS_BOOTSTRAP_TOKEN: undefined, STATUS_LOCAL_BOOTSTRAP: "1" };
    expect(allowsLocalBootstrap(request, local)).toBe(false);
    expect(allowsLocalBootstrap(new Request("http://127.0.0.1:9000/admin/setup"), local)).toBe(true);
    const one = { ...accounts, bootstrapToken: env.STATUS_BOOTSTRAP_TOKEN };
    const two = { ...one, username: "other", email: "other@example.test" };
    const results = await Promise.all([createFirstAdmin(request, env, one), createFirstAdmin(request, env, two)]);
    expect(results.sort()).toEqual(["closed", "created"]);
    expect((await db.prepare("SELECT COUNT(*) AS itemCount FROM status_admin_users").first<{ itemCount: number }>())?.itemCount).toBe(1);
    expect((await worker.fetch(request, env)).status).toBe(404);
  });

  it("does not create a session on invalid credentials and rate-limits nonexistent accounts", async () => {
    const now = new Date();
    const request = new Request(endpoint("/admin/login"));
    for (let count = 0; count < 5; count++) {
      await expect(loginAdmin(request, env, { identity: "nobody", password: "wrong" }, now)).resolves.toMatchObject({ outcome: "invalid" });
    }
    await expect(loginAdmin(request, env, { identity: "nobody", password: "wrong" }, now)).resolves.toMatchObject({ outcome: "limited" });
    expect((await db.prepare("SELECT COUNT(*) AS itemCount FROM status_admin_sessions").first<{ itemCount: number }>())?.itemCount).toBe(0);
  });

  it("protects the mutation with a session-bound CSRF token and retains the public revision on publishing failure", async () => {
    const setup = await worker.fetch(form("/admin/setup", { ...accounts, bootstrapToken: env.STATUS_BOOTSTRAP_TOKEN! }), env);
    expect(setup.status).toBe(303);
    const login = await worker.fetch(form("/admin/login", { identity: accounts.username, password: accounts.password }), env);
    expect(login.status).toBe(303);
    expect(login.headers.get("set-cookie")).toContain("HttpOnly");
    const session = cookiePair(login);
    const adminRequest = new Request(endpoint("/admin"), { headers: { Cookie: session } });
    const operator = await readAdminSession(adminRequest, db);
    expect(operator?.email).toBe(accounts.email);
    const shell = await worker.fetch(adminRequest, env);
    const csrf = cookiePair(shell);
    const mutation = (valid: boolean) => new Request(endpoint("/admin/api/components"), {
      method: "POST",
      headers: { Cookie: session + "; " + csrf, "X-Status-Csrf": valid ? operator!.csrf : "wrong", "Content-Type": "application/json" },
      body: JSON.stringify({ slug: "example", name: "Example", description: "Example public service", order: 1, signalMode: "MANUAL" }),
    });
    expect((await worker.fetch(mutation(false), env)).status).toBe(403);
    const invalidIncident = await worker.fetch(new Request(endpoint("/admin/api/incidents"), {
      method: "POST",
      headers: { Cookie: session + "; " + csrf, "X-Status-Csrf": operator!.csrf, "Content-Type": "application/json" },
      body: "{}",
    }), env);
    expect(invalidIncident.status).toBe(400);
    expect(await invalidIncident.json()).toMatchObject({ fieldErrors: { title: expect.any(String) } });
    const originalPut = env.STATUS_SNAPSHOTS.put;
    env.STATUS_SNAPSHOTS.put = async () => { throw new Error("temporary storage outage"); };
    const created = await worker.fetch(mutation(true), env);
    expect(created.status).toBe(201);
    expect(await pendingPublication(env)).not.toBeNull();
    expect((await db.prepare("SELECT COUNT(*) AS itemCount FROM status_audit_log").first<{ itemCount: number }>())?.itemCount).toBe(1);
    env.STATUS_SNAPSHOTS.put = originalPut;
    await reconcilePublicSnapshot(env);
    expect(await pendingPublication(env)).toBeNull();
    expect((await db.prepare("SELECT COUNT(*) AS itemCount FROM status_audit_log").first<{ itemCount: number }>())?.itemCount).toBe(1);
    expect((await loadSnapshot(env))?.components[0]).toMatchObject({ slug: "example", coverageMissing: true });
  });

  it("verifies the RFC 6238 SHA-1 reference time window", async () => {
    const referenceSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    await expect(matchTotp(referenceSecret, "287082", 59_000)).resolves.toBe(1);
    await expect(matchTotp(referenceSecret, "287082", 119_000)).resolves.toBeNull();
  });

  it("serves the previous intact snapshot after a pointer races KV replication", async () => {
    const at = new Date(Date.now() - 20 * 60_000).toISOString();
    const base = { freshness: "fresh" as const, generatedAt: at, globalState: null, components: [], rollups: [], activeIncidents: [], maintenances: [], history: [] };
    await publishSnapshot(env, { ...base, version: "k-1", revision: 1 });
    await publishSnapshot(env, { ...base, version: "k-2", revision: 2 });
    await publishSnapshot(env, { ...base, version: "k-old", revision: 1 });
    expect((await loadSnapshot(env))?.version).toBe("k-2");
    cache.delete("status:snapshot:k-2");
    const first = await worker.fetch(new Request(endpoint("/api/v1/summary.json")), env);
    expect(await first.json()).toMatchObject({ version: "k-1", freshness: "stale" });
    const same = await worker.fetch(new Request(endpoint("/api/v1/summary.json"), { headers: { "If-None-Match": first.headers.get("ETag")! } }), env);
    const other = await worker.fetch(new Request(endpoint("/api/v1/components.json"), { headers: { "If-None-Match": first.headers.get("ETag")! } }), env);
    expect(same.status).toBe(304);
    expect(other.status).toBe(200);
  });

  it("logs when durable publication exceeds the configured visibility target", async () => {
    await queuePublicSnapshot(env, new Date(Date.now() - 121_000));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await reconcilePublicSnapshot(env);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('"result":"delayed"'));
    } finally { warn.mockRestore(); }
  });

  it("authenticates signed webhook bytes and accepts recurring Alertmanager transitions", async () => {
    await db.prepare("INSERT INTO status_components (id, slug, name, description, display_order, signal_mode, created_at, updated_at, activated_at) VALUES ('api', 'api', 'API', '', 1, 'ALERTMANAGER', ?, ?, ?)")
      .bind("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z").run();
    const secret = "local-example-ingestion-test";
    env.STATUS_INGESTION_SECRET = secret;
    env.STATUS_ALERT_COMPONENT_MAP = JSON.stringify({ ApiAvailability: "api" });
    const payload = (minutes: number, resolve = false) => {
      const startsAt = new Date(Date.now() + minutes * 60_000).toISOString();
      return JSON.stringify({
        alertId: "ApiAvailability", fingerprint: "same-fingerprint", startsAt,
        observedAt: resolve ? new Date(Date.parse(startsAt) + 60_000).toISOString() : startsAt,
        transition: resolve ? "resolved" : "firing", state: resolve ? "OPERATIONAL" : "MAJOR_OUTAGE",
      });
    };
    const send = (body: string, signature = createHmac("sha256", secret).update(body).digest("hex")) => worker.fetch(
      new Request(endpoint("/api/v1/ingest/alertmanager"), { method: "POST", body, headers: { "X-Status-Signature": "sha256=" + signature } }), env);
    expect((await send(payload(-10), "0".repeat(64))).status).toBe(401);
    const first = payload(-9);
    expect(await (await send(first)).json()).toMatchObject({ accepted: true, duplicate: false });
    const resolve = JSON.stringify({ ...JSON.parse(first), transition: "resolved", state: "OPERATIONAL",
      observedAt: new Date(Date.parse(JSON.parse(first).startsAt) + 60_000).toISOString() });
    expect(await (await send(resolve)).json()).toMatchObject({ accepted: true, duplicate: false });
    expect(await (await send(first)).json()).toMatchObject({ accepted: true, duplicate: true });
    expect(await (await send(payload(-5))).json()).toMatchObject({ accepted: true, duplicate: false });
    expect(await db.prepare("SELECT COUNT(*) AS itemCount FROM status_alert_occurrences").first()).toMatchObject({ itemCount: 2 });
  });
  it("seeds sanitized Git incidents idempotently while preserving edits and rejecting conflicting imports", async () => {
    const at = new Date().toISOString();
    await db.prepare("INSERT INTO status_components (id, slug, name, description, display_order, signal_mode, created_at, updated_at) VALUES ('api', 'api', 'API', '', 1, 'MANUAL', ?, ?)")
      .bind(at, at).run();
    const file = serializeIncidentFile({
      id: "from-git", title: "Instabilidade controlada", impact: "DEGRADED", state: "RESOLVED", startedAt: at, resolvedAt: at,
      componentSlugs: ["api"], updates: [{ stage: "RESOLVED", message: "Serviço estabilizado.", occurredAt: at }],
      postmortemMarkdown: "## Impacto\n\n<script>unsafe()</script>\n\n**Operação recuperada.**",
    });
    expect(file).not.toContain("unsafe()");
    expect(parseIncidentFile(file).postmortem).toContain("**Operação recuperada.**");
    await seedIncidentFiles(db, [{ contents: file }]);
    const getIncident = () => db.prepare("SELECT id, title FROM status_incidents WHERE external_slug = 'from-git'").first<{ id: string; title: string }>();
    const original = await getIncident();
    await db.prepare("UPDATE status_incidents SET title = 'Preservar edição pelo Admin' WHERE external_slug = 'from-git'").run();
    await seedIncidentFiles(db, [{ contents: file }]);
    expect(await getIncident()).toEqual({ id: original!.id, title: "Preservar edição pelo Admin" });
    await expect(seedIncidentFiles(db, [{ contents: file }], "local-test", false)).rejects.toMatchObject({ code: "IMPORT_CONFLICT" });
    expect((await db.prepare("SELECT COUNT(*) AS itemCount FROM status_audit_log").first<{ itemCount: number }>())?.itemCount).toBe(1);
  });

  testAdminOperationalContracts();
  testRetainedPublicRoutes();

});

function testRetainedPublicRoutes() {
  it("serves retained history and permanent incident and maintenance routes without canonical database access", async () => {
    const start = new Date(Date.now() - 60_000).toISOString();
    const end = new Date().toISOString();
    await db.prepare("INSERT INTO status_components (id, slug, name, description, display_order, signal_mode, created_at, updated_at, active, visible) VALUES ('archived', 'archived', 'Serviço anterior', '', 1, 'MANUAL', ?, ?, 0, 1)")
      .bind(start, start).run();
    const file = serializeIncidentFile({
      id: "permanent-incident", title: "Histórico preservado", impact: "DEGRADED", state: "RESOLVED", startedAt: start, resolvedAt: end,
      componentSlugs: ["archived"], updates: [{ stage: "RESOLVED", message: "Serviço recuperado.", occurredAt: end }],
    });
    await seedIncidentFiles(db, [{ contents: file }]);
    await db.batch([
      db.prepare("INSERT INTO status_maintenances (id, title, description, state, starts_at, ends_at, published, created_at, updated_at) VALUES ('permanent-maintenance', 'Manutenção anterior', 'Descrição da janela', 'COMPLETED', ?, ?, 1, ?, ?)")
        .bind(start, end, start, end),
      db.prepare("INSERT INTO status_maintenance_components (maintenance_id, component_id) VALUES ('permanent-maintenance', 'archived')"),
    ]);
    await queuePublicSnapshot(env);
    await reconcilePublicSnapshot(env);
    const withoutDatabase: Env = { ...env, STATUS_DB: { prepare: () => { throw new Error("DB unavailable"); }, batch: async () => { throw new Error("DB unavailable"); } } };
    const routes = ["/", "/history/1", "/incidents/permanent-incident", "/maintenances/permanent-maintenance", "/api/v1/history/1.json", "/api/v1/incidents/permanent-incident.json"];
    for (const route of routes) {
      const response = await worker.fetch(new Request(endpoint(route)), withoutDatabase);
      expect(response.status, route).toBe(200);
      if (route.includes("permanent-incident")) expect(await response.text()).toContain("Histórico preservado");
      if (route.includes("permanent-maintenance")) expect(await response.text()).toContain("Manutenção anterior");
    }
  });

}

function testAdminOperationalContracts() {
  it("never seeds unconfigured monitors from appearance settings, even in legacy mode", async () => {
    env.STATUS_UPTIME_POLICY = "v1";
    env.STATUS_CONFIG = "brand: { name: Compatibility Status }";
    env.STATUS_PROBE_FETCH = async () => new Response("OK");
    const tick = async () => {
      const jobs: Promise<unknown>[] = [];
      await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now() }, env, {
        waitUntil: (job) => { jobs.push(job); },
      });
      await Promise.all(jobs);
    };
    await tick();
    const snapshot = await loadSnapshot(env);
    expect(snapshot?.brand?.name).toBe("Compatibility Status");
    expect(snapshot?.components).toHaveLength(0);
    expect(await db.prepare("SELECT COUNT(*) AS total FROM status_probe_results WHERE source = 'SYNTHETIC'").first())
      .toEqual({ total: 0 });
    await tick();
    expect(await db.prepare("SELECT COUNT(*) AS total FROM status_components").first()).toEqual({ total: 0 });
  });

  it("uses confirmed v2 signals and preserves probe content in the administrative YAML", async () => {
    const config = `probeAllowlist: [https://example.test/health]
components:
  - slug: api
    name: API
    signalMode: SYNTHETIC
    failureThreshold: 1
    probe:
      url: https://example.test/health
      expectedContent: system-ready
`;
    env.STATUS_CONFIG = config;
    env.STATUS_UPTIME_POLICY = "v2";
    await seedStatusConfig(db, parseStatusConfig(config), new Date(Date.now() - 60_000));
    const setup = await worker.fetch(form("/admin/setup", { ...accounts, bootstrapToken: env.STATUS_BOOTSTRAP_TOKEN! }), env);
    expect(setup.status).toBe(303);
    const login = await worker.fetch(form("/admin/login", { identity: accounts.username, password: accounts.password }), env);
    expect(login.status).toBe(303);
    const get = (path: string, runtime = env) => worker.fetch(new Request(endpoint(path), { headers: { Cookie: cookiePair(login) } }), runtime);
    const before = await get("/admin/api/bootstrap");
    expect(await before.json()).toMatchObject({ components: [{ slug: "api", automaticState: "UNKNOWN", expectedContent: "system-ready" }] });
    await expect(recordObservation(db, { componentSlug: "api", source: "SYNTHETIC", state: "MAJOR_OUTAGE",
      observedAt: new Date().toISOString(), policy: "v2" })).resolves.toMatchObject({ accepted: true });
    const after = await get("/admin/api/bootstrap");
    expect(await after.json()).toMatchObject({ components: [{ slug: "api", automaticState: "MAJOR_OUTAGE" }] });
    const legacy = await get("/admin/api/bootstrap", { ...env, STATUS_UPTIME_POLICY: "v1" });
    expect(await legacy.json()).toMatchObject({ components: [{ slug: "api", automaticState: "OPERATIONAL" }] });
    const exported = await get("/admin/api/git/config");
    expect(exported.status).toBe(200);
    expect(parseStatusConfig(await exported.text()).components[0].probe).toMatchObject({ expectedContent: "system-ready" });
  });

  it("cancels maintenance and expires overrides using CSRF-protected requests with no body", async () => {
    const date = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    await seedStatusConfig(db, parseStatusConfig("components: [{ slug: api, name: API }]"));
    await createMaintenance(db, accounts.email, { title: "Maintenance window", description: "Planned change",
      startsAt: date(60), endsAt: date(120), componentSlugs: ["api"] });
    expect(await createOverride(db, accounts.email, { componentSlug: "api", state: "MAJOR_OUTAGE",
      reason: "Planned test override", expiresAt: date(30) })).toBe(true);
    const maintenance = await db.prepare("SELECT id FROM status_maintenances").first<{ id: string }>();
    const override = await db.prepare("SELECT id FROM status_overrides").first<{ id: string }>();
    await worker.fetch(form("/admin/setup", { ...accounts, bootstrapToken: env.STATUS_BOOTSTRAP_TOKEN! }), env);
    const login = await worker.fetch(form("/admin/login", { identity: accounts.username, password: accounts.password }), env);
    const session = cookiePair(login);
    const adminRequest = new Request(endpoint("/admin"), { headers: { Cookie: session } });
    const shell = await worker.fetch(adminRequest, env);
    const operator = await readAdminSession(adminRequest, db);
    for (const path of [`/admin/api/maintenances/${maintenance!.id}/cancel`, `/admin/api/overrides/${override!.id}/expire`]) {
      const request = (csrf: string) => new Request(endpoint(path), { method: "POST", headers: {
        Cookie: session + "; " + cookiePair(shell), "X-Status-Csrf": csrf,
      } });
      expect((await worker.fetch(request("incorrect"), env)).status).toBe(403);
      expect((await worker.fetch(request(operator!.csrf), env)).status).toBe(200);
    }
    expect(await db.prepare("SELECT state FROM status_maintenances").first()).toEqual({ state: "CANCELLED" });
    expect(await db.prepare("SELECT expired_at FROM status_overrides").first()).toEqual({ expired_at: expect.any(String) });
  });
}
