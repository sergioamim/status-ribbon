import type { StatusState } from "./contracts";

export const PROBE_TIMEOUT_MIN_MS = 500;
export const PROBE_TIMEOUT_MAX_MS = 10_000;
const MAX_CONTENT_BYTES = 1_048_576;

export type ProbeDefinition = {
  url: string;
  method?: "GET";
  timeoutMs: number;
  expectedContent?: string | null;
};
export type ProbeResult = { state: StatusState; latencyMs: number | null; reason: "ok" | "timeout" | "invalid_target" | "redirect_blocked" | "unexpected_status" | "expected_content_missing" | "network_error" };

export class UnsafeProbeTargetError extends Error {}

function targetUrl(value: string): URL | null {
  try {
    const target = new URL(value);
    const publicHostname = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z][a-z0-9-]*[a-z0-9]$/.test(target.hostname);
    const local = /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(target.hostname);
    if (target.protocol !== "https:" || !publicHostname || local || target.port || target.username || target.password || target.hash ||
      target.search || value.includes("?") || value.includes("#")) return null;
    return target;
  } catch { return null; }
}

function allowedUrl(definition: ProbeDefinition, allowedTargets: Iterable<string>): URL | null {
  const target = targetUrl(definition.url);
  if (!target || (definition.method != null && definition.method !== "GET") ||
      !Number.isInteger(definition.timeoutMs) || definition.timeoutMs < PROBE_TIMEOUT_MIN_MS || definition.timeoutMs > PROBE_TIMEOUT_MAX_MS) return null;
  for (const allowed of allowedTargets) {
    if (targetUrl(allowed)?.href === target.href) return target;
  }
  return null;
}

export function isSafeProbe(definition: ProbeDefinition, allowedTargets: Iterable<string> = []): boolean {
  return allowedUrl(definition, allowedTargets) !== null;
}

const edgeProbeFetch: typeof fetch = (input, init) => {
  if (typeof navigator === "undefined" || navigator.userAgent !== "Cloudflare-Workers") throw new UnsafeProbeTargetError();
  return fetch(input, init);
};

async function containsExpectedContent(response: Response, expected: string): Promise<boolean> {
  const reader = response.body?.getReader();
  if (!reader) return false;
  const decoder = new TextDecoder();
  let tail = "";
  let total = 0;
  try {
    while (total < MAX_CONTENT_BYTES) {
      const { done, value } = await reader.read();
      if (done) return (tail + decoder.decode()).includes(expected);
      total += value.byteLength;
      if (total > MAX_CONTENT_BYTES) return false;
      const text = tail + decoder.decode(value, { stream: true });
      if (text.includes(expected)) return true;
      tail = text.slice(-Math.max(0, expected.length - 1));
    }
    return false;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export async function executeProbe(
  definition: ProbeDefinition, request: typeof fetch = edgeProbeFetch, allowedTargets: Iterable<string> = [],
): Promise<ProbeResult> {
  const url = allowedUrl(definition, allowedTargets);
  if (!url) return { state: "MAJOR_OUTAGE", latencyMs: null, reason: "invalid_target" };
  const started = performance.now();
  const latency = () => Math.round(performance.now() - started);
  const signal = AbortSignal.timeout(definition.timeoutMs);
  try {
    const response = await request(url.href, { method: "GET", redirect: "manual", signal, headers: { Accept: "text/html,application/json;q=0.9" } });
    if (response.redirected || response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      void response.body?.cancel().catch(() => undefined);
      return { state: "MAJOR_OUTAGE", latencyMs: null, reason: "redirect_blocked" };
    }
    if (response.ok && definition.expectedContent) {
      const found = await containsExpectedContent(response, definition.expectedContent);
      return { state: found ? "OPERATIONAL" : "MAJOR_OUTAGE", latencyMs: latency(), reason: found ? "ok" : "expected_content_missing" };
    }
    void response.body?.cancel().catch(() => undefined);
    return { state: response.ok ? "OPERATIONAL" : "MAJOR_OUTAGE", latencyMs: latency(), reason: response.ok ? "ok" : "unexpected_status" };
  } catch (caught) {
    if (caught instanceof UnsafeProbeTargetError) return { state: "MAJOR_OUTAGE", latencyMs: null, reason: "invalid_target" };
    const timedOut = signal.aborted || (caught instanceof DOMException && caught.name === "TimeoutError");
    return { state: "MAJOR_OUTAGE", latencyMs: latency(), reason: timedOut ? "timeout" : "network_error" };
  }
}
