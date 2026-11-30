PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS status_components (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  display_order INTEGER NOT NULL UNIQUE,
  signal_mode TEXT NOT NULL CHECK (signal_mode IN ('SYNTHETIC','ALERTMANAGER','MANUAL','COMPOSITE')),
  probe_url TEXT,
  expected_content TEXT,
  timeout_ms INTEGER NOT NULL DEFAULT 5000,
  failure_threshold INTEGER NOT NULL DEFAULT 2,
  recovery_threshold INTEGER NOT NULL DEFAULT 2,
  automatic_state TEXT NOT NULL DEFAULT 'OPERATIONAL',
  active INTEGER NOT NULL DEFAULT 1,
  visible INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS status_probe_results (
  id TEXT PRIMARY KEY,
  component_id TEXT NOT NULL REFERENCES status_components(id),
  source TEXT NOT NULL,
  observed_state TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  latency_ms INTEGER,
  fingerprint TEXT,
  metadata_json TEXT,
  UNIQUE(component_id, source, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_status_probe_results_component_observed ON status_probe_results(component_id, observed_at DESC);
CREATE TABLE IF NOT EXISTS status_daily_rollups (
  component_id TEXT NOT NULL REFERENCES status_components(id), day TEXT NOT NULL,
  operational_seconds INTEGER NOT NULL DEFAULT 0, degraded_seconds INTEGER NOT NULL DEFAULT 0,
  outage_seconds INTEGER NOT NULL DEFAULT 0, maintenance_seconds INTEGER NOT NULL DEFAULT 0,
  unknown_seconds INTEGER NOT NULL DEFAULT 0, uptime_percent REAL, policy_version TEXT NOT NULL,
  PRIMARY KEY(component_id, day)
);
CREATE TABLE IF NOT EXISTS status_incidents (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, impact TEXT NOT NULL, state TEXT NOT NULL,
  started_at TEXT NOT NULL, resolved_at TEXT, published INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS status_incident_updates (
  id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES status_incidents(id), stage TEXT NOT NULL,
  message TEXT NOT NULL, occurred_at TEXT NOT NULL, actor TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_status_incident_updates_incident_time ON status_incident_updates(incident_id, occurred_at DESC);
CREATE TABLE IF NOT EXISTS status_incident_components (incident_id TEXT NOT NULL REFERENCES status_incidents(id), component_id TEXT NOT NULL REFERENCES status_components(id), PRIMARY KEY(incident_id, component_id));
CREATE TABLE IF NOT EXISTS status_maintenances (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, state TEXT NOT NULL,
  starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, published INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS status_maintenance_components (maintenance_id TEXT NOT NULL REFERENCES status_maintenances(id), component_id TEXT NOT NULL REFERENCES status_components(id), PRIMARY KEY(maintenance_id, component_id));
CREATE TABLE IF NOT EXISTS status_overrides (
  id TEXT PRIMARY KEY, component_id TEXT NOT NULL REFERENCES status_components(id), state TEXT NOT NULL, reason TEXT NOT NULL,
  expires_at TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, expired_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_status_overrides_active ON status_overrides(component_id, expires_at);
CREATE TABLE IF NOT EXISTS status_audit_log (id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, before_json TEXT, after_json TEXT, occurred_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS status_ingestion_keys (idempotency_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, received_at TEXT NOT NULL);
