import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";

const [subject, filename] = process.argv.slice(2);
if (!subject || !filename) {
  throw new Error("Usage: node scripts/generate-web-push-secret.mjs <https-origin-or-mailto> <new-secrets.json>");
}
const contact = new URL(subject);
if (!["https:", "mailto:"].includes(contact.protocol) || contact.username || contact.password || (contact.protocol === "mailto:" && !contact.pathname.includes("@"))) {
  throw new Error("Use a public HTTPS URL or mailto contact for VAPID");
}
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const { x, y, d } = privateKey.export({ format: "jwk" });
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]).toString("base64url");
writeFileSync(filename, JSON.stringify({
  STATUS_WEB_PUSH_VAPID: JSON.stringify({ subject, publicKey, privateKey: d }),
}), { mode: 0o600, flag: "wx" });
