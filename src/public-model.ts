import { sanitizePostmortemMarkdown } from "./core/markdown";
import { safeTimeZone } from "./core/presentation";
import { statusBrandSchema } from "./core/config";
import type { DailyRollup, PublicHistoryEvent, PublicIncident, PublicMaintenance, PublicStatusSnapshot, StatusComponent } from "./contracts";
import { aggregateAvailabilityV2, calculateUptimePercentV2, classifyDaySeverity, equivalentOutageSeconds, observedSeconds, type UptimePolicy } from "./metrics";

export type PublicPageRoute =
  | { kind: "home" | "api" | "not-found" }
  | { kind: "history"; page: number }
  | { kind: "history-month"; month?: string }
  | { kind: "incident" | "maintenance"; id: string };

export type PublicApiRoute =
  | { kind: "status" | "summary" | "components" }
  | { kind: "history"; page: number }
  | { kind: "incident"; id: string };

const validId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const dayMs = 86_400_000;
const retentionDays = 365;

export function publicLogo(value: string | null | undefined): string | undefined {
  const parsed = statusBrandSchema.shape.logoLight.safeParse(value ?? undefined);
  if (!parsed.success || !parsed.data) return undefined;
  return parsed.data.startsWith("/") ? parsed.data : new URL(parsed.data).href;
}

function pageNumber(segment: string): number {
  return /^[1-9]\d*$/.test(segment) ? Number(segment) : 0;
}

function resourceId(segment: string): string | null {
  try {
    const id = decodeURIComponent(segment);
    return validId.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function matchPublicPage(pathname: string): PublicPageRoute {
  if (pathname === "/") return { kind: "home" };
  if (pathname === "/history" || pathname === "/history/") return { kind: "history-month" };
  const month = /^\/history\/month\/(\d{4}-(?:0[1-9]|1[0-2]))\/?$/.exec(pathname)?.[1];
  if (month) return { kind: "history-month", month };
  if (pathname === "/public-api" || pathname === "/public-api/") return { kind: "api" };
  const match = /^\/(history|incidents|maintenances)\/([^/]+)\/?$/.exec(pathname);
  if (!match) return { kind: "not-found" };
  const [, collection, segment] = match;
  if (collection === "history") return { kind: "history", page: pageNumber(segment) };
  const id = resourceId(segment);
  if (!id) return { kind: "not-found" };
  return { kind: collection === "incidents" ? "incident" : "maintenance", id };
}

export function matchPublicApi(pathname: string): PublicApiRoute | null {
  if (pathname === "/api/v1/status") return { kind: "status" };
  if (pathname === "/api/v1/summary.json") return { kind: "summary" };
  if (pathname === "/api/v1/components.json") return { kind: "components" };
  const match = /^\/api\/v1\/(history|incidents)\/([^/]+)\.json$/.exec(pathname);
  if (!match) return null;
  if (match[1] === "history") return { kind: "history", page: pageNumber(match[2]) };
  return { kind: "incident", id: resourceId(match[2]) ?? "" };
}

export function publicIncident(snapshot: PublicStatusSnapshot, id: string): PublicIncident | undefined {
  if (!id) return undefined;
  const entries = snapshot.incidents ?? snapshot.activeIncidents;
  return entries.find((entry) => entry.id === id) ?? entries.find((entry) => entry.externalSlug === id);
}

export function publicMaintenance(snapshot: PublicStatusSnapshot, id: string): PublicMaintenance | undefined {
  if (!id) return undefined;
  return (snapshot.maintenanceDetails ?? snapshot.maintenances).find((maintenance) => maintenance.id === id);
}

export function publicEventPath(kind: PublicHistoryEvent["kind"], id: string): string {
  return `/${kind === "INCIDENT" ? "incidents" : "maintenances"}/${encodeURIComponent(id)}`;
}

function dayString(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

export function recentDays(generatedAt: string, count: number): string[] {
  const reference = Date.parse(generatedAt.slice(0, 10));
  if (!Number.isFinite(reference)) return [];
  return Array.from({ length: count }, (_value, index) => dayString(reference - (count - index - 1) * dayMs));
}

export interface HistoryMonth {
  month: string;
  days: string[];
}

export interface HistoryWindow {
  page: number;
  previousPage: number | null;
  nextPage: number | null;
  months: HistoryMonth[];
}

function monthDays(start: number, next: number, reference: number, retainedFrom: number): HistoryMonth {
  const first = Math.max(start, retainedFrom);
  const last = Math.min(next - dayMs, reference);
  const count = Math.max(0, Math.floor((last - first) / dayMs) + 1);
  return { month: dayString(start).slice(0, 7), days: Array.from({ length: count }, (_, index) => dayString(first + index * dayMs)) };
}

export function historyMonth(generatedAt: string, selected?: string, timeZone?: string) {
  const timestamp = Date.parse(generatedAt);
  if (!Number.isFinite(timestamp)) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: safeTimeZone(timeZone), year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(timestamp);
  const field = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  const current = `${field("year")}-${field("month")}`;
  const reference = Date.parse(`${current}-${field("day")}`);
  const month = selected ?? current;
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) || month > current) return null;
  const date = new Date(month + "-01T00:00:00Z");
  const year = date.getUTCFullYear();
  const index = date.getUTCMonth();
  const start = date.getTime();
  const next = Date.UTC(year, index + 1, 1);
  const retainedFrom = reference - (retentionDays - 1) * dayMs;
  if (next <= retainedFrom) return null;
  return {
    ...monthDays(start, next, reference, retainedFrom),
    previous: start > retainedFrom ? dayString(Date.UTC(year, index - 1, 1)).slice(0, 7) : null,
    next: month < current ? dayString(next).slice(0, 7) : null,
  };
}

export function historyWindow(generatedAt: string, page: number): HistoryWindow | null {
  const reference = Date.parse(generatedAt.slice(0, 10));
  if (!Number.isFinite(reference) || !Number.isSafeInteger(page) || page < 1 || page > 5) return null;
  const asDate = new Date(reference);
  const year = asDate.getUTCFullYear();
  const month = asDate.getUTCMonth();
  const first = month - (3 * page - 1);
  const retainedFrom = reference - (retentionDays - 1) * dayMs;
  if (Date.UTC(year, first + 3, 1) <= retainedFrom) return null;
  const months = Array.from({ length: 3 }, (_, index) =>
    monthDays(Date.UTC(year, first + index, 1), Date.UTC(year, first + index + 1, 1), reference, retainedFrom));
  return {
    page,
    previousPage: Date.UTC(year, first, 1) > retainedFrom ? page + 1 : null,
    nextPage: page > 1 ? page - 1 : null,
    months,
  };
}

export function resolvePublicPage(snapshot: PublicStatusSnapshot, route: PublicPageRoute): PublicPageRoute {
  if (route.kind === "history-month" && !historyMonth(snapshot.generatedAt, route.month, snapshot.brand?.timezone)) return { kind: "not-found" };
  if (route.kind === "history" && !historyWindow(snapshot.generatedAt, route.page)) return { kind: "not-found" };
  if (route.kind === "incident" && !publicIncident(snapshot, route.id)) return { kind: "not-found" };
  if (route.kind === "maintenance" && !publicMaintenance(snapshot, route.id)) return { kind: "not-found" };
  return route;
}

export function durationSeconds(start: string, end: string): number | null {
  const duration = Math.floor((Date.parse(end) - Date.parse(start)) / 1_000);
  return Number.isFinite(duration) ? Math.max(0, duration) : null;
}

export function incidentDuration(snapshot: PublicStatusSnapshot, incident: PublicIncident): number | null {
  return durationSeconds(incident.startedAt, incident.resolvedAt ?? snapshot.generatedAt);
}

export function maintenanceDuration(maintenance: PublicMaintenance): number | null {
  return durationSeconds(maintenance.startsAt, maintenance.endsAt);
}

export function recentNotices(snapshot: PublicStatusSnapshot): PublicHistoryEvent[] {
  const reference = Date.parse(snapshot.generatedAt);
  const active = snapshot.activeIncidents.map(({ id, title, state, startedAt, componentSlugs }): PublicHistoryEvent => ({
    id, title, state, occurredAt: startedAt, componentSlugs, kind: "INCIDENT",
  }));
  const maintenance = snapshot.maintenances.map(({ id, title, state, startsAt, componentSlugs }): PublicHistoryEvent => ({
    id, title, state, occurredAt: startsAt, componentSlugs, kind: "MAINTENANCE",
  }));
  return [...snapshot.history, ...active, ...maintenance].filter(({ occurredAt }) => {
    const timestamp = Date.parse(occurredAt);
    return timestamp > reference - 7 * dayMs && timestamp <= reference;
  }).sort((left, right) => Date.parse(right.occurredAt) - Date.parse(left.occurredAt));
}

export function historyEvents(snapshot: PublicStatusSnapshot, window: Pick<HistoryWindow, "months">): PublicHistoryEvent[] {
  const dates = new Set(window.months.flatMap((month) => month.days));
  return snapshot.history.filter((event) => {
    const timestamp = Date.parse(event.occurredAt);
    return Number.isFinite(timestamp) && dates.has(dayString(timestamp));
  });
}

/** Snapshots written before the policy was published carry no `uptimePolicy`; they keep the v2 reading. */
export function snapshotPolicy(snapshot: Pick<PublicStatusSnapshot, "uptimePolicy">): UptimePolicy {
  return snapshot.uptimePolicy === "v1" ? "v1" : "v2";
}

/** Only rollups written under the instance's active policy feed its charts. Rows without a version are v1. */
export function policyRollup(row: DailyRollup | undefined, policy: UptimePolicy = "v2"): DailyRollup | undefined {
  if (!row) return undefined;
  return (row.policyVersion === "v2") === (policy === "v2") ? row : undefined;
}

/** v1 day colour, as the pre-v2 page chose it: maintenance, then any outage, then degraded. */
function v1DaySeverity(row: DailyRollup) {
  if (observedSeconds(row) === 0) return "UNKNOWN" as const;
  if (row.maintenanceSeconds > 0) return "MAINTENANCE" as const;
  if (row.outageSeconds > 0) return "MAJOR_OUTAGE" as const;
  if (row.degradedSeconds > 0) return "OPERATIONAL_WITH_NOTICE" as const;
  return "OPERATIONAL" as const;
}

export function chartValues(days: readonly string[], rows: readonly DailyRollup[], generatedAt: string, policy: UptimePolicy = "v2") {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const reference = Date.parse(generatedAt);
  const daily = days.map((day) => {
    const source = byDay.get(day);
    const row = policyRollup(source, policy);
    const observed = row ? observedSeconds(row) : 0;
    const elapsed = Math.min(86_400, Math.max(0, Math.floor((reference - Date.parse(day)) / 1_000)));
    const availability = !row ? null : policy === "v2" ? calculateUptimePercentV2(row) : observed ? row.uptimePercent : null;
    return {
      day,
      severity: !row ? "UNKNOWN" as const : policy === "v2" ? classifyDaySeverity(row) : v1DaySeverity(row),
      availability,
      impactSeconds: row && observed ? equivalentOutageSeconds(row) : null,
      observedSeconds: observed,
      gapSeconds: Math.max(row?.unknownSeconds ?? 0, elapsed - observed),
      legacy: policy === "v2" && source != null && !row,
    };
  });
  // v1 keeps the unweighted mean of the stored daily percentages over observed days; a null percentage counts as 0.
  const measured = daily.flatMap(({ availability, observedSeconds: observed }) => observed > 0 ? [availability ?? 0] : []);
  return {
    availability: policy === "v2" ? aggregateAvailabilityV2(days.flatMap((day) => byDay.get(day) ?? []))
      : measured.length ? measured.reduce((total, value) => total + value, 0) / measured.length : null,
    observedSeconds: daily.reduce((total, row) => total + row.observedSeconds, 0),
    gapSeconds: daily.reduce((total, row) => total + row.gapSeconds, 0),
    daily,
  };
}

export function publicComponentState(component: StatusComponent) {
  return component.coverageMissing && component.effectiveState === "OPERATIONAL" ? null : component.effectiveState;
}

function publicTiming(snapshot: PublicStatusSnapshot) {
  const { version, generatedAt, freshness } = snapshot;
  return { version, generatedAt, freshness };
}

function v1Component(component: StatusComponent) {
  const { id, slug, name, description, order, signalMode, automaticState, effectiveState, active, visible, coverageMissing } = component;
  return { id, slug, name, description, order, signalMode, automaticState, effectiveState, active, visible, ...(coverageMissing ? { coverageMissing: true } : {}) };
}

function v1Rollup({ componentSlug, day, operationalSeconds, degradedSeconds, outageSeconds, maintenanceSeconds, unknownSeconds, uptimePercent }: DailyRollup) {
  return { componentSlug, day, operationalSeconds, degradedSeconds, outageSeconds, maintenanceSeconds, unknownSeconds, uptimePercent };
}

function v1Incident({ id, title, impact, state, startedAt, resolvedAt, componentSlugs, updates }: PublicIncident) {
  return { id, title, impact, state, startedAt, resolvedAt, componentSlugs,
    updates: updates.map(({ stage, message, occurredAt }) => ({ stage, message, occurredAt })).sort((left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt)),
  };
}

function labeledComponent(component: StatusComponent) {
  const { slug, name, description, order, groupId } = component;
  return { slug, name, description, order, state: publicComponentState(component), groupId: groupId ?? null };
}

export function affectedPublicComponents(snapshot: PublicStatusSnapshot, slugs: string[]) {
  const affected = new Set(slugs);
  return [...snapshot.components, ...snapshot.historicalComponents ?? []].filter(({ slug }) => affected.has(slug)).map(({ slug, name }) => ({ slug, name }));
}

function incidentDetails(snapshot: PublicStatusSnapshot, incident: PublicIncident) {
  return {
    ...incident,
    durationSeconds: incidentDuration(snapshot, incident),
    affectedComponents: affectedPublicComponents(snapshot, incident.componentSlugs),
  };
}

export function publicApiPayload(snapshot: PublicStatusSnapshot, route: PublicApiRoute): object | null {
  const timing = publicTiming(snapshot);
  switch (route.kind) {
    case "status": {
      const days = new Set(recentDays(snapshot.generatedAt, 30));
      const live = new Set(snapshot.components.map(({ slug }) => slug));
      const liveEvents = <T extends { componentSlugs: string[] }>(entries: T[]) => entries.map((entry) => ({
        ...entry,
        componentSlugs: entry.componentSlugs.filter((slug) => live.has(slug)),
      })).filter((entry) => entry.componentSlugs.length > 0);
      return {
        ...timing,
        globalState: snapshot.globalState,
        components: snapshot.components.map(v1Component),
        rollups: snapshot.rollups.filter((row) => days.has(row.day)).map(v1Rollup),
        activeIncidents: liveEvents(snapshot.activeIncidents.map(v1Incident)),
        maintenances: liveEvents(snapshot.maintenances),
        history: liveEvents(snapshot.history),
      };
    }
    case "summary": return { ...timing, globalState: snapshot.globalState, ...(snapshot.brand ? { brand: snapshot.brand } : {}), activeIncidents: snapshot.activeIncidents.map(({ id, title, state, impact, startedAt }) => ({ id, title, state, impact, startedAt })), recentNotices: recentNotices(snapshot) };
    case "components": return { ...timing, components: snapshot.components.map(labeledComponent), groups: snapshot.groups ?? [] };
    case "history": {
      const window = historyWindow(snapshot.generatedAt, route.page);
      if (!window) return null;
      const days = new Set(window.months.flatMap((month) => month.days));
      return {
        ...timing,
        ...window,
        components: snapshot.components.map((component) => {
          const rows = snapshot.rollups.filter((row) => row.componentSlug === component.slug && days.has(row.day));
          return {
            ...labeledComponent(component),
            months: window.months.map(({ month, days: monthDays }) => ({ month, ...chartValues(monthDays, rows, snapshot.generatedAt, snapshotPolicy(snapshot)) })),
          };
        }),
        rollups: snapshot.rollups.filter((row) => days.has(row.day)),
        events: historyEvents(snapshot, window),
      };
    }
    case "incident": {
      const incident = publicIncident(snapshot, route.id);
      return incident ? { ...timing, incident: incidentDetails(snapshot, incident) } : null;
    }
  }
}

export function sanitizePublicSnapshot(snapshot: PublicStatusSnapshot): PublicStatusSnapshot {
  const components = snapshot.components.filter((component) => component.active && component.visible).map((component) => ({
    ...v1Component(component),
    ...(component.groupId != null ? { groupId: component.groupId } : {}),
  }));
  const slugs = new Set(components.map((component) => component.slug));
  const historical = (snapshot.historicalComponents ?? []).filter(({ slug }) => !slugs.has(slug)).map(({ slug, name }) => ({ slug, name }));
  const publicEventSlugs = new Set([...slugs, ...historical.map(({ slug }) => slug)]);
  const groupsPresent = new Set(components.map((component) => component.groupId));
  const onlyPublic = (componentSlugs: string[]) => [...new Set(componentSlugs.filter((slug) => publicEventSlugs.has(slug)))];
  const incidents = (entries: PublicIncident[]) => entries.map((entry) => ({
    ...v1Incident(entry),
    componentSlugs: onlyPublic(entry.componentSlugs),
    ...(entry.externalSlug ? { externalSlug: entry.externalSlug } : {}),
    ...(entry.state === "RESOLVED" && entry.postmortemMarkdown ? { postmortemMarkdown: sanitizePostmortemMarkdown(entry.postmortemMarkdown) } : {}),
  })).filter((incident) => incident.componentSlugs.length > 0);
  const maintenance = (entries: PublicMaintenance[]) => entries.map(({ id, title, description, state, startsAt, endsAt, componentSlugs }) => ({
    id, title, description, state, startsAt, endsAt, componentSlugs: onlyPublic(componentSlugs),
  })).filter((entry) => entry.componentSlugs.length > 0);
  const { brand } = snapshot;
  return {
    ...publicTiming(snapshot),
    globalState: components.length && (snapshot.globalState !== "OPERATIONAL" || components.every((component) => !component.coverageMissing)) ? snapshot.globalState : null,
    ...(snapshot.revision != null ? { revision: snapshot.revision } : {}),
    ...(snapshot.uptimePolicy ? { uptimePolicy: snapshot.uptimePolicy } : {}),
    components,
    ...(historical.length ? { historicalComponents: historical } : {}),
    rollups: snapshot.rollups.filter((row) => slugs.has(row.componentSlug)).map((row) => ({
      ...v1Rollup(row),
      ...(row.policyVersion != null ? { policyVersion: row.policyVersion } : {}),
    })),
    activeIncidents: incidents(snapshot.activeIncidents),
    maintenances: maintenance(snapshot.maintenances),
    history: snapshot.history.map(({ id, kind, title, state, occurredAt, componentSlugs }) => ({ id, kind, title, state, occurredAt, componentSlugs: onlyPublic(componentSlugs) }))
      .filter((event) => event.componentSlugs.length > 0 && Number.isFinite(Date.parse(event.occurredAt)))
      .sort((left, right) => Date.parse(right.occurredAt) - Date.parse(left.occurredAt)),
    ...(snapshot.incidents ? { incidents: incidents(snapshot.incidents) } : {}),
    ...(snapshot.maintenanceDetails ? { maintenanceDetails: maintenance(snapshot.maintenanceDetails) } : {}),
    ...(snapshot.groups ? { groups: snapshot.groups.filter((group) => groupsPresent.has(group.id)).map(({ id, slug, name, description, order, collapsedByDefault }) => ({ id, slug, name, description, order, collapsedByDefault })) } : {}),
    ...(brand ? { brand: { name: brand.name, subtitle: brand.subtitle, logoLight: publicLogo(brand.logoLight), logoDark: publicLogo(brand.logoDark), accentPreset: brand.accentPreset, defaultTheme: brand.defaultTheme, locale: brand.locale, timezone: brand.timezone, palette: Object.fromEntries(Object.entries(brand.palette ?? {}).filter(([key, value]) => ["operational", "degraded", "outage", "maintenance", "unknown", "accent"].includes(key) && /^#[\da-f]{6}$/i.test(value))) } } : {}),
  };
}
