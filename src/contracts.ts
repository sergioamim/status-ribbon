export const STATUS_STATES = [
  "OPERATIONAL",
  "DEGRADED",
  "PARTIAL_OUTAGE",
  "MAJOR_OUTAGE",
  "MAINTENANCE",
] as const;
export type StatusState = (typeof STATUS_STATES)[number];

export const FRESHNESS = ["fresh", "stale", "unknown"] as const;
export type Freshness = (typeof FRESHNESS)[number];
export const SIGNAL_MODES = ["SYNTHETIC", "ALERTMANAGER", "MANUAL", "COMPOSITE"] as const;
export type SignalMode = (typeof SIGNAL_MODES)[number];
export const INCIDENT_STATES = ["INVESTIGATING", "IDENTIFIED", "MONITORING", "RESOLVED"] as const;
export type IncidentState = (typeof INCIDENT_STATES)[number];
export const MAINTENANCE_STATES = ["SCHEDULED", "IN_PROGRESS", "COMPLETED", "CANCELLED"] as const;
export type MaintenanceState = (typeof MAINTENANCE_STATES)[number];

export interface StatusComponent {
  id: string;
  slug: string;
  name: string;
  description: string;
  order: number;
  signalMode: SignalMode;
  automaticState: StatusState;
  effectiveState: StatusState;
  active: boolean;
  visible: boolean;
  groupId?: string | null;
  coverageMissing?: boolean;
}

export interface DailyRollup {
  componentSlug: string;
  day: string;
  operationalSeconds: number;
  degradedSeconds: number;
  outageSeconds: number;
  maintenanceSeconds: number;
  unknownSeconds: number;
  uptimePercent: number | null;
  policyVersion?: "v1" | "v2";
}

export interface PublicIncidentUpdate {
  stage: IncidentState;
  message: string;
  occurredAt: string;
}

export interface PublicIncident {
  id: string;
  title: string;
  impact: StatusState;
  state: IncidentState;
  startedAt: string;
  resolvedAt: string | null;
  componentSlugs: string[];
  updates: PublicIncidentUpdate[];
  externalSlug?: string | null;
  postmortemMarkdown?: string | null;
}

export interface PublicMaintenance {
  id: string;
  title: string;
  description: string;
  state: MaintenanceState;
  startsAt: string;
  endsAt: string;
  componentSlugs: string[];
}

export interface PublicHistoryEvent {
  id: string;
  kind: "INCIDENT" | "MAINTENANCE";
  title: string;
  state: IncidentState | MaintenanceState;
  occurredAt: string;
  componentSlugs: string[];
}

export interface PublicComponentGroup {
  id: string;
  slug: string;
  name: string;
  description: string;
  order: number;
  collapsedByDefault: boolean;
}

export interface PublicBrand {
  name: string;
  subtitle: string;
  logoLight?: string | null;
  logoDark?: string | null;
  accentPreset?: string | null;
  defaultTheme: "light" | "dark" | "system";
  locale: "pt-BR" | "en";
  timezone: string;
  palette: Record<string, string>;
}

export interface PublicStatusSnapshot {
  version: string;
  generatedAt: string;
  freshness: Freshness;
  globalState: StatusState | null;
  components: StatusComponent[];
  rollups: DailyRollup[];
  activeIncidents: PublicIncident[];
  maintenances: PublicMaintenance[];
  history: PublicHistoryEvent[];
  revision?: number;
  /** Availability policy of the instance that built the snapshot. Absent in snapshots published before it existed. */
  uptimePolicy?: "v1" | "v2";
  incidents?: PublicIncident[];
  maintenanceDetails?: PublicMaintenance[];
  historicalComponents?: Array<{ slug: string; name: string }>;
  groups?: PublicComponentGroup[];
  brand?: PublicBrand;
}
