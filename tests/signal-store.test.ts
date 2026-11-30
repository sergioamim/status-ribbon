import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { unstable_splitSqlQuery } from "wrangler";
import { SqliteStorageAdapter } from "../src/adapters/node-vps/sqlite";
import type { SignalMode, StatusState } from "../src/contracts";
import { publicComponentState } from "../src/public-model";
import { parseStatusConfig, seedStatusConfig } from "../src/core/config";
import { buildCanonicalSnapshot, createOverride, ingestAlertObservation, type D1Database, rollupCurrentDay, runScheduledProbes, testComponentProbe } from "../src/runtime";
import { confirmSignalCoverage, ingestAlertOccurrence, loadCurrentSignals, recordSyntheticSignal } from "../src/signal-store";

const migrationDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));
const at = (time: string) => `2026-10-01T${time}:00.000Z`;
const nextDay = (time: string) => `2026-10-02T${time}:00.000Z`;
const primaryDay = "2026-10-01";

async function createStorage(profile: "D1 local" | "SQLite WAL") {
  if (profile === "D1 local") {
    const runtime = new Miniflare({
      workers: [{
        config: {
          name: "status-signal-tests",
          compatibilityDate: "2026-10-01",
          manifest: { mainModule: "test.mjs", modules: { "test.mjs": { type: "esm", contents: "export default {fetch(){return new Response(navigator.userAgent)}}" } } },
          env: { STATUS_DB: { type: "d1", id: "status-signal-tests" } },
        },
      }],
    });
    try {
      expect(await (await runtime.dispatchFetch("http://status-signal-tests.invalid")).text()).toBe("Cloudflare-Workers");
      const db = await runtime.getD1Database("STATUS_DB");
      for (const name of readdirSync(migrationDirectory).filter((file) => file.endsWith(".sql")).sort()) {
        const statements = unstable_splitSqlQuery(readFileSync(join(migrationDirectory, name), "utf8"));
        await db.batch(statements.map((sql) => db.prepare(sql)));
      }
      return { db: db as D1Database, close: () => runtime.dispose() };
    } catch (caught) {
      await runtime.dispose();
      throw caught;
    }
  }
  const directory = mkdtempSync(join(tmpdir(), "status-signals-"));
  const sqlite = new SqliteStorageAdapter(join(directory, "signals.sqlite"));
  try {
    sqlite.migrate(migrationDirectory);
  } catch (caught) {
    sqlite.close();
    rmSync(directory, { recursive: true, force: true });
    throw caught;
  }
  return {
    db: sqlite as D1Database,
    close: () => { sqlite.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}

async function component(
  db: D1Database, id: string, mode: SignalMode, order: number,
  input: { probe?: string; activation?: string; cooldown?: number } = {},
) {
  await db.prepare(`INSERT INTO status_components
    (id, slug, name, description, signal_mode, display_order, cooldown_seconds, created_at, updated_at, activated_at, probe_url)
    VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, id, id, mode, order, input.cooldown ?? 0, at("00:00"), at("00:00"), input.activation ?? at("00:00"), input.probe ?? null).run();
}
const rollup = (db: D1Database, id: string, day = primaryDay) =>
  db.prepare("SELECT * FROM status_daily_rollups WHERE component_id = ? AND day = ?").bind(id, day).first();
const count = async (db: D1Database, table: string) =>
  (await db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).first<{ total: number }>())?.total;

describe.each(["D1 local", "SQLite WAL"] as const)("confirmed signals on %s", (profile) => {
  let db: D1Database;
  let close: () => void | Promise<void>;
  beforeAll(async () => { ({ db, close } = await createStorage(profile)); }, 30_000);
  afterAll(async () => { await close?.(); });

  it("applies activation, failure/recovery thresholds, cooldown, and expiration before creating rollups", async () => {
    await component(db, "api-staged", "SYNTHETIC", 31, { activation: at("12:00"), cooldown: 180 });
    const observe = (time: string, state: StatusState) => recordSyntheticSignal(db, {
      componentSlug: "api-staged", state, observedAt: at(time), freshnessSeconds: 600,
    });
    await expect(observe("11:59", "OPERATIONAL")).resolves.toMatchObject({ accepted: false });
    const simultaneous = await Promise.all([observe("12:00", "OPERATIONAL"), observe("12:00", "OPERATIONAL")]);
    expect(simultaneous.map((item) => item.duplicate).sort()).toEqual([false, true]);
    await observe("12:01", "OPERATIONAL");
    await observe("12:02", "MAJOR_OUTAGE");
    await observe("12:03", "OPERATIONAL");
    await rollupCurrentDay(db, new Date(at("12:04")), { policy: "v2" });
    expect(await rollup(db, "api-staged")).toMatchObject({
      policy_version: "v2", operational_seconds: 180, outage_seconds: 0, unknown_seconds: 43_260, uptime_percent: 100,
    });
    await observe("12:10", "MAJOR_OUTAGE");
    await observe("12:11", "MAJOR_OUTAGE");
    await observe("12:12", "OPERATIONAL");
    await observe("12:13", "OPERATIONAL");
    expect((await loadCurrentSignals(db, new Date(at("12:13")))).get("api-staged")).toEqual({ automaticState: "MAJOR_OUTAGE", coverageMissing: false });
    await observe("12:14", "OPERATIONAL");
    await observe("12:09", "MAJOR_OUTAGE");
    await rollupCurrentDay(db, new Date(at("12:30")), { policy: "v2" });
    expect(await rollup(db, "api-staged")).toMatchObject({
      policy_version: "v2", operational_seconds: 1200, outage_seconds: 180, unknown_seconds: 43_620, uptime_percent: 86.96,
    });
    expect((await loadCurrentSignals(db, new Date(at("12:30")))).get("api-staged")).toEqual({ automaticState: null, coverageMissing: true });
  }, 25_000);

  it("uses authenticated alert coverage and expiring manual confirmation with composite precedence", async () => {
    await component(db, "passive", "ALERTMANAGER", 32, { activation: at("12:00") });
    await component(db, "human", "MANUAL", 33, { activation: at("12:00") });
    await component(db, "composed", "COMPOSITE", 34, { activation: at("12:00") });
    await expect(confirmSignalCoverage(db, { componentSlug: "human", source: "MANUAL", confirmedAt: at("11:59"), validUntil: at("12:15") })).resolves.toBe(false);
    await confirmSignalCoverage(db, { componentSlug: "human", source: "MANUAL", confirmedAt: at("12:01"), validUntil: at("12:06") });
    await confirmSignalCoverage(db, { componentSlug: "passive", source: "ALERTMANAGER", confirmedAt: at("12:02"), validUntil: at("12:08") });
    await confirmSignalCoverage(db, { componentSlug: "composed", source: "ALERTMANAGER", confirmedAt: at("12:02"), validUntil: at("12:08") });
    const snapshot = await loadCurrentSignals(db, new Date(at("12:03")));
    expect(snapshot.get("passive")).toEqual({ automaticState: "OPERATIONAL", coverageMissing: false });
    expect(snapshot.get("human")).toEqual({ automaticState: "OPERATIONAL", coverageMissing: false });
    expect(snapshot.get("composed")).toEqual({ automaticState: null, coverageMissing: true });
    await ingestAlertOccurrence(db, {
      componentSlug: "composed", sourceKey: "alertmanager", occurrenceId: "c1", fingerprint: "c",
      startedAt: at("12:04"), observedAt: at("12:04"), receivedAt: at("12:04"), transition: "firing", state: "DEGRADED", freshnessSeconds: 180,
    });
    expect((await loadCurrentSignals(db, new Date(at("12:05")))).get("composed")).toEqual({ automaticState: "DEGRADED", coverageMissing: true });
    await rollupCurrentDay(db, new Date(at("12:10")), { policy: "v2" });
    expect(await rollup(db, "human")).toMatchObject({ operational_seconds: 300, unknown_seconds: 43_500, uptime_percent: 100 });
    expect(await rollup(db, "passive")).toMatchObject({ operational_seconds: 360, unknown_seconds: 43_440, uptime_percent: 100 });
    expect(await rollup(db, "composed")).toMatchObject({ degraded_seconds: 240, unknown_seconds: 43_560, uptime_percent: 50 });
    const expiredSignals = await loadCurrentSignals(db, new Date(at("12:10")));
    expect(expiredSignals.get("composed")).toEqual({ automaticState: null, coverageMissing: true });
    const published = await buildCanonicalSnapshot(db, at("12:10"), { signals: expiredSignals });
    expect(published.freshness).toBe("fresh");
    const composed = published.components.find((item) => item.slug === "composed");
    expect(composed).toMatchObject({ coverageMissing: true });
    expect(composed && publicComponentState(composed)).toBeNull();
  }, 25_000);

  it("processes repeated fingerprint occurrences, retries, simultaneous faults, and out-of-order delivery", async () => {
    await component(db, "alerts", "ALERTMANAGER", 35);
    const ingest = (occurrenceId: string, started: string, event: string, received: string, transition: "firing" | "resolved", state: StatusState) =>
      ingestAlertOccurrence(db, { componentSlug: "alerts", sourceKey: "alertmanager", fingerprint: "fingerprint", occurrenceId, startedAt: at(started),
        observedAt: at(event), receivedAt: at(received), transition, state });
    const ingestCount = await count(db, "status_signal_events");
    const incidentCount = await count(db, "status_incidents");
    await confirmSignalCoverage(db, { componentSlug: "alerts", source: "ALERTMANAGER", confirmedAt: at("13:00"), validUntil: at("14:00") });
    const firing = await Promise.all([
      ingest("first", "13:01", "13:01", "13:01", "firing", "DEGRADED"),
      ingest("first", "13:01", "13:01", "13:01", "firing", "DEGRADED"),
    ]);
    expect(firing.map((item) => item.duplicate).sort()).toEqual([false, true]);
    await ingest("first", "13:01", "13:02", "13:02", "resolved", "OPERATIONAL");
    await ingest("second", "13:03", "13:03", "13:03", "firing", "MAJOR_OUTAGE");
    await ingest("other", "13:04", "13:04", "13:04", "firing", "PARTIAL_OUTAGE");
    await ingest("second", "13:03", "13:05", "13:05", "resolved", "OPERATIONAL");
    expect((await loadCurrentSignals(db, new Date(at("13:05")))).get("alerts")?.automaticState).toBe("PARTIAL_OUTAGE");
    await ingest("other", "13:04", "13:06", "13:06", "resolved", "OPERATIONAL");
    await ingest("late", "13:07", "13:08", "13:08", "resolved", "OPERATIONAL");
    await ingest("late", "13:07", "13:07", "13:09", "firing", "MAJOR_OUTAGE");
    expect((await loadCurrentSignals(db, new Date(at("13:10")))).get("alerts")?.automaticState).toBe("OPERATIONAL");
    expect(await count(db, "status_signal_events")).toBe((ingestCount ?? 0) + 8);
    expect(await count(db, "status_incidents")).toBe(incidentCount);
    expect(await db.prepare("SELECT occurrence_id AS id FROM status_alert_occurrences WHERE component_id = 'alerts' AND resolved_at IS NULL").all()).toEqual(expect.objectContaining({ results: [] }));
    await rollupCurrentDay(db, new Date(at("13:10")), { policy: "v2" });
    expect(await rollup(db, "alerts")).toMatchObject({ operational_seconds: 360, degraded_seconds: 60, outage_seconds: 180, uptime_percent: 65 });
    await ingest("queue-first", "13:11", "13:11", "13:11", "firing", "MAJOR_OUTAGE");
    await ingest("queue-first", "13:11", "13:13", "13:14", "resolved", "OPERATIONAL");
    await ingest("queue-late", "13:12", "13:12", "13:12", "firing", "PARTIAL_OUTAGE");
    expect((await loadCurrentSignals(db, new Date(at("13:15")))).get("alerts")?.automaticState).toBe("PARTIAL_OUTAGE");
  }, 25_000);

  it("preserves v1 rollups and accepts legacy alert aliases", async () => {
    const id = "renamed-web";
    await component(db, id, "ALERTMANAGER", 99);
    await db.batch([
      db.prepare("INSERT INTO status_component_slug_aliases (legacy_slug, component_id) VALUES (?, ?)").bind("legacy-web", id),
      db.prepare("INSERT INTO status_daily_rollups (component_id, day, operational_seconds, uptime_percent, policy_version) VALUES (?, ?, ?, ?, 'v1')")
        .bind(id, primaryDay, 3600, 37),
    ]);
    await rollupCurrentDay(db, new Date(at("15:00")), { policy: "v2" });
    expect(await rollup(db, id)).toMatchObject({ policy_version: "v1", operational_seconds: 3600, uptime_percent: 37 });
    await rollupCurrentDay(db, new Date(nextDay("00:10")), { policy: "v2" });
    expect(await rollup(db, id, "2026-10-02")).toMatchObject({ policy_version: "v2", unknown_seconds: 600, uptime_percent: null });
    await expect(ingestAlertObservation(db, {
      componentSlug: "legacy-web", state: "MAJOR_OUTAGE", observedAt: nextDay("00:11"), fingerprint: "legacy-emitter",
    })).resolves.toMatchObject({ accepted: true, duplicate: false });
    await rollupCurrentDay(db, new Date(nextDay("00:15")));
    expect(await rollup(db, id, "2026-10-02")).toMatchObject({ policy_version: "v2", unknown_seconds: 600, uptime_percent: null });
    expect(await db.prepare("SELECT component_id FROM status_probe_results WHERE source = 'ALERTMANAGER' AND component_id = ?").bind(id).first()).toEqual({ component_id: id });
  }, 30_000);

  it("reconstructs an older v1 day only when effective evidence covers the entire activated window", async () => {
    await component(db, "reconstructed", "MANUAL", 39);
    await confirmSignalCoverage(db, { componentSlug: "reconstructed", source: "MANUAL", confirmedAt: at("00:00"), validUntil: nextDay("00:00") });
    await db.prepare(`INSERT INTO status_daily_rollups (component_id, day, unknown_seconds, policy_version)
      VALUES ('reconstructed', ?, 86400, 'v1')`).bind(primaryDay).run();
    await rollupCurrentDay(db, new Date(nextDay("00:15")), { policy: "v2" });
    expect(await rollup(db, "reconstructed")).toMatchObject({ policy_version: "v2", unknown_seconds: 0, operational_seconds: 86_400, uptime_percent: 100 });
  });

  it("keeps previously confirmed windows intact when the required source mode changes", async () => {
    await component(db, "mode-changed", "MANUAL", 40);
    await confirmSignalCoverage(db, { componentSlug: "mode-changed", source: "MANUAL", confirmedAt: at("15:00"), validUntil: at("16:00") });
    await db.prepare("UPDATE status_components SET signal_mode = 'ALERTMANAGER', updated_at = ? WHERE id = 'mode-changed'").bind(at("15:30")).run();
    const current = await loadCurrentSignals(db, new Date(at("15:40")));
    expect(current.get("mode-changed")).toEqual({ automaticState: null, coverageMissing: true });
    await confirmSignalCoverage(db, { componentSlug: "mode-changed", source: "ALERTMANAGER", confirmedAt: at("15:45"), validUntil: at("16:00") });
    await rollupCurrentDay(db, new Date(at("15:50")), { policy: "v2" });
    expect(await rollup(db, "mode-changed")).toMatchObject({ operational_seconds: 2100, unknown_seconds: 54_900, uptime_percent: 100 });
  });

  it("applies maintenance and bounded overrides before automatic source coverage", async () => {
    await component(db, "overridden", "MANUAL", 41);
    await confirmSignalCoverage(db, { componentSlug: "overridden", source: "MANUAL", confirmedAt: at("12:00"), validUntil: at("13:00") });
    await createOverride(db, "operator", {
      componentSlug: "overridden", state: "MAJOR_OUTAGE", reason: "Falha confirmada antes do período de manutenção",
      expiresAt: at("13:45"),
    }, new Date(at("13:15")));
    await db.batch([
      db.prepare(`INSERT INTO status_maintenances
        (id, title, description, state, starts_at, ends_at, published, created_at, updated_at)
        VALUES ('maintenance-v2', 'Manutenção', '', 'COMPLETED', ?, ?, 1, ?, ?)`)
        .bind(at("13:30"), at("13:40"), at("08:00"), at("13:40")),
      db.prepare("INSERT INTO status_maintenance_components VALUES ('maintenance-v2', 'overridden')"),
    ]);
    await rollupCurrentDay(db, new Date(at("14:00")), { policy: "v2" });
    expect(await rollup(db, "overridden")).toMatchObject({
      operational_seconds: 3600, outage_seconds: 1200, maintenance_seconds: 600, unknown_seconds: 45_000, uptime_percent: 77.78,
    });
  });

  testProbeDiagnostics(() => db);
});

function testProbeDiagnostics(database: () => D1Database) {
  it("keeps manual probes and rejected destinations outside official rollups, while scheduling timeout diagnostics", async () => {
    const db = database();
    await component(db, "bad-destination", "SYNTHETIC", 36, { probe: "https://bad.example/" });
    await component(db, "timeout-destination", "SYNTHETIC", 37, { probe: "https://good.example/timeout" });
    await component(db, "redirect-destination", "SYNTHETIC", 38, { probe: "https://good.example/redirect" });
    const allowed = ["https://good.example/timeout", "https://good.example/redirect"];
    const network = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith("/redirect")) return new Response(null, { status: 302, headers: { location: "https://example.invalid/" } });
      throw new DOMException("unpublished timeout detail", "TimeoutError");
    });
    const before = await count(db, "status_probe_results");
    await expect(testComponentProbe(db, "bad-destination", network, allowed)).resolves.toEqual({ state: "MAJOR_OUTAGE", reason: "invalid_target", latencyMs: null });
    await expect(testComponentProbe(db, "timeout-destination", network, allowed)).resolves.toMatchObject({ reason: "timeout" });
    expect(await count(db, "status_probe_results")).toBe(before);
    expect(network).toHaveBeenCalledTimes(1);
    await runScheduledProbes(db, network, nextDay("01:50"), { policy: "v2", allowedTargets: allowed, sampleTime: () => new Date(nextDay("02:00")) });
    await runScheduledProbes(db, network, nextDay("01:50"), { policy: "v2", allowedTargets: allowed, sampleTime: () => new Date(nextDay("02:00")) });
    await runScheduledProbes(db, network, nextDay("01:55"), { policy: "v2", allowedTargets: allowed, sampleTime: () => new Date(nextDay("02:01")) });
    expect(network.mock.calls.every(([, init]) => init?.method === "GET" && init.redirect === "manual")).toBe(true);
    await rollupCurrentDay(db, new Date(nextDay("02:06")), { policy: "v2" });
    expect(await rollup(db, "bad-destination", "2026-10-02")).toMatchObject({ outage_seconds: 0, uptime_percent: null });
    expect(await rollup(db, "redirect-destination", "2026-10-02")).toMatchObject({ outage_seconds: 0, uptime_percent: null });
    expect(await rollup(db, "timeout-destination", "2026-10-02")).toMatchObject({ outage_seconds: 300, uptime_percent: 0 });
    expect((await db.prepare("SELECT metadata_json AS metadata FROM status_probe_results WHERE component_id = 'timeout-destination'").all()).results)
      .toEqual([{ metadata: '{"reason":"timeout"}' }, { metadata: '{"reason":"timeout"}' }]);
  }, 25_000);
}

describe.each(["D1 local", "SQLite WAL"] as const)("v1 ingestion and seeding on %s", (profile) => {
  let db: D1Database;
  let close: () => void | Promise<void>;
  beforeAll(async () => { ({ db, close } = await createStorage(profile)); }, 30_000);
  afterAll(async () => { await close?.(); });

  it("tells recurrences of the same Alertmanager fingerprint apart by the occurrence start", async () => {
    await component(db, "recurring", "ALERTMANAGER", 60);
    await db.prepare("UPDATE status_components SET failure_threshold = 1, recovery_threshold = 1 WHERE id = 'recurring'").run();
    const state = async () => (await db.prepare("SELECT automatic_state AS state FROM status_components WHERE id = 'recurring'").first<{ state: string }>())?.state;
    const alert = (alertState: StatusState, observedAt: string, startsAt: string) =>
      ingestAlertObservation(db, { componentSlug: "recurring", state: alertState, fingerprint: "stable-fingerprint", observedAt, startsAt });
    const first = at("10:00");
    const second = nextDay("10:00");
    await expect(alert("MAJOR_OUTAGE", first, first)).resolves.toMatchObject({ accepted: true, duplicate: false });
    expect(await state()).toBe("MAJOR_OUTAGE");
    await expect(alert("OPERATIONAL", at("10:30"), first)).resolves.toMatchObject({ duplicate: false });
    expect(await state()).toBe("OPERATIONAL");
    await expect(alert("MAJOR_OUTAGE", second, second)).resolves.toMatchObject({ accepted: true, duplicate: false, automaticStateChanged: true });
    expect(await state()).toBe("MAJOR_OUTAGE");
    await expect(alert("MAJOR_OUTAGE", nextDay("10:05"), second)).resolves.toMatchObject({ accepted: true, duplicate: true });
    await expect(alert("MAJOR_OUTAGE", nextDay("10:05"), "2026-10-02T10:00:00Z")).resolves.toMatchObject({ duplicate: true });
  });

  it("seeds YAML components in a valid state and tolerates legacy UNKNOWN rows in the v1 snapshot", async () => {
    await seedStatusConfig(db, parseStatusConfig("components:\n  - slug: yaml-seeded\n    name: Seeded by YAML\n    description: Componente criado pela importação.\n    signalMode: MANUAL\n"), new Date(at("09:00")));
    const stored = () => db.prepare("SELECT automatic_state AS state FROM status_components WHERE slug = 'yaml-seeded'").first<{ state: string }>();
    expect(await stored()).toEqual({ state: "OPERATIONAL" });
    const published = async () => (await buildCanonicalSnapshot(db, at("09:30"))).components.find(({ slug }) => slug === "yaml-seeded");
    expect(await published()).toMatchObject({ automaticState: "OPERATIONAL", effectiveState: "OPERATIONAL" });
    await db.prepare("UPDATE status_components SET automatic_state = 'UNKNOWN' WHERE slug = 'yaml-seeded'").run();
    expect(await published()).toMatchObject({ automaticState: "OPERATIONAL", effectiveState: "OPERATIONAL" });
  });
});
