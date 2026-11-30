CREATE TABLE status_site_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  brand_name TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  logo_light TEXT,
  logo_dark TEXT,
  accent_preset TEXT,
  palette_json TEXT,
  default_theme TEXT NOT NULL DEFAULT 'system' CHECK (default_theme IN ('system', 'light', 'dark')),
  locale TEXT NOT NULL DEFAULT 'pt-BR' CHECK (locale IN ('pt-BR', 'en')),
  timezone TEXT NOT NULL DEFAULT 'UTC',
  updated_at TEXT NOT NULL
);

CREATE TABLE status_admin_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  totp_secret_enc TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0 CHECK (totp_enabled IN (0, 1)),
  totp_last_counter INTEGER,
  role TEXT NOT NULL DEFAULT 'ADMIN' CHECK (role = 'ADMIN'),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE status_admin_bootstrap (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  user_id TEXT NOT NULL REFERENCES status_admin_users(id),
  consumed_at TEXT NOT NULL
);

CREATE TABLE status_admin_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES status_admin_users(id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX idx_status_admin_sessions_user ON status_admin_sessions(user_id);
CREATE INDEX idx_status_admin_sessions_expiry ON status_admin_sessions(expires_at);

CREATE TABLE status_admin_login_limits (
  key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  window_started_at INTEGER NOT NULL,
  blocked_until INTEGER NOT NULL
);

CREATE TABLE status_component_groups (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  display_order INTEGER NOT NULL,
  collapsed_by_default INTEGER NOT NULL DEFAULT 0 CHECK (collapsed_by_default IN (0, 1)),
  visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_status_component_groups_order ON status_component_groups(display_order);

ALTER TABLE status_components ADD COLUMN group_id TEXT REFERENCES status_component_groups(id);
ALTER TABLE status_components ADD COLUMN activated_at TEXT;
ALTER TABLE status_components ADD COLUMN degraded_threshold_ms INTEGER;
ALTER TABLE status_components ADD COLUMN signal_v2_since TEXT;
UPDATE status_components SET activated_at = created_at WHERE active = 1 AND activated_at IS NULL;
CREATE INDEX idx_status_components_group ON status_components(group_id);

ALTER TABLE status_incidents ADD COLUMN external_slug TEXT;
ALTER TABLE status_incidents ADD COLUMN postmortem_markdown TEXT;
ALTER TABLE status_incidents ADD COLUMN postmortem_published_at TEXT;
ALTER TABLE status_incidents ADD COLUMN postmortem_author TEXT;
CREATE UNIQUE INDEX idx_status_incidents_external_slug ON status_incidents(external_slug);

CREATE TABLE status_snapshot_revisions (
  revision INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  promoted_at TEXT
);
