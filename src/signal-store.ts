import type { SignalMode, StatusState } from "./contracts";
import { observedSeconds } from "./metrics";
import type { ProbeResult } from "./probes";
import type { StorageAdapter, StorageStatement } from "./core/adapters";
import {
  DEFAULT_SOURCE_FRESHNESS_SECONDS, SIGNAL_SEVERITY, currentSignalState, rollupConfirmedDay,
  type EffectiveTransition, type SignalModeBoundary, type SourceCoverage, type Timeline, type TimedWindow,
} from "./signal-timeline";

type Component = {
  id: string; slug: string; signal_mode: SignalMode; activated_at: string; created_at: string;
  signal_v2_since: string | null; failure_threshold: number; recovery_threshold: number; cooldown_seconds: number;
};
type Head = {
  version: string; observed_at: string; state: StatusState | null; state_changed_at: string | null;
  failures: number; successes: number; failure_state: StatusState | null; valid_until: string;
};
type IngestResult = { accepted: boolean; duplicate: boolean; automaticStateChanged: boolean };
const rejected: IngestResult = { accepted: false, duplicate: false, automaticStateChanged: false };
const recorded = (duplicate: boolean, automaticStateChanged = false): IngestResult => ({ accepted: true, duplicate, automaticStateChanged });
const iso = (value: string): string | null => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};
const until = (at: string, seconds = DEFAULT_SOURCE_FRESHNESS_SECONDS) => {
  const time = new Date(Date.parse(at) + seconds * 1000);
  return Number.isFinite(time.getTime()) && seconds > 0 ? time.toISOString() : null;
};

async function findComponent(db: StorageAdapter, slug: string): Promise<Component | null> {
  return db.prepare(`SELECT c.* FROM status_components c WHERE c.active = 1 AND
    (c.slug = ? OR c.id = (SELECT component_id FROM status_component_slug_aliases WHERE legacy_slug = ?))
    ORDER BY (c.slug = ?) DESC LIMIT 1`).bind(slug, slug, slug).first<Component>();
}

function markSignalV2(db: StorageAdapter, id: string, at: string) {
  return db.prepare(`UPDATE status_components SET signal_v2_since = ?
    WHERE id = ? AND signal_v2_since IS NULL`).bind(at, id);
}

function freshState(component: Component, observed: StatusState, at: string, previous: Head | null) {
  const fresh = previous && at <= previous.valid_until ? previous : null;
  const failed = observed !== "OPERATIONAL";
  const failureThreshold = Math.max(1, component.failure_threshold);
  const recoveryThreshold = Math.max(1, component.recovery_threshold);
  const failures = failed ? Math.min(failureThreshold, (fresh?.failures ?? 0) + 1) : 0;
  const successes = failed ? 0 : Math.min(recoveryThreshold, (fresh?.successes ?? 0) + 1);
  const failureState = failed && fresh?.failure_state && SIGNAL_SEVERITY[fresh.failure_state] > SIGNAL_SEVERITY[observed]
    ? fresh.failure_state : failed ? observed : null;
  const previousState = fresh?.state ?? null;
  const canTransition = !fresh?.state_changed_at || Date.parse(at) - Date.parse(fresh.state_changed_at) >= component.cooldown_seconds * 1000;
  let state = previousState;
  if (canTransition && failures >= failureThreshold) state = failureState;
  if (canTransition && successes >= recoveryThreshold) state = "OPERATIONAL";
  return {
    failures, successes, failureState, state,
    stateChangedAt: state === previousState ? fresh?.state_changed_at ?? null : at,
    // Restart transitions at the first check after a gap, even while the outcome is unknown.
    needsTransition: !fresh || state !== previousState,
  };
}

export async function recordSyntheticSignal(db: StorageAdapter, input: {
  componentSlug: string; state: StatusState; observedAt: string;
  latencyMs?: number | null; fingerprint?: string | null; freshnessSeconds?: number; reason?: ProbeResult["reason"];
}): Promise<IngestResult> {
  const at = iso(input.observedAt);
  if (!at) return rejected;
  const component = await findComponent(db, input.componentSlug);
  if (!component || !["SYNTHETIC", "COMPOSITE"].includes(component.signal_mode) || at < (component.activated_at || component.created_at)) return rejected;
  const validUntil = until(at, input.freshnessSeconds);
  if (!validUntil || validUntil <= at) return rejected;
  const fingerprint = input.fingerprint ?? `SYNTHETIC:${at}`;
  const readRaw = () => db.prepare(`SELECT id FROM status_probe_results
    WHERE component_id = ? AND source = 'SYNTHETIC' AND fingerprint = ?`).bind(component.id, fingerprint).first<{ id: string }>();
  const id = crypto.randomUUID();
  const rawValues = [id, component.id, input.state, at, input.latencyMs ?? null, fingerprint, JSON.stringify({ reason: input.reason })];
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const previous = await db.prepare("SELECT * FROM status_signal_heads WHERE component_id = ?").bind(component.id).first<Head>();
    if (previous && at <= previous.observed_at) {
      // Keep diagnostics for late checks without revising the confirmed timeline.
      const result = await db.prepare(`INSERT INTO status_probe_results
        (id, component_id, source, observed_state, observed_at, latency_ms, fingerprint, metadata_json)
        VALUES (?, ?, 'SYNTHETIC', ?, ?, ?, ?, ?) ON CONFLICT(component_id, source, fingerprint) DO NOTHING`).bind(...rawValues).run();
      return recorded(result.meta?.changes === 0);
    }
    const next = freshState(component, input.state, at, previous);
    const statements = [
      db.prepare(`INSERT INTO status_probe_results
        (id, component_id, source, observed_state, observed_at, latency_ms, fingerprint, metadata_json)
        SELECT ?, ?, 'SYNTHETIC', ?, ?, ?, ?, ? WHERE
        (SELECT version FROM status_signal_heads WHERE component_id = ?) IS ?
        ON CONFLICT(component_id, source, fingerprint) DO NOTHING`).bind(...rawValues, component.id, previous?.version ?? null),
      db.prepare(`INSERT INTO status_signal_heads
        (component_id, version, observed_at, state, state_changed_at, failures, successes, failure_state, valid_until)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM status_probe_results WHERE id = ?)
        ON CONFLICT(component_id) DO UPDATE SET version = excluded.version, observed_at = excluded.observed_at,
          state = excluded.state, state_changed_at = excluded.state_changed_at, failures = excluded.failures,
          successes = excluded.successes, failure_state = excluded.failure_state, valid_until = excluded.valid_until`)
        .bind(component.id, id, at, next.state, next.stateChangedAt, next.failures, next.successes, next.failureState, validUntil, id),
      db.prepare(`INSERT INTO status_source_coverage (component_id, source_key, confirmed_from, valid_until)
        SELECT ?, 'SYNTHETIC', ?, ? WHERE EXISTS (SELECT 1 FROM status_probe_results WHERE id = ?)
        ON CONFLICT(component_id, source_key, confirmed_from) DO NOTHING`).bind(component.id, at, validUntil, id),
      db.prepare(`UPDATE status_components SET signal_v2_since = ? WHERE id = ? AND signal_v2_since IS NULL
        AND EXISTS (SELECT 1 FROM status_probe_results WHERE id = ?)`).bind(at, component.id, id),
    ];
    if (next.needsTransition) statements.push(db.prepare(`INSERT INTO status_effective_transitions (component_id, source_key, effective_at, state)
      SELECT ?, 'SYNTHETIC', ?, ? WHERE EXISTS (SELECT 1 FROM status_probe_results WHERE id = ?)
      ON CONFLICT(component_id, source_key, effective_at) DO NOTHING`).bind(component.id, at, next.state ?? "UNKNOWN", id));
    await db.batch(statements);
    const raw = await readRaw();
    if (raw) return recorded(raw.id !== id, raw.id === id && next.state !== (previous?.state ?? null));
  }
  throw new Error("Concurrent signal observations could not be committed");
}

const alertStateSql = `COALESCE((
  SELECT state FROM status_alert_occurrences WHERE component_id = ? AND resolved_at IS NULL
  ORDER BY CASE state WHEN 'MAJOR_OUTAGE' THEN 3 WHEN 'PARTIAL_OUTAGE' THEN 2 WHEN 'DEGRADED' THEN 1 ELSE 0 END DESC
  LIMIT 1
), 'OPERATIONAL')`;

function alertTransition(db: StorageAdapter, id: string, at: string, eventId: string | null) {
  return db.prepare(`INSERT INTO status_effective_transitions (component_id, source_key, effective_at, state)
    SELECT ?, 'ALERTMANAGER', latest.effective_at, latest.state FROM (
      SELECT ${alertStateSql} AS state, MAX(?,
        COALESCE((SELECT MAX(accepted_at) FROM status_signal_events WHERE component_id = ?), ?),
        COALESCE((SELECT MAX(effective_at) FROM status_effective_transitions WHERE component_id = ? AND source_key = 'ALERTMANAGER'), ?)
      ) AS effective_at
    ) latest
    WHERE (? IS NULL OR EXISTS (SELECT 1 FROM status_signal_events WHERE id = ?))
      AND latest.state IS NOT (SELECT state FROM status_effective_transitions
        WHERE component_id = ? AND source_key = 'ALERTMANAGER' ORDER BY effective_at DESC LIMIT 1)
    ON CONFLICT(component_id, source_key, effective_at) DO UPDATE SET state = excluded.state`)
    .bind(id, id, at, id, at, id, at, eventId, eventId, id);
}

export async function confirmSignalCoverage(db: StorageAdapter, input: {
  componentSlug: string; source: "ALERTMANAGER" | "MANUAL"; confirmedAt: string; validUntil: string;
}, audit?: StorageStatement): Promise<boolean> {
  const at = iso(input.confirmedAt);
  const validUntil = iso(input.validUntil);
  if (!at || !validUntil || validUntil <= at) return false;
  const component = await findComponent(db, input.componentSlug);
  if (!component || at < (component.activated_at || component.created_at)) return false;
  if (component.signal_mode !== input.source && !(component.signal_mode === "COMPOSITE" && input.source === "ALERTMANAGER")) return false;
  const states = input.source === "ALERTMANAGER" ? alertTransition(db, component.id, at, null) : db.prepare(`
    INSERT INTO status_effective_transitions (component_id, source_key, effective_at, state)
    SELECT ?, 'MANUAL', ?, 'OPERATIONAL'
    WHERE NOT EXISTS (SELECT 1 FROM status_effective_transitions WHERE component_id = ? AND source_key = 'MANUAL' AND effective_at <= ?)
    ON CONFLICT(component_id, source_key, effective_at) DO NOTHING`).bind(component.id, at, component.id, at);
  await db.batch([
    markSignalV2(db, component.id, at),
    db.prepare(`INSERT INTO status_source_coverage (component_id, source_key, confirmed_from, valid_until)
      VALUES (?, ?, ?, ?) ON CONFLICT(component_id, source_key, confirmed_from) DO NOTHING`).bind(component.id, input.source, at, validUntil),
    states,
    ...(audit ? [audit] : []),
  ]);
  return true;
}

export type AlertOccurrenceInput = {
  componentSlug: string; sourceKey: string; occurrenceId: string; fingerprint: string; startedAt: string;
  observedAt: string; transition: "firing" | "resolved"; state: StatusState; receivedAt?: string; freshnessSeconds?: number;
};
const identifier = (value: string) => value.trim().length > 0 && value.length <= 256;

export async function ingestAlertOccurrence(db: StorageAdapter, input: AlertOccurrenceInput): Promise<IngestResult> {
  const startedAt = iso(input.startedAt);
  const observedAt = iso(input.observedAt);
  const at = input.receivedAt == null ? new Date().toISOString() : iso(input.receivedAt);
  if (!startedAt || !observedAt || !at || observedAt < startedAt || !identifier(input.sourceKey) || !identifier(input.occurrenceId) || !identifier(input.fingerprint)) return rejected;
  if (input.transition === "firing" && !["DEGRADED", "PARTIAL_OUTAGE", "MAJOR_OUTAGE"].includes(input.state)) return rejected;
  const component = await findComponent(db, input.componentSlug);
  if (!component || !["ALERTMANAGER", "COMPOSITE"].includes(component.signal_mode) || at < (component.activated_at || component.created_at)) return rejected;
  const eventId = crypto.randomUUID();
  const resolvedAt = input.transition === "resolved" ? observedAt : null;
  const validUntil = until(at, input.freshnessSeconds);
  if (!validUntil || validUntil <= at) return rejected;
  const previous = await lastAlertState(db, component.id);
  await db.batch([
    db.prepare(`INSERT INTO status_signal_events (id, component_id, source_key, occurrence_id, transition, event_at, accepted_at)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM status_alert_occurrences
        WHERE component_id = ? AND source_key = ? AND occurrence_id = ? AND (fingerprint != ? OR started_at != ?))
      ON CONFLICT(component_id, source_key, occurrence_id, transition) DO NOTHING`)
      .bind(eventId, component.id, input.sourceKey, input.occurrenceId, input.transition, observedAt, at,
        component.id, input.sourceKey, input.occurrenceId, input.fingerprint, startedAt),
    db.prepare(`INSERT INTO status_alert_occurrences
      (component_id, source_key, occurrence_id, fingerprint, started_at, resolved_at, state, last_event_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM status_signal_events WHERE id = ?)
      ON CONFLICT(component_id, source_key, occurrence_id) DO UPDATE SET
        resolved_at = excluded.resolved_at, state = excluded.state, last_event_at = excluded.last_event_at
      WHERE excluded.fingerprint = status_alert_occurrences.fingerprint
        AND excluded.started_at = status_alert_occurrences.started_at
        AND status_alert_occurrences.resolved_at IS NULL
        AND (excluded.last_event_at > status_alert_occurrences.last_event_at OR
          (excluded.last_event_at = status_alert_occurrences.last_event_at AND excluded.resolved_at IS NOT NULL))`)
      .bind(component.id, input.sourceKey, input.occurrenceId, input.fingerprint, startedAt, resolvedAt, input.state, observedAt, eventId),
    db.prepare(`INSERT INTO status_source_coverage (component_id, source_key, confirmed_from, valid_until)
      SELECT ?, 'ALERTMANAGER_FAILURE', ?, ? WHERE ? = 'firing'
        AND EXISTS (SELECT 1 FROM status_signal_events WHERE id = ?)
        AND EXISTS (SELECT 1 FROM status_alert_occurrences WHERE component_id = ? AND source_key = ? AND occurrence_id = ?
          AND resolved_at IS NULL AND last_event_at = ?)
      ON CONFLICT(component_id, source_key, confirmed_from) DO NOTHING`)
      .bind(component.id, at, validUntil, input.transition, eventId, component.id, input.sourceKey, input.occurrenceId, observedAt),
    db.prepare(`UPDATE status_components SET signal_v2_since = ? WHERE id = ? AND signal_v2_since IS NULL
      AND EXISTS (SELECT 1 FROM status_signal_events WHERE id = ?)`).bind(at, component.id, eventId),
    alertTransition(db, component.id, at, eventId),
  ]);
  const inserted = await db.prepare("SELECT id FROM status_signal_events WHERE id = ?").bind(eventId).first<{ id: string }>();
  if (!inserted) {
    const known = await db.prepare(`SELECT occurrence_id FROM status_alert_occurrences
      WHERE component_id = ? AND source_key = ? AND occurrence_id = ? AND fingerprint = ? AND started_at = ?`)
      .bind(component.id, input.sourceKey, input.occurrenceId, input.fingerprint, startedAt).first();
    return known ? recorded(true) : rejected;
  }
  return recorded(false, previous !== await lastAlertState(db, component.id));
}

async function lastAlertState(db: StorageAdapter, id: string) {
  return (await db.prepare(`SELECT state FROM status_effective_transitions WHERE component_id = ?
    AND source_key = 'ALERTMANAGER' ORDER BY effective_at DESC LIMIT 1`).bind(id).first<{ state: StatusState }>())?.state ?? null;
}

async function loadTimelines(db: StorageAdapter, from: string, to: string, historical: boolean) {
  const [components, modes, coverage, transitions, overrides, maintenances] = await Promise.all([
    db.prepare(`SELECT * FROM status_components WHERE active = 1`).all<Component>(),
    db.prepare(`SELECT t.component_id AS id, t.signal_mode AS mode, t.effective_at AS effectiveAt
      FROM status_component_signal_modes t WHERE t.effective_at <= ?
      AND (t.effective_at >= ? OR t.effective_at = (SELECT MAX(previous.effective_at) FROM status_component_signal_modes previous
        WHERE previous.component_id = t.component_id AND previous.effective_at < ?))`)
      .bind(to, from, from).all<SignalModeBoundary & { id: string }>(),
    db.prepare(`SELECT component_id AS id, source_key AS sourceKey, confirmed_from AS confirmedFrom, valid_until AS validUntil
      FROM status_source_coverage WHERE confirmed_from <= ? AND valid_until > ?`).bind(to, from).all<SourceCoverage & { id: string }>(),
    db.prepare(`SELECT t.component_id AS id, t.source_key AS sourceKey, t.effective_at AS effectiveAt,
      NULLIF(t.state, 'UNKNOWN') AS state FROM status_effective_transitions t WHERE t.effective_at <= ?
      AND (t.effective_at >= ? OR t.effective_at = (SELECT MAX(previous.effective_at) FROM status_effective_transitions previous
        WHERE previous.component_id = t.component_id AND previous.source_key = t.source_key AND previous.effective_at < ?))`)
      .bind(to, from, from).all<EffectiveTransition & { id: string }>(),
    historical ? db.prepare(`SELECT component_id AS id, state, created_at AS startsAt,
      MIN(expires_at, COALESCE(expired_at, expires_at)) AS endsAt FROM status_overrides
      WHERE created_at <= ? AND MIN(expires_at, COALESCE(expired_at, expires_at)) > ?`)
      .bind(to, from).all<TimedWindow & { id: string; state: StatusState }>() : { results: [] },
    historical ? db.prepare(`SELECT mc.component_id AS id, m.starts_at AS startsAt, m.ends_at AS endsAt
      FROM status_maintenances m JOIN status_maintenance_components mc ON mc.maintenance_id = m.id
      WHERE m.published = 1 AND m.state != 'CANCELLED' AND m.starts_at <= ? AND m.ends_at > ?`)
      .bind(to, from).all<TimedWindow & { id: string }>() : { results: [] },
  ]);
  return components.results.map((component) => ({
    id: component.id, slug: component.slug,
    timeline: {
      mode: component.signal_mode,
      modeHistory: modes.results.filter((item) => item.id === component.id),
      activatedAt: component.activated_at || component.created_at,
      evidenceFrom: component.signal_v2_since ?? "9999-12-31T23:59:59.999Z",
      coverage: coverage.results.filter((item) => item.id === component.id),
      transitions: transitions.results.filter((item) => item.id === component.id),
      overrides: overrides.results.filter((item) => item.id === component.id),
      maintenances: maintenances.results.filter((item) => item.id === component.id),
    } satisfies Timeline,
  }));
}

export async function loadCurrentSignals(db: StorageAdapter, at: Date) {
  const now = at.toISOString();
  return new Map((await loadTimelines(db, now, now, false)).map(({ id, timeline }) => [id, currentSignalState(timeline, at)]));
}

export async function rollupCurrentConfirmedDay(db: StorageAdapter, now: Date): Promise<void> {
  const at = now.toISOString();
  const day = at.slice(0, 10);
  const yesterday = new Date(Date.parse(`${day}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);
  await db.prepare("UPDATE status_components SET signal_v2_since = ? WHERE active = 1 AND signal_v2_since IS NULL").bind(at).run();
  const timelines = await loadTimelines(db, `${yesterday}T00:00:00.000Z`, at, true);
  const statements: StorageStatement[] = [];
  for (const { id, slug, timeline } of timelines) {
    const days = timeline.evidenceFrom.slice(0, 10) <= yesterday ? [yesterday, day] : [day];
    for (const date of days) {
      const rollup = rollupConfirmedDay({ ...timeline, componentSlug: slug, day: date, now });
      const dayStart = Date.parse(`${date}T00:00:00.000Z`);
      const activeFrom = Math.max(dayStart, Date.parse(timeline.activatedAt));
      const activeSeconds = 86_400 - Math.floor((activeFrom - dayStart) / 1000);
      const observed = observedSeconds(rollup);
      const reconstructable = date < day && activeSeconds > 0 && observed === activeSeconds &&
        Date.parse(timeline.evidenceFrom) <= activeFrom;
      const elapsed = observed + rollup.unknownSeconds;
      statements.push(db.prepare(`INSERT INTO status_daily_rollups
        (component_id, day, operational_seconds, degraded_seconds, outage_seconds, maintenance_seconds, unknown_seconds, uptime_percent, policy_version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'v2')
        ON CONFLICT(component_id, day) DO UPDATE SET operational_seconds = excluded.operational_seconds,
          degraded_seconds = excluded.degraded_seconds, outage_seconds = excluded.outage_seconds,
          maintenance_seconds = excluded.maintenance_seconds, unknown_seconds = excluded.unknown_seconds,
          uptime_percent = excluded.uptime_percent, policy_version = excluded.policy_version
        WHERE ((status_daily_rollups.policy_version = 'v2' AND
          operational_seconds + degraded_seconds + outage_seconds + maintenance_seconds + unknown_seconds <= ?)
          OR (status_daily_rollups.policy_version = 'v1' AND ? = 1))
          AND (operational_seconds, degraded_seconds, outage_seconds, maintenance_seconds, unknown_seconds, uptime_percent, policy_version)
            IS NOT (excluded.operational_seconds, excluded.degraded_seconds, excluded.outage_seconds, excluded.maintenance_seconds,
              excluded.unknown_seconds, excluded.uptime_percent, excluded.policy_version)`)
        .bind(id, date, rollup.operationalSeconds, rollup.degradedSeconds, rollup.outageSeconds,
          rollup.maintenanceSeconds, rollup.unknownSeconds, rollup.uptimePercent, elapsed, Number(reconstructable)));
    }
  }
  if (statements.length) await db.batch(statements);
}
