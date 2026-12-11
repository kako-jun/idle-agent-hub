-- What a repository says about contributions made with AI (docs/design.md 5, 6.10). Per repository,
-- so it goes when the repository goes. NULL policy_state: never read, and so never listed.
ALTER TABLE repos ADD COLUMN policy_state TEXT
  CHECK (policy_state IN ('allowed','prohibited','unstated'));
ALTER TABLE repos ADD COLUMN policy_quote TEXT;        -- the deciding sentence, cleaned, about 200 characters
ALTER TABLE repos ADD COLUMN policy_path TEXT;         -- the file it came from (one of POLICY_PATHS)
ALTER TABLE repos ADD COLUMN policy_line INTEGER;      -- its line in that file
ALTER TABLE repos ADD COLUMN policy_checked_at TEXT;   -- last successful read; NULL after a failed one
ALTER TABLE repos ADD COLUMN policy_tried_at TEXT;     -- last turn in the queue, answered or not
ALTER TABLE repos ADD COLUMN policy_prev_at TEXT;      -- the turn before: breaks ties in the queue
