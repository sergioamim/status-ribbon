import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { D1Database, D1PreparedStatement, Env } from "../src/runtime";
import { advanceTemporalState, buildCanonicalSnapshot, createComponent, createIncident, createOverride, ingestAlertObservation, publishSnapshot, recordObservation, retainRawObservations, rollupCurrentDay, runScheduledProbes, sanitizeSnapshot, transitionIncident, unknownSnapshot, withFreshness } from "../src/runtime";

type FakeOptions = {
  first?: unknown[];
  all?: unknown[][];
  changes?: number[];
};

function fakeDb(options: FakeOptions = {}) {
  const queries: string[] = [];
  const batches: D1PreparedStatement[][] = [];
  const bindings: unknown[][] = [];
  const first = [...(options.first ?? [])];
  const all = [...(options.all ?? [])];
  const changes = [...(options.changes ?? [])];
  const db: D1Database = {
    prepare(query) {
      queries.push(query);
      const statement: D1PreparedStatement = {
        bind: (...values: unknown[]) => {
          bindings.push(values);
          return statement;
        },
        first: async <T>() => (first.shift() ?? null) as T | null,
        all: async <T>() => ({ results: (all.shift() ?? []) as T[] }),
        run: async () => ({ meta: { changes: changes.shift() ?? 1 } }),
      };
      return statement;
    },
    batch: async (statements) => { batches.push(statements); },
  };
  return { db, queries, batches, bindings };
}

describe("status runtime persistence", () => {
  it("keeps migrations forward-only with uniqueness and operational state", () => {
    const foundation = readFileSync(new URL("../migrations/0001_status_foundation.sql", import.meta.url), "utf8");
    const operations = readFileSync(new URL("../migrations/0002_status_operations.sql", import.meta.url), "utf8");
    expect(foundation).toContain("slug TEXT NOT NULL UNIQUE");
    expect(foundation).toContain("UNIQUE(component_id, source, fingerprint)");
    expect(operations).toContain("ADD COLUMN cooldown_seconds");
    expect(`${foundation}\n${operations}`).not.toMatch(/\b(?:DROP|TRUNCATE)\b/i);
  });

  it("records a threshold transition once and writes an operational audit entry", async () => {
    const { db, queries, batches } = fakeDb({
      first: [{ id: "component-1", slug: "api", signal_mode: "SYNTHETIC", automatic_state: "OPERATIONAL", failure_threshold: 2, recovery_threshold: 2, cooldown_seconds: 0, automatic_state_changed_at: null }],
      all: [[{ observedState: "MAJOR_OUTAGE" }, { observedState: "MAJOR_OUTAGE" }]],
    });
    await expect(recordObservation(db, { componentSlug: "api", source: "SYNTHETIC", state: "MAJOR_OUTAGE", observedAt: "2026-07-21T12:00:00.000Z" })).resolves.toEqual({ accepted: true, duplicate: false, automaticStateChanged: true });
    expect(queries.some((query) => query.includes("status_probe_results"))).toBe(true);
    expect(batches).toHaveLength(1);
    expect(queries.some((query) => query.includes("component.automatic_state_changed"))).toBe(true);
    expect(queries.some((query) => query.includes("status_incidents"))).toBe(false);
  });

  it("reports a duplicate observation without producing a second transition", async () => {
    const { db, batches } = fakeDb({
      first: [{ id: "component-1", slug: "api", signal_mode: "SYNTHETIC", automatic_state: "OPERATIONAL", failure_threshold: 2, recovery_threshold: 2, cooldown_seconds: 0, automatic_state_changed_at: null }],
      changes: [0],
    });
    await expect(recordObservation(db, { componentSlug: "api", source: "SYNTHETIC", state: "MAJOR_OUTAGE", observedAt: "2026-07-21T12:00:00.000Z" })).resolves.toEqual({ accepted: true, duplicate: true, automaticStateChanged: false });
    expect(batches).toHaveLength(0);
  });

  it("requires a future expiry before an override reaches persistence", async () => {
    const { db, queries } = fakeDb();
    await expect(createOverride(db, "operator@example.test", { componentSlug: "api", state: "OPERATIONAL", reason: "Janela de validação operacional", expiresAt: "2026-07-21T11:59:00.000Z" }, new Date("2026-07-21T12:00:00.000Z"))).resolves.toBe(false);
    expect(queries).toHaveLength(0);
  });

  it("persists a justified future override and supersedes the prior active override", async () => {
    const { db, queries, batches } = fakeDb({ first: [{ id: "component-1" }] });
    await expect(createOverride(db, "operator@example.test", { componentSlug: "api", state: "DEGRADED", reason: "Janela de validação operacional", expiresAt: "2026-07-21T13:00:00.000Z" }, new Date("2026-07-21T12:00:00.000Z"))).resolves.toBe(true);
    expect(batches).toHaveLength(1);
    expect(queries.some((query) => query.includes("override.created"))).toBe(true);
  });

  it("writes administrative changes to append-only audit storage", async () => {
    const { db, queries, batches } = fakeDb();
    await createComponent(db, "operator@example.test", {
      slug: "integracoes-externas", name: "Integrações externas", description: "Integrações conectadas à plataforma.", order: 9, signalMode: "MANUAL",
    });
    expect(batches).toHaveLength(1);
    expect(queries.some((query) => query.includes("INSERT INTO status_audit_log"))).toBe(true);
    expect(queries.some((query) => /(?:UPDATE|DELETE)\s+status_audit_log/.test(query))).toBe(false);
  });
});

describe("status incident and scheduled reconciliation", () => {
  it("rejects a duplicate component slug before persisting a partial record", async () => {
    const { db, batches } = fakeDb({ first: [{ id: "component-existing" }] });
    await expect(createComponent(db, "operator@example.test", {
      slug: "api", name: "API", description: "Serviços públicos da plataforma.", order: 1, signalMode: "SYNTHETIC",
    })).rejects.toMatchObject({
      code: "SLUG_EXISTS",
      fieldErrors: { slug: "Esse slug já está em uso." },
    });
    expect(batches).toHaveLength(0);
  });

  it("creates an investigating incident with its first update and affected component atomically", async () => {
    const { db, queries, batches } = fakeDb({ first: [{ id: "component-api" }] });
    await createIncident(db, "operator@example.test", {
      title: "Instabilidade na API",
      impact: "PARTIAL_OUTAGE",
      startedAt: "2026-07-21T12:00:00.000Z",
      componentSlugs: ["api"],
      message: "Estamos investigando a instabilidade na API.",
    });
    expect(batches).toHaveLength(1);
    expect(queries).toEqual(expect.arrayContaining([
      expect.stringContaining("INSERT INTO status_incidents"),
      expect.stringContaining("INSERT INTO status_incident_updates"),
      expect.stringContaining("INSERT INTO status_incident_components"),
      expect.stringContaining("incident.created"),
    ]));
  });

  it("includes a published investigating incident in the public snapshot", async () => {
    const { db } = fakeDb({
      all: [
        [{
          id: "component-api", slug: "api", name: "API", description: "Serviços públicos da plataforma.", display_order: 1,
          signal_mode: "SYNTHETIC", automatic_state: "PARTIAL_OUTAGE", active: 1, visible: 1, override_state: null,
          override_expires_at: null, maintenance_state: null, maintenance_starts_at: null, maintenance_ends_at: null,
        }],
        [],
        [],
        [{ id: "incident-1", title: "Instabilidade na API", impact: "PARTIAL_OUTAGE", state: "INVESTIGATING", startedAt: "2026-07-21T12:00:00.000Z", resolvedAt: null }],
        [{ entryId: "incident-1", slug: "api" }],
        [{ entryId: "incident-1", stage: "INVESTIGATING", message: "Estamos investigando.", occurredAt: "2026-07-21T12:00:00.000Z" }],
        [],
        [],
      ],
    });
    const snapshot = await buildCanonicalSnapshot(db, "2026-07-21T12:01:00.000Z");
    expect(snapshot.activeIncidents).toEqual([expect.objectContaining({
      id: "incident-1",
      state: "INVESTIGATING",
      componentSlugs: ["api"],
    })]);
  });

  it("appends valid incident transitions atomically and records a resolution timestamp", async () => {
    const occurredAt = "2026-07-21T12:30:00.000Z";
    const { db, queries, batches, bindings } = fakeDb({ first: [{ state: "MONITORING" }] });
    await transitionIncident(db, "operator@example.test", "incident-1", "RESOLVED", "A API foi estabilizada.", occurredAt);
    expect(batches).toHaveLength(1);
    expect(queries).toEqual(expect.arrayContaining([
      expect.stringContaining("UPDATE status_incidents SET state = ?, resolved_at = ?"),
      expect.stringContaining("INSERT INTO status_incident_updates"),
      expect.stringContaining("incident.transitioned"),
    ]));
    expect(bindings).toContainEqual(expect.arrayContaining(["RESOLVED", occurredAt, occurredAt, "incident-1"]));
  });

  it("keeps resolved incidents out of active status and in the public history", async () => {
    const { db } = fakeDb({
      all: [
        [], [], [],
        [{ id: "incident-1", title: "Instabilidade resolvida", state: "RESOLVED", resolvedAt: "2026-07-21T12:30:00.000Z" }],
        [], [], [], [],
      ],
    });
    const snapshot = await buildCanonicalSnapshot(db, "2026-07-21T12:31:00.000Z");
    expect(snapshot.activeIncidents).toEqual([]);
    expect(snapshot.history).toEqual([expect.objectContaining({ id: "incident-1", kind: "INCIDENT", state: "RESOLVED" })]);
    expect(snapshot.incidents).toEqual([expect.objectContaining({ id: "incident-1", state: "RESOLVED" })]);
  });

  it("treats an Alertmanager replay as idempotent before adding another observation", async () => {
    const { db, queries } = fakeDb({ first: [{ id: "component-1" }], changes: [0] });
    await expect(ingestAlertObservation(db, { componentSlug: "api", state: "MAJOR_OUTAGE", fingerprint: "alert-fingerprint", observedAt: "2026-07-21T12:00:00.000Z" })).resolves.toEqual({ accepted: true, duplicate: true, automaticStateChanged: false });
    expect(queries.some((query) => query.includes("status_probe_results"))).toBe(false);
  });

  it("transitions scheduled maintenance and expired overrides in bounded audited batches", async () => {
    const { db, queries, batches } = fakeDb({
      all: [[{ id: "maintenance-1", state: "SCHEDULED", startsAt: "2026-07-21T11:00:00.000Z", endsAt: "2026-07-21T13:00:00.000Z" }], []],
    });
    await expect(advanceTemporalState(db, new Date("2026-07-21T12:00:00.000Z"))).resolves.toBe(true);
    expect(batches).toHaveLength(1);
    expect(queries.some((query) => query.includes("maintenance.transitioned"))).toBe(true);
  });

  it("publishes the immutable snapshot before advancing the public pointer", async () => {
    const keys: string[] = [];
    const env = { STATUS_DB: {} as Env["STATUS_DB"], ASSETS: {} as Env["ASSETS"], STATUS_SNAPSHOTS: { get: async () => null, put: async (key: string) => { keys.push(key); } } } as Env;
    const snapshot = unknownSnapshot("2026-07-21T12:00:00.000Z");
    await publishSnapshot(env, snapshot);
    expect(keys).toEqual(["status:snapshot:unknown", "status:snapshot:current"]);
  });

  it("removes accidental internal fields from the serialized public snapshot", () => {
    const snapshot = Object.assign(unknownSnapshot("2026-07-21T12:00:00.000Z"), { internalToken: "must-not-leak" });
    expect(sanitizeSnapshot(snapshot)).not.toHaveProperty("internalToken");
  });

  it("separates stale collection from an outage state", () => {
    const fresh = unknownSnapshot("2026-07-21T12:00:00.000Z");
    const stale = withFreshness({ ...fresh, version: "v-1", freshness: "fresh", globalState: "OPERATIONAL" }, 60, Date.parse("2026-07-21T12:02:00.000Z"));
    expect(stale).toMatchObject({ freshness: "stale", globalState: "OPERATIONAL" });
  });

  it("does not call an inactive or non-synthetic target from Cron", async () => {
    const { db, queries } = fakeDb({ all: [[]] });
    const request = vi.fn<typeof fetch>();
    await runScheduledProbes(db, request, "2026-07-21T12:00:00.000Z");
    expect(request).not.toHaveBeenCalled();
    expect(queries[0]).toContain("WHERE active = 1 AND signal_mode IN ('SYNTHETIC', 'COMPOSITE')");
  });

  it("retains raw observations in bounded batches without deleting rollups or public events", async () => {
    const { db, queries } = fakeDb();
    await retainRawObservations(db, 14, new Date("2026-07-21T12:00:00.000Z"));
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("DELETE FROM status_probe_results");
    expect(queries[0]).toContain("LIMIT 500");
    expect(queries[0]).not.toMatch(/status_daily_rollups|status_incidents|status_maintenances/);
  });

  it("upserts a retried daily rollup instead of creating a duplicate row", async () => {
    const { db, queries, batches } = fakeDb({
      all: [
        [{ id: "component-api", slug: "api" }],
        [{ observedAt: "2026-07-21T00:00:00.000Z", observedState: "OPERATIONAL" }],
        [],
      ],
    });
    await rollupCurrentDay(db, new Date("2026-07-21T12:00:00.000Z"));
    expect(batches).toHaveLength(1);
    expect(queries).toContainEqual(expect.stringContaining("ON CONFLICT(component_id, day) DO UPDATE"));
  });
});
