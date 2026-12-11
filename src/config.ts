const HOUR = 60 * 60 * 1000

export const LABEL = 'idle-agent-welcome'
export const SEARCH_QUERY = `is:issue is:open is:public archived:false label:"${LABEL}" sort:created-asc`
// Small, so that parsing stays within the CPU limit even with very long issue bodies.
export const PAGE_SIZE = 25
// Failed attempts at one search page before the sweep starts over (the page halves each time).
export const SEARCH_TRIES = 5
export const SEARCH_CAP = 1000
export const README_BATCH = 3
export const REPO_PAGE_SIZE = 50
export const BADGE_SCAN_BATCH = 3
export const BADGE_ISSUE_PAGE = 30
export const BADGE_STALE_AFTER_MS = 24 * HOUR
export const README_TTL_MINUTES = 360
export const README_MAX_AGE_MS = 24 * HOUR
export const STALE_AFTER_MS = 6 * HOUR
export const PURGE_AFTER_MS = 7 * 24 * HOUR
export const MAX_TASKS_PER_REPO = 20
export const MIN_RATE_REMAINING = 200
// Of all README files of one repository together.
export const README_MAX_BYTES = 131072
export const README_HTML_MAX_BYTES = 524288
export const GRAPH_USER_BATCH = 4
export const GRAPH_REPO_BATCH = 3
export const GRAPH_TTL_MS = 24 * HOUR
export const GRAPH_RETRY_MS = HOUR
export const GRAPH_MAX_AGE_MS = 7 * 24 * HOUR
export const VISIBLE_LIMIT = 200
export const DEFAULT_SITE_ORIGIN = 'https://idle-agent-hub.llll-ll.com'

/** Root-level and GitHub-recognised README locations, in query alias order. */
export const README_PATHS = [
  'README.md',
  'README',
  'readme.md',
  'Readme.md',
  'README.markdown',
  'README.rst',
  'README.txt',
  '.github/README.md',
  'docs/README.md',
] as const

/** The line that a taker's comment consists of (docs/design.md 6.9). Compared without case. */
export const CLAIM_MARKER = 'idle-agent-hub: taking this'
// A comment claim holds this long from its time; a pull request claim while it is open.
export const CLAIM_VALID_MS = 7 * 24 * HOUR
// Listed tasks asked about per run (one request), and the most that one answer may weigh.
export const CLAIM_BATCH = 20
export const CLAIM_RESPONSE_MAX_BYTES = 1048576
export const CLAIM_COMMENTS = 10
// An issue with more comments gets one more request for the older ones, up to this many in all.
export const CLAIM_COMMENTS_MAX = 30
// Requests of the claim stage per run, extra comment pages and retries after a too large answer included.
export const CLAIM_MAX_REQUESTS = 4
// At most this many claims of one login count at the same time (the earliest ones).
export const CLAIM_MAX_PER_LOGIN = 5
export const CLAIM_REFERENCES = 5
// A claim that no answer has confirmed for this long is not shown (the task counts as free).
export const CLAIM_MAX_AGE_MS = 24 * HOUR

// The AI contribution policy of a listed repository (docs/design.md 6.10) is read with its README (same
// queue, same turn). A read stays good this long; after that the card says "not checked". The most
// that the policy files of one repository may weigh together:
export const POLICY_MAX_AGE_MS = 24 * HOUR
// A repository whose last successful read is older than this is not listed at all ("not checked" for too long).
export const POLICY_HIDE_AFTER_MS = 72 * HOUR
export const POLICY_MAX_BYTES = 262144
