-- Repositories that have a task, a badge, or were returned by the badge search.
CREATE TABLE repos (
  id                INTEGER PRIMARY KEY,          -- GitHub repository databaseId
  owner             TEXT NOT NULL,                -- as returned by GitHub (display case)
  name              TEXT NOT NULL,
  owner_lc          TEXT NOT NULL,                -- lower-case, for matching
  name_lc           TEXT NOT NULL,
  stars             INTEGER NOT NULL DEFAULT 0,
  primary_language  TEXT,
  owner_type        TEXT                          -- decides which graph is shown
                    CHECK (owner_type IN ('User','Organization')),
  is_fork           INTEGER NOT NULL DEFAULT 0    -- a fork never has a badge
                    CHECK (is_fork IN (0,1)),
  readme_state      TEXT NOT NULL DEFAULT 'unchecked'
                    CHECK (readme_state IN ('unchecked','ok','missing','opted_out','too_large','error')),
  badge             TEXT                          -- first badge image in the README
                    CHECK (badge IN ('text','mint','silver','navy','orange')),
  readme_checked_at TEXT,                         -- ISO 8601 UTC, last answer: decides visibility
  readme_tried_at   TEXT,                         -- last turn in the queue, answered or not
  readme_prev_at    TEXT,                         -- the turn before: breaks ties in the queue
  issues_checked_at TEXT,                         -- last turn for a badge issue scan
  issues_prev_at    TEXT,
  discovered_at     TEXT,                         -- last time the repository search returned it
  added_at          TEXT NOT NULL,                -- place in the queues before the first check
  UNIQUE (owner_lc, name_lc)
);

-- One row per listed (or about-to-be-listed) issue.
CREATE TABLE tasks (
  id                INTEGER PRIMARY KEY,          -- GitHub issue databaseId
  repo_id           INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  number            INTEGER NOT NULL CHECK (number > 0),
  title             TEXT NOT NULL,                -- sanitised, max 300 chars
  labels_json       TEXT NOT NULL,                -- JSON array of other label names, sanitised, max 8
  comment_count     INTEGER NOT NULL DEFAULT 0,
  issue_created_at  TEXT NOT NULL,
  issue_updated_at  TEXT NOT NULL,
  first_seen_at     TEXT NOT NULL,
  -- Listed by the label: set by the label search only.
  marker_actor      TEXT,                         -- login that placed the label
  marker_basis      TEXT CHECK (marker_basis IN ('labeled_by_other','labeled_by_maintainer_author')),
  marked_at         TEXT,                         -- createdAt of that LabeledEvent
  label_verified_at TEXT,                         -- last time a search page confirmed it
  label_sweep       INTEGER,
  -- Listed by the README badge: set by the repository scan only.
  badge_verified_at TEXT,
  UNIQUE (repo_id, number),
  CHECK (label_verified_at IS NOT NULL OR badge_verified_at IS NOT NULL)
);
CREATE INDEX tasks_sweep ON tasks (label_sweep);

-- Operator-maintained removals. value is matched without case:
--   owner: "someone"   repo: "someone/project"   issue: "someone/project#12"
CREATE TABLE blocklist (
  kind       TEXT NOT NULL CHECK (kind IN ('owner','repo','issue')),
  value      TEXT NOT NULL COLLATE NOCASE,
  reason     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (kind, value)
);

-- Activity graphs. key is lower-case: "someone" is a user's contribution calendar,
-- "org/project" the commits of an organisation's repository.
CREATE TABLE graphs (
  key        TEXT PRIMARY KEY,
  levels     TEXT,                                -- one digit 0-4 per day, from a Sunday; NULL: no data
  fetched_at TEXT,                                -- when levels were read
  checked_at TEXT NOT NULL                        -- last attempt
);

-- Key/value collector state: sweep_id, sweep_seen, sweep_skipped, cursor, cursor_tries,
-- badge_cursor, badge_seen, badge_tries, backoff_until, graph_backoff_until. An empty value means
-- that the key is not set.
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
