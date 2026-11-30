CREATE TRIGGER status_publication_from_audit
AFTER INSERT ON status_audit_log
WHEN NEW.entity_type IN ('component', 'component_group', 'incident', 'maintenance', 'override', 'site_settings', 'seed')
BEGIN
  INSERT INTO status_snapshot_revisions (created_at)
  VALUES (NEW.occurred_at);
END;

CREATE INDEX idx_status_snapshot_pending ON status_snapshot_revisions(revision) WHERE promoted_at IS NULL;
