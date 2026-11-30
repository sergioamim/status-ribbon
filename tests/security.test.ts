import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSnapshotCache } from "../src/adapters/node-vps/snapshot-cache";
import type { Env } from "../src/runtime";
import { underRateLimit, validHmac } from "../src/security";

const encoder = new TextEncoder();

async function signature(secret: string, body: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("ingestion signature", () => {
  it("accepts only the HMAC for the exact received body", async () => {
    const body = '{"alertId":"ApiAvailability"}';
    const secret = "status-test-secret";
    const request = new Request("https://status.test/api/v1/ingest/alertmanager", { method: "POST", body, headers: { "X-Status-Signature": `sha256=${await signature(secret, body)}` } });
    await expect(validHmac(request, secret)).resolves.toBe(true);
    await expect(validHmac(new Request("https://status.test/api/v1/ingest/alertmanager", { method: "POST", body, headers: { "X-Status-Signature": "sha256" + "0".repeat(64) } }), secret)).resolves.toBe(false);
  });

  it("does not reinterpret the raw signed bytes as normalized text", async () => {
    const raw = "\uFEFF" + '{"alertId":"ApiAvailability"}';
    const secret = "status-test-secret";
    const request = new Request("https://status.test/api/v1/ingest/alertmanager", {
      method: "POST",
      headers: { "X-Status-Signature": "sha256=" + await signature(secret, raw) },
    });
    await expect(validHmac(request, secret, encoder.encode(raw))).resolves.toBe(true);
    await expect(validHmac(request, secret, encoder.encode(raw.slice(1)))).resolves.toBe(false);
  });
});

describe("request counters", () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  const memory = () => {
    const values = new Map<string, string>();
    const puts: string[] = [];
    const env = { STATUS_SNAPSHOTS: {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => { puts.push(key); values.set(key, value); },
    } } as unknown as Env;
    return { env, values, puts };
  };

  it("counts per one-minute window without storing request content", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-10-01T10:00:05Z") });
    const { env, values } = memory();
    await expect(underRateLimit(env, "public:client", 1)).resolves.toBe(true);
    await expect(underRateLimit(env, "public:client", 1)).resolves.toBe(false);
    expect([...values.keys()]).toHaveLength(1);
    expect([...values.keys()][0]).toMatch(/^status:rate:public:client:\d+$/);
  });

  it("blocks the 121st request of a window, writes nothing once blocked and releases the next window", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-10-01T10:00:00Z") });
    const { env, puts } = memory();
    for (let index = 0; index < 120; index += 1) await expect(underRateLimit(env, "public:c", 120)).resolves.toBe(true);
    expect(puts).toHaveLength(120);
    await expect(underRateLimit(env, "public:c", 120)).resolves.toBe(false);
    await expect(underRateLimit(env, "public:c", 120)).resolves.toBe(false);
    expect(puts).toHaveLength(120);
    vi.setSystemTime(Date.parse("2026-10-01T10:01:00Z"));
    await expect(underRateLimit(env, "public:c", 120)).resolves.toBe(true);
  });

  it("never blocks a monitor polling every 30 seconds for three hours", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-10-01T00:00:00Z") });
    const directory = await mkdtemp(join(tmpdir(), "status-rate-"));
    try {
      for (const env of [memory().env, { STATUS_SNAPSHOTS: new FileSnapshotCache(directory) } as unknown as Env]) {
        for (let index = 0; index < 360; index += 1) {
          expect(await underRateLimit(env, "public:monitor", 120)).toBe(true);
          vi.advanceTimersByTime(30_000);
        }
        vi.setSystemTime(Date.parse("2026-10-01T00:00:00Z"));
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("counts on the rate limiting binding of the route and never writes the counter to the cache", async () => {
    const { env, puts } = memory();
    const calls: string[] = [];
    const binding = (name: string, allowed: number) => ({ limit: async ({ key }: { key: string }) => {
      calls.push(`${name}:${key}`);
      return { success: calls.filter((call) => call.startsWith(name)).length <= allowed };
    } });
    Object.assign(env, { STATUS_PUBLIC_RATE_LIMIT: binding("public-binding", 2), STATUS_INGEST_RATE_LIMIT: binding("ingest-binding", 1) });
    await expect(underRateLimit(env, "public:c", 120)).resolves.toBe(true);
    await expect(underRateLimit(env, "public:c", 120)).resolves.toBe(true);
    await expect(underRateLimit(env, "public:c", 120)).resolves.toBe(false);
    await expect(underRateLimit(env, "ingest:c", 30)).resolves.toBe(true);
    await expect(underRateLimit(env, "ingest:c", 30)).resolves.toBe(false);
    expect(calls).toEqual(["public-binding:public:c", "public-binding:public:c", "public-binding:public:c", "ingest-binding:ingest:c", "ingest-binding:ingest:c"]);
    expect(puts).toHaveLength(0);
  });

  it("fails open when the rate limiting binding throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const env = { ...memory().env, STATUS_PUBLIC_RATE_LIMIT: { limit: async () => { throw new Error("limiter down"); } } } as unknown as Env;
    await expect(underRateLimit(env, "public:c", 120)).resolves.toBe(true);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"operation":"rate_limit"'));
  });

  it("treats an unreadable counter as empty instead of locking the client out", async () => {
    const env = { STATUS_SNAPSHOTS: { get: async () => ({ not: "a counter" }), put: async () => undefined } } as unknown as Env;
    await expect(underRateLimit(env, "public:client", 1)).resolves.toBe(true);
  });

  it("fails open and logs when the cache throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = { STATUS_SNAPSHOTS: { get: async () => null, put: async () => { throw new Error("KV 429"); } } } as unknown as Env;
    await expect(underRateLimit(broken, "public:client", 1)).resolves.toBe(true);
    const down = { STATUS_SNAPSHOTS: { get: async () => { throw new Error("KV down"); }, put: async () => undefined } } as unknown as Env;
    await expect(underRateLimit(down, "public:client", 1)).resolves.toBe(true);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"operation":"rate_limit"'));
  });
});
