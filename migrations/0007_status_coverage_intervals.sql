-- Preserve the union of existing coverage, including gaps between confirmations.
CREATE TABLE status_source_coverage_compacted (
  component_id TEXT NOT NULL REFERENCES status_components(id),
  source_key TEXT NOT NULL,
  confirmed_from TEXT NOT NULL,
  valid_until TEXT NOT NULL CHECK (valid_until > confirmed_from),
  PRIMARY KEY (component_id, source_key, confirmed_from)
);

WITH preceding_coverage AS (
  SELECT *,
    MAX(valid_until) OVER (
      PARTITION BY component_id, source_key ORDER BY confirmed_from
      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    ) AS preceding_end
  FROM status_source_coverage
), numbered_intervals AS (
  SELECT *,
    SUM(CASE WHEN confirmed_from <= preceding_end THEN 0 ELSE 1 END) OVER (
      PARTITION BY component_id, source_key ORDER BY confirmed_from
      ROWS UNBOUNDED PRECEDING
    ) AS interval_number
  FROM preceding_coverage
)
INSERT INTO status_source_coverage_compacted (component_id, source_key, confirmed_from, valid_until)
SELECT component_id, source_key, MIN(confirmed_from), MAX(valid_until)
FROM numbered_intervals
GROUP BY component_id, source_key, interval_number;

DROP TABLE status_source_coverage;
ALTER TABLE status_source_coverage_compacted RENAME TO status_source_coverage;
CREATE INDEX idx_status_source_coverage_global_validity ON status_source_coverage(valid_until, confirmed_from);

-- Serialize the merge inside the existing write transaction for every source.
-- With disjoint intervals, the last start at or before the incoming end
-- determines whether the incoming confirmation touches an existing interval.
CREATE TRIGGER status_merge_source_coverage
BEFORE INSERT ON status_source_coverage
WHEN NEW.valid_until > NEW.confirmed_from
  AND NOT EXISTS (
    SELECT 1 FROM status_source_coverage
    WHERE component_id = NEW.component_id AND source_key = NEW.source_key
      AND confirmed_from = NEW.confirmed_from
  )
  AND NEW.confirmed_from <= (
    SELECT valid_until FROM status_source_coverage
    WHERE component_id = NEW.component_id AND source_key = NEW.source_key
      AND confirmed_from <= NEW.valid_until
    ORDER BY confirmed_from DESC LIMIT 1
  )
BEGIN
  -- If the preceding interval stops before the incoming start, move the first
  -- interval to its right so that it embraces the new start.
  UPDATE status_source_coverage SET confirmed_from = NEW.confirmed_from
  WHERE rowid = (
    SELECT rowid FROM status_source_coverage
    WHERE component_id = NEW.component_id AND source_key = NEW.source_key
      AND confirmed_from > NEW.confirmed_from AND confirmed_from <= NEW.valid_until
    ORDER BY confirmed_from LIMIT 1
  )
  AND COALESCE((
    SELECT valid_until FROM status_source_coverage
    WHERE component_id = NEW.component_id AND source_key = NEW.source_key
      AND confirmed_from <= NEW.confirmed_from
    ORDER BY confirmed_from DESC LIMIT 1
  ), '') < NEW.confirmed_from;

  -- Extend the anchor to the later of the imported end and the last touched end.
  UPDATE status_source_coverage
  SET valid_until = MAX(NEW.valid_until, (
    SELECT valid_until FROM status_source_coverage
    WHERE component_id = NEW.component_id AND source_key = NEW.source_key
      AND confirmed_from <= NEW.valid_until
    ORDER BY confirmed_from DESC LIMIT 1
  ))
  WHERE rowid = (
    SELECT rowid FROM status_source_coverage
    WHERE component_id = NEW.component_id AND source_key = NEW.source_key
      AND confirmed_from <= NEW.confirmed_from
    ORDER BY confirmed_from DESC LIMIT 1
  )
  AND valid_until < MAX(NEW.valid_until, (
    SELECT valid_until FROM status_source_coverage
    WHERE component_id = NEW.component_id AND source_key = NEW.source_key
      AND confirmed_from <= NEW.valid_until
    ORDER BY confirmed_from DESC LIMIT 1
  ));

  DELETE FROM status_source_coverage
  WHERE component_id = NEW.component_id AND source_key = NEW.source_key
    AND confirmed_from > NEW.confirmed_from AND confirmed_from <= NEW.valid_until;

  SELECT RAISE(IGNORE);
END;

CREATE INDEX idx_status_probe_results_retention ON status_probe_results(observed_at);
