import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isPublicProbeAddress, nodeProbeFetch } from "../src/adapters/node-vps/probe-transport";
import { executeProbe } from "../src/probes";

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:https", () => ({ request: mocks.request }));

const target = "https://status-target.example/health";
const probe = { url: target, timeoutMs: 500 };

describe("pinned VPS probe transport", () => {
  beforeEach(() => vi.resetAllMocks());

  it("classifies IPv4 and IPv6 global unicast independently of hostname spelling", () => {
    expect(isPublicProbeAddress("8.8.8.8")).toBe(true);
    expect(isPublicProbeAddress("2606:4700:4700::1111")).toBe(true);
    for (const address of [
      "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.1.1", "172.16.0.1", "192.0.2.1", "192.168.0.1",
      "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1", "255.255.255.255",
      "::", "::1", "::ffff:127.0.0.1", "64:ff9b::c000:0201", "2001:db8::1", "2002::1", "3fff::1", "fd00::1", "fe80::1%lo0", "ff02::1",
    ]) {
      expect(isPublicProbeAddress(address), address).toBe(false);
    }
  });

  it("blocks mixed DNS answers before opening any connection", async () => {
    mocks.lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }, { address: "fd00::1", family: 6 }]);
    await expect(executeProbe(probe, nodeProbeFetch, [target])).resolves.toEqual({
      state: "MAJOR_OUTAGE", reason: "invalid_target", latencyMs: null,
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("pins vetted IPv4 and IPv6 answers for HTTPS with TLS verification and blocked redirects", async () => {
    mocks.lookup.mockResolvedValue([{ address: "2606:4700:4700::1111", family: 6 }, { address: "8.8.8.8", family: 4 }]);
    const resolved = vi.fn();
    mocks.request.mockImplementation((url: URL, options: RequestOptions, callback) => {
      expect(url.hostname).toBe("status-target.example");
      expect(options).toMatchObject({ servername: "status-target.example", rejectUnauthorized: true, agent: false, autoSelectFamily: true });
      options.lookup?.(url.hostname, { all: true }, resolved);
      const outgoing = Object.assign(new EventEmitter(), { end: () => callback(Object.assign(Readable.from([]), { statusCode: 302 })) });
      return outgoing;
    });
    await expect(executeProbe(probe, nodeProbeFetch, [target])).resolves.toMatchObject({ reason: "redirect_blocked" });
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
    expect(resolved).toHaveBeenCalledWith(null, [{ address: "2606:4700:4700::1111", family: 6 }, { address: "8.8.8.8", family: 4 }]);
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("does not connect if DNS finishes after the timeout", async () => {
    let finishLookup: ((addresses: Array<{ address: string; family: number }>) => void) | undefined;
    mocks.lookup.mockImplementation(() => new Promise((resolve) => { finishLookup = resolve; }));
    const pending = executeProbe(probe, nodeProbeFetch, [target]);
    const guard = setTimeout(() => undefined, 1000);
    try {
      await expect(pending).resolves.toMatchObject({ reason: "timeout" });
      finishLookup?.([{ address: "8.8.8.8", family: 4 }]);
      expect(mocks.request).not.toHaveBeenCalled();
    } finally {
      clearTimeout(guard);
    }
  });
});
