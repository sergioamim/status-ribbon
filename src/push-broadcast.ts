import type { PublicStatusSnapshot, StatusState } from "./contracts";
import type { StorageAdapter, StorageStatement } from "./core/adapters";
import { publicComponentState } from "./public-model";
import { getPushVapid, sendWebPush, type PushVapid } from "./web-push";

const validityMs = 15 * 60_000;
const retentionMs = 86_400_000;
const batchSize = 5;
const leaseMs = 60_000;
const retryDelaysMs = [30_000, 60_000, 120_000, 180_000] as const;
const maxAttempts = retryDelaysMs.length + 1;
const asIso = (milliseconds: number) => new Date(milliseconds).toISOString();
const isOutage = (state: StatusState | null) => state === "PARTIAL_OUTAGE" || state === "MAJOR_OUTAGE";

type PushEnv = { STATUS_DB: StorageAdapter; STATUS_WEB_PUSH_VAPID?: string };
type ProjectedComponent = { id: string; name: string; state: StatusState | null };
type Broadcast = { revision: number; title: string; body: string; expiresAt: string };
type Delivery = { subscriptionId: number };
type Subscription = { endpoint: string; p256dh: string; auth: string };
type DeliveryResult = Awaited<ReturnType<typeof sendWebPush>> | "skipped";

function alertMessage(snapshot: PublicStatusSnapshot, names: string[]) {
  const encoder = new TextEncoder();
  const inEnglish = snapshot.brand?.locale === "en";
  const labels: string[] = [];
  for (const [index, name] of names.entries()) {
    if (index >= 5) break;
    const label = name.trim().replace(/\s+/gu, " ");
    if (label && encoder.encode(JSON.stringify([...labels, label].join(", "))).length <= 720) labels.push(label);
  }
  const remaining = names.length - labels.length;
  const extra = labels.length && remaining > 0 ? inEnglish ? ` and ${remaining} more` : ` e mais ${remaining}` : "";
  const serviceList = labels.length ? `${labels.join(", ")}${extra}.` : "";
  return inEnglish
    ? { title: "Service outage", body: `An outage was detected. ${serviceList} Open StatusRibbon for details.`.replace(/ +/g, " ") }
    : { title: "Indisponibilidade de serviço", body: `Detectamos uma indisponibilidade. ${serviceList} Abra o StatusRibbon para ver os detalhes.`.replace(/ +/g, " ") };
}

async function loadProjection(db: StorageAdapter, snapshot: PublicStatusSnapshot): Promise<ProjectedComponent[]> {
  const [components, aliases] = await Promise.all([
    db.prepare("SELECT slug, id FROM status_components").all<{ slug: string; id: string }>(),
    db.prepare("SELECT legacy_slug AS slug, component_id AS id FROM status_component_slug_aliases").all<{ slug: string; id: string }>(),
  ]);
  const ids = new Map([...aliases.results, ...components.results].map(({ slug, id }) => [slug, id]));
  return snapshot.components.flatMap((component) => {
    const id = ids.get(component.slug);
    if (!id || !component.active || !component.visible) return [];
    const state = publicComponentState(component);
    // A visible outage from a fresh failing source can dominate a composite signal.
    // A partial loss of source coverage must never rearm that outage.
    const paused = state === "MAINTENANCE" || (component.coverageMissing && !isOutage(state));
    return [{ id, name: component.name, state: paused ? null : state }];
  });
}

export function markSnapshotPromoted(db: StorageAdapter, revision: number, at: Date): Promise<unknown> {
  return db.prepare("UPDATE status_snapshot_revisions SET promoted_at = ? WHERE revision <= ? AND promoted_at IS NULL")
    .bind(at.toISOString(), revision).run();
}

/** Called after the cache accepts this exact snapshot. Commit detection and its revision as one database transaction. */
export async function recordPushPromotion(db: StorageAdapter, snapshot: PublicStatusSnapshot, at = new Date()): Promise<void> {
  const revision = snapshot.revision;
  if (revision == null) return;
  if (snapshot.freshness !== "fresh" || !Number.isFinite(Date.parse(snapshot.generatedAt))) {
    await markSnapshotPromoted(db, revision, at);
    return;
  }
  const [detection, lastPromoted, projection] = await Promise.all([
    db.prepare("SELECT revision FROM status_push_detection WHERE slot = 1").first<{ revision: number }>(),
    db.prepare("SELECT revision FROM status_snapshot_revisions WHERE promoted_at IS NOT NULL ORDER BY revision DESC LIMIT 1").first<{ revision: number }>(),
    loadProjection(db, snapshot),
  ]);
  const previous = detection?.revision ?? null;
  if ((lastPromoted?.revision ?? 0) >= revision) return;
  const continuous = previous != null && previous === lastPromoted?.revision;
  const priorOpen = continuous
    ? (await db.prepare("SELECT component_id AS id, episode_revision AS episode FROM status_push_component_state")
      .all<{ id: string; episode: number | null }>()).results
    : [];
  const armed = new Set(priorOpen.filter(({ episode }) => episode == null).map(({ id }) => id));
  const newlyDown = projection.filter(({ id, state }) => armed.has(id) && isOutage(state)).map(({ name }) => name);
  const serialized = JSON.stringify(projection.map(({ id, state }) => ({ id, state, episode: isOutage(state) ? revision : null })));
  const guard = `EXISTS (SELECT 1 FROM status_snapshot_revisions WHERE revision = ? AND promoted_at IS NULL)
    AND (SELECT revision FROM status_push_detection WHERE slot = 1) IS ?`;
  const guardValues = [revision, previous];
  const createdAt = at.toISOString();
  const statements: StorageStatement[] = [];
  if (newlyDown.length) {
    const { title, body } = alertMessage(snapshot, newlyDown);
    // Use the cache candidate's time so a failed database acknowledgement cannot include later subscribers.
    const openedAt = snapshot.generatedAt;
    statements.push(db.prepare(`INSERT INTO status_push_events (revision, created_at, expires_at, title, body, subscriber_watermark)
      SELECT ?, ?, ?, ?, ?, COALESCE((SELECT MAX(id) FROM status_push_subscriptions WHERE subscribed_at < ?), 0)
      WHERE ${guard} ON CONFLICT(revision) DO NOTHING`)
      .bind(revision, openedAt, asIso(Date.parse(openedAt) + validityMs), title, body, openedAt, ...guardValues));
  }
  statements.push(
    db.prepare(`DELETE FROM status_push_component_state WHERE ${guard} AND (? = 0 OR NOT EXISTS (
      SELECT 1 FROM json_each(?) WHERE json_extract(value, '$.id') = component_id
    ))`).bind(...guardValues, Number(continuous), serialized),
    db.prepare(`INSERT INTO status_push_component_state (component_id, last_state, episode_revision)
      SELECT json_extract(value, '$.id'), json_extract(value, '$.state'), json_extract(value, '$.episode')
      FROM json_each(?) WHERE json_extract(value, '$.state') IS NOT NULL AND ${guard}
      ON CONFLICT(component_id) DO UPDATE SET last_state = excluded.last_state,
        episode_revision = CASE WHEN excluded.episode_revision IS NULL THEN NULL
          ELSE COALESCE(status_push_component_state.episode_revision, excluded.episode_revision) END`)
      .bind(serialized, ...guardValues),
    db.prepare(`INSERT INTO status_push_detection (slot, revision) SELECT 1, ? WHERE ${guard}
      ON CONFLICT(slot) DO UPDATE SET revision = excluded.revision`).bind(revision, ...guardValues),
    db.prepare(`UPDATE status_snapshot_revisions SET promoted_at = ? WHERE revision <= ? AND promoted_at IS NULL
      AND (SELECT revision FROM status_push_detection WHERE slot = 1) = ?`).bind(createdAt, revision, revision),
    db.prepare(`DELETE FROM status_push_events WHERE revision IN (
      SELECT revision FROM status_push_events WHERE expires_at < ? ORDER BY expires_at LIMIT 100
    )`).bind(asIso(at.getTime() - retentionMs)),
  );
  await db.batch(statements);
}

const retriable = `d.state = 'pending' AND d.attempts < ${maxAttempts}`;
const due = `${retriable} AND d.next_attempt_at <= ? AND (d.lease_expires_at IS NULL OR d.lease_expires_at <= ?)`;

export async function nextPushAt(db: StorageAdapter, now = new Date()): Promise<number | null> {
  const at = now.toISOString();
  const row = await db.prepare(`SELECT MIN(ready_at) AS releaseAt FROM (
    SELECT ? AS ready_at FROM status_push_events WHERE expires_at > ? AND scan_cursor < subscriber_watermark
    UNION ALL
    SELECT MAX(d.next_attempt_at, COALESCE(d.lease_expires_at, d.next_attempt_at)) AS ready_at
    FROM status_push_deliveries d JOIN status_push_events e ON e.revision = d.event_revision
    WHERE ${retriable} AND e.expires_at > ? AND ready_at < e.expires_at
  )`).bind(at, at, at).first<{ releaseAt: string | null }>();
  return row?.releaseAt ? Date.parse(row.releaseAt) : null;
}

async function expandEvent(db: StorageAdapter, revision: number, at: string): Promise<void> {
  const eligibleSubscriptions = `SELECT s.id FROM status_push_subscriptions s
    WHERE s.id > e.scan_cursor AND s.id <= e.subscriber_watermark AND s.subscribed_at < e.created_at
    ORDER BY s.id LIMIT ${batchSize}`;
  await db.batch([
    db.prepare(`INSERT INTO status_push_deliveries (event_revision, subscription_id, next_attempt_at)
      SELECT e.revision, s.id, ? FROM status_push_events e JOIN status_push_subscriptions s
        ON s.id IN (${eligibleSubscriptions})
      WHERE e.revision = ? AND e.expires_at > ? ON CONFLICT(event_revision, subscription_id) DO NOTHING`)
      .bind(at, revision, at),
    db.prepare(`UPDATE status_push_events AS e SET scan_cursor = COALESCE(
      (SELECT MAX(id) FROM (${eligibleSubscriptions})), e.subscriber_watermark
    ) WHERE e.revision = ? AND e.expires_at > ?`).bind(revision, at),
  ]);
}

async function finishDelivery(
  db: StorageAdapter, event: Broadcast, id: number, lease: string, result: DeliveryResult, attempts: number, finished: Date, subscription: Subscription | null,
) {
  const delay = retryDelaysMs[attempts - 1];
  const retryAt = delay == null ? null : asIso(finished.getTime() + delay);
  const retry = result === "retry" && retryAt != null && retryAt < event.expiresAt;
  const state = retry ? "pending" : result === "retry" ? "rejected" : result;
  const update = db.prepare(`UPDATE status_push_deliveries SET state = ?, next_attempt_at = ?, lease_id = NULL, lease_expires_at = NULL
    WHERE event_revision = ? AND subscription_id = ? AND lease_id = ?`)
    .bind(state, retry ? retryAt : finished.toISOString(), event.revision, id, lease);
  if (result === "expired" && subscription) {
    await db.batch([
      db.prepare(`DELETE FROM status_push_subscriptions WHERE id = ? AND endpoint = ? AND p256dh = ? AND auth = ?
        AND EXISTS (SELECT 1 FROM status_push_deliveries WHERE event_revision = ? AND subscription_id = ? AND lease_id = ?)`)
        .bind(id, subscription.endpoint, subscription.p256dh, subscription.auth, event.revision, id, lease),
      update,
    ]);
  } else {
    await update.run();
  }
}

async function deliver(
  db: StorageAdapter, vapid: PushVapid, event: Broadcast, id: number, clock: () => Date,
) {
  const now = clock();
  const at = now.toISOString();
  if (now.getTime() >= Date.parse(event.expiresAt)) return;
  const lease = crypto.randomUUID();
  const claim = await db.prepare(`UPDATE status_push_deliveries AS d
    SET attempts = attempts + 1, lease_id = ?, lease_expires_at = ?
    WHERE d.event_revision = ? AND d.subscription_id = ? AND ${due}
    RETURNING attempts`).bind(lease, asIso(now.getTime() + leaseMs), event.revision, id, at, at).first<{ attempts: number }>();
  if (!claim) return;
  const subscription = await db.prepare("SELECT endpoint, p256dh, auth FROM status_push_subscriptions WHERE id = ?")
    .bind(id).first<Subscription>();
  const ttlSeconds = Math.floor((Date.parse(event.expiresAt) - clock().getTime()) / 1000);
  const topic = `status-outage-${event.revision.toString(36)}`;
  const result = subscription && ttlSeconds > 0
    ? await sendWebPush(vapid, subscription, { title: event.title, body: event.body, tag: topic }, { ttlSeconds, topic }).catch(() => "retry" as const)
    : "skipped";
  await finishDelivery(db, event, id, lease, result, claim.attempts, clock(), subscription);
}

/** Drain one bounded set of deliveries and return the earliest persisted continuation time. */
export async function drainPendingPush(env: PushEnv, clock = () => new Date()): Promise<number | null> {
  const vapid = getPushVapid(env);
  if (!vapid) return null;
  const db = env.STATUS_DB;
  const now = clock();
  const at = now.toISOString();
  const event = await db.prepare(`SELECT e.revision, e.title, e.body, e.expires_at AS expiresAt FROM status_push_events e
    WHERE e.expires_at > ? AND (e.scan_cursor < e.subscriber_watermark OR EXISTS (
      SELECT 1 FROM status_push_deliveries d WHERE d.event_revision = e.revision AND ${due}
    )) ORDER BY e.revision LIMIT 1`).bind(at, at, at).first<Broadcast>();
  if (!event) return nextPushAt(db, now);
  await expandEvent(db, event.revision, at);
  const deliveries = await db.prepare(`SELECT d.subscription_id AS subscriptionId FROM status_push_deliveries d
    WHERE d.event_revision = ? AND ${due} ORDER BY d.next_attempt_at, d.subscription_id LIMIT ?`)
    .bind(event.revision, at, at, batchSize).all<Delivery>();
  await Promise.all(deliveries.results.map(({ subscriptionId }) => deliver(db, vapid, event, subscriptionId, clock)));
  return nextPushAt(db, clock());
}
