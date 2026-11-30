import { buildPushPayload } from "@block65/webcrypto-web-push";

export type PushVapid = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

type TransportSubscription = { endpoint: string; p256dh: string; auth: string };
type PushMessage = { title: string; body: string; tag: string };
type SendOptions = { ttlSeconds: number; topic: string; fetcher?: typeof fetch };
type SendResult = "accepted" | "expired" | "retry" | "rejected";

const MAX_ENDPOINT_LENGTH = 2_048;
const MAX_MESSAGE_BYTES = 1_024;
const FETCH_TIMEOUT_MS = 5_000;
const encoder = new TextEncoder();
const providerPaths = new Map([
  ["fcm.googleapis.com", /^\/(?:wp|fcm\/send)\/[A-Za-z0-9_:-]+$/],
  ["updates.push.services.mozilla.com", /^\/wpush\/v[12]\/[A-Za-z0-9_-]+$/],
  ["web.push.apple.com", /^\/[A-Za-z0-9_.~-]+$/],
]);

export function isPushEndpoint(value: string): boolean {
  if (value.length > MAX_ENDPOINT_LENGTH) return false;
  try {
    const endpoint = new URL(value);
    return endpoint.protocol === "https:" && endpoint.href === value && !endpoint.port
      && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash
      && (providerPaths.get(endpoint.hostname)?.test(endpoint.pathname) ?? false);
  } catch {
    return false;
  }
}

export function decodePushBase64(value: string, size: number): Uint8Array<ArrayBuffer> | null {
  if (value.length !== Math.ceil(size * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const bytes = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    const canonical = btoa(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return bytes.length === size && canonical === value ? Uint8Array.from(bytes, (byte) => byte.charCodeAt(0)) : null;
  } catch {
    return null;
  }
}

export async function isPushPublicKey(value: string): Promise<boolean> {
  const key = decodePushBase64(value, 65);
  if (key?.[0] !== 4) return false;
  try {
    await crypto.subtle.importKey("raw", key, { name: "ECDH", namedCurve: "P-256" }, false, []);
    return true;
  } catch {
    return false;
  }
}

function validVapidSubject(subject: string): boolean {
  if (subject.length > 256 || subject !== subject.trim()) return false;
  if (/^mailto:[^\s@?#/]+@[^\s@?#/]+$/i.test(subject)) return true;
  try {
    const url = new URL(subject);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

export function getPushVapid(env: { STATUS_WEB_PUSH_VAPID?: string }): PushVapid | null {
  const raw = env.STATUS_WEB_PUSH_VAPID;
  if (!raw || raw.length > 1_024) return null;
  try {
    const parsed: Partial<PushVapid> | null = JSON.parse(raw);
    if (typeof parsed?.publicKey !== "string" || typeof parsed.privateKey !== "string" || typeof parsed.subject !== "string"
      || decodePushBase64(parsed.publicKey, 65)?.[0] !== 4 || !decodePushBase64(parsed.privateKey, 32)?.some(Boolean)
      || !validVapidSubject(parsed.subject)) return null;
    const { subject, publicKey, privateKey } = parsed;
    return { subject, publicKey, privateKey };
  } catch {
    return null;
  }
}

function classifyResponse(response: Response): SendResult {
  if (response.ok) return "accepted";
  if (response.status === 404 || response.status === 410) return "expired";
  if (response.status === 408 || response.status === 429 || response.status >= 500) return "retry";
  return "rejected";
}

export async function sendWebPush(
  vapid: PushVapid,
  subscription: TransportSubscription,
  message: PushMessage,
  options: SendOptions,
): Promise<SendResult> {
  const { endpoint, p256dh, auth } = subscription;
  const { ttlSeconds, topic, fetcher = fetch } = options;
  const { title, body, tag } = message;
  if (!isPushEndpoint(endpoint) || !decodePushBase64(auth, 16) || decodePushBase64(p256dh, 65)?.[0] !== 4 || !Number.isInteger(ttlSeconds)
    || ttlSeconds < 1 || ttlSeconds > 86_400 || !/^[A-Za-z0-9_-]{1,32}$/.test(topic)) return "rejected";
  if (typeof title !== "string" || typeof body !== "string" || typeof tag !== "string" || !title || !body || !tag) return "rejected";
  const data = { title, body, tag };
  if (encoder.encode(JSON.stringify(data)).byteLength > MAX_MESSAGE_BYTES) return "rejected";

  let payload: Awaited<ReturnType<typeof buildPushPayload>>;
  try {
    payload = await buildPushPayload({ data, options: { ttl: ttlSeconds, topic } }, {
      endpoint, keys: { p256dh, auth }, expirationTime: null,
    }, vapid);
  } catch {
    return "rejected";
  }

  try {
    const headers = new Headers(payload.headers);
    headers.delete("content-length");
    const response = await fetcher(endpoint, {
      method: "POST",
      headers,
      body: new Uint8Array(payload.body),
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    void response.body?.cancel().catch(() => undefined);
    return classifyResponse(response);
  } catch {
    return "retry";
  }
}
