import type { Env } from "./runtime";

const encoder = new TextEncoder();

export async function validHmac(request: Request, secret: string | undefined, body?: Uint8Array<ArrayBuffer>): Promise<boolean> {
  if (!secret) return false;
  const received = request.headers.get("X-Status-Signature")?.replace(/^sha256=/, "");
  if (!received || !/^[a-f0-9]{64}$/i.test(received)) return false;
  const expected = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), (body ?? await request.clone().arrayBuffer())))).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (expected.length !== received.length) return false;
  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) mismatch |= expected.charCodeAt(index) ^ received.charCodeAt(index);
  return mismatch === 0;
}


export async function validPreviewAccess(request: Request, token: string): Promise<boolean> {
  const actual = request.headers.get("Authorization");
  if (!actual || !actual.startsWith("Basic ") || actual.length > 512) return false;
  const expected = "Basic " + btoa("status:" + token);
  const [provided, required] = await Promise.all([actual, expected].map(value =>
    crypto.subtle.digest("SHA-256", encoder.encode(value)).then(result => new Uint8Array(result))));
  let mismatch = 0;
  for (const [index, byte] of provided.entries()) mismatch |= byte ^ required[index];
  return mismatch === 0;
}

const RATE_WINDOW_MS = 60_000;

/**
 * Per-client request limit. On Cloudflare the Workers Rate Limiting bindings count the requests: KV accepts one
 * write per second per key, so a KV counter stops counting exactly during a burst. The threshold of each binding
 * lives in the Wrangler manifest (120/min public, 30/min ingest) and applies per Cloudflare location.
 * Without a binding (VPS adapter, tests) a fixed one-minute window in the snapshot cache is used: the window is part
 * of the key, so steady traffic cannot keep a counter alive, and requests over the limit write nothing.
 * Both paths are soft limits and fail open: a limiter error never turns into a 500 for the visitor.
 */
export async function underRateLimit(env: Env, key: string, limit: number): Promise<boolean> {
  try {
    const binding = key.startsWith("ingest:") ? env.STATUS_INGEST_RATE_LIMIT : env.STATUS_PUBLIC_RATE_LIMIT;
    if (binding) return (await binding.limit({ key })).success;
    const name = `status:rate:${key}:${Math.floor(Date.now() / RATE_WINDOW_MS)}`;
    const previous = Number(await env.STATUS_SNAPSHOTS.get<string>(name, "text") ?? "0");
    const count = Number.isFinite(previous) ? previous : 0;
    if (count >= limit) return false;
    await env.STATUS_SNAPSHOTS.put(name, String(count + 1), { expirationTtl: 60 });
    return true;
  } catch {
    console.error(JSON.stringify({ operation: "rate_limit", result: "error" }));
    return true;
  }
}
