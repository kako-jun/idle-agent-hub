-- What a repository says about contributions made with AI (docs/design.md 5, 6.10). Per repository,
-- so it goes when the repository goes. NULL policy_state: never read, and so never listed.
-- It is read together with the README, in the same turn, so it needs no queue columns of its own.
ALTER TABLE repos ADD COLUMN policy_state TEXT
  CHECK (policy_state IN ('allowed','prohibited','unstated'));
ALTER TABLE repos ADD COLUMN policy_quote TEXT;        -- the deciding sentence, cleaned, at most 200 characters
ALTER TABLE repos ADD COLUMN policy_path TEXT;         -- the file it came from (one of POLICY_PATHS)
ALTER TABLE repos ADD COLUMN policy_line INTEGER;      -- the line where its paragraph starts
ALTER TABLE repos ADD COLUMN policy_checked_at TEXT;   -- last SUCCESSFUL read (never cleared by a failure)
ALTER TABLE repos ADD COLUMN policy_ok INTEGER NOT NULL DEFAULT 0
  CHECK (policy_ok IN (0,1));                          -- 1: the last read succeeded; 0: it failed
ALTER TABLE repos ADD COLUMN policy_clear INTEGER NOT NULL DEFAULT 0;  -- reads in a row that found no refusal in a refusing repository
