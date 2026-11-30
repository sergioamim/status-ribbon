import type {
  DailyRollup, MaintenanceState, PublicBrand, PublicComponentGroup, PublicHistoryEvent, PublicIncident, PublicMaintenance, PublicStatusSnapshot, SignalMode, StatusComponent, StatusState,
} from "./contracts";
import { STATUS_STATES } from "./contracts";
import {
  UPTIME_POLICY_VERSION,
  canTransitionIncident,
  canTransitionMaintenance,
  deriveAutomaticTransition,
  deriveGlobalState,
  effectiveState,
  rollupDay,
} from "./domain";
import { executeProbe, type ProbeResult } from "./probes";
import type { UptimePolicy } from "./metrics";
import { loadCurrentSignals, recordSyntheticSignal, rollupCurrentConfirmedDay } from "./signal-store";

import type { SnapshotCacheAdapter, StorageAdapter, StorageStatement } from "./core/adapters";
import { readSiteSettings, type StatusConfig } from "./core/config";
import { sanitizePublicSnapshot } from "./public-model";

export type D1PreparedStatement = StorageStatement;
export type D1Database = StorageAdapter;
export type KvNamespace = SnapshotCacheAdapter;
type PublicationNamespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
};

export type RateLimitBinding = { limit(options: { key: string }): Promise<{ success: boolean }> };

export interface Env {
  STATUS_DB: D1Database;
  STATUS_SNAPSHOTS: KvNamespace;
  ASSETS: { fetch(request: Request): Promise<Response> };
  STATUS_INGESTION_SECRET?: string;
  STATUS_BOOTSTRAP_TOKEN?: string;
  STATUS_PREVIEW_ACCESS_TOKEN?: string;
  STATUS_LOCAL_BOOTSTRAP?: string;
  STATUS_TOTP_ENCRYPTION_KEY?: string;
  STATUS_WEB_PUSH_VAPID?: string;
  STATUS_CONFIG?: string;
  STATUS_PUBLICATION?: PublicationNamespace;
  STATUS_PUBLIC_RATE_LIMIT?: RateLimitBinding;
  STATUS_INGEST_RATE_LIMIT?: RateLimitBinding;
  STATUS_PROPAGATION_TARGET_SECONDS?: string;
  STATUS_UPTIME_POLICY?: "v1" | "v2";
  STATUS_PROBE_FETCH?: typeof fetch;
  STATUS_PROBE_ALLOWLIST?: string | string[];
  STATUS_ALERT_COMPONENT_MAP?: string;
  STATUS_STALENESS_SECONDS?: string;
  STATUS_RAW_RETENTION_DAYS?: string;
  STATUS_PUBLIC_INDEXING?: "index" | "noindex";
}

type ComponentRow = {
  id: string; slug: string; name: string; description: string; display_order: number; signal_mode: SignalMode;
  automatic_state: StatusState; active: number; visible: number; override_state: StatusState | null;
  group_id?: string | null;
  override_expires_at: string | null; maintenance_state: MaintenanceState | null; maintenance_starts_at: string | null; maintenance_ends_at: string | null;
};
type OperationalComponentRow = {
  id: string;
  slug: string;
  signal_mode: SignalMode;
  automatic_state: StatusState;
  failure_threshold: number;
  recovery_threshold: number;
  cooldown_seconds: number;
  automatic_state_changed_at: string | null;
};
type MaintenanceRow = Omit<PublicMaintenance, "componentSlugs">;
const nowIso = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const changed = (result: { meta?: { changes?: number } }) => (result.meta?.changes ?? 1) > 0;

export class StatusValidationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly fieldErrors?: Record<string, string>,
  ) {
    super(message);
    this.name = "StatusValidationError";
  }
}

const STATUS_STATE_SET: ReadonlySet<string> = new Set(STATUS_STATES);

/** Rows seeded from YAML before the fix hold 'UNKNOWN', which is not a domain state. */
function validAutomaticState(value: string): StatusState {
  return STATUS_STATE_SET.has(value) ? value as StatusState : "OPERATIONAL";
}

function asComponent(row: ComponentRow, now: Date): StatusComponent {
  row = { ...row, automatic_state: validAutomaticState(row.automatic_state) };
  return {
    id: row.slug, slug: row.slug, name: row.name, description: row.description, order: row.display_order,
    signalMode: row.signal_mode, automaticState: row.automatic_state,
    effectiveState: effectiveState({
      automaticState: row.automatic_state,
      overrideState: row.override_state,
      overrideExpiresAt: row.override_expires_at,
      maintenanceState: row.maintenance_state,
      maintenanceStartsAt: row.maintenance_starts_at,
      maintenanceEndsAt: row.maintenance_ends_at,
      now,
    }),
    active: row.active === 1, visible: row.visible === 1, groupId: row.group_id ?? null,
  };
}

export async function createComponent(db: D1Database, actor: string, input: {
  slug: string; name: string; description: string; order: number; signalMode: SignalMode;
}): Promise<void> {
  const existing = await db.prepare("SELECT id FROM status_components WHERE slug = ?").bind(input.slug).first<{ id: string }>();
  if (existing) throw new StatusValidationError("SLUG_EXISTS", "Esse slug já está em uso.", { slug: "Esse slug já está em uso." });
  const orderInUse = await db.prepare("SELECT id FROM status_components WHERE display_order = ?").bind(input.order).first<{ id: string }>();
  if (orderInUse) throw new StatusValidationError("ORDER_EXISTS", "Essa posição já está em uso.", { order: "Escolha uma posição ainda disponível." });
  const id = uuid(); const at = nowIso();
  await db.batch([
    db.prepare(`INSERT INTO status_components (id, slug, name, description, display_order, signal_mode, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, input.slug, input.name, input.description, input.order, input.signalMode, at, at),
    db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, after_json, occurred_at)
      VALUES (?, ?, 'component.created', 'component', ?, ?, ?)`).bind(uuid(), actor, id, JSON.stringify(input), at),
  ]);
}

export type ComponentUpdateInput = {
  name: string;
  description: string;
  signalMode: SignalMode;
  active: boolean;
  visible: boolean;
};

export async function updateComponent(db: D1Database, actor: string, slug: string, input: ComponentUpdateInput): Promise<void> {
  const before = await db.prepare(`SELECT id, name, description, signal_mode AS signalMode, active, visible
    FROM status_components WHERE slug = ?`).bind(slug).first<Record<string, unknown>>();
  if (!before) throw new StatusValidationError("UNKNOWN_COMPONENT", "Componente público não encontrado.", { slug: "Componente não encontrado." });
  const at = nowIso();
  await db.batch([
    db.prepare(`UPDATE status_components SET name = ?, description = ?, signal_mode = ?, active = ?, visible = ?, updated_at = ? WHERE slug = ?`).bind(
      input.name, input.description, input.signalMode, input.active ? 1 : 0, input.visible ? 1 : 0, at, slug,
    ),
    db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, before_json, after_json, occurred_at)
      VALUES (?, ?, 'component.updated', 'component', ?, ?, ?, ?)`).bind(
      uuid(), actor, String(before.id), JSON.stringify(before), JSON.stringify(input), at,
    ),
  ]);
}

export async function reorderComponent(db: D1Database, actor: string, slug: string, requestedPosition: number): Promise<void> {
  const components = await db.prepare("SELECT id, slug FROM status_components ORDER BY display_order").all<{ id: string; slug: string }>();
  const moving = components.results.find((component) => component.slug === slug);
  if (!moving) throw new StatusValidationError("UNKNOWN_COMPONENT", "Componente público não encontrado.", { slug: "Componente não encontrado." });
  const remaining = components.results.filter((component) => component.slug !== slug);
  remaining.splice(Math.max(0, Math.min(remaining.length, requestedPosition - 1)), 0, moving);
  const at = nowIso();
  await db.batch([
    db.prepare("UPDATE status_components SET display_order = display_order + 10000").bind(),
    ...remaining.flatMap((component, index) => [
      db.prepare("UPDATE status_components SET display_order = ?, updated_at = ? WHERE id = ?").bind(index + 1, at, component.id),
      db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, after_json, occurred_at)
        VALUES (?, ?, 'component.reordered', 'component', ?, ?, ?)`).bind(uuid(), actor, component.id, JSON.stringify({ order: index + 1 }), at),
    ]),
  ]);
}

type IncidentCreateInput = {
  title: string;
  impact: StatusState;
  startedAt: string;
  componentSlugs: string[];
  message: string;
};

async function componentIdsForSlugs(db: D1Database, slugs: string[]): Promise<Array<{ id: string; slug: string }>> {
  const uniqueSlugs = [...new Set(slugs)];
  if (!uniqueSlugs.length) throw new StatusValidationError("COMPONENT_REQUIRED", "Selecione ao menos um componente.", { componentSlugs: "Selecione ao menos um componente." });
  const components = await Promise.all(uniqueSlugs.map(async (slug) => ({ slug, component: await db.prepare("SELECT id FROM status_components WHERE slug = ?").bind(slug).first<{ id: string }>() })));
  const missing = components.find((item) => !item.component);
  if (missing) throw new StatusValidationError("UNKNOWN_COMPONENT", "Um componente selecionado não existe.", { componentSlugs: `Componente inválido: ${missing.slug}.` });
  return components.map((item) => ({ id: item.component!.id, slug: item.slug }));
}

export async function createIncident(db: D1Database, actor: string, input: IncidentCreateInput): Promise<void> {
  const components = await componentIdsForSlugs(db, input.componentSlugs);
  const id = uuid(); const at = nowIso();
  await db.batch([
    db.prepare(`INSERT INTO status_incidents (id, title, impact, state, started_at, published, created_at, updated_at)
      VALUES (?, ?, ?, 'INVESTIGATING', ?, 1, ?, ?)`).bind(id, input.title, input.impact, input.startedAt, at, at),
    db.prepare(`INSERT INTO status_incident_updates (id, incident_id, stage, message, occurred_at, actor)
      VALUES (?, ?, 'INVESTIGATING', ?, ?, ?)`).bind(uuid(), id, input.message, input.startedAt, actor),
    ...components.map((component) => db.prepare("INSERT INTO status_incident_components (incident_id, component_id) VALUES (?, ?)").bind(id, component.id)),
    db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, after_json, occurred_at)
      VALUES (?, ?, 'incident.created', 'incident', ?, ?, ?)`).bind(uuid(), actor, id, JSON.stringify({ title: input.title, impact: input.impact, componentSlugs: components.map((component) => component.slug) }), at),
  ]);
}

export async function updateIncidentDetails(db: D1Database, actor: string, incidentId: string, input: Pick<IncidentCreateInput, "title" | "impact" | "componentSlugs">): Promise<void> {
  const incident = await db.prepare("SELECT id FROM status_incidents WHERE id = ?").bind(incidentId).first<{ id: string }>();
  if (!incident) throw new StatusValidationError("UNKNOWN_INCIDENT", "Incidente não encontrado.", { incidentId: "Incidente não encontrado." });
  const components = await componentIdsForSlugs(db, input.componentSlugs);
  const at = nowIso();
  await db.batch([
    db.prepare("UPDATE status_incidents SET title = ?, impact = ?, updated_at = ? WHERE id = ?").bind(input.title, input.impact, at, incidentId),
    db.prepare("DELETE FROM status_incident_components WHERE incident_id = ?").bind(incidentId),
    ...components.map((component) => db.prepare("INSERT INTO status_incident_components (incident_id, component_id) VALUES (?, ?)").bind(incidentId, component.id)),
    db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, after_json, occurred_at)
      VALUES (?, ?, 'incident.updated', 'incident', ?, ?, ?)`).bind(uuid(), actor, incidentId, JSON.stringify({ title: input.title, impact: input.impact, componentSlugs: components.map((component) => component.slug) }), at),
  ]);
}

export async function transitionIncident(db: D1Database, actor: string, incidentId: string, state: PublicIncident["state"], message: string, occurredAt: string): Promise<void> {
  const incident = await db.prepare("SELECT state FROM status_incidents WHERE id = ?").bind(incidentId).first<{ state: PublicIncident["state"] }>();
  if (!incident) throw new StatusValidationError("UNKNOWN_INCIDENT", "Incidente não encontrado.", { incidentId: "Incidente não encontrado." });
  if (!canTransitionIncident(incident.state, state)) throw new StatusValidationError("INVALID_INCIDENT_TRANSITION", "A transição de incidente não é permitida.", { state: "Escolha uma transição válida." });
  const date = new Date(occurredAt);
  if (!Number.isFinite(date.getTime())) throw new StatusValidationError("INVALID_INCIDENT_TIME", "Data inválida.", { occurredAt: "Informe uma data válida." });
  const timestamp = date.toISOString();
  const resolvedAt = state === "RESOLVED" ? timestamp : null;
  const updateId = uuid();
  const results = await db.batch([
    db.prepare(`UPDATE status_incidents SET state = ?, resolved_at = ?, updated_at = ? WHERE id = ? AND state = ?
      AND started_at <= ? AND NOT EXISTS (SELECT 1 FROM status_incident_updates WHERE incident_id = ? AND occurred_at > ?)`)
      .bind(state, resolvedAt, nowIso(), incidentId, incident.state, timestamp, incidentId, timestamp),
    db.prepare(`INSERT INTO status_incident_updates (id, incident_id, stage, message, occurred_at, actor)
      SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1`).bind(updateId, incidentId, state, message, timestamp, actor),
    db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, before_json, after_json, occurred_at)
      SELECT ?, ?, 'incident.transitioned', 'incident', ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM status_incident_updates WHERE id = ?)`)
      .bind(uuid(), actor, incidentId, JSON.stringify({ state: incident.state }), JSON.stringify({ state }), nowIso(), updateId),
  ]) as { meta?: { changes?: number } }[] | undefined;
  if (results?.[0]?.meta?.changes === 0) {
    throw new StatusValidationError("STALE_INCIDENT_TRANSITION", "A atualização precisa suceder a última transição do incidente.", { occurredAt: "Confira a data da última atualização." });
  }
}

type MaintenanceCreateInput = {
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  componentSlugs: string[];
};

export async function createMaintenance(db: D1Database, actor: string, input: MaintenanceCreateInput): Promise<void> {
  if (Date.parse(input.endsAt) <= Date.parse(input.startsAt)) throw new StatusValidationError("INVALID_WINDOW", "O fim deve ser posterior ao início.", { endsAt: "Informe um horário posterior ao início." });
  const components = await componentIdsForSlugs(db, input.componentSlugs);
  const id = uuid(); const at = nowIso();
  await db.batch([
    db.prepare(`INSERT INTO status_maintenances (id, title, description, state, starts_at, ends_at, published, created_at, updated_at)
      VALUES (?, ?, ?, 'SCHEDULED', ?, ?, 1, ?, ?)`).bind(id, input.title, input.description, input.startsAt, input.endsAt, at, at),
    ...components.map((component) => db.prepare("INSERT INTO status_maintenance_components (maintenance_id, component_id) VALUES (?, ?)").bind(id, component.id)),
    db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, after_json, occurred_at)
      VALUES (?, ?, 'maintenance.created', 'maintenance', ?, ?, ?)`).bind(uuid(), actor, id, JSON.stringify({ title: input.title, componentSlugs: components.map((component) => component.slug) }), at),
  ]);
}

export async function cancelMaintenance(db: D1Database, actor: string, maintenanceId: string): Promise<void> {
  const maintenance = await db.prepare("SELECT state FROM status_maintenances WHERE id = ?").bind(maintenanceId).first<{ state: PublicMaintenance["state"] }>();
  if (!maintenance) throw new StatusValidationError("UNKNOWN_MAINTENANCE", "Manutenção não encontrada.", { maintenanceId: "Manutenção não encontrada." });
  if (!canTransitionMaintenance(maintenance.state, "CANCELLED")) throw new StatusValidationError("INVALID_MAINTENANCE_TRANSITION", "Essa manutenção não pode mais ser cancelada.", { maintenanceId: "A manutenção não pode mais ser cancelada." });
  const at = nowIso();
  await db.batch([
    db.prepare("UPDATE status_maintenances SET state = 'CANCELLED', updated_at = ? WHERE id = ?").bind(at, maintenanceId),
    db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, before_json, after_json, occurred_at)
      VALUES (?, ?, 'maintenance.cancelled', 'maintenance', ?, ?, ?, ?)`).bind(uuid(), actor, maintenanceId, JSON.stringify({ state: maintenance.state }), JSON.stringify({ state: "CANCELLED" }), at),
  ]);
}

export async function expireOverride(db: D1Database, actor: string, overrideId: string): Promise<void> {
  const override = await db.prepare("SELECT state, reason FROM status_overrides WHERE id = ? AND expired_at IS NULL").bind(overrideId).first<{ state: StatusState; reason: string }>();
  if (!override) throw new StatusValidationError("UNKNOWN_OVERRIDE", "Override ativo não encontrado.", { overrideId: "Override ativo não encontrado." });
  const at = nowIso();
  await db.batch([
    db.prepare("UPDATE status_overrides SET expired_at = ? WHERE id = ?").bind(at, overrideId),
    db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, before_json, after_json, occurred_at)
      VALUES (?, ?, 'override.expired_manually', 'override', ?, ?, ?, ?)`).bind(uuid(), actor, overrideId, JSON.stringify(override), JSON.stringify({ expiredAt: at }), at),
  ]);
}

export type AdminBootstrap = {
  components: Array<{
    slug: string;
    name: string;
    description: string;
    order: number;
    signalMode: SignalMode;
    active: boolean;
    visible: boolean;
    automaticState: StatusState | "UNKNOWN";
    url: string | null;
    expectedContent: string | null;
    timeoutMs: number;
    degradedThresholdMs: number | null;
    failureThreshold: number;
    recoveryThreshold: number;
    cooldownSeconds: number;
    groupSlug: string | null;
    latencyMs: number | null;
    recentRollups: DailyRollup[];
  }>;
  groups: Array<{ slug: string; name: string; description: string; order: number; visible: boolean }>;
  incidents: PublicIncident[];
  maintenances: Array<MaintenanceRow & { componentSlugs: string[] }>;
  overrides: Array<{ id: string; componentSlug: string; state: StatusState; reason: string; expiresAt: string }>;
  audit: Array<{ id: string; actor: string; action: string; entityType: string; entityId: string; occurredAt: string }>;
};

export async function loadAdminIncident(db: D1Database, id: string): Promise<PublicIncident | null> {
  const row = await db.prepare(`SELECT id, title, impact, state, started_at AS startedAt, resolved_at AS resolvedAt,
    external_slug AS externalSlug, postmortem_markdown AS postmortemMarkdown FROM status_incidents WHERE id = ?`)
    .bind(id).first<PublicIncident>();
  if (!row) return null;
  const [links, updates] = await Promise.all([
    db.prepare(`SELECT c.slug FROM status_incident_components ic JOIN status_components c ON c.id = ic.component_id
      WHERE ic.incident_id = ? ORDER BY c.display_order`).bind(id).all<{ slug: string }>(),
    db.prepare(`SELECT stage, message, occurred_at AS occurredAt FROM status_incident_updates WHERE incident_id = ?
      ORDER BY occurred_at, id`).bind(id).all<PublicIncident["updates"][number]>(),
  ]);
  return { ...row, componentSlugs: links.results.map(({ slug }) => slug), updates: updates.results };
}

export async function loadAdminBootstrap(db: D1Database, policy: UptimePolicy = "v1", now = new Date()): Promise<AdminBootstrap> {
  const [components, groups, incidentRows, incidentLinks, updateRows, maintenanceRows, maintenanceLinks, overrides, audit, recentRollups, signals] = await Promise.all([
    db.prepare(`SELECT c.id, c.slug, c.name, c.description, c.display_order AS "order", c.signal_mode AS signalMode, c.active, c.visible,
      c.automatic_state AS automaticState, c.probe_url AS url, c.expected_content AS expectedContent, c.timeout_ms AS timeoutMs, c.degraded_threshold_ms AS degradedThresholdMs,
      c.failure_threshold AS failureThreshold, c.recovery_threshold AS recoveryThreshold, c.cooldown_seconds AS cooldownSeconds, g.slug AS groupSlug,
      (SELECT latency_ms FROM status_probe_results WHERE component_id = c.id AND source = 'SYNTHETIC' ORDER BY observed_at DESC LIMIT 1) AS latencyMs
      FROM status_components c LEFT JOIN status_component_groups g ON g.id = c.group_id ORDER BY c.display_order`).all<AdminBootstrap["components"][number] & { id: string }>(),
    db.prepare(`SELECT slug, name, description, display_order AS "order", visible FROM status_component_groups
      ORDER BY display_order, slug`).all<AdminBootstrap["groups"][number]>(),
    db.prepare(`SELECT id, title, impact, state, started_at AS startedAt, resolved_at AS resolvedAt, external_slug AS externalSlug,
      postmortem_markdown AS postmortemMarkdown FROM status_incidents ORDER BY started_at DESC, id LIMIT 50`).all<PublicIncident>(),
    db.prepare(`SELECT ic.incident_id AS entryId, c.slug FROM status_incident_components ic JOIN status_components c ON c.id = ic.component_id
      WHERE ic.incident_id IN (SELECT id FROM status_incidents ORDER BY started_at DESC, id LIMIT 50)
      ORDER BY c.display_order`).all<{ entryId: string; slug: string }>(),
    db.prepare(`SELECT incident_id AS entryId, stage, message, occurred_at AS occurredAt FROM status_incident_updates
      WHERE incident_id IN (SELECT id FROM status_incidents ORDER BY started_at DESC, id LIMIT 50)
      ORDER BY occurred_at, id`).all<PublicIncident["updates"][number] & { entryId: string }>(),
    db.prepare(`SELECT id, title, description, state, starts_at AS startsAt, ends_at AS endsAt
      FROM status_maintenances ORDER BY starts_at DESC, id LIMIT 50`).all<MaintenanceRow>(),
    db.prepare(`SELECT mc.maintenance_id AS entryId, c.slug FROM status_maintenance_components mc JOIN status_components c ON c.id = mc.component_id
      WHERE mc.maintenance_id IN (SELECT id FROM status_maintenances ORDER BY starts_at DESC, id LIMIT 50)
      ORDER BY c.display_order`).all<{ entryId: string; slug: string }>(),
    db.prepare(`SELECT o.id, c.slug AS componentSlug, o.state, o.reason, o.expires_at AS expiresAt FROM status_overrides o
      JOIN status_components c ON c.id = o.component_id WHERE o.expired_at IS NULL AND o.expires_at > ? ORDER BY o.expires_at`)
      .bind(nowIso()).all<AdminBootstrap["overrides"][number]>(),
    db.prepare(`SELECT id, actor, action, entity_type AS entityType, entity_id AS entityId, occurred_at AS occurredAt
      FROM status_audit_log ORDER BY occurred_at DESC LIMIT 100`).all<AdminBootstrap["audit"][number]>(),
    db.prepare(`SELECT c.slug AS entryId, r.day, r.operational_seconds AS operationalSeconds,
      r.degraded_seconds AS degradedSeconds, r.outage_seconds AS outageSeconds, r.maintenance_seconds AS maintenanceSeconds,
      r.unknown_seconds AS unknownSeconds, r.uptime_percent AS uptimePercent, r.policy_version AS policyVersion
      FROM status_daily_rollups r JOIN status_components c ON c.id = r.component_id
      WHERE r.day >= ? ORDER BY r.day ASC`).bind(new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10))
      .all<Omit<DailyRollup, "componentSlug"> & { entryId: string }>(),
    policy === "v2" ? loadCurrentSignals(db, now) : undefined,
  ]);
  const history = collectById(recentRollups.results);
  const incidentComponents = collectById(incidentLinks.results);
  const updates = collectById(updateRows.results);
  const maintenanceComponents = collectById(maintenanceLinks.results);
  return {
    components: components.results.map(({ id, ...component }) => ({ ...component,
      automaticState: signals ? (signals.get(id)?.automaticState ?? "UNKNOWN") : component.automaticState,
      active: Boolean(component.active), visible: Boolean(component.visible),
      recentRollups: (history.get(component.slug) ?? []).map(({ entryId, ...rollup }) => ({ ...rollup, componentSlug: entryId })) })),
    groups: groups.results.map(group => ({ ...group, visible: Boolean(group.visible) })),
    incidents: incidentRows.results.map(incident => ({
      ...incident, componentSlugs: (incidentComponents.get(incident.id) ?? []).map(({ slug }) => slug),
      updates: (updates.get(incident.id) ?? []).map(({ stage, message, occurredAt }) => ({ stage, message, occurredAt })),
    })),
    maintenances: maintenanceRows.results.map(maintenance => ({
      ...maintenance, componentSlugs: (maintenanceComponents.get(maintenance.id) ?? []).map(({ slug }) => slug),
    })),
    overrides: overrides.results,
    audit: audit.results,
  };
}

export async function loadAuditLog(db: D1Database, filters: { entityType?: string; action?: string; limit?: number }): Promise<AdminBootstrap["audit"]> {
  const limit = Math.max(1, Math.min(100, filters.limit ?? 50));
  const rows = await db.prepare(`SELECT id, actor, action, entity_type AS entityType, entity_id AS entityId, occurred_at AS occurredAt
    FROM status_audit_log
    WHERE (? IS NULL OR entity_type = ?) AND (? IS NULL OR action = ?)
    ORDER BY occurred_at DESC LIMIT ?`).bind(filters.entityType ?? null, filters.entityType ?? null, filters.action ?? null, filters.action ?? null, limit).all<AdminBootstrap["audit"][number]>();
  return rows.results;
}

function collectById<T extends { entryId: string }>(rows: T[]) {
  const entries = new Map<string, T[]>();
  for (const row of rows) {
    let items = entries.get(row.entryId);
    if (!items) entries.set(row.entryId, items = []);
    items.push(row);
  }
  return entries;
}

export async function buildCanonicalSnapshot(
  db: D1Database,
  generatedAt = nowIso(),
  options: { config?: StatusConfig; signals?: Map<string, { automaticState: StatusState | null; coverageMissing: boolean }>; policy?: UptimePolicy } = {},
): Promise<PublicStatusSnapshot> {
  const generated = new Date(generatedAt);
  const cutoff = new Date(generated.getTime() - 364 * 86_400_000).toISOString().slice(0, 10);
  const [componentRows, groupRows, rollupRows, incidentRows, incidentLinks, updateRows, maintenanceRows, maintenanceLinks, settings, historicalComponents] = await Promise.all([
    db.prepare(`SELECT c.*, o.state AS override_state, o.expires_at AS override_expires_at,
      m.state AS maintenance_state, m.starts_at AS maintenance_starts_at, m.ends_at AS maintenance_ends_at
      FROM status_components c
      LEFT JOIN status_overrides o ON o.id = (SELECT id FROM status_overrides WHERE component_id = c.id
        AND expired_at IS NULL AND expires_at > ? ORDER BY created_at DESC, id DESC LIMIT 1)
      LEFT JOIN status_maintenances m ON m.id = (SELECT mm.id FROM status_maintenances mm
        JOIN status_maintenance_components mc ON mc.maintenance_id = mm.id WHERE mc.component_id = c.id
        AND mm.published = 1 AND mm.state = 'IN_PROGRESS' AND mm.starts_at <= ? AND mm.ends_at > ?
        ORDER BY mm.starts_at, mm.id LIMIT 1)
      WHERE c.active = 1 AND c.visible = 1 ORDER BY c.display_order`).bind(generatedAt, generatedAt, generatedAt).all<ComponentRow>(),
    db.prepare(`SELECT id, slug, name, description, display_order AS "order", collapsed_by_default AS collapsedByDefault
      FROM status_component_groups WHERE visible = 1 ORDER BY display_order, slug`).all<Omit<PublicComponentGroup, "collapsedByDefault"> & { collapsedByDefault: number }>(),
    db.prepare(`SELECT c.slug AS componentSlug, r.day, r.operational_seconds AS operationalSeconds,
      r.degraded_seconds AS degradedSeconds, r.outage_seconds AS outageSeconds, r.maintenance_seconds AS maintenanceSeconds,
      r.unknown_seconds AS unknownSeconds, r.uptime_percent AS uptimePercent, r.policy_version AS policyVersion
      FROM status_daily_rollups r JOIN status_components c ON c.id = r.component_id
      WHERE r.day >= ? AND c.active = 1 AND c.visible = 1 ORDER BY r.day DESC, c.display_order`).bind(cutoff).all<DailyRollup>(),
    db.prepare(`SELECT id, title, impact, state, started_at AS startedAt, resolved_at AS resolvedAt, external_slug AS externalSlug,
      CASE WHEN postmortem_published_at IS NOT NULL THEN postmortem_markdown END AS postmortemMarkdown
      FROM status_incidents WHERE published = 1 ORDER BY started_at DESC, id`).all<Omit<PublicIncident, "componentSlugs" | "updates">>(),
    db.prepare(`SELECT ic.incident_id AS entryId, c.slug FROM status_incident_components ic
      JOIN status_incidents i ON i.id = ic.incident_id JOIN status_components c ON c.id = ic.component_id
      WHERE i.published = 1 AND c.visible = 1 ORDER BY c.display_order`).all<{ entryId: string; slug: string }>(),
    db.prepare(`SELECT u.incident_id AS entryId, u.stage, u.message, u.occurred_at AS occurredAt FROM status_incident_updates u
      JOIN status_incidents i ON i.id = u.incident_id WHERE i.published = 1 ORDER BY u.occurred_at, u.id`).all<PublicIncident["updates"][number] & { entryId: string }>(),
    db.prepare(`SELECT id, title, description, state, starts_at AS startsAt, ends_at AS endsAt
      FROM status_maintenances WHERE published = 1 AND state != 'CANCELLED' ORDER BY starts_at, id`).all<Omit<PublicMaintenance, "componentSlugs">>(),
    db.prepare(`SELECT mc.maintenance_id AS entryId, c.slug FROM status_maintenance_components mc
      JOIN status_maintenances m ON m.id = mc.maintenance_id JOIN status_components c ON c.id = mc.component_id
      WHERE m.published = 1 AND m.state != 'CANCELLED' AND c.visible = 1 ORDER BY c.display_order`).all<{ entryId: string; slug: string }>(),
    readSiteSettings(db, options.config),
    db.prepare("SELECT slug, name FROM status_components WHERE active = 0 AND visible = 1 ORDER BY display_order")
      .all<{ slug: string; name: string }>(),
  ]);
  const groups = groupRows.results.map(row => ({ ...row, collapsedByDefault: row.collapsedByDefault === 1 }));
  const publicGroupIds = new Set(groups.map(({ id }) => id));
  const components = componentRows.results.map(row => {
    const signals = options.signals?.get(row.id);
    const automatic = signals?.automaticState ?? (options.signals ? "OPERATIONAL" : row.automatic_state);
    return {
      ...asComponent({ ...row, automatic_state: automatic }, generated),
      groupId: row.group_id && publicGroupIds.has(row.group_id) ? row.group_id : null,
      coverageMissing: options.signals ? (signals?.coverageMissing ?? true) && !row.override_state && !row.maintenance_state : undefined,
    };
  });
  const incidentComponents = collectById(incidentLinks.results);
  const entriesByIncident = collectById(updateRows.results);
  const incidents = incidentRows.results.map(incident => ({
    ...incident,
    componentSlugs: (incidentComponents.get(incident.id) ?? []).map(({ slug }) => slug),
    updates: (entriesByIncident.get(incident.id) ?? []).map(({ stage, message, occurredAt }) => ({ stage, message, occurredAt })),
  }));
  const maintenanceComponents = collectById(maintenanceLinks.results);
  const maintenanceDetails = maintenanceRows.results.map(maintenance => ({
    ...maintenance, componentSlugs: (maintenanceComponents.get(maintenance.id) ?? []).map(({ slug }) => slug),
  }));
  const history: PublicHistoryEvent[] = [
    ...incidents.filter(({ resolvedAt }) => resolvedAt != null).map(({ id, title, state, resolvedAt, componentSlugs }) =>
      ({ id, title, kind: "INCIDENT" as const, state, occurredAt: resolvedAt!, componentSlugs })),
    ...maintenanceDetails.filter(({ state }) => state === "COMPLETED").map(({ id, title, state, endsAt, componentSlugs }) =>
      ({ id, title, kind: "MAINTENANCE" as const, state, occurredAt: endsAt, componentSlugs })),
  ];
  history.sort((left, right) => right.occurredAt.localeCompare(left.occurredAt) || left.id.localeCompare(right.id));
  const brand: PublicBrand = { ...settings.brand, palette: settings.palette, defaultTheme: settings.defaultTheme, locale: settings.locale, timezone: settings.timezone };
  const state = deriveGlobalState(components);
  const globalState = state === "OPERATIONAL" && components.some(({ coverageMissing }) => coverageMissing) ? null : state;
  return {
    version: `v-${generatedAt}`, generatedAt, freshness: "fresh", ...(options.policy ? { uptimePolicy: options.policy } : {}), globalState, components, rollups: rollupRows.results, groups, brand, historicalComponents: historicalComponents.results,
    activeIncidents: incidents.filter(({ state }) => state !== "RESOLVED"), incidents,
    maintenances: maintenanceDetails.filter(({ state }) => state !== "COMPLETED"), maintenanceDetails, history,
  };
}

export async function recordObservation(db: D1Database, observation: {
  componentSlug: string; source: string; state: StatusState; observedAt: string; latencyMs?: number | null; fingerprint?: string | null;
  policy?: UptimePolicy; freshnessSeconds?: number; reason?: ProbeResult["reason"];
}): Promise<{ accepted: boolean; duplicate: boolean; automaticStateChanged: boolean }> {
  if (observation.policy === "v2" && observation.source === "SYNTHETIC") return recordSyntheticSignal(db, observation);
  const component = await db.prepare(`SELECT id, slug, signal_mode, automatic_state, failure_threshold, recovery_threshold,
    cooldown_seconds, automatic_state_changed_at FROM status_components WHERE slug = ?`).bind(observation.componentSlug).first<OperationalComponentRow>();
  if (!component) return { accepted: false, duplicate: false, automaticStateChanged: false };
  const fingerprint = observation.fingerprint ?? `${observation.source}:${observation.state}:${observation.observedAt}`;
  const inserted = await db.prepare(`INSERT INTO status_probe_results (id, component_id, source, observed_state, observed_at, latency_ms, fingerprint, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(component_id, source, fingerprint) DO NOTHING`).bind(
      uuid(), component.id, observation.source, observation.state, observation.observedAt, observation.latencyMs ?? null, fingerprint, JSON.stringify({ reason: observation.reason }),
    ).run();
  if (!changed(inserted)) return { accepted: true, duplicate: true, automaticStateChanged: false };
  if (!['SYNTHETIC', 'ALERTMANAGER'].includes(observation.source)) {
    return { accepted: true, duplicate: false, automaticStateChanged: false };
  }
  const observations = await db.prepare(`SELECT observed_state AS observedState FROM status_probe_results
    WHERE component_id = ? AND source = ? ORDER BY observed_at DESC, id DESC LIMIT 64`).bind(component.id, observation.source).all<{ observedState: StatusState }>();
  const transition = deriveAutomaticTransition({
    previous: component.automatic_state,
    observations: observations.results,
    failureThreshold: component.failure_threshold,
    recoveryThreshold: component.recovery_threshold,
    cooldownSeconds: component.cooldown_seconds,
    lastChangedAt: component.automatic_state_changed_at,
    now: new Date(observation.observedAt),
  });
  if (!transition.changed) return { accepted: true, duplicate: false, automaticStateChanged: false };
  await db.batch([
    db.prepare(`UPDATE status_components SET automatic_state = ?, automatic_state_changed_at = ?, updated_at = ? WHERE id = ?`).bind(
      transition.next, observation.observedAt, observation.observedAt, component.id,
    ),
    db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, before_json, after_json, occurred_at)
      VALUES (?, 'system:signal', 'component.automatic_state_changed', 'component', ?, ?, ?, ?)`).bind(
      uuid(), component.id, JSON.stringify({ automaticState: component.automatic_state }), JSON.stringify({ automaticState: transition.next, source: observation.source }), observation.observedAt,
    ),
  ]);
  return { accepted: true, duplicate: false, automaticStateChanged: true };
}

export async function ingestAlertObservation(db: D1Database, observation: {
  componentSlug: string;
  state: StatusState;
  fingerprint: string;
  observedAt: string;
  /** Start of the alert occurrence. The Alertmanager fingerprint is stable per label set, so it alone cannot tell two outages apart. */
  startsAt?: string;
}): Promise<{ accepted: boolean; duplicate: boolean; automaticStateChanged: boolean }> {
  const component = await db.prepare(`SELECT id, slug FROM status_components WHERE slug = ? AND active = 1
    AND signal_mode IN ('ALERTMANAGER', 'COMPOSITE')`).bind(observation.componentSlug).first<{ id: string; slug: string }>();
  const alias = !component
    ? await db.prepare(`SELECT c.id, c.slug FROM status_components c
      JOIN status_component_slug_aliases a ON a.component_id = c.id WHERE a.legacy_slug = ?
      AND c.active = 1 AND c.signal_mode IN ('ALERTMANAGER', 'COMPOSITE')`).bind(observation.componentSlug).first<{ id: string; slug: string }>()
    : null;
  if (!component && !alias) return { accepted: false, duplicate: false, automaticStateChanged: false };
  const startsAt = observation.startsAt && Number.isFinite(Date.parse(observation.startsAt)) ? new Date(observation.startsAt).toISOString() : null;
  const idempotencyKey = startsAt ? `${observation.fingerprint}:${startsAt}:${observation.state}` : `${observation.fingerprint}:${observation.state}`;
  const registered = await db.prepare(`INSERT INTO status_ingestion_keys (idempotency_key, fingerprint, received_at)
    VALUES (?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING`).bind(idempotencyKey, observation.fingerprint, observation.observedAt).run();
  if (!changed(registered)) return { accepted: true, duplicate: true, automaticStateChanged: false };
  return recordObservation(db, { ...observation, componentSlug: alias?.slug ?? observation.componentSlug, source: "ALERTMANAGER", fingerprint: idempotencyKey });
}

export async function createOverride(db: D1Database, actor: string, input: {
  componentSlug: string;
  state: StatusState;
  reason: string;
  expiresAt: string;
}, now = new Date()): Promise<boolean> {
  const expiresAt = Date.parse(input.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now.getTime()) return false;
  const component = await db.prepare("SELECT id FROM status_components WHERE slug = ? AND active = 1").bind(input.componentSlug).first<{ id: string }>();
  if (!component) return false;
  const at = now.toISOString();
  const id = uuid();
  await db.batch([
    db.prepare("UPDATE status_overrides SET expired_at = ? WHERE component_id = ? AND expired_at IS NULL AND expires_at > ?").bind(at, component.id, at),
    db.prepare(`INSERT INTO status_overrides (id, component_id, state, reason, expires_at, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(id, component.id, input.state, input.reason, input.expiresAt, actor, at),
    db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, after_json, occurred_at)
      VALUES (?, ?, 'override.created', 'override', ?, ?, ?)`).bind(
      uuid(), actor, id, JSON.stringify({ componentSlug: input.componentSlug, state: input.state, reason: input.reason, expiresAt: input.expiresAt }), at,
    ),
  ]);
  return true;
}

export async function rollupCurrentDay(db: D1Database, now = new Date(), options: { policy?: UptimePolicy } = {}): Promise<void> {
  if (options.policy === "v2") return rollupCurrentConfirmedDay(db, now);
  const day = now.toISOString().slice(0, 10);
  const components = await db.prepare("SELECT id, slug FROM status_components WHERE active = 1").all<{ id: string; slug: string }>();
  const statements: D1PreparedStatement[] = [];
  for (const component of components.results) {
    const observations = await db.prepare(`SELECT observed_at AS observedAt, observed_state AS observedState
      FROM status_probe_results WHERE component_id = ? AND source != 'SYNTHETIC_DIAGNOSTIC'
      AND observed_at < ? ORDER BY observed_at`).bind(component.id, `${day}T23:59:59.999Z`).all<{ observedAt: string; observedState: StatusState }>();
    const maintenanceWindows = await db.prepare(`SELECT m.starts_at AS startsAt, m.ends_at AS endsAt
      FROM status_maintenances m JOIN status_maintenance_components mc ON mc.maintenance_id = m.id
      WHERE mc.component_id = ? AND m.published = 1 AND m.state != 'CANCELLED' AND m.starts_at < ? AND m.ends_at > ?`).bind(
      component.id, `${day}T23:59:59.999Z`, `${day}T00:00:00.000Z`,
    ).all<{ startsAt: string; endsAt: string }>();
    const rollup = rollupDay({
      componentSlug: component.slug,
      day,
      observations: observations.results.map((item) => ({ componentSlug: component.slug, ...item })),
      maintenanceWindows: maintenanceWindows.results,
      windowEnd: now.toISOString(),
    });
    statements.push(db.prepare(`INSERT INTO status_daily_rollups (component_id, day, operational_seconds, degraded_seconds, outage_seconds, maintenance_seconds, unknown_seconds, uptime_percent, policy_version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(component_id, day) DO UPDATE SET operational_seconds = excluded.operational_seconds, degraded_seconds = excluded.degraded_seconds, outage_seconds = excluded.outage_seconds, maintenance_seconds = excluded.maintenance_seconds, unknown_seconds = excluded.unknown_seconds, uptime_percent = excluded.uptime_percent
      WHERE status_daily_rollups.policy_version = 'v1'`).bind(component.id, day, rollup.operationalSeconds, rollup.degradedSeconds, rollup.outageSeconds, rollup.maintenanceSeconds, rollup.unknownSeconds, rollup.uptimePercent, UPTIME_POLICY_VERSION));
  }
  if (statements.length) await db.batch(statements);
}

export async function retainRawObservations(db: D1Database, rawRetentionDays: number, now = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - rawRetentionDays * 86_400_000).toISOString();
  await db.prepare(`DELETE FROM status_probe_results WHERE rowid IN (
    SELECT rowid FROM status_probe_results WHERE observed_at < ? ORDER BY observed_at, rowid LIMIT 500
  )`).bind(cutoff).run();
}

export async function advanceTemporalState(db: D1Database, now = new Date()): Promise<boolean> {
  const at = now.toISOString();
  let changedState = false;
  const maintenances = await db.prepare(`SELECT id, state, starts_at AS startsAt, ends_at AS endsAt
    FROM status_maintenances WHERE state IN ('SCHEDULED', 'IN_PROGRESS')`).all<{
    id: string;
    state: "SCHEDULED" | "IN_PROGRESS";
    startsAt: string;
    endsAt: string;
  }>();
  const maintenanceStatements: D1PreparedStatement[] = [];
  for (const maintenance of maintenances.results) {
    const startsAt = Date.parse(maintenance.startsAt);
    const endsAt = Date.parse(maintenance.endsAt);
    const next = Number.isFinite(endsAt) && now.getTime() >= endsAt
      ? "COMPLETED"
      : Number.isFinite(startsAt) && now.getTime() >= startsAt
        ? "IN_PROGRESS"
        : maintenance.state;
    if (next === maintenance.state || !canTransitionMaintenance(maintenance.state, next)) continue;
    changedState = true;
    maintenanceStatements.push(
      db.prepare("UPDATE status_maintenances SET state = ?, updated_at = ? WHERE id = ?").bind(next, at, maintenance.id),
      db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, before_json, after_json, occurred_at)
        VALUES (?, 'system:cron', 'maintenance.transitioned', 'maintenance', ?, ?, ?, ?)`).bind(
        uuid(), maintenance.id, JSON.stringify({ state: maintenance.state }), JSON.stringify({ state: next }), at,
      ),
    );
  }
  if (maintenanceStatements.length) await db.batch(maintenanceStatements);

  const expiredOverrides = await db.prepare(`SELECT id, component_id AS componentId, state, reason FROM status_overrides
    WHERE expired_at IS NULL AND expires_at <= ?`).bind(at).all<{ id: string; componentId: string; state: StatusState; reason: string }>();
  const overrideStatements: D1PreparedStatement[] = [];
  for (const override of expiredOverrides.results) {
    changedState = true;
    overrideStatements.push(
      db.prepare("UPDATE status_overrides SET expired_at = ? WHERE id = ? AND expired_at IS NULL").bind(at, override.id),
      db.prepare(`INSERT INTO status_audit_log (id, actor, action, entity_type, entity_id, before_json, after_json, occurred_at)
        VALUES (?, 'system:cron', 'override.expired', 'override', ?, ?, ?, ?)`).bind(
        uuid(), override.id, JSON.stringify({ state: override.state, reason: override.reason }), JSON.stringify({ expiredAt: at }), at,
      ),
    );
  }
  if (overrideStatements.length) await db.batch(overrideStatements);
  return changedState;
}

type StoredProbe = { id: string; slug: string; probeUrl: string; expectedContent: string | null; timeoutMs: number; degradedThresholdMs?: number | null };
const probeColumns = "id, slug, probe_url AS probeUrl, expected_content AS expectedContent, timeout_ms AS timeoutMs";

export async function testComponentProbe(
  db: D1Database, slug: string, request?: typeof fetch, allowedTargets?: Iterable<string>,
): Promise<ProbeResult | null> {
  const component = await db.prepare(`SELECT ${probeColumns} FROM status_components WHERE slug = ? AND probe_url IS NOT NULL`)
    .bind(slug).first<StoredProbe>();
  if (!component) return null;
  return executeProbe({ url: component.probeUrl, timeoutMs: component.timeoutMs, expectedContent: component.expectedContent }, request, allowedTargets);
}

export async function runScheduledProbes(
  db: D1Database, request?: typeof fetch, observedAt = nowIso(),
  options: { policy?: UptimePolicy; allowedTargets?: Iterable<string>; freshnessSeconds?: number; sampleTime?: () => Date } = {},
): Promise<void> {
  const columns = options.policy === "v2" ? `${probeColumns}, degraded_threshold_ms AS degradedThresholdMs` : probeColumns;
  const components = await db.prepare(`SELECT ${columns}
    FROM status_components WHERE active = 1 AND signal_mode IN ('SYNTHETIC', 'COMPOSITE') AND probe_url IS NOT NULL`).all<StoredProbe>();
  const allowlist = options.allowedTargets == null ? undefined : [...options.allowedTargets];
  for (const component of components.results) {
    const result = await executeProbe({ url: component.probeUrl, timeoutMs: component.timeoutMs, expectedContent: component.expectedContent }, request, allowlist);
    const sampledAt = options.sampleTime?.().toISOString() ?? observedAt;
    const fingerprint = options.sampleTime ? `SYNTHETIC:${observedAt}` : null;
    if (result.reason === "invalid_target" || result.reason === "redirect_blocked") {
      await db.prepare(`INSERT INTO status_probe_results
        (id, component_id, source, observed_state, observed_at, fingerprint, metadata_json)
        VALUES (?, ?, 'SYNTHETIC_DIAGNOSTIC', 'UNKNOWN', ?, ?, ?)
        ON CONFLICT(component_id, source, fingerprint) DO NOTHING`)
        .bind(uuid(), component.id, sampledAt, observedAt, JSON.stringify({ reason: result.reason })).run();
      continue;
    }
    const slow = result.state === "OPERATIONAL" && component.degradedThresholdMs != null &&
      result.latencyMs != null && result.latencyMs >= component.degradedThresholdMs;
    await recordObservation(db, {
      componentSlug: component.slug, source: "SYNTHETIC", state: slow ? "DEGRADED" : result.state,
      observedAt: sampledAt, latencyMs: result.latencyMs, fingerprint, policy: options.policy, freshnessSeconds: options.freshnessSeconds, reason: result.reason,
    });
  }
}

const currentSnapshotKey = "status:snapshot:current";
const publicationPointerKey = "status:snapshot:published";
const snapshotSlots = ["status:snapshot:slot-a", "status:snapshot:slot-b"] as const;
const snapshotReplicationGraceMs = 120_000;
type SnapshotPointer = { head: string; previous: string | null; revision?: number };
type PromotedRevision = { revision: number; promotedAt: string };

function isSnapshot(value: PublicStatusSnapshot | null): value is PublicStatusSnapshot {
  return !!value && typeof value.version === "string" && typeof value.generatedAt === "string"
    && Array.isArray(value.components) && Array.isArray(value.rollups) && Array.isArray(value.history)
    && Array.isArray(value.activeIncidents) && Array.isArray(value.maintenances);
}

async function loadSnapshotSlot(cache: KvNamespace, tolerateReadFailure: boolean) {
  const slots = await Promise.all(snapshotSlots.map(async key => {
    const read = cache.get<string>(key, "text");
    const raw = await (tolerateReadFailure ? read.catch(() => null) : read);
    try {
      const snapshot = raw === null ? null : JSON.parse(raw);
      return isSnapshot(snapshot) ? { key, snapshot } : null;
    } catch {
      return null;
    }
  }));
  return slots.filter(slot => slot !== null).sort((a, b) =>
    (b.snapshot.revision ?? -1) - (a.snapshot.revision ?? -1)
    || b.snapshot.generatedAt.localeCompare(a.snapshot.generatedAt),
  )[0];
}

async function loadLegacySnapshot(cache: KvNamespace): Promise<PublicStatusSnapshot | null> {
  const pointer = await cache.get<SnapshotPointer>(publicationPointerKey, "json").catch(() => null);
  if (pointer && typeof pointer.head === "string") {
    for (const version of [pointer.head, pointer.previous]) {
      const snapshot = version ? await cache.get<PublicStatusSnapshot>(`status:snapshot:${version}`, "json").catch(() => null) : null;
      if (isSnapshot(snapshot) && snapshot.version === version) return snapshot;
    }
  }
  const fallback = await cache.get<string>(currentSnapshotKey, "text");
  const snapshot = fallback ? await cache.get<PublicStatusSnapshot>(`status:snapshot:${fallback}`, "json") : null;
  return isSnapshot(snapshot) ? snapshot : null;
}

export async function loadSnapshot(env: Env): Promise<PublicStatusSnapshot | null> {
  const cache = env.STATUS_SNAPSHOTS;
  if (env.STATUS_PUBLICATION) {
    const retained = await loadSnapshotSlot(cache, true);
    if (retained) return retained.snapshot;
  }
  return loadLegacySnapshot(cache);
}

export const sanitizeSnapshot = sanitizePublicSnapshot;

export async function publishSnapshot(
  env: Env,
  snapshot: PublicStatusSnapshot,
  latestPromoted?: PromotedRevision | null,
  beforeAdvance?: (current: PublicStatusSnapshot) => Promise<void>,
): Promise<PublicStatusSnapshot> {
  const sanitized = sanitizeSnapshot(snapshot);
  const cache = env.STATUS_SNAPSHOTS;
  if (env.STATUS_PUBLICATION) {
    const retained = await loadSnapshotSlot(cache, false);
    const current = retained?.snapshot ?? await loadLegacySnapshot(cache);
    const currentRevision = current?.revision ?? -1;
    if (latestPromoted && currentRevision < latestPromoted.revision &&
        Date.now() - Date.parse(latestPromoted.promotedAt) < snapshotReplicationGraceMs) {
      // The writer may briefly see stale KV values after a successful promotion.
      // Defer rotation briefly. If the cache was lost, rebuild it from D1.
      throw new Error("Published snapshot slots are behind D1");
    }
    if (current && (current.version === sanitized.version || (sanitized.revision != null && currentRevision >= sanitized.revision))) return current;
    if (current && beforeAdvance && currentRevision > (latestPromoted?.revision ?? 0)) {
      await beforeAdvance(current);
    }

    const [first, second] = snapshotSlots;
    if (!retained && current) await cache.put(first, JSON.stringify(current));
    const next = retained?.key === first || (!retained && current) ? second : first;
    await cache.put(next, JSON.stringify(sanitized));
    return sanitized;
  }
  if (snapshot.revision == null) {
    await cache.put(`status:snapshot:${sanitized.version}`, JSON.stringify(sanitized));
    await cache.put(currentSnapshotKey, sanitized.version);
    return sanitized;
  }
  const current = await cache.get<SnapshotPointer>(publicationPointerKey, "json");
  if (current?.revision != null && (current.revision >= snapshot.revision || (beforeAdvance && current.revision > (latestPromoted?.revision ?? 0)))) {
    const published = await cache.get<PublicStatusSnapshot>(`status:snapshot:${current.head}`, "json");
    if (!isSnapshot(published) || published.version !== current.head) throw new Error("Published snapshot is unavailable");
    if (current.revision >= snapshot.revision) return published;
    await beforeAdvance?.(published);
  }
  const previous = current?.head ?? await cache.get<string>(currentSnapshotKey, "text");
  await cache.put(`status:snapshot:${sanitized.version}`, JSON.stringify(sanitized));
  await cache.put(publicationPointerKey, JSON.stringify({ head: sanitized.version, previous, revision: snapshot.revision }));
  return sanitized;
}

export function withFreshness(snapshot: PublicStatusSnapshot, stalenessSeconds: number, now = Date.now()): PublicStatusSnapshot {
  const age = (now - new Date(snapshot.generatedAt).getTime()) / 1000;
  return { ...snapshot, freshness: Number.isFinite(age) && age <= stalenessSeconds ? "fresh" : "stale" };
}
export function unknownSnapshot(now = nowIso()): PublicStatusSnapshot {
  return { version: "unknown", generatedAt: now, freshness: "unknown", globalState: null, components: [], rollups: [], activeIncidents: [], maintenances: [], history: [] };
}
