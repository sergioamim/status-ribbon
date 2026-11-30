-- Forward-only operational state for anti-flapping. Existing rows preserve
-- their automatic state until a new observation crosses its threshold.
ALTER TABLE status_components ADD COLUMN cooldown_seconds INTEGER NOT NULL DEFAULT 300;
ALTER TABLE status_components ADD COLUMN automatic_state_changed_at TEXT;
CREATE INDEX IF NOT EXISTS idx_status_components_active_probe ON status_components(active, signal_mode, probe_url);
CREATE INDEX IF NOT EXISTS idx_status_maintenances_window ON status_maintenances(starts_at, ends_at, state);
