import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { PublicStatusSnapshot } from "../src/contracts";
import { AdminPage, PublicPage, renderPage } from "../src/view";

const file = (path: string) => readFileSync(new URL(`../public/${path}`, import.meta.url));
const snapshot: PublicStatusSnapshot = {
  version: "test", generatedAt: "2026-11-30T00:00:00.000Z", freshness: "fresh", globalState: null,
  rollups: [], components: [], activeIncidents: [], history: [], maintenances: [],
};

function pwaWorker() {
  const handlers = new Map<string, (event: unknown) => void>();
  const self = {
    location: { origin: "https://status.example" },
    registration: { showNotification: vi.fn(async () => {}) },
    clients: {
      matchAll: vi.fn<() => Promise<{ url: string; focus: () => Promise<unknown> }[]>>(async () => []),
      openWindow: vi.fn(async () => {}),
    },
    addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler),
  };
  runInNewContext(file("status-sw.js").toString(), { self, URL });
  const emit = async (name: string, event: Record<string, unknown>) => {
    const pending: Promise<unknown>[] = [];
    handlers.get(name)?.({ ...event, waitUntil: (task: Promise<unknown>) => pending.push(task) });
    await Promise.all(pending);
  };
  return { self, emit, handlers };
}

describe("StatusRibbon PWA", () => {
  it("links the public manifest and Apple icon without adding install metadata to the administrative document", () => {
    const html = renderPage(createElement(PublicPage, { snapshot, noindex: false, pushEnabled: true }));
    expect(html).toContain('rel="manifest" href="/status.webmanifest"');
    expect(html).toContain('rel="apple-touch-icon" href="/brand/status-pwa-180.png"');
    expect(html).toContain('data-push-enabled="true"');
    expect(html).toContain('role="status"');
    const unconfigured = renderPage(createElement(PublicPage, { snapshot, noindex: false }));
    expect(unconfigured).toContain('data-push-enabled="false"');
    expect(unconfigured).toContain('rel="manifest"');
    const admin = renderPage(createElement(AdminPage, { email: "operator@example.test", csrf: "test" }));
    expect(admin).not.toMatch(/status\.webmanifest|status-pwa-180|data-status-pwa/);
  });

  it("uses the public root for install identity and ships square PNG icons and an updatable worker", () => {
    const manifest = JSON.parse(file("status.webmanifest").toString());
    expect(manifest).toMatchObject({ name: "StatusRibbon", display: "standalone", id: "/", start_url: "/", scope: "/" });
    expect(manifest.icons).toEqual(expect.arrayContaining([expect.objectContaining({ purpose: "maskable", sizes: "512x512" })]));
    for (const icon of [...manifest.icons, { src: "/brand/status-pwa-180.png", sizes: "180x180" }]) {
      const png = file(icon.src.slice(1));
      expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
    }
    expect(file("_headers").toString()).toMatch(/^\/status-sw\.js\n[ \t]+Cache-Control: no-cache\s*$/);
  });

  it("shows a valid push with its episode tag and drops absent, malformed or invalid data", async () => {
    const { emit, self } = pwaWorker();
    const valid = { title: "Falha detectada", body: "O serviço público está indisponível.", tag: "episode:123" };
    await emit("push", { data: { json: () => ({ ...valid, url: "https://outside.example/admin" }) } });
    await emit("push", {});
    await emit("push", { data: { json: () => { throw new SyntaxError("invalid JSON"); } } });
    await emit("push", { data: { json: () => ({ ...valid, title: "  " }) } });
    await emit("push", { data: { json: () => ({ ...valid, tag: "<invalid>" }) } });
    expect(self.registration.showNotification).toHaveBeenCalledExactlyOnceWith(valid.title, { body: valid.body, tag: valid.tag, icon: "/brand/status-pwa-192.png" });
  });

  it("focuses only the same-origin public home, opens it when absent, and has no fetch/cache handlers", async () => {
    const { emit, handlers, self } = pwaWorker();
    const admin = { url: "https://status.example/admin", focus: vi.fn(async () => ({})) };
    const foreign = { url: "https://outside.example/", focus: vi.fn(async () => ({})) };
    const home = { url: "https://status.example/", focus: vi.fn(async () => ({})) };
    const notification = { close: vi.fn(), data: { url: "/admin" } };
    self.clients.matchAll.mockResolvedValueOnce([admin, foreign, home]).mockResolvedValueOnce([admin, foreign]);
    await emit("notificationclick", { notification });
    expect(home.focus).toHaveBeenCalledTimes(1);
    expect(self.clients.openWindow).not.toHaveBeenCalled();
    await emit("notificationclick", { notification });
    expect(self.clients.openWindow).toHaveBeenCalledExactlyOnceWith(home.url);
    expect(admin.focus).not.toHaveBeenCalled();
    expect(foreign.focus).not.toHaveBeenCalled();
    expect(notification.close).toHaveBeenCalledTimes(2);
    expect([...handlers.keys()]).toEqual(["push", "notificationclick"]);
    expect(file("status-sw.js").toString()).not.toMatch(/\bcaches\b|respondWith/);
  });
});
