import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createTestHarness } from "wrangler";
import { getPushVapid, isPushEndpoint, sendWebPush } from "../src/web-push";

const fcm = "https://fcm.googleapis.com/wp/device:registration-id";
const topic = "episode_012345";
const message = { title: "Alerta de indisponibilidade", body: "Portal indisponível", tag: "outage-123" };

const receiver = createECDH("prime256v1");
receiver.generateKeys();
const receiverPublic = receiver.getPublicKey();
const secret = randomBytes(16);
const subscription = { endpoint: fcm, p256dh: receiverPublic.toString("base64url"), auth: secret.toString("base64url") };
const sender = createECDH("prime256v1");
sender.generateKeys();
const senderPublic = sender.getPublicKey();
const vapid = {
  publicKey: senderPublic.toString("base64url"),
  privateKey: Buffer.concat([Buffer.alloc(32), sender.getPrivateKey()]).subarray(-32).toString("base64url"),
  subject: "mailto:status@example.test",
};

function decryptRecord(encrypted: Buffer): string {
  const salt = encrypted.subarray(0, 16);
  const maxRecordSize = encrypted.readUInt32BE(16);
  const applicationKeySize = encrypted[20];
  const applicationKey = encrypted.subarray(21, 21 + applicationKeySize);
  const record = encrypted.subarray(21 + applicationKeySize);
  expect(applicationKeySize).toBe(65);
  expect(record.byteLength).toBeLessThan(maxRecordSize);
  const sharedSecret = receiver.computeSecret(applicationKey);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), receiverPublic, applicationKey]);
  const inputKeyMaterial = Buffer.from(hkdfSync("sha256", sharedSecret, secret, info, 32));
  const key = Buffer.from(hkdfSync("sha256", inputKeyMaterial, salt, "Content-Encoding: aes128gcm\0", 16));
  const nonce = Buffer.from(hkdfSync("sha256", inputKeyMaterial, salt, "Content-Encoding: nonce\0", 12));
  const cipher = createDecipheriv("aes-128-gcm", key, nonce);
  cipher.setAuthTag(record.subarray(-16));
  const padded = Buffer.concat([cipher.update(record.subarray(0, -16)), cipher.final()]);
  let lastNonZero = padded.length - 1;
  while (lastNonZero >= 0 && padded[lastNonZero] === 0) lastNonZero -= 1;
  expect(padded[lastNonZero]).toBe(2);
  return padded.subarray(0, lastNonZero).toString("utf8");
}

function verifyJwt(header: string | null): void {
  const [, jwt, associatedKey] = header?.match(/^vapid t=([^,]+), k=(.+)$/) ?? [];
  expect(associatedKey).toBe(vapid.publicKey);
  const [protectedHeader, claims, signature] = jwt.split(".");
  const parsed = JSON.parse(Buffer.from(claims, "base64url").toString("utf8"));
  const now = Math.floor(Date.now() / 1_000);
  expect(parsed).toMatchObject({ aud: "https://fcm.googleapis.com", sub: vapid.subject });
  expect(parsed.exp).toBeGreaterThan(now);
  expect(parsed.exp - now).toBeLessThanOrEqual(86_400);
  expect(JSON.parse(Buffer.from(protectedHeader, "base64url").toString("utf8"))).toMatchObject({ alg: "ES256" });
  const publicKey = createPublicKey({
    format: "jwk",
    key: { kty: "EC", crv: "P-256", x: senderPublic.subarray(1, 33).toString("base64url"), y: senderPublic.subarray(33).toString("base64url") },
  });
  expect(verify("sha256", Buffer.from(`${protectedHeader}.${claims}`), {
    key: publicKey,
    dsaEncoding: "ieee-p1363",
  }, Buffer.from(signature, "base64url"))).toBe(true);
}

describe("standards-based Web Push transport", () => {
  it("encrypts for the recipient and emits verifiable VAPID and delivery headers", async () => {
    const fetcher = vi.fn<typeof fetch>(async (endpoint, init) => {
      expect(endpoint).toBe(fcm);
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("manual");
      const headers = new Headers(init?.headers);
      expect(headers.get("content-encoding")).toBe("aes128gcm");
      expect(headers.get("topic")).toBe(topic);
      expect(headers.get("ttl")).toBe("180");
      verifyJwt(headers.get("authorization"));
      const encrypted = Buffer.from(await new Response(init?.body).arrayBuffer());
      expect(encrypted.includes(Buffer.from(message.body))).toBe(false);
      expect(JSON.parse(decryptRecord(encrypted))).toEqual(message);
      return new Response(null, { status: 201 });
    });
    await expect(sendWebPush(vapid, subscription, message, { topic, ttlSeconds: 180, fetcher })).resolves.toBe("accepted");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    [202, "accepted"], [404, "expired"], [410, "expired"], [408, "retry"], [429, "retry"], [503, "retry"],
    [302, "rejected"], [400, "rejected"], [403, "rejected"], [413, "rejected"],
  ] as const)("classifies HTTP %i as %s", async (status, result) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status, headers: { Location: "http://localhost/" } }));
    await expect(sendWebPush(vapid, subscription, message, { topic, ttlSeconds: 60, fetcher })).resolves.toBe(result);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("bounds the HTTP attempt and classifies aborts and network failure as retryable", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new DOMException("timeout", "TimeoutError")));
    const fetcher = vi.fn<typeof fetch>(async (_endpoint, init) => {
      expect(init?.signal?.aborted).toBe(true);
      throw init?.signal?.reason;
    });
    try {
      await expect(sendWebPush(vapid, subscription, message, { topic, ttlSeconds: 60, fetcher })).resolves.toBe("retry");
      expect(timeout).toHaveBeenCalledWith(5_000);
      fetcher.mockRejectedValue(new TypeError("network unavailable"));
      await expect(sendWebPush(vapid, subscription, message, { topic, ttlSeconds: 60, fetcher })).resolves.toBe("retry");
    } finally {
      timeout.mockRestore();
    }
  });

  it("rejects oversized multibyte messages, bad TTL, bad topic and untrusted destinations without transport", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const options = { topic, ttlSeconds: 60, fetcher };
    const untrusted = { ...subscription, endpoint: "https://fcm.googleapis.com.example.test/wp/valid" };
    await expect(sendWebPush(vapid, untrusted, message, options)).resolves.toBe("rejected");
    await expect(sendWebPush(vapid, subscription, { ...message, body: "🚫".repeat(260) }, options)).resolves.toBe("rejected");
    await expect(sendWebPush(vapid, subscription, message, { ...options, topic: "invalid/topic" })).resolves.toBe("rejected");
    await expect(sendWebPush(vapid, subscription, message, { ...options, ttlSeconds: 0 })).resolves.toBe("rejected");
    await expect(sendWebPush(vapid, { ...subscription, p256dh: "invalid" }, message, options)).resolves.toBe("rejected");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("Web Push provider and configuration boundaries", () => {
  it.each([
    fcm,
    "https://fcm.googleapis.com/fcm/send/registration-id",
    "https://updates.push.services.mozilla.com/wpush/v2/resource-id",
    "https://web.push.apple.com/resource-id",
  ])("accepts the push resource form %s", (endpoint) => expect(isPushEndpoint(endpoint)).toBe(true));

  it.each([
    "http://fcm.googleapis.com/wp/example",
    "https://fcm.googleapis.com:443/wp/example",
    "https://fcm.googleapis.com:444/wp/example",
    "https://fcm.googleapis.com.evil.test/wp/example",
    "https://fcm.googleapis.com./wp/example",
    "https://fcm.googleapis.com@127.0.0.1/wp/example",
    "https://evil@fcm.googleapis.com/wp/example",
    "https://fcm.googleapis.com/v1/project/messages:send",
    "https://fcm.googleapis.com/wp/example?redirect=1",
    "https://fcm.googleapis.com/wp/example#x",
    "https://fcm.googleapis.com/wp/example/../second",
    "https://fcm.googleapis.com/wp/%2Fprivate",
    "https://web.push.apple.com.evil.test/example",
    "https://api.push.apple.com/example",
  ])("rejects noncanonical or unrelated destinations %s", (endpoint) => expect(isPushEndpoint(endpoint)).toBe(false));

  it("reads only the expected VAPID fields and rejects malformed config and subjects", () => {
    expect(getPushVapid({ STATUS_WEB_PUSH_VAPID: JSON.stringify({ ...vapid, ignored: "test" }) })).toEqual(vapid);
    for (const raw of ["bad JSON", "null", '{"publicKey":"wrong"}', JSON.stringify({ ...vapid, subject: "javascript:alert(1)" })]) {
      expect(getPushVapid({ STATUS_WEB_PUSH_VAPID: raw })).toBeNull();
    }
  });
});

it("generates an independently decryptable delivery when executed in the Workers runtime", async () => {
  const directory = await mkdtemp(join(tmpdir(), "status-web-push-worker-"));
  const configPath = join(directory, "wrangler.json");
  const senderModule = fileURLToPath(new URL("../src/web-push.ts", import.meta.url));
  await writeFile(configPath, JSON.stringify({
    name: "status-web-push-worker",
    main: "worker.ts",
    compatibility_date: "2026-10-01",
  }));
  await writeFile(join(directory, "worker.ts"), `
import { getPushVapid, sendWebPush } from ${JSON.stringify(senderModule)};
export default {
  async fetch(request, env) {
    const data = await request.json();
    let encrypted;
    const result = await sendWebPush(getPushVapid(env), data.subscription, data.message, {
      topic: data.topic,
      ttlSeconds: 60,
      fetcher: async (endpoint, init) => {
        if (endpoint !== data.subscription.endpoint || init.redirect !== "manual") throw new Error("Unexpected provider request");
        encrypted = new Response(init.body, { headers: init.headers });
        return new Response(null, { status: 201 });
      },
    });
    return result === "accepted" && encrypted ? encrypted : new Response(result, { status: 500 });
  },
};
`);
  const harness = createTestHarness({ workers: [{ configPath, secrets: { STATUS_WEB_PUSH_VAPID: JSON.stringify(vapid) } }] });
  try {
    await harness.listen();
    const encrypted = await harness.getWorker().fetch("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription, message, topic }),
    });
    expect(encrypted.status).toBe(200);
    verifyJwt(encrypted.headers.get("authorization"));
    expect(JSON.parse(decryptRecord(Buffer.from(await encrypted.arrayBuffer())))).toEqual(message);
  } finally {
    await harness.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
