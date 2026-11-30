CREATE TABLE status_effective_transitions (
  component_id TEXT NOT NULL REFERENCES status_components(id),
  source_key TEXT NOT NULL,
  effective_at TEXT NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (component_id, source_key, effective_at)
);
CREATE INDEX idx_status_effective_transitions_time ON status_effective_transitions(component_id, effective_at);
CREATE INDEX idx_status_effective_transitions_global_time ON status_effective_transitions(effective_at);

CREATE TABLE status_source_coverage (
  component_id TEXT NOT NULL REFERENCES status_components(id),
  source_key TEXT NOT NULL,
  confirmed_from TEXT NOT NULL,
  valid_until TEXT NOT NULL CHECK (valid_until > confirmed_from),
  PRIMARY KEY (component_id, source_key, confirmed_from)
);
CREATE INDEX idx_status_source_coverage_validity ON status_source_coverage(component_id, valid_until);
CREATE INDEX idx_status_source_coverage_global_validity ON status_source_coverage(valid_until, confirmed_from);

CREATE TABLE status_signal_heads (
  component_id TEXT PRIMARY KEY REFERENCES status_components(id),
  version TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  state TEXT,
  state_changed_at TEXT,
  failures INTEGER NOT NULL,
  successes INTEGER NOT NULL,
  failure_state TEXT,
  valid_until TEXT NOT NULL
);

CREATE TABLE status_alert_occurrences (
  component_id TEXT NOT NULL REFERENCES status_components(id),
  source_key TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  started_at TEXT NOT NULL,
  resolved_at TEXT,
  state TEXT NOT NULL,
  last_event_at TEXT NOT NULL,
  PRIMARY KEY (component_id, source_key, occurrence_id)
);
CREATE INDEX idx_status_alert_occurrences_open ON status_alert_occurrences(component_id, source_key, resolved_at);

CREATE TABLE status_signal_events (
  id TEXT PRIMARY KEY,
  component_id TEXT NOT NULL REFERENCES status_components(id),
  source_key TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  transition TEXT NOT NULL,
  event_at TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  UNIQUE (component_id, source_key, occurrence_id, transition)
);

CREATE TABLE status_component_slug_aliases (
  legacy_slug TEXT PRIMARY KEY,
  component_id TEXT NOT NULL REFERENCES status_components(id)
);
