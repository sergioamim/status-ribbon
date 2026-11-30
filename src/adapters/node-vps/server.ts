import { serve } from "@hono/node-server";
import { constants } from "node:fs";
import { mkdir, open, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseStatusConfig, seedStatusConfig, MAX_STATUS_CONFIG_BYTES } from "../../core/config";
import { seedIncidentFiles } from "../../admin-content";
import type { Env } from "../../runtime";
import { queuePublicSnapshot, reconcilePublicSnapshot } from "../../snapshot-publication";
import { drainPendingPush } from "../../push-broadcast";
import { getPushVapid } from "../../web-push";
import worker from "../../worker";
import { nodeProbeFetch } from "./probe-transport";
import { SingleFlightScheduler } from "./scheduler";
import { FileSnapshotCache } from "./snapshot-cache";
import { SqliteStorageAdapter } from "./sqlite";

const MAX_INCIDENT_FILES = 100;
const MAX_INCIDENT_BYTES = 64_000;
const DEFAULT_PERIOD_SECONDS = 300;

async function readBounded(filename: string, maximum: number): Promise<string> {
  const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maximum) throw new Error("Invalid seed file size");
    const buffer = Buffer.alloc(maximum + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maximum) throw new Error("Seed file exceeds its size limit");
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
  } finally {
    await handle.close();
  }
}

async function readIncidentFiles(directory: string): Promise<{ contents: string }[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const files = entries.filter((entry) => entry.isFile() && /^[a-z0-9][a-z0-9_-]{0,119}\.md$/i.test(entry.name))
    .map((entry) => entry.name).sort();
  if (files.length > MAX_INCIDENT_FILES) throw new Error("Too many incident seed files");
  return Promise.all(files.map(async (filename) => ({ contents: await readBounded(join(directory, filename), MAX_INCIDENT_BYTES) })));
}

const assetTypes: Record<string, string> = {
  avif: "image/avif",
  css: "text/css; charset=utf-8",
  gif: "image/gif",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript; charset=utf-8",
  png: "image/png",
  svg: "image/svg+xml",
  webmanifest: "application/manifest+json",
  webp: "image/webp",
};

function localAssets(directory: string): Env["ASSETS"] {
  return {
    async fetch(request: Request): Promise<Response> {
      const pathname = new URL(request.url).pathname;
      const match = /^\/(?:[\w-]+\/)*[\w.-]+\.([a-z]+)$/i.exec(pathname);
      const type = match && assetTypes[match[1].toLowerCase()];
      if (!type || !["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 404 });
      try {
        const contents = await readFile(join(directory, pathname.slice(1)));
        return new Response(request.method === "HEAD" ? null : new Uint8Array(contents), {
          headers: {
            "Content-Type": type,
            "Content-Length": String(contents.byteLength),
            "Cache-Control": "public, max-age=300",
            "X-Content-Type-Options": "nosniff",
          },
        });
      } catch (error) {
        if (["ENOENT", "EISDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) {
          return new Response(null, { status: 404 });
        }
        throw error;
      }
    },
  };
}

function safeCollectionInt(value: string, min: number, max: number): number {
  const integer = Number(value);
  if (!Number.isInteger(integer) || integer < min || integer > max) throw new Error("Invalid server configuration number");
  return integer;
}

function publicOrigin(value?: string): URL | undefined {
  if (!value) return undefined;
  const canonical = new URL(value);
  if (canonical.protocol !== "https:" || canonical.username || canonical.password || canonical.pathname !== "/" || canonical.search || canonical.hash) {
    throw new Error("STATUS_PUBLIC_ORIGIN must be an HTTPS origin");
  }
  return canonical;
}

function workerRequest(request: Request, peer: string | undefined, canonical?: URL): Request {
  const url = canonical ? new URL(canonical.href) : new URL(request.url);
  if (canonical) {
    const original = new URL(request.url);
    url.pathname = original.pathname;
    url.search = original.search;
  }
  const headers = new Headers(request.headers);
  headers.delete("CF-Connecting-IP");
  if (peer) headers.set("CF-Connecting-IP", peer);
  const options: RequestInit & { duplex?: "half" } = { method: request.method, headers, signal: request.signal };
  if (request.method !== "GET" && request.method !== "HEAD" && request.body) {
    options.body = request.body;
    options.duplex = "half";
  }
  return new Request(url, options);
}

function healthz(database: SqliteStorageAdapter, method: string): Response {
  if (method !== "GET" && method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const healthy = database.isHealthy();
  const body = method === "HEAD" ? null : JSON.stringify({ status: healthy ? "ok" : "unavailable" });
  return new Response(body, {
    status: healthy ? 200 : 503,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

async function main(): Promise<void> {
  const hostname = process.env.HOST ?? "127.0.0.1";
  const port = safeCollectionInt(process.env.PORT ?? "3000", 1, 65_535);
  const periodMs = 1_000 * safeCollectionInt(process.env.STATUS_SCHEDULE_INTERVAL_SECONDS ?? String(DEFAULT_PERIOD_SECONDS), 30, 86_400);
  const dataDir = resolve(process.env.STATUS_DATA_DIR ?? "./data");
  const canonical = publicOrigin(process.env.STATUS_PUBLIC_ORIGIN);
  const configPath = process.env.STATUS_CONFIG_FILE;
  const configYaml = configPath ? await readBounded(configPath, MAX_STATUS_CONFIG_BYTES) : process.env.STATUS_CONFIG;
  const config = parseStatusConfig(configYaml);
  const localBootstrap = !canonical && (hostname === "127.0.0.1" || hostname === "::1") && process.env.STATUS_LOCAL_BOOTSTRAP === "1";

  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const database = new SqliteStorageAdapter(join(dataDir, "status.sqlite"));
  const scheduler = new SingleFlightScheduler();
  const pushScheduler = new SingleFlightScheduler();
  try {
    database.migrate(resolve("migrations"));
    if (configYaml !== undefined) await seedStatusConfig(database, config);
    if (process.env.STATUS_SEED_GIT === "1") {
      const incidents = await readIncidentFiles(resolve(process.env.STATUS_INCIDENTS_DIR ?? "content/incidents"));
      await seedIncidentFiles(database, incidents);
    }
    if (!database.isHealthy()) throw new Error("SQLite health check failed");

    const env: Env = {
      STATUS_DB: database,
      STATUS_SNAPSHOTS: new FileSnapshotCache(dataDir),
      ASSETS: localAssets(resolve("dist/client")),
      STATUS_CONFIG: configYaml,
      STATUS_BOOTSTRAP_TOKEN: process.env.STATUS_BOOTSTRAP_TOKEN,
      STATUS_PREVIEW_ACCESS_TOKEN: process.env.STATUS_PREVIEW_ACCESS_TOKEN,
      STATUS_LOCAL_BOOTSTRAP: localBootstrap ? "1" : undefined,
      STATUS_TOTP_ENCRYPTION_KEY: process.env.STATUS_TOTP_ENCRYPTION_KEY,
      STATUS_WEB_PUSH_VAPID: process.env.STATUS_WEB_PUSH_VAPID,
      STATUS_INGESTION_SECRET: process.env.STATUS_INGESTION_SECRET,
      STATUS_ALERT_COMPONENT_MAP: process.env.STATUS_ALERT_COMPONENT_MAP,
      STATUS_PROBE_FETCH: nodeProbeFetch,
      STATUS_PROBE_ALLOWLIST: process.env.STATUS_PROBE_ALLOWLIST || config.probeAllowlist,
      STATUS_STALENESS_SECONDS: process.env.STATUS_STALENESS_SECONDS,
      STATUS_RAW_RETENTION_DAYS: process.env.STATUS_RAW_RETENTION_DAYS,
      STATUS_PUBLIC_INDEXING: process.env.STATUS_PUBLIC_INDEXING === "index" ? "index" : "noindex",
      STATUS_UPTIME_POLICY: process.env.STATUS_UPTIME_POLICY === "v1" ? "v1" : "v2",
      STATUS_PROPAGATION_TARGET_SECONDS: process.env.STATUS_PROPAGATION_TARGET_SECONDS,
    };

    try {
      await queuePublicSnapshot(env);
      await reconcilePublicSnapshot(env);
    } catch {
      console.error("Initial status snapshot publication pending");
    }

    function httpHandler(request: Request, context: { incoming: { socket: { remoteAddress?: string } } }): Response | Promise<Response> {
      if (new URL(request.url).pathname === "/healthz") return healthz(database, request.method);
      return worker.fetch(workerRequest(request, context.incoming.socket.remoteAddress, canonical), env);
    }

    const server = serve({
      hostname,
      port,
      fetch: httpHandler,
      overrideGlobalObjects: false,
    }, ({ port }) => {
      console.log(`Status listening on ${hostname}:${port}`);
    });
    const scheduled = async (scheduledAt: number) => {
      const pending: Promise<unknown>[] = [];
      await worker.scheduled({ scheduledTime: scheduledAt, cron: String(periodMs) }, env, {
        waitUntil: (promise) => { pending.push(promise); },
      });
      await Promise.all(pending);
    };
    const onJobFailure = () => console.error("Scheduled status job failed");
    scheduler.start(periodMs, scheduled, onJobFailure);
    if (getPushVapid(env)) {
      pushScheduler.start(1_000, async () => { await drainPendingPush(env); }, () => {
        console.error("Web Push delivery pending");
      });
    }

    let shuttingDown = false;
    function shutdown(): void {
      if (shuttingDown) return;
      shuttingDown = true;
      const drained = Promise.all([scheduler.stop(), pushScheduler.stop()]);
      server.close(() => {
        void drained.finally(() => database.close());
      });
    }
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    server.on("error", () => {
      console.error("Status HTTP listener failed");
      process.exitCode = 1;
      shutdown();
    });
  } catch (error) {
    database.close();
    throw error;
  }
}

void main().catch(() => {
  console.error("Status startup failed. Check the SQLite volume, configuration and seed files.");
  process.exitCode = 1;
});
