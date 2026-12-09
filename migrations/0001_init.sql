-- Repositories that currently have at least one candidate task.
CREATE TABLE repos (
  id                INTEGER PRIMARY KEY,          -- GitHub repository databaseId
  owner             TEXT NOT NULL,                -- as returned by GitHub (display case)
  name              TEXT NOT NULL,
  owner_lc          TEXT NOT NULL,                -- lower-case, for matching
  name_lc           TEXT NOT NULL,
  stars             INTEGER NOT NULL DEFAULT 0,
  primary_language  TEXT,
  readme_state      TEXT NOT NULL DEFAULT 'unchecked'
                    CHECK (readme_state IN ('unchecked','ok','missing','opted_out','too_large','error')),
  badge             TEXT                          -- first badge image in the README
                    CHECK (badge IN ('text','mint','silver','navy','orange')),
  readme_checked_at TEXT,                         -- ISO 8601 UTC
  last_seen_sweep   INTEGER NOT NULL,
  UNIQUE (owner_lc, name_lc)
);

-- One row per listed (or about-to-be-listed) issue.
CREATE TABLE tasks (
  id               INTEGER PRIMARY KEY,           -- GitHub issue databaseId
  repo_id          INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  number           INTEGER NOT NULL CHECK (number > 0),
  title            TEXT NOT NULL,                 -- sanitised, max 300 chars
  labels_json      TEXT NOT NULL,                 -- JSON array of other label names, sanitised, max 8
  comment_count    INTEGER NOT NULL DEFAULT 0,
  issue_created_at TEXT NOT NULL,
  issue_updated_at TEXT NOT NULL,
  marker_actor     TEXT NOT NULL,                 -- login that placed the label
  marker_basis     TEXT NOT NULL CHECK (marker_basis IN ('labeled_by_other','labeled_by_maintainer_author')),
  marked_at        TEXT NOT NULL,                 -- createdAt of that LabeledEvent
  first_seen_at    TEXT NOT NULL,
  verified_at      TEXT NOT NULL,                 -- last time a search page confirmed it
  last_seen_sweep  INTEGER NOT NULL,
  UNIQUE (repo_id, number)
);
CREATE INDEX tasks_marked_at ON tasks (marked_at DESC);
CREATE INDEX tasks_sweep ON tasks (last_seen_sweep);

-- Operator-maintained removals. value is lower-case:
--   owner: "someone"   repo: "someone/project"   issue: "someone/project#12"
CREATE TABLE blocklist (
  kind       TEXT NOT NULL CHECK (kind IN ('owner','repo','issue')),
  value      TEXT NOT NULL,
  reason     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (kind, value)
);

-- Key/value collector state: sweep_id, sweep_seen, cursor, backoff_until.
CREATE TABLE collector_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One row per scheduled run, for the footer and for debugging. Keep the last 500.
CREATE TABLE collector_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL CHECK (status IN ('ok','error','skipped')),
  sweep_id    INTEGER,
  accepted    INTEGER NOT NULL DEFAULT 0,
  rejected    TEXT NOT NULL DEFAULT '{}',          -- JSON: {reason: count}
  removed     INTEGER NOT NULL DEFAULT 0,
  readmes     INTEGER NOT NULL DEFAULT 0,
  detail      TEXT NOT NULL DEFAULT ''             -- error message, never a token
);
