import type { SignalMode, StatusState } from "./contracts";
import { calculateUptimePercentV2, emptyAvailabilityDurations } from "./metrics";

export const SIGNAL_SEVERITY: Record<StatusState, number> = {
  OPERATIONAL: 0,
  MAINTENANCE: 1,
  DEGRADED: 2,
  PARTIAL_OUTAGE: 3,
  MAJOR_OUTAGE: 4,
};
export const DEFAULT_SOURCE_FRESHNESS_SECONDS = 900;

type Source = "SYNTHETIC" | "ALERTMANAGER" | "MANUAL";
export type CoverageSource = Source | "ALERTMANAGER_FAILURE";
export type SourceCoverage = { sourceKey: CoverageSource; confirmedFrom: string; validUntil: string };
export type EffectiveTransition = { sourceKey: Source; effectiveAt: string; state: StatusState | null };
export type SignalModeBoundary = { mode: SignalMode; effectiveAt: string };
export type TimedWindow = { startsAt: string; endsAt: string };
export type Timeline = {
  mode: SignalMode;
  modeHistory?: SignalModeBoundary[];
  activatedAt: string;
  evidenceFrom: string;
  transitions: EffectiveTransition[];
  coverage: SourceCoverage[];
  overrides?: Array<TimedWindow & { state: StatusState }>;
  maintenances?: TimedWindow[];
};

const enabledSources: Record<SignalMode, readonly Source[]> = {
  SYNTHETIC: ["SYNTHETIC"],
  ALERTMANAGER: ["ALERTMANAGER"],
  MANUAL: ["MANUAL"],
  COMPOSITE: ["SYNTHETIC", "ALERTMANAGER"],
};
const durationKey = {
  OPERATIONAL: "operationalSeconds", DEGRADED: "degradedSeconds", MAINTENANCE: "maintenanceSeconds",
  PARTIAL_OUTAGE: "outageSeconds", MAJOR_OUTAGE: "outageSeconds", UNKNOWN: "unknownSeconds",
} as const;

function prepareTimeline(timeline: Timeline) {
  const date = (value: string) => Date.parse(value);
  const activatedAt = date(timeline.activatedAt);
  const verifiedFrom = Math.max(activatedAt, date(timeline.evidenceFrom));
  const modes = (timeline.modeHistory ?? []).map((item) => ({ mode: item.mode, at: date(item.effectiveAt) }))
    .sort((a, b) => b.at - a.at);
  const transitions = timeline.transitions.map((item) => ({ ...item, time: date(item.effectiveAt) }))
    .sort((a, b) => b.time - a.time);
  const sourceIntervals = new Map<CoverageSource, Array<{ sourceKey: CoverageSource; from: number; until: number }>>();
  for (const item of [...timeline.coverage].sort((a, b) => a.confirmedFrom.localeCompare(b.confirmedFrom))) {
    const interval = { sourceKey: item.sourceKey, from: date(item.confirmedFrom), until: date(item.validUntil) };
    const intervals = sourceIntervals.get(item.sourceKey) ?? [];
    const previous = intervals.at(-1);
    if (previous && interval.from <= previous.until) previous.until = Math.max(previous.until, interval.until);
    else intervals.push(interval);
    sourceIntervals.set(item.sourceKey, intervals);
  }
  const coverage = [...sourceIntervals.values()].flat();
  const maintenances = (timeline.maintenances ?? []).map((item) => ({ from: date(item.startsAt), until: date(item.endsAt) }));
  const overrides = (timeline.overrides ?? []).map((item) => ({ state: item.state, from: date(item.startsAt), until: date(item.endsAt) }))
    .sort((a, b) => b.from - a.from);
  return { activatedAt, verifiedFrom, mode: timeline.mode, modes, transitions, coverage, maintenances, overrides };
}

function automaticStateAt(timeline: ReturnType<typeof prepareTimeline>, at: number) {
  if (at < timeline.verifiedFrom) return { automaticState: null, coverageMissing: true };
  const mode = timeline.modes.find((item) => item.at <= at)?.mode ?? timeline.mode;
  let mostSevereFailure: StatusState | null = null;
  let coverageMissing = false;
  for (const source of enabledSources[mode]) {
    const current = timeline.transitions.find((entry) => entry.sourceKey === source && entry.time <= at)?.state;
    const confirms = (key: CoverageSource) => timeline.coverage.some((item) => item.sourceKey === key && item.from <= at && at < item.until);
    const fullCoverage = confirms(source);
    if (!fullCoverage || !current) coverageMissing = true;
    if (current && current !== "OPERATIONAL" && (fullCoverage || (source === "ALERTMANAGER" && confirms("ALERTMANAGER_FAILURE")))) {
      if (!mostSevereFailure || SIGNAL_SEVERITY[current] > SIGNAL_SEVERITY[mostSevereFailure]) mostSevereFailure = current;
    }
  }
  return { automaticState: mostSevereFailure ?? (coverageMissing ? null : "OPERATIONAL" as const), coverageMissing };
}

export function currentSignalState(timeline: Timeline, at: Date) {
  return automaticStateAt(prepareTimeline(timeline), at.getTime());
}

function effectiveStateAt(timeline: ReturnType<typeof prepareTimeline>, at: number): StatusState | null {
  if (at < timeline.activatedAt) return null;
  const active = (item: { from: number; until: number }) => item.from <= at && at < item.until;
  if (timeline.maintenances.some(active)) return "MAINTENANCE";
  return timeline.overrides.find(active)?.state ?? automaticStateAt(timeline, at).automaticState;
}

export function rollupConfirmedDay(input: Timeline & { componentSlug: string; day: string; now: Date }) {
  const dayStart = Date.parse(`${input.day}T00:00:00.000Z`);
  const dayEnd = dayStart + 86_400_000;
  const end = Math.min(dayEnd, Math.max(dayStart, input.now.getTime()));
  const timeline = prepareTimeline(input);
  const boundaries = [...new Set([
    dayStart, end, timeline.activatedAt, timeline.verifiedFrom,
    ...timeline.modes.map((item) => item.at),
    ...timeline.transitions.map((item) => item.time),
    ...timeline.coverage.flatMap((item) => [item.from, item.until]),
    ...[...timeline.overrides, ...timeline.maintenances].flatMap((item) => [item.from, item.until]),
  ].filter((time) => time >= dayStart && time <= end))].sort((a, b) => a - b);
  const durations = emptyAvailabilityDurations();
  for (let index = 0; index + 1 < boundaries.length; index += 1) {
    const at = boundaries[index];
    // Allocate each elapsed whole second once, even with subsecond event boundaries.
    const seconds = Math.floor((boundaries[index + 1] - dayStart) / 1000) - Math.floor((at - dayStart) / 1000);
    const state = effectiveStateAt(timeline, at);
    durations[durationKey[state ?? "UNKNOWN"]] += seconds;
  }
  return {
    componentSlug: input.componentSlug, day: input.day, ...durations,
    uptimePercent: calculateUptimePercentV2(durations), policyVersion: "v2" as const,
  };
}
