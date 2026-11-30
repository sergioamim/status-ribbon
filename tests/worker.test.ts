import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/worker";
import { resolveAlertComponent } from "../src/worker";
import { unknownSnapshot, type Env } from "../src/runtime";

function env(): Env {
  return {
    STATUS_DB: {} as Env["STATUS_DB"],
    STATUS_SNAPSHOTS: {
      get: async () => null,
      put: async () => undefined,
    },
    ASSETS: {
      fetch: async (request) => new Response(`asset:${new URL(request.url).pathname}`, { status: 200 }),
    },
    STATUS_PUBLIC_INDEXING: "noindex",
  };
}

describe("Status Worker routes", () => {
  it("serves a public versioned snapshot with cache and ETag", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const response = await worker.fetch!(new Request("https://status.test/api/v1/status"), env());
      expect(response.status).toBe(200);
      expect(response.headers.get("ETag")).toContain("unknown");
      expect(response.headers.get("Cache-Control")).toContain("stale-while-revalidate");
      expect(await response.json()).toMatchObject({ version: "unknown", freshness: "unknown" });
      expect(log).toHaveBeenCalledWith(expect.stringContaining('"operation":"status.api"'));
    } finally {
      log.mockRestore();
    }
  });

  it("returns 304 without a body for strong and weak ETags of an unchanged snapshot", async () => {
    const first = await worker.fetch!(new Request("https://status.test/api/v1/status"), env());
    const etag = first.headers.get("ETag")!;
    const response = await worker.fetch!(new Request("https://status.test/api/v1/status", { headers: { "If-None-Match": etag } }), env());
    expect(response.status).toBe(304);
    expect(await response.text()).toBe("");

    const weakResponse = await worker.fetch!(new Request("https://status.test/api/v1/status", { headers: { "If-None-Match": "W/" + etag } }), env());
    expect(weakResponse.status).toBe(304);
    expect(await weakResponse.text()).toBe("");
  });

  it("renders the last known snapshot without contacting Grafana or Alertmanager", async () => {
    const snapshot = { ...unknownSnapshot("2026-07-21T12:00:00.000Z"), version: "last-known", globalState: "OPERATIONAL" as const,
      components: [{ id: "api", slug: "api", name: "API", description: "", active: true, visible: true, order: 1,
        signalMode: "SYNTHETIC" as const, automaticState: "OPERATIONAL" as const, effectiveState: "OPERATIONAL" as const }], freshness: "fresh" as const };
    const statusEnv = {
      ...env(),
      STATUS_SNAPSHOTS: {
        get: async (key: string) => (key === "status:snapshot:current" ? "last-known" : snapshot),
        put: async () => undefined,
      } as Env["STATUS_SNAPSHOTS"],
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error("observability unavailable"); }) as typeof fetch;
    try {
      const response = await worker.fetch!(new Request("https://status.test/"), statusEnv);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("Todos os sistemas operacionais");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("renders an unknown state instead of declaring an outage when no snapshot exists", async () => {
    const response = await worker.fetch!(new Request("https://status.test/"), env());
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Ainda não foi possível confirmar o estado atual.");
  });

  it("enforces the body limit before ingesting a request", async () => {
    const response = await worker.fetch!(new Request("https://status.test/api/v1/ingest/alertmanager", { method: "POST", headers: { "Content-Length": "16385" } }), env());
    expect(response.status).toBe(413);
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.json()).toMatchObject({ code: "BODY_TOO_LARGE" });
  });

  it("serves bundled brand assets without falling back to SSR", async () => {
    const response = await worker.fetch!(new Request("https://status.test/brand/nova_brand/logo-lemon-v4.svg"), env());
    expect(await response.text()).toBe("asset:/brand/nova_brand/logo-lemon-v4.svg");
  });

  it("does not accept legacy Access-looking headers as an administrative session", async () => {
    const headers = { "Cf-Access-Jwt-Assertion": "forged-assertion", "Content-Type": "application/json" };
    const shell = await worker.fetch!(new Request("https://status.test/admin", { headers }), env());
    expect(shell.status).toBe(303);
    expect(shell.headers.get("Location")).toBe("/admin/login");

    const mutation = await worker.fetch!(new Request("https://status.test/admin/api/components", { method: "POST", headers, body: "{}" }), env());
    expect(mutation.status).toBe(401);
    await expect(mutation.json()).resolves.toMatchObject({ code: "ACCESS_DENIED" });
  });

  it("protects preview HTML, asset and API responses before routing and isolates them from public caches", async () => {
    const config = { ...env(), STATUS_PREVIEW_ACCESS_TOKEN: "local-test-token" };
    const request = (path: string, authorization?: string) => new Request("https://status.test" + path,
      { headers: authorization ? { Authorization: authorization } : undefined });
    for (const path of ["/", "/status-client.js", "/api/v1/summary.json"]) {
      const blocked = await worker.fetch(request(path), config);
      expect(blocked.status).toBe(401);
      expect(blocked.headers.get("WWW-Authenticate")).toContain("Basic");
    }
    const allowed = await worker.fetch(request("/status-client.js", "Basic " + btoa("status:local-test-token")), config);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("maps only explicit Alertmanager identifiers to public component slugs", () => {
    const statusEnv = { ...env(), STATUS_ALERT_COMPONENT_MAP: '{"ApiAvailability":"api"}' };
    expect(resolveAlertComponent(statusEnv, "ApiAvailability")).toBe("api");
    expect(resolveAlertComponent(statusEnv, "arbitrary-label-or-url")).toBeNull();
    expect(resolveAlertComponent({ ...env(), STATUS_ALERT_COMPONENT_MAP: "not-json" }, "ApiAvailability")).toBeNull();
  });

  it("rejects Alertmanager payloads before any unmapped event can be persisted", async () => {
    const response = await worker.fetch!(new Request("https://status.test/api/v1/ingest/alertmanager", { method: "POST", body: JSON.stringify({ alertId: "ApiAvailability", state: "MAJOR_OUTAGE", fingerprint: "fingerprint-1", startsAt: "2026-07-21T12:00:00.000Z" }) }), env());
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "INVALID_SIGNATURE" });
  });
  describe("request limits", () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-10-01T10:00:05Z") }); });
    afterEach(() => { vi.useRealTimers(); });
    function limitedEnv(): Env {
      const values = new Map<string, string>();
      return { ...env(), STATUS_SNAPSHOTS: { get: async (key: string) => values.get(key) ?? null, put: async (key: string, value: string) => { values.set(key, value); } } as Env["STATUS_SNAPSHOTS"] };
    }
    const from = (path: string, ip: string, init: RequestInit = {}) => new Request("https://status.test" + path, { ...init, headers: { "CF-Connecting-IP": ip } });

    it("answers 429 RATE_LIMITED after 120 public requests per address and keeps other addresses, health and assets open", async () => {
      const statusEnv = limitedEnv();
      for (let index = 0; index < 120; index += 1) expect((await worker.fetch!(from("/api/v1/summary.json", "203.0.113.1"), statusEnv)).status).toBe(200);
      for (const path of ["/api/v1/status", "/"]) {
        const limited = await worker.fetch!(from(path, "203.0.113.1"), statusEnv);
        expect(limited.status).toBe(429);
        expect(await limited.json()).toMatchObject({ code: "RATE_LIMITED", error: "Limite de requisições excedido." });
      }
      expect((await worker.fetch!(from("/api/v1/status", "203.0.113.2"), statusEnv)).status).toBe(200);
      expect((await worker.fetch!(from("/healthz", "203.0.113.1"), statusEnv)).status).toBe(200);
      expect((await worker.fetch!(from("/status-client.js", "203.0.113.1"), statusEnv)).status).toBe(200);
    });

    it("still serves the public page and API when the counter cache fails", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const statusEnv = { ...env(), STATUS_SNAPSHOTS: { get: async () => null, put: async () => { throw new Error("KV rate limited"); } } as Env["STATUS_SNAPSHOTS"] };
        expect((await worker.fetch!(from("/", "203.0.113.9"), statusEnv)).status).toBe(200);
        expect((await worker.fetch!(from("/api/v1/status", "203.0.113.9"), statusEnv)).status).toBe(200);
      } finally {
        log.mockRestore();
      }
    });

    it("answers 429 RATE_LIMITED after 30 ingestion attempts per address, before checking the signature", async () => {
      const statusEnv = limitedEnv();
      const ingest = (ip: string) => worker.fetch!(from("/api/v1/ingest/alertmanager", ip, { method: "POST", body: "{}" }), statusEnv);
      for (let index = 0; index < 30; index += 1) expect((await ingest("203.0.113.1")).status).toBe(401);
      const limited = await ingest("203.0.113.1");
      expect(limited.status).toBe(429);
      expect(await limited.json()).toMatchObject({ code: "RATE_LIMITED", error: "Limite de ingestão excedido." });
      expect((await ingest("203.0.113.2")).status).toBe(401);
      expect((await worker.fetch!(from("/api/v1/ingest/events", "203.0.113.1", { method: "POST", body: "{}" }), statusEnv)).status).toBe(429);
    });
  });
});
