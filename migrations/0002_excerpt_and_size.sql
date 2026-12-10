-- Display text taken from the start of the issue body (about 200 characters, plain text) and a
-- rough size guess. Both live in the task row, so they go when the task goes (docs/design.md 5).
ALTER TABLE tasks ADD COLUMN excerpt TEXT;
ALTER TABLE tasks ADD COLUMN size_estimate TEXT
  CHECK (size_estimate IN ('small','medium','large'));
