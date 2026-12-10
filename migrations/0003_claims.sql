-- Who has taken a task (docs/design.md 5, 6.9). Only a login, a kind, a time and a pull request
-- address, in the task row, so they go when the task goes. No comment text is ever stored.
ALTER TABLE tasks ADD COLUMN claim_by TEXT;
ALTER TABLE tasks ADD COLUMN claim_kind TEXT CHECK (claim_kind IN ('comment','pr'));
ALTER TABLE tasks ADD COLUMN claim_at TEXT;      -- comment time, or when the pull request was opened
ALTER TABLE tasks ADD COLUMN claim_url TEXT;     -- address of the pull request; NULL for a comment
ALTER TABLE tasks ADD COLUMN claim_more INTEGER NOT NULL DEFAULT 0;  -- other people with a valid claim
ALTER TABLE tasks ADD COLUMN claim_tried_at TEXT; -- last turn in the claim queue, answered or not
ALTER TABLE tasks ADD COLUMN claim_read_at TEXT;  -- when an answer last set the columns above
CREATE INDEX tasks_claim_by ON tasks (lower(claim_by)) WHERE claim_by IS NOT NULL;
