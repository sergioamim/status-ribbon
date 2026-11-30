import { describe, expect, it } from "vitest";
import { calculateUptimePercent, canTransitionIncident, deriveAutomaticState, deriveAutomaticTransition, deriveGlobalState, effectiveState, rollupDay } from "../src/domain";

describe("status domain", () => {
  it("prioritizes maintenance, then valid override, then automatic state", () => {
    const now = new Date("2026-07-21T12:00:00Z");
    expect(effectiveState({ automaticState: "MAJOR_OUTAGE", overrideState: "OPERATIONAL", overrideExpiresAt: "2026-07-21T13:00:00Z", maintenanceState: "IN_PROGRESS", maintenanceStartsAt: "2026-07-21T11:00:00Z", maintenanceEndsAt: "2026-07-21T14:00:00Z", now })).toBe("MAINTENANCE");
    expect(effectiveState({ automaticState: "MAJOR_OUTAGE", overrideState: "OPERATIONAL", overrideExpiresAt: "2026-07-21T13:00:00Z", now })).toBe("OPERATIONAL");
  });
  it("does not flap after isolated failures and recovers only at threshold", () => {
    expect(deriveAutomaticState({ previous: "OPERATIONAL", consecutiveFailures: 1, consecutiveSuccesses: 0, failureThreshold: 2, recoveryThreshold: 2 })).toBe("OPERATIONAL");
    expect(deriveAutomaticState({ previous: "OPERATIONAL", consecutiveFailures: 2, consecutiveSuccesses: 0, failureThreshold: 2, recoveryThreshold: 2 })).toBe("MAJOR_OUTAGE");
    expect(deriveAutomaticState({ previous: "MAJOR_OUTAGE", consecutiveFailures: 0, consecutiveSuccesses: 2, failureThreshold: 2, recoveryThreshold: 2 })).toBe("OPERATIONAL");
  });
  it("holds a pending transition during the configured cooldown", () => {
    const firstFailure = deriveAutomaticTransition({ previous: "OPERATIONAL", observations: [{ observedState: "MAJOR_OUTAGE" }, { observedState: "MAJOR_OUTAGE" }], failureThreshold: 2, recoveryThreshold: 2, cooldownSeconds: 300, lastChangedAt: null, now: new Date("2026-07-21T12:00:00Z") });
    expect(firstFailure).toMatchObject({ next: "MAJOR_OUTAGE", changed: true, coolingDown: false });
    const recoveryDuringCooldown = deriveAutomaticTransition({ previous: "MAJOR_OUTAGE", observations: [{ observedState: "OPERATIONAL" }, { observedState: "OPERATIONAL" }], failureThreshold: 2, recoveryThreshold: 2, cooldownSeconds: 300, lastChangedAt: "2026-07-21T12:00:00Z", now: new Date("2026-07-21T12:01:00Z") });
    expect(recoveryDuringCooldown).toMatchObject({ next: "MAJOR_OUTAGE", changed: false, coolingDown: true });
  });
  it("keeps inactive or private components out of the global status", () => {
    expect(deriveGlobalState([{ id: "1", slug: "web", name: "Web", description: "", order: 1, signalMode: "MANUAL", automaticState: "OPERATIONAL", effectiveState: "OPERATIONAL", active: true, visible: true }, { id: "2", slug: "private", name: "Private", description: "", order: 2, signalMode: "MANUAL", automaticState: "MAJOR_OUTAGE", effectiveState: "MAJOR_OUTAGE", active: true, visible: false }])).toBe("OPERATIONAL");
  });
  it("uses the v1 denominator for degradation, maintenance and unknown windows", () => {
    expect(calculateUptimePercent({ operationalSeconds: 0, degradedSeconds: 0, outageSeconds: 0, maintenanceSeconds: 86_400, unknownSeconds: 0 })).toBe(100);
    expect(calculateUptimePercent({ operationalSeconds: 3600, degradedSeconds: 0, outageSeconds: 3600, maintenanceSeconds: 0, unknownSeconds: 79_200 })).toBe(4.17);
    expect(calculateUptimePercent({ operationalSeconds: 0, degradedSeconds: 0, outageSeconds: 0, maintenanceSeconds: 0, unknownSeconds: 0 })).toBeNull();
  });
  it("requires a real incident transition", () => { expect(canTransitionIncident("RESOLVED", "MONITORING")).toBe(false); expect(canTransitionIncident("IDENTIFIED", "MONITORING")).toBe(true); });
  it("builds deterministic daily rollups and records uncovered time as unknown", () => {
    expect(rollupDay({ componentSlug: "api", day: "2026-07-21", observations: [
      { componentSlug: "api", observedAt: "2026-07-21T06:00:00.000Z", observedState: "OPERATIONAL" },
      { componentSlug: "api", observedAt: "2026-07-21T18:00:00.000Z", observedState: "MAJOR_OUTAGE" },
    ] })).toMatchObject({ unknownSeconds: 21600, operationalSeconds: 43200, outageSeconds: 21600, uptimePercent: 50 });
  });
  it("does not project the latest observation into time that has not elapsed", () => {
    expect(rollupDay({
      componentSlug: "api",
      day: "2026-07-21",
      observations: [{ componentSlug: "api", observedAt: "2026-07-21T12:00:00.000Z", observedState: "OPERATIONAL" }],
      windowEnd: "2026-07-21T12:30:00.000Z",
    })).toMatchObject({ unknownSeconds: 43200, operationalSeconds: 1800, outageSeconds: 0, uptimePercent: 4 });
  });
  it("gives an active maintenance window precedence in the daily rollup", () => {
    expect(rollupDay({ componentSlug: "api", day: "2026-07-21", observations: [{ componentSlug: "api", observedAt: "2026-07-21T00:00:00.000Z", observedState: "MAJOR_OUTAGE" }], maintenanceWindows: [{ startsAt: "2026-07-21T12:00:00.000Z", endsAt: "2026-07-21T14:00:00.000Z" }] })).toMatchObject({ outageSeconds: 79_200, maintenanceSeconds: 7_200 });
  });
});
