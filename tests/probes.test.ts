import { describe, expect, it } from "vitest";
import { executeProbe, isSafeProbe } from "../src/probes";

const website = "https://status-target.example/";
const api = "https://api.example.test/health";
const allowlist = [website, api];

describe("safe synthetic probes", () => {
  it("allows only explicitly configured read-only HTTPS targets", () => {
    expect(isSafeProbe({ url: api, timeoutMs: 5000 })).toBe(false);
    expect(isSafeProbe({ url: api, timeoutMs: 5000 }, allowlist)).toBe(true);
    expect(isSafeProbe({ url: api + "?tenant=other", timeoutMs: 5000 }, allowlist)).toBe(false);
    expect(isSafeProbe({ url: "http://localhost:8080/private", timeoutMs: 5000 }, allowlist)).toBe(false);
    expect(isSafeProbe({ url: "https://different.example/", timeoutMs: 5000 }, allowlist)).toBe(false);
  });

  it("records success, invalid content and timeout without retaining response content", async () => {
    await expect(executeProbe({ url: website, timeoutMs: 5000, expectedContent: "Ready" }, async () => new Response("Ready", { status: 200 }), allowlist)).resolves.toMatchObject({ state: "OPERATIONAL", reason: "ok" });
    await expect(executeProbe({ url: website, timeoutMs: 5000, expectedContent: "Ready" }, async () => new Response("Unexpected content", { status: 200 }), allowlist)).resolves.toMatchObject({ state: "MAJOR_OUTAGE", reason: "expected_content_missing" });
    await expect(executeProbe({ url: website, timeoutMs: 5000 }, async () => { throw new DOMException("Timed out", "TimeoutError"); }, allowlist)).resolves.toMatchObject({ state: "MAJOR_OUTAGE", reason: "timeout" });
  });

  it("blocks explicit unsafe URLs and does not follow redirects", async () => {
    for (const url of ["https://127.0.0.1/", "https://[::1]/", "https://localhost/", "https://host.example:444/", "https://secret@host.example/"]) {
      expect(isSafeProbe({ url, timeoutMs: 500 }, [url])).toBe(false);
    }
    const target = "https://status-target.example/health";
    let requests = 0;
    const outcome = await executeProbe({ url: target, timeoutMs: 500 }, async (input, init) => {
      requests += 1;
      expect(input).toBe(target);
      expect(init?.redirect).toBe("manual");
      return new Response(null, { status: 308, headers: { location: "https://different.example/" } });
    }, [target]);
    expect(outcome).toEqual({ state: "MAJOR_OUTAGE", reason: "redirect_blocked", latencyMs: null });
    expect(requests).toBe(1);
  });
});
