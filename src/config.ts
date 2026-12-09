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
