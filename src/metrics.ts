import type { DailyRollup } from "./contracts";

export type UptimePolicy = "v1" | "v2";
export const OBSERVED_UPTIME_POLICY = "v2";

export type AvailabilityDurations = Pick<DailyRollup,
  "operationalSeconds" | "degradedSeconds" | "outageSeconds" | "maintenanceSeconds" | "unknownSeconds"
>;
export type DaySeverity =
  | "OPERATIONAL" | "OPERATIONAL_WITH_NOTICE" | "PARTIAL_OUTAGE"
  | "MAJOR_OUTAGE" | "MAINTENANCE" | "UNKNOWN";

export function emptyAvailabilityDurations(): AvailabilityDurations {
  return { operationalSeconds: 0, degradedSeconds: 0, outageSeconds: 0, maintenanceSeconds: 0, unknownSeconds: 0 };
}

export function observedSeconds(durations: AvailabilityDurations): number {
  return durations.operationalSeconds + durations.degradedSeconds + durations.outageSeconds + durations.maintenanceSeconds;
}

export function equivalentOutageSeconds(durations: AvailabilityDurations): number {
  return durations.outageSeconds + durations.degradedSeconds * 0.5;
}

export function calculateUptimePercentV2(durations: AvailabilityDurations): number | null {
  const observed = observedSeconds(durations);
  if (observed === 0) return null;
  const credited = durations.operationalSeconds + 0.5 * durations.degradedSeconds + durations.maintenanceSeconds;
  return Math.round(credited / observed * 10_000) / 100;
}

export function classifyDaySeverity(durations: AvailabilityDurations): DaySeverity {
  const observed = observedSeconds(durations);
  if (observed === 0) return "UNKNOWN";
  const impact = equivalentOutageSeconds(durations);
  if (impact === 0) return durations.maintenanceSeconds > 0 ? "MAINTENANCE" : "OPERATIONAL";
  if (impact >= 3600 || impact * 2 >= observed) return "MAJOR_OUTAGE";
  if (impact >= 900) return "PARTIAL_OUTAGE";
  return "OPERATIONAL_WITH_NOTICE";
}

export function aggregateAvailabilityV2(
  rows: readonly (AvailabilityDurations & { policyVersion?: UptimePolicy })[],
): number | null {
  const total = emptyAvailabilityDurations();
  for (const row of rows) {
    if (row.policyVersion !== OBSERVED_UPTIME_POLICY) continue;
    total.operationalSeconds += row.operationalSeconds;
    total.degradedSeconds += row.degradedSeconds;
    total.outageSeconds += row.outageSeconds;
    total.maintenanceSeconds += row.maintenanceSeconds;
  }
  return calculateUptimePercentV2(total);
}
