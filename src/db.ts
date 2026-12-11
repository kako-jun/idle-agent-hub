import {
  BADGE_STALE_AFTER_MS,
  CLAIM_MAX_AGE_MS,
  CLAIM_MAX_PER_LOGIN,
  CLAIM_VALID_MS,
  GRAPH_MAX_AGE_MS,
  MAX_TASKS_PER_REPO,
  POLICY_HIDE_AFTER_MS,
  POLICY_MAX_AGE_MS,
  PURGE_AFTER_MS,
  README_MAX_AGE_MS,
  STALE_AFTER_MS,
  VISIBLE_LIMIT,
} from './config.ts'
import { activeClaim, type Claim, type ClaimColumns } from './claims.ts'
import type { Badge } from './mascots.ts'
import { policyUrl, type PolicyState } from './policy.ts'
import type { SizeEstimate } from './size.ts'
import { isoBefore } from './text.ts'

/** The subset of the D1 API this project uses. test/helpers/sqlite-d1.ts satisfies it too. */
export interface DbStatement {
  bind(...values: unknown[]): DbStatement
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  first<T = Record<string, unknown>>(): Promise<T | null>
  run(): Promise<{ meta: { changes: number } }>
}

export interface Db {
  prepare(sql: string): DbStatement
  batch(statements: DbStatement[]): Promise<{ meta: { changes: number } }[]>
}

export type RepoRow = {
  id: number
  owner: string
  name: string
  stars: number
  primary_language: string | null
  owner_type: OwnerType | null
  is_fork: boolean
}

export type OwnerType = 'User' | 'Organization'

export type MarkerBasis = 'labeled_by_other' | 'labeled_by_maintainer_author'

/** What is stored about an issue however it is listed. */
export type BadgeTaskRow = {
  id: number
  repo_id: number
  number: number
  title: string
  labels_json: string
  comment_count: number
  issue_created_at: string
  issue_updated_at: string
  /** Display text from the start of the body; never put into an instruction. */
  excerpt: string | null
  size_estimate: SizeEstimate | null
}

/** A task listed by the label. */
export type TaskRow = BadgeTaskRow & {
  marker_actor: string
  marker_basis: MarkerBasis
  marked_at: string
}

export type ListedBy = 'label' | 'badge'

/**
 * What the card says about contributions made with AI (docs/design.md 6.10). `prohibited` is never
 * here: such a repository is not listed. `unchecked`: the last read failed or is old, so nothing is
 * claimed. The quote is third-party text and the url is built from a known path, never copied.
 */
export type PolicyShown = {
  state: 'allowed' | 'unstated' | 'unchecked'
  quote: string | null
  url: string | null
}

export type VisibleTask = BadgeTaskRow &
  ClaimColumns & {
    listed_by: ListedBy
    /** When the label was placed; null for a badge listing. */
    marked_at: string | null
    owner: string
    name: string
    stars: number
    primary_language: string | null
    badge: Badge | null
    /** Key of the activity graph to show; null when there is no data to show. */
    graph_key: string | null
    /** The taker's own graph (a user key); null when there is no claim or no data. */
    claim_graph_key: string | null
    /** The claim that holds now (decided at display time), or null: the task is free. */
    claim: Claim | null
    policy: PolicyShown
  }

type PolicyColumns = {
  policy_raw: Exclude<PolicyState, 'prohibited'>
  policy_fresh: number
  policy_quote: string | null
  policy_path: string | null
  policy_line: number | null
}

export type BlockEntry = { kind: 'owner' | 'repo' | 'issue'; value: string }

export type ReadmeState = 'ok' | 'missing' | 'opted_out' | 'too_large' | 'error'

export type RunStatus = 'ok' | 'error' | 'skipped'

export type RunRecord = {
  status: RunStatus
  sweepId: number | null
  accepted: number
  rejected: Record<string, number>
  removed: number
  readmes: number
  detail: string
}

/** True when the task `t` of repository `r` is on the operator blocklist. */
const BLOCKED = `EXISTS (SELECT 1 FROM blocklist b WHERE
  (b.kind='owner' AND b.value=r.owner_lc) OR
  (b.kind='repo'  AND b.value=r.owner_lc||'/'||r.name_lc) OR
  (b.kind='issue' AND b.value=r.owner_lc||'/'||r.name_lc||'#'||t.number))`

/** Which graph a repository `r` shows: the user's, or the organisation repository's own. */
const GRAPH_KEY = `CASE r.owner_type WHEN 'User' THEN r.owner_lc
  WHEN 'Organization' THEN r.owner_lc||'/'||r.name_lc END`

/** The graphs worth keeping: those of listed, unblocked tasks. */
const WANTED_GRAPHS = `SELECT ${GRAPH_KEY} AS key
  FROM tasks t JOIN repos r ON r.id = t.repo_id
  WHERE r.owner_type IS NOT NULL AND NOT ${BLOCKED}
  UNION
  SELECT lower(t.claim_by) AS key
  FROM tasks t JOIN repos r ON r.id = t.repo_id
  WHERE t.claim_by IS NOT NULL AND NOT ${BLOCKED}`

/**
 * One login's claims count at most CLAIM_MAX_PER_LOGIN at a time: the earliest ones. The rest are
 * shown as free tasks (without the taker's graph), on the page and in the JSON alike.
 */
function capClaims<T extends { id: number; claim: Claim | null; claim_graph_key: string | null }>(
  tasks: T[],
): T[] {
  const byTime = tasks
    .filter((task) => task.claim)
    .sort((a, b) => Date.parse(a.claim!.at) - Date.parse(b.claim!.at) || a.id - b.id)
  const counts = new Map<string, number>()
  const dropped = new Set<number>()
  for (const task of byTime) {
    const login = task.claim!.by.toLowerCase()
    const held = counts.get(login) ?? 0
    counts.set(login, held + 1)
    if (held >= CLAIM_MAX_PER_LOGIN) dropped.add(task.id)
  }
  return tasks.map((task) =>
    dropped.has(task.id) ? { ...task, claim: null, claim_graph_key: null } : task,
  )
}

/**
 * The only query the public page and the JSON use. Fail closed: anything doubtful is hidden. A
 * labelled task does not wait for the README, a badge listing does (docs/design.md 4 and 5).
 */
export async function listVisibleTasks(db: Db, now: Date): Promise<VisibleTask[]> {
  const graphSince = isoBefore(now, GRAPH_MAX_AGE_MS)
  const readmeSince = isoBefore(now, README_MAX_AGE_MS)
  const policySince = isoBefore(now, POLICY_MAX_AGE_MS)
  const policyHideSince = isoBefore(now, POLICY_HIDE_AFTER_MS)
  const { results } = await db
    .prepare(
      `SELECT id, repo_id, number, title, labels_json, comment_count, issue_created_at,
              issue_updated_at, excerpt, size_estimate, owner, name, stars, primary_language, badge, graph_key,
              claim_graph_key, claim_by, claim_kind, claim_at, claim_url, claim_more, claim_read_at,
              policy_raw, policy_fresh, policy_quote, policy_path, policy_line,
              CASE WHEN by_label THEN 'label' ELSE 'badge' END AS listed_by,
              CASE WHEN by_label THEN marked_at END AS marked_at
       FROM (
         SELECT v.*, ROW_NUMBER() OVER (
                  PARTITION BY v.repo_id
                  ORDER BY v.by_label DESC,
                           CASE WHEN v.by_label THEN v.issue_created_at END,
                           v.issue_created_at DESC, v.id) AS repo_rank
         FROM (
           SELECT t.*, r.owner, r.name, r.stars, r.primary_language, g.key AS graph_key, g2.key AS claim_graph_key,
                  COALESCE(t.label_verified_at >= ?, 0) AS by_label,
                  COALESCE(t.badge_verified_at >= ?, 0)
                    AND r.readme_state = 'ok' AND r.badge IS NOT NULL AND r.is_fork = 0
                    AND COALESCE(r.readme_checked_at >= ?, 0) AS by_badge,
                  CASE WHEN r.readme_state = 'ok' AND r.is_fork = 0 AND r.readme_checked_at >= ?
                       THEN r.badge END AS badge,
                  r.policy_state AS policy_raw, r.policy_quote, r.policy_path, r.policy_line,
                  COALESCE(r.policy_ok = 1 AND r.policy_checked_at >= ?, 0) AS policy_fresh,
                  r.policy_checked_at AS policy_seen_at
           FROM tasks t JOIN repos r ON r.id = t.repo_id
           LEFT JOIN graphs g ON g.key = ${GRAPH_KEY}
             AND g.levels IS NOT NULL AND g.fetched_at >= ?
           LEFT JOIN graphs g2 ON g2.key = lower(t.claim_by)
             AND g2.levels IS NOT NULL AND g2.fetched_at >= ?
           WHERE NOT ${BLOCKED}
         ) v
         -- Fail closed: a repository that has never been read, or that refuses AI, is not listed.
         WHERE (v.by_label OR v.by_badge) AND v.policy_raw IN ('allowed', 'unstated')
           AND v.policy_seen_at >= ?
       )
       WHERE repo_rank <= ${MAX_TASKS_PER_REPO}
       ORDER BY CASE WHEN by_label THEN marked_at ELSE issue_created_at END DESC, id DESC
       LIMIT ${VISIBLE_LIMIT}`,
    )
    .bind(
      isoBefore(now, STALE_AFTER_MS),
      isoBefore(now, BADGE_STALE_AFTER_MS),
      readmeSince,
      readmeSince,
      policySince,
      graphSince,
      graphSince,
      policyHideSince,
    )
    .all<Omit<VisibleTask, 'claim' | 'policy'> & PolicyColumns>()
  const tasks = capClaims(
    results.map(
      ({ policy_raw, policy_fresh, policy_quote, policy_path, policy_line, ...task }) => ({
        ...task,
        claim: activeClaim(task, now),
        policy: shownPolicy(task, {
          policy_raw,
          policy_fresh,
          policy_quote,
          policy_path,
          policy_line,
        }),
      }),
    ),
  )
  // A task that someone has taken stays in the list but after the free ones (the sort is stable).
  return [...tasks.filter((task) => !task.claim), ...tasks.filter((task) => task.claim)]
}

/** A read that is old, or that failed, claims nothing: the card says the policy was not checked. */
function shownPolicy(task: { owner: string; name: string }, row: PolicyColumns): PolicyShown {
  if (!row.policy_fresh) return { state: 'unchecked', quote: null, url: null }
  const url = policyUrl(task.owner, task.name, row.policy_path, row.policy_line)
  // A welcome without its quote and address is not shown as one.
  if (row.policy_raw === 'allowed' && (!row.policy_quote || !url)) {
    return { state: 'unchecked', quote: null, url: null }
  }
  return row.policy_raw === 'allowed'
    ? { state: 'allowed', quote: row.policy_quote, url }
    : { state: 'unstated', quote: null, url }
}

export async function listBlocklist(db: Db): Promise<BlockEntry[]> {
  const { results } = await db
    .prepare('SELECT kind, lower(value) AS value FROM blocklist')
    .all<BlockEntry>()
  return results
}

/** Task ids already accepted in a sweep, per repository (for the per-repository cap). */
export async function acceptedInSweep(db: Db, sweep: number): Promise<Map<number, Set<number>>> {
  const { results } = await db
    .prepare('SELECT id, repo_id FROM tasks WHERE label_sweep = ?')
    .bind(sweep)
    .all<{ id: number; repo_id: number }>()
  const map = new Map<number, Set<number>>()
  for (const row of results) {
    const set = map.get(row.repo_id) ?? new Set<number>()
    set.add(row.id)
    map.set(row.repo_id, set)
  }
  return map
}

// The write statements below take a JSON array and expand it with json_each, so one page costs a
// handful of D1 queries however many rows it has.

/**
 * Upsert repositories, keeping the readme_* columns of rows that already exist. A stored repository
 * that has the same name under another id (renamed or recreated upstream) is dropped first.
 * `discovered` marks rows that the badge search returned.
 */
export function upsertRepos(
  db: Db,
  repos: RepoRow[],
  now: string,
  discovered = false,
): DbStatement[] {
  const json = JSON.stringify(repos)
  return [
    db
      .prepare(
        `DELETE FROM repos WHERE id IN (
           SELECT r.id FROM repos r JOIN json_each(?) j
             ON r.owner_lc = lower(j.value->>'owner') AND r.name_lc = lower(j.value->>'name')
           WHERE r.id <> (j.value->>'id'))`,
      )
      .bind(json),
    db
      .prepare(
        `INSERT INTO repos (id, owner, name, owner_lc, name_lc, stars, primary_language,
                            owner_type, is_fork, added_at, discovered_at)
         SELECT value->>'id', value->>'owner', value->>'name', lower(value->>'owner'),
                lower(value->>'name'), value->>'stars', value->>'primary_language',
                value->>'owner_type', value->>'is_fork', ?, ?
         FROM json_each(?) WHERE true
         ON CONFLICT (id) DO UPDATE SET
           owner = excluded.owner, name = excluded.name,
           owner_lc = excluded.owner_lc, name_lc = excluded.name_lc,
           stars = excluded.stars, primary_language = excluded.primary_language,
           owner_type = COALESCE(excluded.owner_type, repos.owner_type),
           is_fork = excluded.is_fork,
           discovered_at = COALESCE(excluded.discovered_at, repos.discovered_at)`,
      )
      .bind(now, discovered ? now : null, json),
  ]
}

// A stored task with the same repository and number under another id (recreated upstream).
function dropReplacedTasks(db: Db, json: string): DbStatement {
  return db
    .prepare(
      `DELETE FROM tasks WHERE id IN (
         SELECT t.id FROM tasks t JOIN json_each(?) j
           ON t.repo_id = (j.value->>'repo_id') AND t.number = (j.value->>'number')
         WHERE t.id <> (j.value->>'id'))`,
    )
    .bind(json)
}

const ISSUE_COLUMNS = `id, repo_id, number, title, labels_json, comment_count, issue_created_at,
  issue_updated_at, excerpt, size_estimate`
const ISSUE_VALUES = `value->>'id', value->>'repo_id', value->>'number', value->>'title',
  value->>'labels_json', value->>'comment_count', value->>'issue_created_at',
  value->>'issue_updated_at', value->>'excerpt', value->>'size_estimate'`
const ISSUE_UPDATES = `repo_id = excluded.repo_id, number = excluded.number,
  title = excluded.title, labels_json = excluded.labels_json,
  comment_count = excluded.comment_count, issue_created_at = excluded.issue_created_at,
  issue_updated_at = excluded.issue_updated_at, excerpt = excluded.excerpt,
  size_estimate = excluded.size_estimate`

/** Upsert labelled tasks. The badge listing is left alone; first_seen_at is set on insert only. */
export function upsertLabelTasks(
  db: Db,
  tasks: TaskRow[],
  sweep: number,
  now: string,
): DbStatement[] {
  const json = JSON.stringify(tasks)
  return [
    dropReplacedTasks(db, json),
    db
      .prepare(
        `INSERT INTO tasks (${ISSUE_COLUMNS}, marker_actor, marker_basis, marked_at,
                            first_seen_at, label_verified_at, label_sweep)
         SELECT ${ISSUE_VALUES}, value->>'marker_actor', value->>'marker_basis',
                value->>'marked_at', ?, ?, ?
         FROM json_each(?) WHERE true
         ON CONFLICT (id) DO UPDATE SET ${ISSUE_UPDATES},
           marker_actor = excluded.marker_actor, marker_basis = excluded.marker_basis,
           marked_at = excluded.marked_at, label_verified_at = excluded.label_verified_at,
           label_sweep = excluded.label_sweep`,
      )
      .bind(now, now, sweep, json),
  ]
}

/** Upsert badge-listed tasks. The label listing is left alone. */
export function upsertBadgeTasks(db: Db, tasks: BadgeTaskRow[], now: string): DbStatement[] {
  const json = JSON.stringify(tasks)
  return [
    dropReplacedTasks(db, json),
    db
      .prepare(
        `INSERT INTO tasks (${ISSUE_COLUMNS}, first_seen_at, badge_verified_at)
         SELECT ${ISSUE_VALUES}, ?, ?
         FROM json_each(?) WHERE true
         ON CONFLICT (id) DO UPDATE SET ${ISSUE_UPDATES},
           badge_verified_at = excluded.badge_verified_at`,
      )
      .bind(now, now, json),
  ]
}

const CLEAR_LABEL = `marker_actor = NULL, marker_basis = NULL, marked_at = NULL,
  label_verified_at = NULL, label_sweep = NULL`

/**
 * Stop listing some tasks by one source. The first statement deletes those that nothing else lists;
 * the second clears the source from the rest. `where` selects the tasks and takes `values`.
 */
function unlist(db: Db, by: ListedBy, where: string, ...values: unknown[]): DbStatement[] {
  const other = by === 'label' ? 'badge_verified_at' : 'label_verified_at'
  const clear = by === 'label' ? CLEAR_LABEL : 'badge_verified_at = NULL'
  return [
    db.prepare(`DELETE FROM tasks WHERE ${other} IS NULL AND (${where})`).bind(...values),
    db.prepare(`UPDATE tasks SET ${clear} WHERE ${where}`).bind(...values),
  ]
}

/** The label no longer lists these issues. */
export function unlistLabel(db: Db, ids: number[]): DbStatement[] {
  return unlist(db, 'label', 'id IN (SELECT value FROM json_each(?))', JSON.stringify(ids))
}

/** The badge no longer lists anything of these repositories, except the tasks in `keep`. */
export function unlistBadge(db: Db, repoIds: number[], keep: number[] = []): DbStatement[] {
  return unlist(
    db,
    'badge',
    `badge_verified_at IS NOT NULL AND repo_id IN (SELECT value FROM json_each(?))
       AND id NOT IN (SELECT value FROM json_each(?))`,
    JSON.stringify(repoIds),
    JSON.stringify(keep),
  )
}

export function deleteTasks(db: Db, ids: number[]): DbStatement {
  return db
    .prepare('DELETE FROM tasks WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(ids))
}

/** A finished, complete label sweep did not see these: the label no longer lists them. */
export function unlistUnseen(db: Db, sweep: number): DbStatement[] {
  return unlist(db, 'label', 'label_sweep < ?', sweep)
}

export type QueuedRepo = {
  id: number
  owner: string
  name: string
  is_fork: number
  // Read with the README queue, for the policy check.
  policy_state?: PolicyState | null
  policy_path?: string | null
  policy_quote?: string | null
  policy_line?: number | null
  policy_clear?: number
}

// The two queues: a turn is recorded in the statement that picks the repositories, before any work
// on them. A run that fails or is killed therefore cannot keep the head of a queue for itself.

export async function claimReadmeRepos(
  db: Db,
  triedBefore: string,
  now: string,
  limit: number,
): Promise<QueuedRepo[]> {
  const { results } = await db
    .prepare(
      `UPDATE repos SET readme_prev_at = readme_tried_at, readme_tried_at = ?
       WHERE id IN (
         SELECT id FROM repos WHERE readme_tried_at IS NULL OR readme_tried_at <= ?
         ORDER BY COALESCE(readme_tried_at, added_at), readme_tried_at IS NOT NULL,
                  readme_prev_at, id
         LIMIT ?)
       RETURNING id, owner, name, is_fork, policy_state, policy_path, policy_quote, policy_line, policy_clear`,
    )
    .bind(now, triedBefore, limit)
    .all<QueuedRepo>()
  return results
}

export async function claimIssueScanRepos(
  db: Db,
  readmeSince: string,
  now: string,
  limit: number,
): Promise<QueuedRepo[]> {
  const { results } = await db
    .prepare(
      `UPDATE repos SET issues_prev_at = issues_checked_at, issues_checked_at = ?
       WHERE id IN (
         SELECT id FROM repos
         WHERE readme_state = 'ok' AND badge IS NOT NULL AND is_fork = 0 AND readme_checked_at >= ?
         ORDER BY COALESCE(issues_checked_at, added_at), issues_checked_at IS NOT NULL,
                  issues_prev_at, id
         LIMIT ?)
       RETURNING id, owner, name, is_fork`,
    )
    .bind(now, readmeSince, limit)
    .all<QueuedRepo>()
  return results
}

export type ReadmeUpdate = { id: number; state: ReadmeState; badge: Badge | null }

export type PolicyUpdate = {
  id: number
  /** The verdict of a successful read; null: the read failed (the old verdict is kept, untrusted). */
  state: PolicyState | null
  quote: string | null
  path: string | null
  line: number | null
  /** Reads in a row that found no refusal in a repository that refuses (S5; 0 otherwise). */
  clear: number
}

/**
 * The outcome of a batch of reads, in one statement: the README states and the AI policy verdicts
 * of the same repositories. A successful policy read sets the verdict and when it was read. A failed
 * one only marks the read as failed (`policy_ok` 0): the old verdict is no longer trusted (the card says "not checked"), but
 * a refusal stays a refusal. Nothing here ever makes a repository listable.
 */
export function setReadmeStates(
  db: Db,
  readmes: ReadmeUpdate[],
  policies: PolicyUpdate[],
  now: string,
): DbStatement {
  const rows = new Map<number, Record<string, unknown>>()
  for (const update of readmes) rows.set(update.id, { readme: 1, ...update })
  for (const update of policies) {
    rows.set(update.id, {
      ...rows.get(update.id),
      id: update.id,
      policy: 1,
      p_state: update.state,
      p_quote: update.quote,
      p_path: update.path,
      p_line: update.line,
      p_clear: update.clear,
    })
  }
  return db
    .prepare(
      `UPDATE repos SET
         readme_state = CASE WHEN u.readme THEN u.state ELSE repos.readme_state END,
         badge = CASE WHEN u.readme THEN CASE WHEN repos.is_fork = 0 THEN u.badge END ELSE repos.badge END,
         readme_checked_at = CASE WHEN u.readme THEN ? ELSE repos.readme_checked_at END,
         policy_state = CASE WHEN u.policy AND u.p_state IS NOT NULL THEN u.p_state ELSE repos.policy_state END,
         policy_quote = CASE WHEN u.policy AND u.p_state IS NOT NULL THEN u.p_quote ELSE repos.policy_quote END,
         policy_path = CASE WHEN u.policy AND u.p_state IS NOT NULL THEN u.p_path ELSE repos.policy_path END,
         policy_line = CASE WHEN u.policy AND u.p_state IS NOT NULL THEN u.p_line ELSE repos.policy_line END,
         policy_checked_at = CASE WHEN u.policy AND u.p_state IS NOT NULL THEN ? ELSE repos.policy_checked_at END,
         policy_ok = CASE WHEN u.policy THEN (u.p_state IS NOT NULL) ELSE repos.policy_ok END,
         policy_clear = CASE WHEN u.policy THEN (CASE WHEN u.p_state IS NOT NULL THEN u.p_clear ELSE 0 END) ELSE repos.policy_clear END
       FROM (SELECT value->>'id' AS id, value->>'readme' AS readme, value->>'state' AS state,
                    value->>'badge' AS badge, value->>'policy' AS policy, value->>'p_state' AS p_state,
                    value->>'p_quote' AS p_quote, value->>'p_clear' AS p_clear, value->>'p_path' AS p_path, value->>'p_line' AS p_line
             FROM json_each(?)) AS u
       WHERE repos.id = u.id`,
    )
    .bind(now, now, JSON.stringify([...rows.values()]))
}

/** Delete repositories and their tasks. The first statement's changes are the tasks removed. */
export function deleteRepos(db: Db, repoIds: number[]): DbStatement[] {
  const json = JSON.stringify(repoIds)
  return [
    db.prepare('DELETE FROM tasks WHERE repo_id IN (SELECT value FROM json_each(?))').bind(json),
    db.prepare('DELETE FROM repos WHERE id IN (SELECT value FROM json_each(?))').bind(json),
  ]
}

/**
 * Drop listings that nothing has verified for a long time, repositories that nothing is known about,
 * and old run records. A repository is kept while it has a task or a badge, or while the badge
 * search returns it (so that a mere mention is not re-read on every sweep). Returns tasks removed.
 */
export async function purge(db: Db, now: Date): Promise<number> {
  const before = isoBefore(now, PURGE_AFTER_MS)
  const results = await db.batch([
    db
      .prepare(
        `DELETE FROM tasks WHERE (label_verified_at IS NULL OR label_verified_at < ?)
           AND (badge_verified_at IS NULL OR badge_verified_at < ?)`,
      )
      .bind(before, before),
    db.prepare(`UPDATE tasks SET ${CLEAR_LABEL} WHERE label_verified_at < ?`).bind(before),
    db
      .prepare('UPDATE tasks SET badge_verified_at = NULL WHERE badge_verified_at < ?')
      .bind(before),
    db
      .prepare(
        `DELETE FROM repos WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.repo_id = repos.id)
           AND badge IS NULL AND (discovered_at IS NULL OR discovered_at < ?)`,
      )
      .bind(before),
    db.prepare(
      `DELETE FROM collector_runs WHERE id NOT IN
         (SELECT id FROM collector_runs ORDER BY id DESC LIMIT 500)`,
    ),
  ])
  return results[0]?.meta.changes ?? 0
}

export async function getState(db: Db): Promise<Map<string, string>> {
  const { results } = await db
    .prepare(`SELECT key, value FROM collector_state WHERE value <> ''`)
    .all<{ key: string; value: string }>()
  return new Map(results.map((row) => [row.key, row.value]))
}

/** Set the given keys; null unsets a key. One statement however many keys there are. */
export function setState(db: Db, values: Record<string, string | null>): DbStatement {
  return db
    .prepare(
      `INSERT INTO collector_state (key, value)
       SELECT key, COALESCE(value, '') FROM json_each(?) WHERE true
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .bind(JSON.stringify(values))
}

/** The row stays 'error' / 'unfinished' if the run is killed before finishRun. */
export async function startRun(db: Db, now: string): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO collector_runs (started_at, status, detail)
       VALUES (?, 'error', 'unfinished') RETURNING id`,
    )
    .bind(now)
    .first<{ id: number }>()
  if (!row) throw new Error('could not create a collector run')
  return row.id
}

export async function finishRun(db: Db, id: number, run: RunRecord, now: string): Promise<void> {
  await db
    .prepare(
      `UPDATE collector_runs SET finished_at = ?, status = ?, sweep_id = ?, accepted = ?,
         rejected = ?, removed = ?, readmes = ?, detail = ? WHERE id = ?`,
    )
    .bind(
      now,
      run.status,
      run.sweepId,
      run.accepted,
      JSON.stringify(run.rejected),
      run.removed,
      run.readmes,
      run.detail,
      id,
    )
    .run()
}

export async function lastRun(db: Db): Promise<{ finished_at: string; status: RunStatus } | null> {
  return db
    .prepare(
      `SELECT finished_at, status FROM collector_runs WHERE finished_at IS NOT NULL
       ORDER BY id DESC LIMIT 1`,
    )
    .first<{ finished_at: string; status: RunStatus }>()
}

export async function deleteUnwantedGraphs(db: Db): Promise<void> {
  await db.prepare(`DELETE FROM graphs WHERE key NOT IN (${WANTED_GRAPHS})`).run()
}

/** Wanted graphs to fetch now: never tried first, then the longest waiting. */
export async function dueGraphs(
  db: Db,
  kind: 'user' | 'repo',
  fetchedBefore: string,
  checkedBefore: string,
  limit: number,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT w.key AS key FROM (${WANTED_GRAPHS}) w LEFT JOIN graphs g ON g.key = w.key
       WHERE instr(w.key, '/') ${kind === 'user' ? '=' : '>'} 0
         AND (g.fetched_at IS NULL OR g.fetched_at <= ?)
         AND (g.checked_at IS NULL OR g.checked_at <= ?)
       ORDER BY g.checked_at, w.key LIMIT ?`,
    )
    .bind(fetchedBefore, checkedBefore, limit)
    .all<{ key: string }>()
  return results.map((row) => row.key)
}

export type GraphUpdate = { key: string; levels: string | null }

/** Record an attempt. Without new levels, the old ones and their date stay. */
export async function saveGraphs(db: Db, updates: GraphUpdate[], now: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO graphs (key, levels, fetched_at, checked_at)
       SELECT value->>'key', value->>'levels',
              CASE WHEN value->>'levels' IS NOT NULL THEN ? END, ?
       FROM json_each(?) WHERE true
       ON CONFLICT (key) DO UPDATE SET
         levels = COALESCE(excluded.levels, graphs.levels),
         fetched_at = COALESCE(excluded.fetched_at, graphs.fetched_at),
         checked_at = excluded.checked_at`,
    )
    .bind(now, now, JSON.stringify(updates))
    .run()
}

/**
 * Levels of a wanted graph fetched since `since`, or null. Public requests come here, so only the
 * repositories behind this key are looked up, through the (owner_lc, name_lc) index.
 */
export async function visibleGraph(
  db: Db,
  key: string,
  since: string,
  now: Date,
): Promise<string | null> {
  const [owner = '', name] = key.split('/')
  const repository =
    name === undefined
      ? `r.owner_lc = ? AND r.owner_type = 'User'`
      : `r.owner_lc = ? AND r.name_lc = ? AND r.owner_type = 'Organization'`
  // A user's graph is also wanted by a listed task that this user has taken.
  const taker =
    name === undefined
      ? ` OR EXISTS (SELECT 1 FROM tasks t JOIN repos r ON r.id = t.repo_id
                     WHERE lower(t.claim_by) = ? AND t.claim_by IS NOT NULL
                       AND t.claim_read_at >= ? AND (t.claim_kind = 'pr' OR t.claim_at >= ?)
                       AND NOT ${BLOCKED})`
      : ''
  const row = await db
    .prepare(
      `SELECT levels FROM graphs WHERE key = ? AND levels IS NOT NULL AND fetched_at >= ?
         AND (EXISTS (SELECT 1 FROM repos r CROSS JOIN tasks t ON t.repo_id = r.id
                      WHERE ${repository} AND NOT ${BLOCKED})${taker})`,
    )
    .bind(
      key,
      since,
      owner,
      ...(name === undefined
        ? [owner, isoBefore(now, CLAIM_MAX_AGE_MS), isoBefore(now, CLAIM_VALID_MS)]
        : [name]),
    )
    .first<{ levels: string }>()
  return row?.levels ?? null
}

export type ClaimTarget = { id: number; owner: string; name: string; number: number }

/**
 * The listed tasks whose claim was looked at longest ago, never-looked-at first. Their turn is
 * recorded before anything is fetched, so a run that fails cannot keep the head of the queue.
 */
export async function claimClaimTargets(
  db: Db,
  labelSince: string,
  badgeSince: string,
  now: string,
  limit: number,
): Promise<ClaimTarget[]> {
  const { results } = await db
    .prepare(
      `SELECT t.id AS id, r.owner AS owner, r.name AS name, t.number AS number
       FROM tasks t JOIN repos r ON r.id = t.repo_id
       WHERE (COALESCE(t.label_verified_at >= ?, 0) OR COALESCE(t.badge_verified_at >= ?, 0))
         AND NOT ${BLOCKED}
       ORDER BY t.claim_tried_at IS NOT NULL, t.claim_tried_at, t.id
       LIMIT ?`,
    )
    .bind(labelSince, badgeSince, limit)
    .all<ClaimTarget>()
  if (results.length > 0) {
    await db
      .prepare('UPDATE tasks SET claim_tried_at = ? WHERE id IN (SELECT value FROM json_each(?))')
      .bind(now, JSON.stringify(results.map((target) => target.id)))
      .run()
  }
  return results
}

/** What an answer says about one task: a claim, or null for a free task. */
export type ClaimUpdate = { id: number; claim: Claim | null }

/** Store the answers. Only rows that still exist change: a removed task is not brought back. */
export function saveClaims(db: Db, updates: ClaimUpdate[], now: string): DbStatement {
  const rows = updates.map(({ id, claim }) => ({
    id,
    by: claim?.by ?? null,
    kind: claim?.kind ?? null,
    at: claim?.at ?? null,
    url: claim?.url ?? null,
    more: claim?.more ?? 0,
  }))
  return db
    .prepare(
      `UPDATE tasks SET claim_by = u.by, claim_kind = u.kind, claim_at = u.at, claim_url = u.url,
         claim_more = u.more, claim_read_at = ?
       FROM (SELECT value->>'id' AS id, value->>'by' AS by, value->>'kind' AS kind,
                    value->>'at' AS at, value->>'url' AS url, value->>'more' AS more
             FROM json_each(?)) AS u
       WHERE tasks.id = u.id`,
    )
    .bind(now, JSON.stringify(rows))
}
