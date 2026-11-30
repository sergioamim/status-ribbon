import { buildCanonicalSnapshot, publishSnapshot, type Env } from "./runtime";
import { parseStatusConfig } from "./core/config";
import { loadCurrentSignals } from "./signal-store";

const localJobs = new WeakMap<Env, Promise<void>>();

export async function queuePublicSnapshot(env: Env, at = new Date()) {
  await env.STATUS_DB.prepare("INSERT INTO status_snapshot_revisions (created_at) VALUES (?)").bind(at.toISOString()).run();
}

export async function pendingPublication(env: Env) {
  return await env.STATUS_DB.prepare("SELECT revision, created_at AS createdAt FROM status_snapshot_revisions WHERE promoted_at IS NULL ORDER BY revision ASC LIMIT 1")
    .first<{ revision: number; createdAt: string }>();
}

async function latestRevision(env: Env) {
  return env.STATUS_DB.prepare("SELECT revision, created_at AS createdAt, promoted_at AS promotedAt FROM status_snapshot_revisions ORDER BY revision DESC LIMIT 1")
    .first<{ revision: number; createdAt: string; promotedAt: string | null }>();
}

async function reconcile(env: Env) {
  const db = env.STATUS_DB;
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await latestRevision(env);
    if (!row || row.promotedAt) return;

    const now = new Date();
    const signals = env.STATUS_UPTIME_POLICY !== "v1" ? await loadCurrentSignals(db, now) : undefined;
    const snapshot = await buildCanonicalSnapshot(db, now.toISOString(), { signals, config: parseStatusConfig(env.STATUS_CONFIG), policy: env.STATUS_UPTIME_POLICY === "v1" ? "v1" : "v2" });
    if ((await latestRevision(env))?.revision !== row.revision) continue;

    const oldest = await pendingPublication(env);
    const latestPromoted = env.STATUS_PUBLICATION
      ? await db.prepare("SELECT revision, promoted_at AS promotedAt FROM status_snapshot_revisions WHERE promoted_at IS NOT NULL ORDER BY revision DESC LIMIT 1")
        .first<{ revision: number; promotedAt: string }>()
      : null;
    await publishSnapshot(env, { ...snapshot, version: "r-" + row.revision + "-" + snapshot.generatedAt, revision: row.revision }, latestPromoted);
    const lagSeconds = (Date.now() - Date.parse(oldest?.createdAt ?? row.createdAt)) / 1000;
    const configured = Number(env.STATUS_PROPAGATION_TARGET_SECONDS ?? "120");
    const targetSeconds = Number.isFinite(configured) && configured > 0 ? configured : 120;
    if (lagSeconds > targetSeconds) console.warn(JSON.stringify({
      operation: "snapshot.publish", result: "delayed", revision: row.revision, lagSeconds, targetSeconds,
    }));
    await db.prepare("UPDATE status_snapshot_revisions SET promoted_at = ? WHERE revision <= ? AND promoted_at IS NULL")
      .bind(new Date().toISOString(), row.revision).run();
    return;
  }
}

export async function reconcilePublicSnapshot(env: Env) {
  if (env.STATUS_PUBLICATION) {
    const response = await env.STATUS_PUBLICATION.get(env.STATUS_PUBLICATION.idFromName("status-publication"))
      .fetch(new Request("https://internal.status/publish", { method: "POST" }));
    if (!response.ok) throw new Error("Snapshot publication pending");
    return;
  }
  const previous = localJobs.get(env) ?? Promise.resolve();
  const job = previous.catch(() => undefined).then(() => reconcile(env));
  localJobs.set(env, job);
  try {
    await job;
  } finally {
    if (localJobs.get(env) === job) localJobs.delete(env);
  }
}

// The Cloudflare binding serializes all writers for this status instance.
export class StatusPublication {
  private lastJob = Promise.resolve();

  constructor(_state: unknown, private readonly env: Env) {}

  async fetch(request: Request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/publish") return new Response(null, { status: 404 });
    const job = this.lastJob.catch(() => undefined).then(() => reconcile(this.env));
    this.lastJob = job;
    try {
      await job;
      return new Response(null, { status: 204 });
    } catch {
      return new Response(null, { status: 503 });
    }
  }
}
