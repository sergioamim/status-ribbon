import { describe, expect, it, vi } from "vitest";
import { assertEtagRevalidation } from "../scripts/smoke-assertions.mjs";

describe("status production smoke", () => {
  it("retries a conditional request when the scheduled snapshot changes between requests", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("{\"version\":\"v2\"}", { status: 200, headers: { ETag: "\"v2\"" } }))
      .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: "\"v2\"" } }));

    await expect(assertEtagRevalidation("https://status.example.test/api/v1/status", "\"v1\"", fetchImplementation)).resolves.toBeUndefined();
    expect(fetchImplementation).toHaveBeenNthCalledWith(1, "https://status.example.test/api/v1/status", { headers: { "Cache-Control": "no-cache", "If-None-Match": "\"v1\"" } });
    expect(fetchImplementation).toHaveBeenNthCalledWith(2, "https://status.example.test/api/v1/status", { headers: { "Cache-Control": "no-cache", "If-None-Match": "\"v2\"" } });
  });

  it("accepts a fresh edge response with the same ETag", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(new Response("{\"version\":\"v1\"}", { status: 200, headers: { ETag: "\"v1\"" } }));

    await expect(assertEtagRevalidation("https://status.example.test/api/v1/status", "\"v1\"", fetchImplementation, async () => undefined, 1)).resolves.toBeUndefined();
  });

  it("aceita uma ETag fraca correspondente sem aguardar a borda", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("{\"version\":\"v1\"}", { status: 200, headers: { ETag: 'W/"v1"' } }));
    const wait = vi.fn(async () => undefined);

    await expect(assertEtagRevalidation("https://status.example.test/api/v1/status", 'W/"v1"', fetchImplementation, wait)).resolves.toBeUndefined();
    expect(wait).not.toHaveBeenCalled();
  });
});
