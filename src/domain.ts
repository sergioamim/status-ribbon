import type { DailyRollup, MaintenanceState, StatusComponent, StatusState } from "./contracts";

const severity: Record<StatusState, number> = {
  OPERATIONAL: 0,
  MAINTENANCE: 1,
  DEGRADED: 2,
  PARTIAL_OUTAGE: 3,
  MAJOR_OUTAGE: 4,
};

export function deriveGlobalState(components: StatusComponent[]): StatusState | null {
  const publicComponents = components.filter((component) => component.active && component.visible);
  if (publicComponents.length === 0) return null;
  return publicComponents.reduce(
    (current, component) => severity[component.effectiveState] > severity[current] ? component.effectiveState : current,
    publicComponents[0].effectiveState,
  );
}

export function effectiveState(input: {
  automaticState: StatusState;
  overrideState?: StatusState | null;
  overrideExpiresAt?: string | null;
  maintenanceState?: MaintenanceState | null;
  maintenanceStartsAt?: string | null;
  maintenanceEndsAt?: string | null;
  now: Date;
}): StatusState {
  const now = input.now.getTime();
  const maintenanceActive = input.maintenanceState === "IN_PROGRESS" &&
    input.maintenanceStartsAt != null && input.maintenanceEndsAt != null &&
    new Date(input.maintenanceStartsAt).getTime() <= now && new Date(input.maintenanceEndsAt).getTime() > now;
  if (maintenanceActive) return "MAINTENANCE";
  if (input.overrideState && input.overrideExpiresAt && new Date(input.overrideExpiresAt).getTime() > now) {
    return input.overrideState;
  }
  return input.automaticState;
}

export function deriveAutomaticState(input: {
  previous: StatusState;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  failureThreshold: number;
  recoveryThreshold: number;
  failureState?: StatusState;
}): StatusState {
  if (input.consecutiveFailures >= input.failureThreshold) return input.failureState ?? "MAJOR_OUTAGE";
  if (input.consecutiveSuccesses >= input.recoveryThreshold) return "OPERATIONAL";
  return input.previous;
}

export type AutomaticObservation = Pick<TimedStatusObservation, "observedState">;

/** Observações devem ser passadas em ordem decrescente (mais recente primeiro). */
export function countConsecutiveOutcomes(observations: AutomaticObservation[]): {
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  latestFailureState: StatusState | undefined;
} {
  if (observations.length === 0) {
    return { consecutiveFailures: 0, consecutiveSuccesses: 0, latestFailureState: undefined };
  }

  const success = observations[0].observedState === "OPERATIONAL";
  let count = 0;
  let failureState: StatusState | undefined;
  for (const observation of observations) {
    const isSuccess = observation.observedState === "OPERATIONAL";
    if (isSuccess !== success) break;
    count += 1;
    if (!isSuccess && (!failureState || severity[observation.observedState] > severity[failureState])) {
      failureState = observation.observedState;
    }
  }
  return success
    ? { consecutiveFailures: 0, consecutiveSuccesses: count, latestFailureState: undefined }
    : { consecutiveFailures: count, consecutiveSuccesses: 0, latestFailureState: failureState };
}

export function deriveAutomaticTransition(input: {
  previous: StatusState;
  observations: AutomaticObservation[];
  failureThreshold: number;
  recoveryThreshold: number;
  cooldownSeconds: number;
  lastChangedAt?: string | null;
  now: Date;
}): { next: StatusState; changed: boolean; coolingDown: boolean } {
  const consecutive = countConsecutiveOutcomes(input.observations);
  const next = deriveAutomaticState({
    previous: input.previous,
    ...consecutive,
    failureThreshold: Math.max(1, input.failureThreshold),
    recoveryThreshold: Math.max(1, input.recoveryThreshold),
    failureState: consecutive.latestFailureState,
  });
  if (next === input.previous) return { next, changed: false, coolingDown: false };
  const lastChangedAt = input.lastChangedAt ? Date.parse(input.lastChangedAt) : Number.NaN;
  const coolingDown = Number.isFinite(lastChangedAt) && input.now.getTime() - lastChangedAt < input.cooldownSeconds * 1000;
  return coolingDown ? { next: input.previous, changed: false, coolingDown: true } : { next, changed: true, coolingDown: false };
}

export const UPTIME_POLICY_VERSION = "v1";

export type TimedStatusObservation = Pick<DailyRollup, "componentSlug"> & {
  observedAt: string;
  observedState: StatusState;
};

export function calculateUptimePercent(rollup: Pick<DailyRollup,
  "operationalSeconds" | "degradedSeconds" | "outageSeconds" | "maintenanceSeconds" | "unknownSeconds"
>): number | null {
  const denominator = rollup.operationalSeconds + rollup.degradedSeconds + rollup.outageSeconds +
    rollup.maintenanceSeconds + rollup.unknownSeconds;
  if (denominator === 0) return null;
  // v1: degradacao vale metade; manutencao planejada segue visivel e conta na janela;
  // desconhecido nunca e apresentado como operacional ou outage e reduz o percentual de forma conservadora.
  const numerator = rollup.operationalSeconds + rollup.degradedSeconds * 0.5 + rollup.maintenanceSeconds;
  return Math.round((numerator / denominator) * 10000) / 100;
}

export function rollupDay(input: {
  componentSlug: string;
  day: string;
  observations: TimedStatusObservation[];
  maintenanceWindows?: Array<{ startsAt: string; endsAt: string }>;
  /** Em um dia ainda em curso, o Cron não pode atribuir estado a tempo futuro. */
  windowEnd?: string;
}): DailyRollup {
  const start = Date.parse(`${input.day}T00:00:00.000Z`);
  const dayEnd = start + 86_400_000;
  const requestedEnd = input.windowEnd ? Date.parse(input.windowEnd) : dayEnd;
  const end = Number.isFinite(requestedEnd) ? Math.min(dayEnd, Math.max(start, requestedEnd)) : dayEnd;
  const observations = input.observations
    .map((observation) => ({ ...observation, time: Date.parse(observation.observedAt) }))
    .filter((observation) => Number.isFinite(observation.time) && observation.time < end)
    .sort((left, right) => left.time - right.time);
  const durations = { operationalSeconds: 0, degradedSeconds: 0, outageSeconds: 0, maintenanceSeconds: 0, unknownSeconds: 0 };
  const maintenanceWindows = (input.maintenanceWindows ?? [])
    .map((window) => ({ start: Date.parse(window.startsAt), end: Date.parse(window.endsAt) }))
    .filter((window) => Number.isFinite(window.start) && Number.isFinite(window.end) && window.start < end && window.end > start);
  const add = (state: StatusState | null, from: number, to: number) => {
    const seconds = Math.max(0, Math.floor((to - from) / 1000));
    if (!state) durations.unknownSeconds += seconds;
    else if (state === "OPERATIONAL") durations.operationalSeconds += seconds;
    else if (state === "DEGRADED") durations.degradedSeconds += seconds;
    else if (state === "MAINTENANCE") durations.maintenanceSeconds += seconds;
    else durations.outageSeconds += seconds;
  };
  const boundaries = [...new Set([
    ...observations.filter((observation) => observation.time > start && observation.time < end).map((observation) => observation.time),
    ...maintenanceWindows.flatMap((window) => [Math.max(start, window.start), Math.min(end, window.end)]),
    end,
  ])].sort((left, right) => left - right);
  let cursor = start;
  let state: StatusState | null = observations.filter((observation) => observation.time <= start).at(-1)?.observedState ?? null;
  for (const boundary of boundaries) {
    const maintenanceActive = maintenanceWindows.some((window) => window.start <= cursor && window.end > cursor);
    add(maintenanceActive ? "MAINTENANCE" : state, cursor, boundary);
    cursor = boundary;
    const observationsAtBoundary = observations.filter((observation) => observation.time === boundary);
    if (observationsAtBoundary.length) state = observationsAtBoundary.at(-1)?.observedState ?? state;
  }
  const rollup = { componentSlug: input.componentSlug, day: input.day, ...durations, uptimePercent: null };
  return { ...rollup, uptimePercent: calculateUptimePercent(rollup) };
}

const incidentTransitions: Record<string, readonly string[]> = {
  INVESTIGATING: ["IDENTIFIED", "MONITORING", "RESOLVED"],
  IDENTIFIED: ["INVESTIGATING", "MONITORING", "RESOLVED"],
  MONITORING: ["IDENTIFIED", "RESOLVED"],
  RESOLVED: [],
};
const maintenanceTransitions: Record<string, readonly string[]> = {
  SCHEDULED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export function canTransitionIncident(from: string, to: string): boolean {
  return incidentTransitions[from]?.includes(to) ?? false;
}
export function canTransitionMaintenance(from: string, to: string): boolean {
  return maintenanceTransitions[from]?.includes(to) ?? false;
}
