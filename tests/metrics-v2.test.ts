import { describe, expect, it } from "vitest";
import { aggregateAvailabilityV2, calculateUptimePercentV2, classifyDaySeverity, emptyAvailabilityDurations } from "../src/metrics";

const durations = emptyAvailabilityDurations;

describe("observed-window uptime v2", () => {
  it("keeps unknown seconds separate from healthy and degraded observations", () => {
    expect(calculateUptimePercentV2({ ...durations(), unknownSeconds: 86_400 })).toBeNull();
    expect(calculateUptimePercentV2({ ...durations(), operationalSeconds: 540, unknownSeconds: 85_860 })).toBe(100);
    expect(calculateUptimePercentV2({ ...durations(), operationalSeconds: 600, degradedSeconds: 100, maintenanceSeconds: 300 })).toBe(95);
  });

  it("classifies impact immediately below and at 15 and 60 minutes, and at half the observed window", () => {
    expect(classifyDaySeverity({ ...durations(), unknownSeconds: 86_400 })).toBe("UNKNOWN");
    expect(classifyDaySeverity({ ...durations(), operationalSeconds: 2400 })).toBe("OPERATIONAL");
    expect(classifyDaySeverity({ ...durations(), maintenanceSeconds: 300 })).toBe("MAINTENANCE");
    expect(classifyDaySeverity({ ...durations(), operationalSeconds: 10_000, degradedSeconds: 1799 })).toBe("OPERATIONAL_WITH_NOTICE");
    expect(classifyDaySeverity({ ...durations(), operationalSeconds: 10_000, degradedSeconds: 1800 })).toBe("PARTIAL_OUTAGE");
    expect(classifyDaySeverity({ ...durations(), operationalSeconds: 10_000, outageSeconds: 3599 })).toBe("PARTIAL_OUTAGE");
    expect(classifyDaySeverity({ ...durations(), operationalSeconds: 10_000, outageSeconds: 3600 })).toBe("MAJOR_OUTAGE");
    expect(classifyDaySeverity({ ...durations(), operationalSeconds: 240, outageSeconds: 240 })).toBe("MAJOR_OUTAGE");
    const fiveMinutes = { ...durations(), outageSeconds: 300, unknownSeconds: 86_100 };
    expect(calculateUptimePercentV2(fiveMinutes)).toBe(0);
    expect(classifyDaySeverity(fiveMinutes)).toBe("MAJOR_OUTAGE");
  });

  it("sums observed durations across uneven windows before rounding and excludes legacy days", () => {
    expect(aggregateAvailabilityV2([
      { ...durations(), policyVersion: "v1", outageSeconds: 86_400 },
      { ...durations(), policyVersion: "v2", operationalSeconds: 3600, unknownSeconds: 82_800 },
      { ...durations(), policyVersion: "v2", outageSeconds: 900, unknownSeconds: 85_500 },
      { ...durations(), policyVersion: "v2", unknownSeconds: 86_400 },
    ])).toBe(80);
    expect(aggregateAvailabilityV2([{ ...durations(), policyVersion: "v1", operationalSeconds: 300 }])).toBeNull();
  });
});
