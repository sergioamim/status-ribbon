CREATE TABLE status_component_signal_modes (
  component_id TEXT NOT NULL REFERENCES status_components(id),
  effective_at TEXT NOT NULL,
  signal_mode TEXT NOT NULL CHECK (signal_mode IN ('SYNTHETIC', 'ALERTMANAGER', 'MANUAL', 'COMPOSITE')),
  PRIMARY KEY (component_id, effective_at)
);
CREATE INDEX idx_status_component_signal_modes_time ON status_component_signal_modes(effective_at);
CREATE INDEX idx_status_signal_events_accepted ON status_signal_events(component_id, accepted_at);

INSERT INTO status_component_signal_modes (component_id, effective_at, signal_mode)
SELECT id, COALESCE(activated_at, created_at), signal_mode FROM status_components;

CREATE TRIGGER status_component_signal_modes_after_insert
AFTER INSERT ON status_components
BEGIN
  INSERT INTO status_component_signal_modes (component_id, effective_at, signal_mode)
  VALUES (NEW.id, COALESCE(NEW.activated_at, NEW.created_at), NEW.signal_mode);
END;

CREATE TRIGGER status_component_signal_modes_after_update
AFTER UPDATE OF signal_mode ON status_components
WHEN NEW.signal_mode != OLD.signal_mode
BEGIN
  INSERT INTO status_component_signal_modes (component_id, effective_at, signal_mode)
  VALUES (
    NEW.id,
    MAX(NEW.updated_at, (SELECT MAX(effective_at) FROM status_component_signal_modes WHERE component_id = NEW.id)),
    NEW.signal_mode
  )
  ON CONFLICT(component_id, effective_at) DO UPDATE SET signal_mode = excluded.signal_mode;
END;
