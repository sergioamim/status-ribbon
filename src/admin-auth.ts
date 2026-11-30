import type { z } from "zod";
import type { loginCredentials, setupCredentials } from "./admin-credentials";
import type { D1Database, Env } from "./runtime";

const sessionCookie = "__Host-status-session";
const csrfCookie = "__Host-status-csrf";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const sessionDuration = 8 * 60 * 60 * 1000;
const hashIterations = 100_000;

type Account = {
  id: string;
  email: string;
  password_hash: string;
  active: number;
  totp_enabled: number;
  totp_secret_enc: string | null;
  totp_last_counter: number | null;
};

const toHex = (bytes: Uint8Array) => Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
const fromHex = (value: string) => Uint8Array.from(value.match(/.{2}/g) ?? [], value => Number.parseInt(value, 16));
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
const digest = async (value: string) => toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
function equal(left: string, right: string) {
  if (left.length !== right.length) return false;
  let different = 0;
  for (let index = 0; index < left.length; index++) different |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return different === 0;
}
async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return toHex(new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: hashIterations }, key, 256,
  )));
}

export async function hashAdminPassword(password: string) {
  const salt = random(16);
  return ["pbkdf2_sha256", hashIterations, toHex(salt), await derive(password, salt)].join("$");
}

async function matchesPassword(password: string, stored?: string) {
  const parsed = stored?.match(/^pbkdf2_sha256\$100000\$([a-f0-9]{32})\$([a-f0-9]{64})$/);
  const hash = await derive(password, parsed ? fromHex(parsed[1]) : new Uint8Array(16));
  return parsed != null && equal(hash, parsed[2]);
}

function readCookie(request: Request, name: string) {
  return request.headers.get("Cookie")?.split(";").map(value => value.trim()).find(value => value.startsWith(name + "="))?.slice(name.length + 1);
}
const cookie = (name: string, value: string, maxAge: number, sameSite: "Strict" | "Lax") =>
  name + "=" + value + "; Secure; HttpOnly; Path=/; SameSite=" + sameSite + "; Max-Age=" + maxAge;

export async function adminAccountExists(db: D1Database) {
  return await db.prepare("SELECT 1 AS present FROM status_admin_users LIMIT 1").first() != null;
}

export function allowsLocalBootstrap(request: Request, env: Env) {
  return env.STATUS_LOCAL_BOOTSTRAP === "1" && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url).hostname);
}

export async function createFirstAdmin(request: Request, env: Env, input: z.infer<typeof setupCredentials>, now = new Date()) {
  const secret = env.STATUS_BOOTSTRAP_TOKEN;
  if (secret ? !equal(await digest(input.bootstrapToken ?? ""), await digest(secret)) : !allowsLocalBootstrap(request, env)) return "denied";
  if (await adminAccountExists(env.STATUS_DB)) return "closed";

  const db = env.STATUS_DB;
  const id = crypto.randomUUID();
  const timestamp = now.toISOString();
  const passwordHash = await hashAdminPassword(input.password);
  try {
    await db.batch([
      db.prepare("INSERT INTO status_admin_users (id, username, email, password_hash, role, active, created_at, updated_at) VALUES (?, ?, ?, ?, 'ADMIN', 1, ?, ?)")
        .bind(id, input.username, input.email, passwordHash, timestamp, timestamp),
      db.prepare("INSERT INTO status_admin_bootstrap (slot, user_id, consumed_at) VALUES (1, ?, ?)").bind(id, timestamp),
    ]);
    return "created";
  } catch (error) {
    if (await adminAccountExists(db)) return "closed";
    throw error;
  }
}

async function takeLoginAttempt(db: D1Database, key: string, now: number) {
  const threshold = now - 15 * 60_000;
  return await db.prepare(
    "INSERT INTO status_admin_login_limits (key, attempts, window_started_at, blocked_until) VALUES (?, 1, ?, 0) " +
    "ON CONFLICT(key) DO UPDATE SET " +
    "attempts = CASE WHEN window_started_at <= ? THEN 1 ELSE attempts + 1 END, " +
    "window_started_at = CASE WHEN window_started_at <= ? THEN ? ELSE window_started_at END, " +
    "blocked_until = CASE WHEN window_started_at <= ? OR attempts < 4 THEN 0 ELSE ? + min(300000, (1 << min(8, attempts - 4)) * 1000) END " +
    "WHERE blocked_until <= ? RETURNING attempts",
  ).bind(key, now, threshold, threshold, now, threshold, now, now).first() != null;
}

export async function loginAdmin(request: Request, env: Env, input: z.infer<typeof loginCredentials>, now = new Date()) {
  const db = env.STATUS_DB;
  const accountKey = "account:" + await digest(input.identity);
  const sharedKey = "source:" + await digest(request.headers.get("CF-Connecting-IP") ?? "local");
  if (!await takeLoginAttempt(db, accountKey, now.getTime()) || !await takeLoginAttempt(db, sharedKey, now.getTime())) return { outcome: "limited" } as const;
  const account = await db.prepare("SELECT id, email, password_hash, active, totp_enabled, totp_secret_enc, totp_last_counter FROM status_admin_users WHERE username = ? OR email = ? LIMIT 1")
    .bind(input.identity, input.identity).first<Account>();
  const passwordValid = await matchesPassword(input.password, account?.password_hash);
  if (!passwordValid || !account?.active) return { outcome: "invalid" } as const;

  let counter = null;
  if (account.totp_enabled) {
    if (!input.totp || !account.totp_secret_enc || !env.STATUS_TOTP_ENCRYPTION_KEY) return { outcome: "invalid" } as const;
    const secret = await decryptTotp(account.totp_secret_enc, env.STATUS_TOTP_ENCRYPTION_KEY, account.id);
    counter = await matchTotp(secret, input.totp, now.getTime());
    if (counter == null || counter <= (account.totp_last_counter ?? -1)) return { outcome: "invalid" } as const;
  }

  const token = toHex(random(32));
  const tokenHash = await digest(token);
  const timestamp = now.toISOString();
  const expiry = new Date(now.getTime() + sessionDuration).toISOString();
  const sessionId = crypto.randomUUID();
  await db.batch([
    db.prepare("INSERT INTO status_admin_sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at) SELECT ?, id, ?, ?, ?, ? FROM status_admin_users WHERE id = ? AND active = 1 AND (totp_enabled = 0 OR (totp_secret_enc = ? AND coalesce(totp_last_counter, -1) < ?))")
      .bind(sessionId, tokenHash, expiry, timestamp, timestamp, account.id, account.totp_secret_enc, counter),
    db.prepare("UPDATE status_admin_users SET totp_last_counter = ? WHERE id = ? AND ? IS NOT NULL AND EXISTS (SELECT 1 FROM status_admin_sessions WHERE id = ?)")
      .bind(counter, account.id, counter, sessionId),
  ]);
  if (!await db.prepare("SELECT id FROM status_admin_sessions WHERE id = ?").bind(sessionId).first()) return { outcome: "invalid" } as const;
  await db.batch([
    db.prepare("DELETE FROM status_admin_login_limits WHERE key = ?").bind(accountKey),
    db.prepare("UPDATE status_admin_login_limits SET attempts = max(0, attempts - 1), blocked_until = CASE WHEN attempts <= 5 THEN 0 ELSE blocked_until END WHERE key = ?")
      .bind(sharedKey),
  ]);
  return { outcome: "authenticated", cookie: cookie(sessionCookie, token, sessionDuration / 1000, "Lax") } as const;
}

export async function readAdminSession(request: Request, db: D1Database, now = new Date()) {
  const token = readCookie(request, sessionCookie);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const operator = await db.prepare("SELECT s.id AS sessionId, u.id AS userId, u.email FROM status_admin_sessions s JOIN status_admin_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND s.revoked_at IS NULL AND u.active = 1 AND u.role = 'ADMIN'")
    .bind(await digest(token), now.toISOString()).first<{ sessionId: string; userId: string; email: string }>();
  return operator && { ...operator, csrf: await digest("status-csrf:" + token) };
}

export const adminCsrfCookie = (value: string) => cookie(csrfCookie, value, sessionDuration / 1000, "Strict");
export function adminCsrfValid(request: Request, expected: string) {
  return equal(request.headers.get("X-Status-Csrf") ?? "", expected) && equal(readCookie(request, csrfCookie) ?? "", expected);
}
export async function revokeAdminSession(db: D1Database, sessionId: string) {
  await db.prepare("UPDATE status_admin_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    .bind(new Date().toISOString(), sessionId).run();
  return [cookie(sessionCookie, "", 0, "Lax"), cookie(csrfCookie, "", 0, "Strict")];
}

function base32(bytes: Uint8Array) {
  let accumulator = 0;
  let count = 0;
  let encoded = "";
  for (const value of bytes) {
    accumulator = (accumulator << 8) | value;
    count += 8;
    while (count >= 5) {
      count -= 5;
      encoded += alphabet[(accumulator >>> count) & 31];
    }
  }
  if (count) encoded += alphabet[(accumulator << (5 - count)) & 31];
  return encoded;
}

function decodeSecret(secret: string) {
  const bytes: number[] = [];
  let accumulator = 0;
  let count = 0;
  for (const char of secret) {
    accumulator = (accumulator << 5) | alphabet.indexOf(char);
    count += 5;
    if (count >= 8) {
      count -= 8;
      bytes.push((accumulator >>> count) & 255);
    }
  }
  return Uint8Array.from(bytes);
}

export async function matchTotp(secret: string, code: string, time: number): Promise<number | null> {
  if (!/^[A-Z2-7]{32}$/.test(secret) || !/^\d{6}$/.test(code)) return null;
  const key = await crypto.subtle.importKey("raw", decodeSecret(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const current = Math.floor(time / 30_000);
  for (const counter of [current, current - 1, current + 1]) {
    if (counter < 0) continue;
    const message = new ArrayBuffer(8);
    new DataView(message).setBigUint64(0, BigInt(counter));
    const digest = new DataView(await crypto.subtle.sign("HMAC", key, message));
    const offset = digest.getUint8(19) & 15;
    const expected = String((digest.getUint32(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
    if (equal(code, expected)) return counter;
  }
  return null;
}

async function totpEncryptionKey(secret: string) {
  if (!/^[a-f0-9]{64}$/i.test(secret)) throw new Error("Invalid TOTP encryption key");
  return crypto.subtle.importKey("raw", fromHex(secret), "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function encryptTotp(secret: string, encryptionKey: string, userId: string) {
  const iv = random(12);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(userId) },
    await totpEncryptionKey(encryptionKey), encoder.encode(secret));
  return toHex(iv) + "." + toHex(new Uint8Array(encrypted));
}
async function decryptTotp(encrypted: string, encryptionKey: string, userId: string) {
  const [iv, ciphertext] = encrypted.split(".");
  return decoder.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(iv), additionalData: encoder.encode(userId) },
    await totpEncryptionKey(encryptionKey), fromHex(ciphertext)));
}

export async function prepareTotpEnrollment(env: Env, userId: string) {
  const key = env.STATUS_TOTP_ENCRYPTION_KEY;
  if (!key) return null;
  const secret = base32(random(20));
  const enrollment = await encryptTotp(secret, key, userId);
  return { secret, enrollment };
}

export async function enableAdminTotp(env: Env, userId: string, enrollment: string, code: string, now = new Date()) {
  const key = env.STATUS_TOTP_ENCRYPTION_KEY;
  if (!key || !/^[a-f0-9]{24}\.[a-f0-9]{96}$/.test(enrollment)) return false;
  let secret: string;
  try { secret = await decryptTotp(enrollment, key, userId); } catch { return false; }
  const counter = await matchTotp(secret, code, now.getTime());
  if (counter == null) return false;
  const result = await env.STATUS_DB.prepare("UPDATE status_admin_users SET totp_secret_enc = ?, totp_enabled = 1, totp_last_counter = ?, updated_at = ? WHERE id = ? AND active = 1 AND totp_enabled = 0")
    .bind(enrollment, counter, now.toISOString(), userId).run();
  return result.meta?.changes === 1;
}
