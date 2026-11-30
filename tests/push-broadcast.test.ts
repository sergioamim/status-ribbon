import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unstable_splitSqlQuery } from "wrangler";
import { SqliteStorageAdapter } from "../src/adapters/node-vps/sqlite";
import type { PublicStatusSnapshot, StatusComponent, StatusState } from "../src/contracts";
import type { StorageAdapter } from "../src/core/adapters";
import { drainPendingPush, recordPushPromotion } from "../src/push-broadcast";
import { loadSnapshot, recordObservation, type Env } from "../src/runtime";
import { pendingPublication, queuePublicSnapshot, reconcilePublicSnapshot, StatusPublication } from "../src/snapshot-publication";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("../src/web-push", () => ({
  getPushVapid: (env: Env) => env.STATUS_WEB_PUSH_VAPID ? { publicKey: "public", privateKey: "private", subject: "mailto:status@example.com" } : null,
  sendWebPush: send,
}));

const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
const baselineTime = Date.UTC(2026, 9, 1, 14, 0);
const clock = (seconds = 0) => new Date(baselineTime + seconds * 1000);
const profiles = ["Miniflare D1", "SQLite WAL"] as const;
type Profile = (typeof profiles)[number];

async function createStorage(profile: Profile) {
  if (profile === "Miniflare D1") {
    const runtime = new Miniflare({
      workers: [{
        config: {
          name: "status-push-test",
          compatibilityDate: "2026-10-01",
          manifest: { mainModule: "test.mjs", modules: { "test.mjs": { type: "esm", contents: "export default {fetch(){return new Response('ok')}}" } } },
          env: { STATUS_DB: { type: "d1", id: "status-push-test" } },
        },
      }],
    });
    try {
      const db = await runtime.getD1Database("STATUS_DB");
      for (const name of readdirSync(migrations).filter((file) => file.endsWith(".sql")).sort()) {
        await db.batch(unstable_splitSqlQuery(readFileSync(join(migrations, name), "utf8")).map((sql) => db.prepare(sql)));
      }
      return { db: db as StorageAdapter, close: () => runtime.dispose() };
    } catch (error) {
      await runtime.dispose();
      throw error;
    }
  }
  const directory = mkdtempSync(join(tmpdir(), "status-push-"));
  const db = new SqliteStorageAdapter(join(directory, "status.sqlite"));
  try {
    db.migrate(migrations);
  } catch (error) {
    db.close();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  return { db: db as StorageAdapter, close: () => { db.close(); rmSync(directory, { recursive: true, force: true }); } };
}

function environment(db: StorageAdapter, policy: "v1" | "v2" = "v1"): Env {
  const cache = new Map<string, string>();
  return {
    STATUS_DB: db,
    STATUS_WEB_PUSH_VAPID: "mock-vapid",
    STATUS_UPTIME_POLICY: policy,
    STATUS_SNAPSHOTS: {
      get: async <T>(key: string, type?: "text" | "json") => {
        const value = cache.get(key);
        return value == null ? null : type === "json" ? JSON.parse(value) as T : value as T;
      },
      put: async (key, value) => { cache.set(key, value); },
    },
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
  };
}

async function addComponent(db: StorageAdapter, slug: string, order: number, name = slug) {
  await db.prepare(`INSERT INTO status_components (id, slug, name, description, display_order, signal_mode, cooldown_seconds, activated_at, created_at, updated_at)
    VALUES (?, ?, ?, '', ?, 'SYNTHETIC', 0, ?, ?, ?)`)
    .bind(`${slug}-row`, slug, name, order, clock(-300).toISOString(), clock(-300).toISOString(), clock(-300).toISOString()).run();
}

async function addSubscription(db: StorageAdapter, key: string, at: Date) {
  const row = await db.prepare(`INSERT INTO status_push_subscriptions (token_hash, endpoint, p256dh, auth, subscribed_at)
    VALUES (?, ?, 'public-key', 'auth-secret', ?) RETURNING id`)
    .bind(`token-${key}`, `https://fcm.googleapis.com/wp/${key}`, at.toISOString()).first<{ id: number }>();
  if (!row) throw new Error("Database did not return the subscription ID");
  return row.id;
}

function component(slug: string, state: StatusState, attributes: Partial<StatusComponent> = {}): StatusComponent {
  return { id: slug, slug, name: slug, description: "Private fixture detail", order: 1, signalMode: "SYNTHETIC", automaticState: state,
    effectiveState: state, active: true, visible: true, ...attributes };
}

async function newSnapshot(db: StorageAdapter, at: Date, components: StatusComponent[], policy: "v1" | "v2" = "v2") {
  const row = await db.prepare("INSERT INTO status_snapshot_revisions (created_at) VALUES (?) RETURNING revision")
    .bind(at.toISOString()).first<{ revision: number }>();
  if (!row) throw new Error("Database did not return the revision");
  return { ...row, version: `r-${row.revision}`, generatedAt: at.toISOString(), freshness: "fresh", globalState: null, uptimePolicy: policy,
    components, rollups: [], activeIncidents: [], maintenances: [], history: [],
  } satisfies PublicStatusSnapshot;
}

async function recordedEvents(db: StorageAdapter) {
  return (await db.prepare("SELECT revision, title, body, subscriber_watermark AS watermark FROM status_push_events ORDER BY revision")
    .all<{ revision: number; title: string; body: string; watermark: number }>()).results;
}

function storageFixture(profile: Profile) {
  let db: StorageAdapter;
  let close: () => void | Promise<void>;
  beforeEach(async () => {
    send.mockReset();
    ({ db, close } = await createStorage(profile));
  }, 30_000);
  afterEach(async () => {
    vi.useRealTimers();
    await close?.();
  });
  return () => db;
}

describe.each(profiles)("push detection on %s", (profile) => {
  const storage = storageFixture(profile);

  it.each(["v1", "v2"] as const)("broadcasts only the %s state that crossed actual probe thresholds in a promoted revision", async (policy) => {
    const db = storage();
    await addComponent(db, "api", 1, "API");
    await addComponent(db, "site", 2, "Site público");
    const env = environment(db, policy);
    const observe = (slug: string, seconds: number, state: StatusState) => recordObservation(db, {
      componentSlug: slug, source: "SYNTHETIC", observedAt: clock(seconds).toISOString(), state, policy,
    });
    const publish = async (seconds: number) => {
      vi.setSystemTime(clock(seconds));
      await queuePublicSnapshot(env, clock(seconds));
      await reconcilePublicSnapshot(env);
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const slug of ["api", "site"]) {
      await observe(slug, -2, "OPERATIONAL");
      await observe(slug, -1, "OPERATIONAL");
    }
    await publish(0);
    await observe("api", 1, "MAJOR_OUTAGE");
    await observe("site", 1, "MAJOR_OUTAGE");
    await publish(2);
    expect(await recordedEvents(db)).toEqual([]);
    await observe("api", 3, "MAJOR_OUTAGE");
    await observe("site", 3, "MAJOR_OUTAGE");
    await publish(4);
    const published = await loadSnapshot(env);
    expect(published?.components.map(({ effectiveState }) => effectiveState)).toEqual(["MAJOR_OUTAGE", "MAJOR_OUTAGE"]);
    expect(await recordedEvents(db)).toEqual([{ revision: published?.revision, title: "Service outage", body: expect.stringContaining("API, Site público."), watermark: 0 }]);
    await publish(5);
    expect(await recordedEvents(db)).toHaveLength(1);
  }, 20_000);

  it("preserves one episode across severity, maintenance, coverage gaps and renames, then rearms after recovery", async () => {
    const db = storage();
    await addComponent(db, "api", 1);
    await addComponent(db, "existing", 2);
    await addComponent(db, "hidden", 3);
    const publish = async (seconds: number, api: StatusComponent, others: StatusComponent[] = []) => {
      const snapshot = await newSnapshot(db, clock(seconds), [api, component("existing", "MAJOR_OUTAGE"), ...others]);
      await recordPushPromotion(db, snapshot, clock(seconds));
      return snapshot;
    };
    await publish(0, component("api", "OPERATIONAL"), [component("hidden", "OPERATIONAL")]);
    const first = await publish(1, component("api", "PARTIAL_OUTAGE"), [component("hidden", "MAJOR_OUTAGE", { visible: false })]);
    await publish(2, component("api", "MAJOR_OUTAGE"), [component("hidden", "MAJOR_OUTAGE")]);
    await publish(3, component("api", "MAINTENANCE"), [component("hidden", "PARTIAL_OUTAGE", { active: false })]);
    await publish(4, component("api", "OPERATIONAL", { coverageMissing: true }));
    await publish(5, component("api", "DEGRADED", { coverageMissing: true }));
    await db.prepare("UPDATE status_components SET slug = 'api-renamed' WHERE id = 'api-row'").run();
    await db.prepare("INSERT INTO status_component_slug_aliases VALUES ('api', 'api-row')").run();
    await publish(6, component("api-renamed", "MAJOR_OUTAGE"));
    expect(await recordedEvents(db)).toEqual([expect.objectContaining({ revision: first.revision })]);
    expect(await db.prepare("SELECT episode_revision AS episode FROM status_push_component_state WHERE component_id = 'api-row'").first())
      .toEqual({ episode: first.revision });
    await publish(7, component("api-renamed", "DEGRADED"));
    const second = await publish(8, component("api-renamed", "PARTIAL_OUTAGE"));
    await recordPushPromotion(db, second, clock(9));
    expect((await recordedEvents(db)).map(({ revision }) => revision)).toEqual([first.revision, second.revision]);
    expect((await recordedEvents(db)).every(({ body }) => !body.includes("Private fixture detail") && !body.includes("hidden"))).toBe(true);
  });

  it("retains the exact cached revision after a D1 acknowledgement failure and excludes later consent", async () => {
    const db = storage();
    await addComponent(db, "api", 1, "API antiga");
    const enrolled = await addSubscription(db, "earlier", clock(-10));
    let unavailable = false;
    const wrapped: StorageAdapter = {
      prepare: db.prepare.bind(db),
      batch: async (statements) => {
        if (unavailable) throw new Error("Simulated acknowledgement failure");
        return db.batch(statements);
      },
    };
    const env = environment(wrapped);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(clock(0));
    await queuePublicSnapshot(env, clock());
    await reconcilePublicSnapshot(env);
    await db.prepare("UPDATE status_components SET automatic_state = 'MAJOR_OUTAGE' WHERE id = 'api-row'").run();
    vi.setSystemTime(clock(10));
    await queuePublicSnapshot(env, clock(10));
    unavailable = true;
    await expect(reconcilePublicSnapshot(env)).rejects.toThrow("Simulated acknowledgement failure");
    const cachedOutage = await loadSnapshot(env);
    expect(cachedOutage?.globalState).toBe("MAJOR_OUTAGE");
    expect(await recordedEvents(db)).toEqual([]);
    expect(await pendingPublication(env)).toMatchObject({ revision: cachedOutage?.revision });

    unavailable = false;
    await addSubscription(db, "later", clock(11));
    await db.prepare("UPDATE status_components SET automatic_state = 'OPERATIONAL', name = 'API nova' WHERE id = 'api-row'").run();
    vi.setSystemTime(clock(12));
    await queuePublicSnapshot(env, clock(12));
    await reconcilePublicSnapshot(env);
    expect(await recordedEvents(db)).toEqual([expect.objectContaining({
      revision: cachedOutage?.revision, body: expect.stringContaining("API antiga"), watermark: enrolled,
    })]);
    expect((await loadSnapshot(env))?.globalState).toBe("OPERATIONAL");
    expect(await pendingPublication(env)).toBeNull();
  });
});

describe.each(profiles)("push delivery on %s", (profile) => {
  const storage = storageFixture(profile);

  it("checks live consent, skips late opt-ins, removes 410 endpoints and resumes only transient delivery", async () => {
    const db = storage();
    await addComponent(db, "api", 1);
    const env = environment(db);
    await addSubscription(db, "first", clock(-10));
    await addSubscription(db, "second", clock(-10));
    const revoked = await addSubscription(db, "revoked", clock(-10));
    const expired = await addSubscription(db, "expired", clock(-10));
    await addSubscription(db, "retry", clock(-10));
    await recordPushPromotion(db, await newSnapshot(db, clock(0), [component("api", "OPERATIONAL")]), clock(0));
    const event = await newSnapshot(db, clock(1), [component("api", "MAJOR_OUTAGE")]);
    await recordPushPromotion(db, event, clock(1));
    await addSubscription(db, "later", clock(2));
    await db.prepare("DELETE FROM status_push_subscriptions WHERE id = ?").bind(revoked).run();
    send.mockImplementation(async (_vapid, { endpoint }: { endpoint: string }) => {
      if (endpoint.endsWith("/expired")) return "expired";
      if (endpoint.endsWith("/retry")) throw new Error("Simulated provider timeout");
      return "accepted";
    });
    expect(await drainPendingPush(env, () => clock(3))).toBe(clock(33).getTime());
    const endpoints = (calls: typeof send.mock.calls) => calls.map(([, { endpoint }]) => String(endpoint).split("/").at(-1)).sort();
    expect(endpoints(send.mock.calls)).toEqual(["expired", "first", "retry", "second"]);
    expect(await db.prepare("SELECT id FROM status_push_subscriptions WHERE id = ?").bind(expired).first()).toBeNull();
    expect(await db.prepare("SELECT state, attempts FROM status_push_deliveries WHERE subscription_id = ?").bind(expired).first())
      .toMatchObject({ state: "expired", attempts: 1 });
    expect(send.mock.calls.every(([,, message, options]) =>
      message.tag === options.topic && options.topic === `status-outage-${event.revision.toString(36)}` && options.ttlSeconds === 898)).toBe(true);
    send.mockClear();
    await drainPendingPush({ ...env }, () => clock(32));
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValue("accepted");
    await drainPendingPush({ ...env }, () => clock(33));
    expect(endpoints(send.mock.calls)).toEqual(["retry"]);
    expect(await drainPendingPush({ ...env }, () => clock(34))).toBeNull();
    expect(endpoints(send.mock.calls)).toEqual(["retry"]);
  });

  it("continues after the first batch, reclaims an abandoned lease, and stops sending after expiry", async () => {
    const db = storage();
    await addComponent(db, "api", 1);
    const env = environment(db);
    const ids = [];
    for (let index = 0; index < 11; index++) ids.push(await addSubscription(db, `key-${index}`, clock(-10)));
    await recordPushPromotion(db, await newSnapshot(db, clock(0), [component("api", "OPERATIONAL")]), clock(0));
    const event = await newSnapshot(db, clock(1), [component("api", "MAJOR_OUTAGE")]);
    await recordPushPromotion(db, event, clock(1));
    await db.prepare(`INSERT INTO status_push_deliveries
      (event_revision, subscription_id, attempts, next_attempt_at, lease_id, lease_expires_at)
      VALUES (?, ?, 1, ?, 'abandoned', ?)`).bind(event.revision, ids[0], clock(1).toISOString(), clock(63).toISOString()).run();
    send.mockResolvedValue("accepted");
    await drainPendingPush(env, () => clock(3));
    expect(send).toHaveBeenCalledTimes(4);
    await Promise.all([drainPendingPush({ ...env }, () => clock(4)), drainPendingPush({ ...env }, () => clock(4))]);
    await drainPendingPush({ ...env }, () => clock(5));
    expect(send).toHaveBeenCalledTimes(10);
    await drainPendingPush({ ...env }, () => clock(63));
    expect(send).toHaveBeenCalledTimes(11);
    expect(await db.prepare("SELECT state, attempts FROM status_push_deliveries WHERE subscription_id = ?").bind(ids[0]).first())
      .toEqual({ state: "accepted", attempts: 2 });

    await recordPushPromotion(db, await newSnapshot(db, clock(65), [component("api", "OPERATIONAL")]), clock(65));
    await recordPushPromotion(db, await newSnapshot(db, clock(66), [component("api", "PARTIAL_OUTAGE")]), clock(66));
    expect(await drainPendingPush(env, () => clock(967))).toBeNull();
    expect(send).toHaveBeenCalledTimes(11);
  });

  it("schedules the Durable Object alarm independently of public snapshot publication", async () => {
    const db = storage();
    await addComponent(db, "api", 1);
    await addSubscription(db, "alarm-device", clock(-10));
    const env = environment(db);
    let alarm: number | null = null;
    const publication = new StatusPublication({ storage: {
      getAlarm: async () => alarm,
      setAlarm: async (at) => { alarm = at; },
    } }, env);
    const publish = async (seconds: number) => {
      vi.setSystemTime(clock(seconds));
      await queuePublicSnapshot(env, clock(seconds));
      return publication.fetch(new Request("https://status.internal/publish", { method: "POST" }));
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    expect((await publish(0)).status).toBe(204);
    expect(alarm).toBeNull();
    await db.prepare("UPDATE status_components SET automatic_state = 'MAJOR_OUTAGE' WHERE id = 'api-row'").run();
    expect((await publish(1)).status).toBe(204);
    expect(send).not.toHaveBeenCalled();
    expect(alarm).toBe(clock(2).getTime());
    expect((await loadSnapshot(env))?.globalState).toBe("MAJOR_OUTAGE");
    vi.setSystemTime(clock(2));
    alarm = null;
    send.mockRejectedValue(new Error("Provider offline"));
    await publication.alarm();
    expect(alarm).toBe(clock(32).getTime());
    expect((await loadSnapshot(env))?.globalState).toBe("MAJOR_OUTAGE");
    vi.setSystemTime(clock(32));
    alarm = null;
    send.mockResolvedValue("accepted");
    await publication.alarm();
    expect(send).toHaveBeenCalledTimes(2);
    expect(alarm).toBeNull();
  });
});
