CREATE TABLE status_push_detection (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  revision INTEGER NOT NULL
);

CREATE TABLE status_push_component_state (
  component_id TEXT PRIMARY KEY,
  last_state TEXT NOT NULL CHECK (last_state IN ('OPERATIONAL', 'DEGRADED', 'PARTIAL_OUTAGE', 'MAJOR_OUTAGE')),
  episode_revision INTEGER
);

CREATE TABLE status_push_events (
  revision INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  subscriber_watermark INTEGER NOT NULL,
  scan_cursor INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_status_push_events_expiry ON status_push_events(expires_at);

CREATE TABLE status_push_deliveries (
  event_revision INTEGER NOT NULL REFERENCES status_push_events(revision) ON DELETE CASCADE,
  subscription_id INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'accepted', 'expired', 'rejected', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  lease_id TEXT,
  lease_expires_at TEXT,
  PRIMARY KEY (event_revision, subscription_id)
);
CREATE INDEX idx_status_push_deliveries_due ON status_push_deliveries(event_revision, next_attempt_at)
  WHERE state = 'pending';
