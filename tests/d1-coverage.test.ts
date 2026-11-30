import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { SqliteStorageAdapter } from "../src/adapters/node-vps/sqlite";
import { retainRawObservations } from "../src/runtime";
import { rollupCurrentConfirmedDay } from "../src/signal-store";

const migrations = fileURLToPath(new URL("../migrations/", import.meta.url));
const day = "2026-07-20";
const minute = (value: number) => new Date(Date.parse(day) + value * 60_000).toISOString();

async function withDatabase(run: (database: SqliteStorageAdapter, directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "status-intervals-"));
  const database = new SqliteStorageAdapter(join(directory, "status.sqlite"));
  try {
    await run(database, directory);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
}

async function seedComponents(db: SqliteStorageAdapter) {
  await db.prepare("INSERT INTO status_components (id, slug, name, description, display_order, signal_mode, created_at, updated_at, activated_at, signal_v2_since) VALUES (?, ?, ?, '', 1, 'SYNTHETIC', ?, ?, ?, ?)")
    .bind("api", "api", "API", minute(0), minute(0), minute(0), minute(0)).run();
  await db.prepare("INSERT INTO status_components (id, slug, name, description, display_order, signal_mode, created_at, updated_at, activated_at, signal_v2_since) VALUES (?, ?, ?, '', 2, 'SYNTHETIC', ?, ?, ?, ?)")
    .bind("other", "other", "Other API", minute(0), minute(0), minute(0), minute(0)).run();
}

it("consolidates existing evidence and preserves availability, source, component and gaps", async () => {
  await withDatabase(async (db, directory) => {
    const oldMigrations = join(directory, "legacy");
    await mkdir(oldMigrations);
    for (const file of (await readdir(migrations)).filter(name => /^[0-9]{4}_/.test(name) && Number(name.slice(0, 4)) < 7)) {
      await copyFile(join(migrations, file), join(oldMigrations, file));
    }
    db.migrate(oldMigrations);
    await seedComponents(db);
    const insert = (from: number, until: number, component = "api", source = "SYNTHETIC") =>
      db.prepare("INSERT INTO status_source_coverage VALUES (?, ?, ?, ?) ON CONFLICT(component_id, source_key, confirmed_from) DO NOTHING")
        .bind(component, source, minute(from), minute(until));
    const coverage = () => db.prepare("SELECT confirmed_from AS start, valid_until AS end FROM status_source_coverage WHERE component_id = 'api' AND source_key = 'SYNTHETIC' ORDER BY confirmed_from")
      .all<{ start: string; end: string }>();
    const expected = (intervals: number[][]) => intervals.map(([from, until]) => ({ start: minute(from), end: minute(until) }));
    const rollup = () => db.prepare("SELECT * FROM status_daily_rollups WHERE day = ? ORDER BY component_id").bind(day).all();
    await db.batch([
      insert(0, 10), insert(2, 4), insert(6, 12), insert(11, 15), insert(30, 45),
      insert(10, 35, "other"), insert(5, 40, "api", "ALERTMANAGER_FAILURE"),
      db.prepare("INSERT INTO status_effective_transitions VALUES ('api', 'SYNTHETIC', ?, 'OPERATIONAL')").bind(minute(0)),
      db.prepare("INSERT INTO status_effective_transitions VALUES ('api', 'SYNTHETIC', ?, 'MAJOR_OUTAGE')").bind(minute(10)),
      db.prepare("INSERT INTO status_effective_transitions VALUES ('api', 'SYNTHETIC', ?, 'OPERATIONAL')").bind(minute(12)),
    ]);
    await rollupCurrentConfirmedDay(db, new Date(minute(60)));
    const original = await rollup();
    expect(original.results[0]).toMatchObject({ outage_seconds: 120, operational_seconds: 1680, unknown_seconds: 1800 });
    db.migrate(migrations);
    expect((await coverage()).results).toEqual(expected([[0, 15], [30, 45]]));
    await rollupCurrentConfirmedDay(db, new Date(minute(60)));
    expect(await rollup()).toEqual(original);

    await db.batch([insert(20, 24), insert(15, 20), insert(26, 31), insert(15, 20)]);
    expect((await coverage()).results).toEqual(expected([[0, 24], [26, 45]]));
    await insert(24, 26).run();
    await insert(24, 26).run();
    expect((await coverage()).results).toEqual(expected([[0, 45]]));
    expect((await db.prepare("SELECT COUNT(*) AS n FROM status_source_coverage").first<{ n: number }>())?.n).toBe(3);
  });
});

it("uses the date index and deletes at most 500 expired observations per batch", async () => {
  await withDatabase(async db => {
    db.migrate(migrations);
    await seedComponents(db);
    await db.prepare("WITH RECURSIVE batch(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM batch WHERE i < 510) INSERT INTO status_probe_results (id, component_id, source, observed_state, observed_at) SELECT printf('old-%04d', i), 'api', 'SYNTHETIC', 'OPERATIONAL', '2026-07-01T00:00:00.000Z' FROM batch").run();
    await db.prepare("INSERT INTO status_probe_results (id, component_id, source, observed_state, observed_at) VALUES ('boundary', 'api', 'SYNTHETIC', 'OPERATIONAL', '2026-07-06T00:00:00.000Z')").run();
    const indexPlan = await db.prepare("EXPLAIN QUERY PLAN SELECT rowid FROM status_probe_results WHERE observed_at < ? ORDER BY observed_at, rowid LIMIT 500")
      .bind("2026-07-06T00:00:00.000Z").all<{ detail: string }>();
    expect(indexPlan.results[0].detail).toContain("COVERING INDEX idx_status_probe_results_retention");

    const count = () => db.prepare("SELECT COUNT(*) AS n FROM status_probe_results").first<{ n: number }>();
    await retainRawObservations(db, 14, new Date(minute(0)));
    expect((await count())?.n).toBe(11);
    await retainRawObservations(db, 14, new Date(minute(0)));
    expect(await db.prepare("SELECT id FROM status_probe_results").all()).toEqual({ results: [{ id: "boundary" }] });
  });
});
