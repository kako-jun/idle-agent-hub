import { PURGE_AFTER_MS, README_MAX_AGE_MS, STALE_AFTER_MS, VISIBLE_LIMIT } from './config.ts'
import type { Badge } from './mascots.ts'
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
}

export type MarkerBasis = 'labeled_by_other' | 'labeled_by_maintainer_author'

export type TaskRow = {
  id: number
  repo_id: number
  number: number
  title: string
  labels_json: string
  comment_count: number
  issue_created_at: string
  issue_updated_at: string
  marker_actor: string
  marker_basis: MarkerBasis
  marked_at: string
}

export type VisibleTask = TaskRow & {
  first_seen_at: string
  verified_at: string
  owner: string
  name: string
  stars: number
  primary_language: string | null
  badge: Badge | null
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

/** The only query the public page and the JSON use. Fail closed: anything doubtful is hidden. */
export async function listVisibleTasks(db: Db, now: Date): Promise<VisibleTask[]> {
  const { results } = await db
    .prepare(
      `SELECT t.*, r.owner, r.name, r.stars, r.primary_language, r.badge
       FROM tasks t JOIN repos r ON r.id = t.repo_id
       WHERE t.verified_at >= ?
         AND r.readme_state IN ('ok','missing')
         AND r.readme_checked_at >= ?
         AND NOT EXISTS (SELECT 1 FROM blocklist b WHERE
               (b.kind='owner' AND b.value=r.owner_lc) OR
               (b.kind='repo'  AND b.value=r.owner_lc||'/'||r.name_lc) OR
               (b.kind='issue' AND b.value=r.owner_lc||'/'||r.name_lc||'#'||t.number))
       ORDER BY t.marked_at DESC, t.id DESC
       LIMIT ${VISIBLE_LIMIT}`,
    )
    .bind(isoBefore(now, STALE_AFTER_MS), isoBefore(now, README_MAX_AGE_MS))
    .all<VisibleTask>()
  return results
}

export async function listBlocklist(db: Db): Promise<BlockEntry[]> {
  const { results } = await db.prepare('SELECT kind, value FROM blocklist').all<BlockEntry>()
  return results
}

/** Task ids already accepted in a sweep, per repository (for the per-repository cap). */
export async function acceptedInSweep(db: Db, sweep: number): Promise<Map<number, Set<number>>> {
  const { results } = await db
    .prepare('SELECT id, repo_id FROM tasks WHERE last_seen_sweep = ?')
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
 */
export function upsertRepos(db: Db, repos: RepoRow[], sweep: number): DbStatement[] {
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
                            last_seen_sweep)
         SELECT value->>'id', value->>'owner', value->>'name', lower(value->>'owner'),
                lower(value->>'name'), value->>'stars', value->>'primary_language', ?
         FROM json_each(?) WHERE true
         ON CONFLICT (id) DO UPDATE SET
           owner = excluded.owner, name = excluded.name,
           owner_lc = excluded.owner_lc, name_lc = excluded.name_lc,
           stars = excluded.stars, primary_language = excluded.primary_language,
           last_seen_sweep = excluded.last_seen_sweep`,
      )
      .bind(sweep, json),
  ]
}

/** Upsert tasks. first_seen_at is set on insert only. */
export function upsertTasks(db: Db, tasks: TaskRow[], sweep: number, now: string): DbStatement[] {
  const json = JSON.stringify(tasks)
  return [
    db
      .prepare(
        `DELETE FROM tasks WHERE id IN (
           SELECT t.id FROM tasks t JOIN json_each(?) j
             ON t.repo_id = (j.value->>'repo_id') AND t.number = (j.value->>'number')
           WHERE t.id <> (j.value->>'id'))`,
      )
      .bind(json),
    db
      .prepare(
        `INSERT INTO tasks (id, repo_id, number, title, labels_json, comment_count,
                            issue_created_at, issue_updated_at, marker_actor, marker_basis,
                            marked_at, first_seen_at, verified_at, last_seen_sweep)
         SELECT value->>'id', value->>'repo_id', value->>'number', value->>'title',
                value->>'labels_json', value->>'comment_count', value->>'issue_created_at',
                value->>'issue_updated_at', value->>'marker_actor', value->>'marker_basis',
                value->>'marked_at', ?, ?, ?
         FROM json_each(?) WHERE true
         ON CONFLICT (id) DO UPDATE SET
           repo_id = excluded.repo_id, number = excluded.number, title = excluded.title,
           labels_json = excluded.labels_json, comment_count = excluded.comment_count,
           issue_created_at = excluded.issue_created_at,
           issue_updated_at = excluded.issue_updated_at,
           marker_actor = excluded.marker_actor, marker_basis = excluded.marker_basis,
           marked_at = excluded.marked_at, verified_at = excluded.verified_at,
           last_seen_sweep = excluded.last_seen_sweep`,
      )
      .bind(now, now, sweep, json),
  ]
}

export function deleteTasks(db: Db, ids: number[]): DbStatement {
  return db
    .prepare('DELETE FROM tasks WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(ids))
}

/** Delete tasks that a finished, complete sweep did not see. */
export async function deleteUnseen(db: Db, sweep: number): Promise<number> {
  const result = await db.prepare('DELETE FROM tasks WHERE last_seen_sweep < ?').bind(sweep).run()
  return result.meta.changes
}

/**
 * Delete repositories without tasks. An opted-out repository is remembered while the search still
 * returns it (this sweep or the previous one), so that it stays hidden without a new README check.
 */
export async function deleteOrphanRepos(db: Db, sweep: number): Promise<void> {
  await db
    .prepare(
      `DELETE FROM repos WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.repo_id = repos.id)
         AND NOT (readme_state = 'opted_out' AND last_seen_sweep >= ?)`,
    )
    .bind(sweep - 1)
    .run()
}

export async function reposNeedingReadme(
  db: Db,
  checkedBefore: string,
  limit: number,
): Promise<{ id: number; owner: string; name: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT id, owner, name FROM repos
       WHERE EXISTS (SELECT 1 FROM tasks t WHERE t.repo_id = repos.id)
         AND (readme_checked_at IS NULL OR readme_checked_at <= ?)
       ORDER BY readme_checked_at IS NOT NULL, readme_checked_at, id
       LIMIT ?`,
    )
    .bind(checkedBefore, limit)
    .all<{ id: number; owner: string; name: string }>()
  return results
}

export async function setReadmeState(
  db: Db,
  repoId: number,
  state: ReadmeState,
  badge: Badge | null,
  now: string,
): Promise<void> {
  await db
    .prepare('UPDATE repos SET readme_state = ?, badge = ?, readme_checked_at = ? WHERE id = ?')
    .bind(state, badge, now, repoId)
    .run()
}

export async function deleteRepoTasks(db: Db, repoId: number): Promise<number> {
  const result = await db.prepare('DELETE FROM tasks WHERE repo_id = ?').bind(repoId).run()
  return result.meta.changes
}

export async function deleteRepo(db: Db, repoId: number): Promise<number> {
  const removed = await deleteRepoTasks(db, repoId)
  await db.prepare('DELETE FROM repos WHERE id = ?').bind(repoId).run()
  return removed
}

/** Drop long-unverified tasks, orphaned repositories and old run records. */
export async function purge(db: Db, now: Date, sweep: number): Promise<number> {
  const result = await db
    .prepare('DELETE FROM tasks WHERE verified_at < ?')
    .bind(isoBefore(now, PURGE_AFTER_MS))
    .run()
  await deleteOrphanRepos(db, sweep)
  await db
    .prepare(
      `DELETE FROM collector_runs WHERE id NOT IN
         (SELECT id FROM collector_runs ORDER BY id DESC LIMIT 500)`,
    )
    .run()
  return result.meta.changes
}

export async function getState(db: Db): Promise<Map<string, string>> {
  const { results } = await db
    .prepare('SELECT key, value FROM collector_state')
    .all<{ key: string; value: string }>()
  return new Map(results.map((row) => [row.key, row.value]))
}

/** Set the given keys; null deletes a key. */
export async function setState(db: Db, values: Record<string, string | null>): Promise<void> {
  const statements = Object.entries(values).map(([key, value]) =>
    value === null
      ? db.prepare('DELETE FROM collector_state WHERE key = ?').bind(key)
      : db
          .prepare(
            `INSERT INTO collector_state (key, value) VALUES (?, ?)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
          )
          .bind(key, value),
  )
  if (statements.length > 0) await db.batch(statements)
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
