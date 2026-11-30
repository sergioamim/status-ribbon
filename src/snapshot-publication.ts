import { buildCanonicalSnapshot, publishSnapshot, type Env } from "./runtime";
import { parseStatusConfig } from "./core/config";
import { loadCurrentSignals } from "./signal-store";
import { drainPendingPush, markSnapshotPromoted, nextPushAt, recordPushPromotion } from "./push-broadcast";
import { getPushVapid } from "./web-push";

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

function unavailablePushSchema(error: unknown) {
  return error instanceof Error && /no such table: (?:main\.)?status_push_/i.test(error.message);
}

async function reconcile(env: Env) {
  const db = env.STATUS_DB;
  const pushEnabled = getPushVapid(env) != null;
  const recordPromotion = async (snapshot: Awaited<ReturnType<typeof publishSnapshot>>) => {
    if (snapshot.revision == null) return;
    if (pushEnabled) {
      try {
        await recordPushPromotion(db, snapshot);
        return;
      } catch (error) {
        if (!unavailablePushSchema(error)) throw error;
        console.warn(JSON.stringify({ operation: "push.detect", result: "migration_pending" }));
      }
    }
    await markSnapshotPromoted(db, snapshot.revision, new Date());
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await latestRevision(env);
    if (!row || row.promotedAt) return;

    const now = new Date();
    const signals = env.STATUS_UPTIME_POLICY !== "v1" ? await loadCurrentSignals(db, now) : undefined;
    const snapshot = await buildCanonicalSnapshot(db, now.toISOString(), { signals, config: parseStatusConfig(env.STATUS_CONFIG), policy: env.STATUS_UPTIME_POLICY === "v1" ? "v1" : "v2" });
    if ((await latestRevision(env))?.revision !== row.revision) continue;

    const oldest = await pendingPublication(env);
    const latestPromoted = env.STATUS_PUBLICATION || pushEnabled
      ? await db.prepare("SELECT revision, promoted_at AS promotedAt FROM status_snapshot_revisions WHERE promoted_at IS NOT NULL ORDER BY revision DESC LIMIT 1")
        .first<{ revision: number; promotedAt: string }>()
      : null;
    const promoted = await publishSnapshot(env, { ...snapshot, version: "r-" + row.revision + "-" + snapshot.generatedAt, revision: row.revision },
      latestPromoted, pushEnabled ? recordPromotion : undefined);
    const lagSeconds = (Date.now() - Date.parse(oldest?.createdAt ?? row.createdAt)) / 1000;
    const configured = Number(env.STATUS_PROPAGATION_TARGET_SECONDS ?? "120");
    const targetSeconds = Number.isFinite(configured) && configured > 0 ? configured : 120;
    if (lagSeconds > targetSeconds) console.warn(JSON.stringify({
      operation: "snapshot.publish", result: "delayed", revision: row.revision, lagSeconds, targetSeconds,
    }));
    await recordPromotion(promoted);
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

type PublicationState = {
  storage: { getAlarm(): Promise<number | null>; setAlarm(at: number): Promise<void> };
};

// The Cloudflare binding serializes all writers for this status instance.
export class StatusPublication {
  private lastJob = Promise.resolve();
  private alarmJob = Promise.resolve();

  constructor(private readonly state: PublicationState, private readonly env: Env) {}

  private async armPushAlarm(nextAt: number | null) {
    if (nextAt == null) return;
    const job = this.alarmJob.catch(() => undefined).then(async () => {
      const scheduled = await this.state.storage.getAlarm();
      if (scheduled == null || scheduled > nextAt) await this.state.storage.setAlarm(Math.max(Date.now() + 1000, nextAt));
    });
    this.alarmJob = job;
    await job;
  }

  async alarm() {
    await this.armPushAlarm(await drainPendingPush(this.env));
  }

  async fetch(request: Request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/publish") return new Response(null, { status: 404 });
    const job = this.lastJob.catch(() => undefined).then(() => reconcile(this.env));
    this.lastJob = job;
    try {
      await job;
      if (getPushVapid(this.env)) {
        try {
          await this.armPushAlarm(await nextPushAt(this.env.STATUS_DB));
        } catch {
          console.warn(JSON.stringify({ operation: "push.schedule", result: "pending" }));
        }
      }
      return new Response(null, { status: 204 });
    } catch {
      return new Response(null, { status: 503 });
    }
  }
}
