-- Blocklist entry used by the fixtures (npm run db:seed:local). Local only.
INSERT OR IGNORE INTO blocklist (kind, value, reason)
VALUES ('repo', 'example-user/blocked', 'fixture');
