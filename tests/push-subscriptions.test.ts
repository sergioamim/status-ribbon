import { createECDH, createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { createTestHarness, unstable_splitSqlQuery } from "wrangler";
import { describe, expect, it, vi } from "vitest";
import { SqliteStorageAdapter } from "../src/adapters/node-vps/sqlite";
import { handlePushEndpoint } from "../src/push-subscriptions";
import type { Env } from "../src/runtime";

const url = "https://status.example.test";
const subRoute = "/api/v1/push/subscription";
const configRoute = "/api/v1/push/config";
const endpoint = "https://web.push.apple.com/device-one";
const endpoint2 = "https://updates.push.services.mozilla.com/wpush/v2/device-two";
const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
const deviceToken = randomBytes(32).toString("base64url");
const otherToken = randomBytes(32).toString("base64url");

function publicPair() {
  const pair = createECDH("prime256v1");
  pair.generateKeys();
  return {
    publicKey: pair.getPublicKey().toString("base64url"),
    privateKey: Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()]).subarray(-32).toString("base64url"),
    subject: "mailto:status@example.test",
  };
}

const vapid = publicPair();
const keys = { p256dh: publicPair().publicKey, auth: randomBytes(16).toString("base64url") };
const enrollment = { deviceToken, subscription: { endpoint, keys } };

function request(path: string, method = "GET", value?: unknown, origin: string | null = url): Request {
  const headers = new Headers({ "CF-Connecting-IP": "192.0.2.10" });
  if (origin !== null) headers.set("Origin", origin);
  if (value !== undefined) headers.set("Content-Type", "application/json");
  return new Request(url + path, { method, headers, body: value !== undefined ? JSON.stringify(value) : undefined });
}

function environment(db: Env["STATUS_DB"]): Env {
  const cache = new Map<string, string>();
  return {
    STATUS_DB: db,
    STATUS_WEB_PUSH_VAPID: JSON.stringify(vapid),
    STATUS_SNAPSHOTS: {
      async get<T>(key: string) { return (cache.get(key) ?? null) as T | null; },
      async put(key, value) { cache.set(key, value); },
    },
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
  };
}

async function fixture(adapter: "SQLite WAL" | "Miniflare D1") {
  if (adapter === "SQLite WAL") {
    const directory = await mkdtemp(join(tmpdir(), "status-push-subscriptions-"));
    const db = new SqliteStorageAdapter(join(directory, "status.sqlite"));
    try {
      db.migrate(migrations);
      db.migrate(migrations);
    } catch (error) {
      db.close();
      await rm(directory, { force: true, recursive: true });
      throw error;
    }
    return { env: environment(db), async close() { db.close(); await rm(directory, { force: true, recursive: true }); } };
  }

  const mf = new Miniflare({ workers: [{ config: {
    name: "status-push-subscriptions",
    compatibilityDate: "2026-10-01",
    manifest: { mainModule: "test.mjs", modules: { "test.mjs": { type: "esm", contents: "export default { fetch() { return new Response(null); } }" } } },
    env: { STATUS_DB: { type: "d1", id: "status-push-subscriptions" } },
  } }] });
  try {
    const db = await mf.getD1Database("STATUS_DB");
    const sql = await readFile(join(migrations, "0008_status_push_subscriptions.sql"), "utf8");
    await db.batch(unstable_splitSqlQuery(sql).map((statement) => db.prepare(statement)));
    return { env: environment(db as Env["STATUS_DB"]), close: () => mf.dispose() };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}

async function expectRegistered(request: Request, env: Env, registered: boolean, code = 200): Promise<void> {
  const response = await handlePushEndpoint(request, env);
  expect(response.status).toBe(code);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({ registered });
}

describe.each(["SQLite WAL", "Miniflare D1"] as const)("Web Push consent on %s", (adapter) => {
  it("preserves the consent id/date, protects ownership and issues a fresh id after revocation", async () => {
    const { env, close } = await fixture(adapter);
    const owned = { deviceToken, endpoint };
    const other = { deviceToken: otherToken, endpoint: endpoint2 };
    const wrongProof = { deviceToken: otherToken, endpoint };
    const row = () => env.STATUS_DB.prepare("SELECT id, token_hash, subscribed_at FROM status_push_subscriptions WHERE endpoint = ?")
      .bind(endpoint).first<{ id: number; token_hash: string; subscribed_at: string }>();
    try {
      const started = Date.now();
      await expectRegistered(request(subRoute, "PUT", enrollment), env, true);
      const first = await row();
      expect(first?.token_hash).toBe(createHash("sha256").update(Buffer.from(deviceToken, "base64url")).digest("hex"));
      expect(Date.parse(first!.subscribed_at)).toBeGreaterThanOrEqual(started);
      expect(Date.parse(first!.subscribed_at)).toBeLessThanOrEqual(Date.now());

      const originalDate = "2026-10-01T09:10:00.000Z";
      await env.STATUS_DB.prepare("UPDATE status_push_subscriptions SET subscribed_at = ? WHERE id = ?").bind(originalDate, first!.id).run();
      await expectRegistered(request(subRoute, "PUT", enrollment), env, true);
      expect(await row()).toEqual({ ...first, subscribed_at: originalDate });

      const another = { deviceToken: otherToken, subscription: { endpoint: endpoint2, keys } };
      await expectRegistered(request(subRoute, "PUT", another), env, true);
      await expectRegistered(request(subRoute, "PUT", { ...enrollment, deviceToken: otherToken }), env, false, 409);
      await expectRegistered(request(subRoute + "/status", "POST", wrongProof), env, false);
      await expectRegistered(request(subRoute, "DELETE", wrongProof), env, false);
      await expectRegistered(request(subRoute + "/status", "POST", owned), env, true);

      await expectRegistered(request(subRoute, "DELETE", owned), { ...env, STATUS_WEB_PUSH_VAPID: undefined }, false);
      expect(await row()).toBeNull();
      await expectRegistered(request(subRoute, "DELETE", owned), env, false);
      await expectRegistered(request(subRoute + "/status", "POST", other), env, true);
      await expectRegistered(request(subRoute, "PUT", enrollment), env, true);
      const renewed = await row();
      expect(renewed?.subscribed_at).not.toBe(originalDate);
      expect(renewed?.id).toBeGreaterThan(first!.id);
    } finally {
      await close();
    }
  }, 30_000);

  it("atomically gives a contested endpoint to just one proof", async () => {
    const { env, close } = await fixture(adapter);
    try {
      const results = await Promise.all([
        handlePushEndpoint(request(subRoute, "PUT", enrollment), env),
        handlePushEndpoint(request(subRoute, "PUT", { ...enrollment, deviceToken: otherToken }), env),
      ]);
      expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
      const winner = results[0].ok ? deviceToken : otherToken;
      await expectRegistered(request(subRoute + "/status", "POST", { deviceToken: winner, endpoint }), env, true);
      expect(await env.STATUS_DB.prepare("SELECT COUNT(*) AS n FROM status_push_subscriptions").first()).toEqual({ n: 1 });
    } finally {
      await close();
    }
  }, 30_000);
});

describe("public push consent boundaries", () => {
  const isolated = () => {
    const db = {
      prepare: vi.fn(() => { throw new Error("Unexpected private database access"); }),
      batch: vi.fn(async () => { throw new Error("Unexpected private database access"); }),
    };
    return { db, env: environment(db) };
  };

  it("exposes exclusively the public key and disables missing or mismatched signing material", async () => {
    const { db, env } = isolated();
    const enabled = await handlePushEndpoint(request(configRoute), env);
    expect(await enabled.json()).toEqual({ enabled: true, publicKey: vapid.publicKey });
    expect(enabled.headers.get("Cache-Control")).toBe("no-store");
    const disabled = await handlePushEndpoint(request(configRoute), { ...env, STATUS_WEB_PUSH_VAPID: undefined });
    expect(await disabled.json()).toEqual({ enabled: false });
    const mismatch = await handlePushEndpoint(request(configRoute), { ...env, STATUS_WEB_PUSH_VAPID: JSON.stringify({ ...vapid, privateKey: publicPair().privateKey }) });
    expect(await mismatch.json()).toEqual({ enabled: false });
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("rejects missing and cross-origin credentials on all private operations", async () => {
    const { db, env } = isolated();
    for (const origin of [null, "null", "https://other.example.test", url + ".evil.test"]) {
      expect((await handlePushEndpoint(request(subRoute, "PUT", enrollment, origin), env)).status).toBe(403);
      expect((await handlePushEndpoint(request(subRoute, "DELETE", { deviceToken, endpoint }, origin), env)).status).toBe(403);
      expect((await handlePushEndpoint(request(subRoute + "/status", "POST", { deviceToken, endpoint }, origin), env)).status).toBe(403);
    }
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("rejects malformed proof, auth, curve, endpoint and additional fields without database or transport", async () => {
    const { db, env } = isolated();
    const fetcher = vi.spyOn(globalThis, "fetch");
    const offCurve = Buffer.alloc(65); offCurve[0] = 4;
    try {
      const candidates = [
        { ...enrollment, deviceToken: "short" },
        { ...enrollment, deviceToken: deviceToken + "=" },
        { ...enrollment, extra: "ignored" },
        { ...enrollment, subscription: { ...enrollment.subscription, keys: { ...keys, auth: "invalid" } } },
        { ...enrollment, subscription: { ...enrollment.subscription, keys: { ...keys, p256dh: offCurve.toString("base64url") } } },
        { ...enrollment, subscription: { ...enrollment.subscription, endpoint: "https://web.push.apple.com.evil.test/device" } },
      ];
      for (const candidate of candidates) expect((await handlePushEndpoint(request(subRoute, "PUT", candidate), env)).status).toBe(400);
      expect(db.prepare).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });

  it("bounds both declared and streaming request bodies before any private database reads", async () => {
    const { db, env } = isolated();
    const head = request(subRoute, "PUT", enrollment);
    head.headers.set("Content-Length", "10000");
    expect((await handlePushEndpoint(head, env)).status).toBe(413);
    const chunked = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(3000)); controller.enqueue(new Uint8Array(3000)); controller.close(); },
    });
    const init: RequestInit & { duplex: "half" } = {
      headers: { Origin: url, "Content-Type": "application/json" }, method: "PUT", body: chunked, duplex: "half",
    };
    expect((await handlePushEndpoint(new Request(url + subRoute, init), env)).status).toBe(413);
    const wrongType = request(subRoute, "PUT", enrollment);
    wrongType.headers.set("Content-Type", "text/plain");
    expect((await handlePushEndpoint(wrongType, env)).status).toBe(400);
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("uses the ingress limit with its own bucket and throttles independently of the private database", async () => {
    const { db, env } = isolated();
    const ingress = vi.fn(async () => ({ success: false }));
    const throttled = await handlePushEndpoint(request(subRoute, "PUT", enrollment), {
      ...env, STATUS_INGEST_RATE_LIMIT: { limit: ingress },
    });
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get("Retry-After")).toBe("60");
    expect(ingress).toHaveBeenCalledWith({ key: expect.stringMatching(/^ingest:push:[a-f0-9]{64}$/) });
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("bounds repeated attempts per peer in the VPS rate limiter", async () => {
    const { db, env } = isolated();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_798_000_000_000);
    try {
      for (let count = 0; count < 30; count += 1) {
        expect((await handlePushEndpoint(request(subRoute, "PUT", {}), env)).status).toBe(400);
      }
      expect((await handlePushEndpoint(request(subRoute, "PUT", {}), env)).status).toBe(429);
      const otherPeer = request(subRoute, "PUT", {});
      otherPeer.headers.set("CF-Connecting-IP", "192.0.2.11");
      expect((await handlePushEndpoint(otherPeer, env)).status).toBe(400);
      expect(db.prepare).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });
});

it("exercises the subscription API through the actual Workers HTTP handler and D1", async () => {
  const directory = await mkdtemp(join(tmpdir(), "status-push-worker-"));
  const assets = join(directory, "assets");
  await mkdir(assets);
  await writeFile(join(assets, "status-client.js"), "");
  const configPath = join(directory, "wrangler.json");
  await writeFile(configPath, JSON.stringify({
    name: "status-push-worker-test",
    main: fileURLToPath(new URL("../src/worker.tsx", import.meta.url)),
    compatibility_date: "2026-10-01",
    assets: { directory: assets, binding: "ASSETS" },
    kv_namespaces: [{ binding: "STATUS_SNAPSHOTS", id: "3ea239689aa340d39bbd0c7601beba7b" }],
    d1_databases: [{
      binding: "STATUS_DB", database_name: "status-push-worker-test", database_id: "6aaad069-f028-49c5-9255-784310d0391e",
      migrations_dir: migrations,
    }],
  }));
  const harness = createTestHarness({ workers: [{ configPath, secrets: { STATUS_WEB_PUSH_VAPID: JSON.stringify(vapid) } }] });
  try {
    const origin = (await harness.listen()).url.origin;
    const worker = harness.getWorker();
    await worker.applyD1Migrations("STATUS_DB");
    const config = await worker.fetch(configRoute);
    expect(config.status).toBe(200);
    expect(config.headers.get("Cache-Control")).toBe("no-store");
    expect(await config.json()).toEqual({ enabled: true, publicKey: vapid.publicKey });

    const headers = { Origin: origin, "Content-Type": "application/json" };
    const created = await worker.fetch(subRoute, { method: "PUT", headers, body: JSON.stringify(enrollment) });
    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({ registered: true });
    const own = JSON.stringify({ deviceToken, endpoint });
    const revoked = await worker.fetch(subRoute, { method: "DELETE", headers, body: own });
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({ registered: false });
    const checked = await worker.fetch(subRoute + "/status", { method: "POST", headers, body: own });
    expect(await checked.json()).toEqual({ registered: false });
  } finally {
    await harness.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
