import { z } from "zod";
import type { Env } from "./runtime";
import { underRateLimit } from "./security";
import { decodePushBase64, getPushVapid, isPushEndpoint, isPushPublicKey } from "./web-push";

const MAX_BODY_BYTES = 4_096;
const PUSH_RATE_LIMIT = 30;
const SUBSCRIPTION = "/api/v1/push/subscription";
const CONFIG = "/api/v1/push/config";
const MAX_VAPID_CACHE_ENTRIES = 4;

const proof = z.string().transform((value, ctx) => {
  const bytes = decodePushBase64(value, 32);
  if (bytes) return bytes;
  ctx.addIssue({ code: "custom", message: "Invalid device proof" });
  return z.NEVER;
});
const endpoint = z.string().refine(isPushEndpoint);
const ownSubscription = z.strictObject({ deviceToken: proof, endpoint });
const enrollment = z.strictObject({
  deviceToken: proof,
  subscription: z.strictObject({
    endpoint,
    keys: z.strictObject({
      p256dh: z.string().refine((value) => decodePushBase64(value, 65)?.[0] === 4),
      auth: z.string().refine((value) => decodePushBase64(value, 16) !== null),
    }),
  }),
});

const encoder = new TextEncoder();
const validationCache = new Map<string, Promise<boolean>>();
async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function getVapidPublicKey(env: Env): Promise<string | null> {
  const vapid = getPushVapid(env);
  if (!vapid) return null;
  const key = await sha256(encoder.encode(JSON.stringify(vapid)));
  let valid = validationCache.get(key);
  if (!valid) {
    valid = validateVapidKeyPair(vapid.publicKey, vapid.privateKey);
    if (validationCache.size >= MAX_VAPID_CACHE_ENTRIES) {
      const oldest = validationCache.keys().next().value;
      if (oldest !== undefined) validationCache.delete(oldest);
    }
    validationCache.set(key, valid);
  }
  return await valid ? vapid.publicKey : null;
}

async function validateVapidKeyPair(publicKey: string, privateKey: string): Promise<boolean> {
  const raw = decodePushBase64(publicKey, 65);
  if (!raw) return false;
  const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  try {
    const [verifier, signer] = await Promise.all([
      crypto.subtle.importKey("raw", raw, algorithm, false, ["verify"]),
      crypto.subtle.importKey("jwk", {
        kty: "EC", crv: "P-256", x: encode(raw.slice(1, 33)), y: encode(raw.slice(33)), d: privateKey,
      }, algorithm, false, ["sign"]),
    ]);
    const message = encoder.encode("status-vapid-key-check");
    const signing = { name: "ECDSA", hash: "SHA-256" };
    const signature = await crypto.subtle.sign(signing, signer, message);
    return crypto.subtle.verify(signing, verifier, signature, message);
  } catch {
    return false;
  }
}

function reply(body: object, status = 200, headers: HeadersInit = {}): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  return Response.json(body, { status, headers: responseHeaders });
}

type RequestInput = { value: unknown } | { error: "INVALID_BODY" | "BODY_TOO_LARGE" };

async function readInput(request: Request): Promise<RequestInput> {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) return { error: "BODY_TOO_LARGE" };
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json" || !request.body) {
    return { error: "INVALID_BODY" };
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reader = request.body.getReader();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => undefined);
        return { error: "BODY_TOO_LARGE" };
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return { value: JSON.parse(text + decoder.decode()) };
  } catch {
    void reader.cancel().catch(() => undefined);
    return { error: "INVALID_BODY" };
  } finally {
    reader.releaseLock();
  }
}

function allowedMethod(pathname: string): string | null {
  if (pathname === CONFIG) return "GET";
  if (pathname === SUBSCRIPTION) return "PUT, DELETE";
  if (pathname === `${SUBSCRIPTION}/status`) return "POST";
  return null;
}

async function register(env: Env, value: unknown): Promise<Response> {
  const parsed = enrollment.safeParse(value);
  if (!parsed.success || !await isPushPublicKey(parsed.data.subscription.keys.p256dh)) return reply({ error: "INVALID_SUBSCRIPTION" }, 400);
  if (!await getVapidPublicKey(env)) return reply({ error: "PUSH_UNAVAILABLE" }, 503);
  const { deviceToken, subscription: { endpoint, keys } } = parsed.data;
  const tokenHash = await sha256(deviceToken);
  const inserted = await env.STATUS_DB.prepare(`INSERT INTO status_push_subscriptions (token_hash, endpoint, p256dh, auth, subscribed_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth
    WHERE status_push_subscriptions.token_hash = excluded.token_hash
    RETURNING id`).bind(tokenHash, endpoint, keys.p256dh, keys.auth, new Date().toISOString()).first<{ id: number }>();
  return inserted ? reply({ registered: true }) : reply({ registered: false }, 409);
}

async function manageOwn(env: Env, method: string, value: unknown): Promise<Response> {
  const parsed = ownSubscription.safeParse(value);
  if (!parsed.success) return reply({ error: "INVALID_SUBSCRIPTION" }, 400);
  const tokenHash = await sha256(parsed.data.deviceToken);
  const sql = method === "DELETE" ? "DELETE FROM status_push_subscriptions WHERE endpoint = ? AND token_hash = ?"
    : "SELECT id FROM status_push_subscriptions WHERE endpoint = ? AND token_hash = ?";
  const statement = env.STATUS_DB.prepare(sql).bind(parsed.data.endpoint, tokenHash);
  if (method === "DELETE") {
    await statement.run();
    return reply({ registered: false });
  }
  return reply({ registered: Boolean(await statement.first()) });
}

export async function handlePushEndpoint(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const allowed = allowedMethod(url.pathname);
  if (!allowed) return reply({ error: "NOT_FOUND" }, 404);
  if (!allowed.split(", ").includes(request.method)) return reply({ error: "METHOD_NOT_ALLOWED" }, 405, { Allow: allowed });
  if (url.pathname === CONFIG) {
    const publicKey = await getVapidPublicKey(env);
    return publicKey ? reply({ enabled: true, publicKey }) : reply({ enabled: false });
  }

  if (request.headers.get("Origin") !== url.origin) return reply({ error: "ORIGIN_INVALID" }, 403);
  const peer = request.headers.get("CF-Connecting-IP") ?? "";
  const client = /^[0-9a-f.:]{1,48}$/i.test(peer) ? await sha256(encoder.encode(peer)) : "anonymous";
  if (!await underRateLimit(env, `ingest:push:${client}`, PUSH_RATE_LIMIT)) {
    return reply({ error: "RATE_LIMITED" }, 429, { "Retry-After": "60" });
  }

  const input = await readInput(request);
  if ("error" in input) return reply({ error: input.error }, input.error === "BODY_TOO_LARGE" ? 413 : 400);
  return request.method === "PUT" ? register(env, input.value) : manageOwn(env, request.method, input.value);
}
