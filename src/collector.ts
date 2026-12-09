import {
  DEFAULT_SITE_ORIGIN,
  MIN_RATE_REMAINING,
  README_BATCH,
  README_TTL_MINUTES,
  SEARCH_CAP,
} from './config.ts'
import * as store from './db.ts'
import type { Db, RepoRow, RunRecord, TaskRow } from './db.ts'
import { SourceError, type GitHubSource, type SearchPage } from './github/source.ts'
import { evaluateIssue, findBadge, hasOptOut } from './markers.ts'
import { iso, isoBefore } from './text.ts'

export type CollectorOptions = { siteOrigin?: string; readmeTtlMinutes?: number }
export type RunSummary = RunRecord

/**
 * One scheduled run: one search page, then one batch of READMEs (docs/design.md 6.5).
 * Every run is recorded in collector_runs.
 */
export async function runCollector(
  db: Db,
  source: GitHubSource,
  now: Date,
  options: CollectorOptions = {},
): Promise<RunSummary> {
  const run: RunSummary = {
    status: 'ok',
    sweepId: null,
    accepted: 0,
    rejected: {},
    removed: 0,
    readmes: 0,
    detail: '',
  }
  const runId = await store.startRun(db, iso(now))
  try {
    try {
      await collect(db, source, now, options, run)
    } finally {
      // Whatever happened (a failing search, a backoff), old rows must still be deleted. The
      // stored sweep id is the current one after success and the last good one otherwise.
      const sweep = Number((await store.getState(db)).get('sweep_id') ?? 0)
      run.removed += await store.purge(db, now, sweep)
    }
  } catch (error) {
    run.status = 'error'
    run.detail = error instanceof Error ? error.message : String(error)
    await store.finishRun(db, runId, run, iso(now))
    // An API failure is an expected outcome; anything else is a bug and must surface.
    if (error instanceof SourceError) return run
    throw error
  }
  await store.finishRun(db, runId, run, iso(now))
  return run
}

async function collect(
  db: Db,
  source: GitHubSource,
  now: Date,
  options: CollectorOptions,
  run: RunSummary,
): Promise<void> {
  const state = await store.getState(db)

  const backoffUntil = state.get('backoff_until')
  if (backoffUntil && backoffUntil > iso(now)) {
    run.status = 'skipped'
    run.detail = `backing off until ${backoffUntil}`
    return
  }

  // Start a new sweep, or continue the one that has a cursor.
  const cursor = state.get('cursor') ?? null
  let sweep = Number(state.get('sweep_id') ?? 0)
  let seen = Number(state.get('sweep_seen') ?? 0)
  if (cursor === null) {
    sweep += 1
    seen = 0
  }
  run.sweepId = sweep

  // A failure here keeps the cursor and deletes nothing beyond the purge of old rows.
  let page: SearchPage
  try {
    page = await source.searchPage(cursor)
  } catch (error) {
    if (error instanceof SourceError && error.retryAfter) {
      await store.setState(db, { backoff_until: error.retryAfter })
    }
    throw error
  }

  await applyPage(db, page, sweep, now, run)

  seen += page.nodes.length
  let nextCursor: string | null = null
  if (page.hasNextPage && page.endCursor !== null && seen < SEARCH_CAP) {
    nextCursor = page.endCursor
  } else {
    // Only a sweep that saw every result may delete what it did not see.
    if (!page.hasNextPage && page.issueCount <= SEARCH_CAP) {
      run.removed += await store.deleteUnseen(db, sweep)
    }
    await store.deleteOrphanRepos(db, sweep)
  }

  let backoff = page.rateRemaining < MIN_RATE_REMAINING ? page.rateResetAt : null
  backoff = (await checkReadmes(db, source, now, options, run)) ?? backoff

  await store.setState(db, {
    sweep_id: String(sweep),
    sweep_seen: String(seen),
    cursor: nextCursor,
    ...(backoff ? { backoff_until: backoff } : {}),
  })
}

/** Evaluate a search page and write the outcome in one batch. */
async function applyPage(
  db: Db,
  page: SearchPage,
  sweep: number,
  now: Date,
  run: RunSummary,
): Promise<void> {
  const blocklist = await store.listBlocklist(db)
  const sweepAccepted = await store.acceptedInSweep(db, sweep)
  const repos = new Map<number, RepoRow>()
  const tasks = new Map<number, TaskRow>()
  const rejectedIds: number[] = []

  for (const node of page.nodes) {
    const result = evaluateIssue(node, blocklist, sweepAccepted)
    if ('accept' in result) {
      repos.set(result.accept.repo.id, result.accept.repo)
      tasks.set(result.accept.task.id, result.accept.task)
    } else {
      run.rejected[result.reject] = (run.rejected[result.reject] ?? 0) + 1
      if (result.issueId !== undefined) rejectedIds.push(result.issueId)
    }
  }
  run.accepted = tasks.size

  const results = await db.batch([
    store.deleteTasks(db, rejectedIds),
    ...store.upsertRepos(db, [...repos.values()], sweep),
    ...store.upsertTasks(db, [...tasks.values()], sweep, iso(now)),
  ])
  run.removed += results[0]?.meta.changes ?? 0
}

/** Check one batch of READMEs. Returns a time to back off to, if GitHub asked for one. */
async function checkReadmes(
  db: Db,
  source: GitHubSource,
  now: Date,
  options: CollectorOptions,
  run: RunSummary,
): Promise<string | null> {
  const ttlMinutes = options.readmeTtlMinutes ?? README_TTL_MINUTES
  const siteOrigin = options.siteOrigin ?? DEFAULT_SITE_ORIGIN
  const repos = await store.reposNeedingReadme(
    db,
    isoBefore(now, ttlMinutes * 60 * 1000),
    README_BATCH,
  )
  if (repos.length === 0) return null

  let results
  try {
    results = await source.readmes(repos)
  } catch (error) {
    if (!(error instanceof SourceError)) throw error
    // Rows stay as they are; they become invisible after README_MAX_AGE.
    run.detail = `readme check failed: ${error.message}`
    return error.retryAfter ?? null
  }

  const failed = repos.filter((repo) =>
    results.some((result) => result.repoId === repo.id && result.kind === 'error'),
  )
  if (failed.length > 0) {
    const names = failed.map((repo) => `${repo.owner}/${repo.name}`).join(', ')
    run.detail = `readme check failed for ${names}`
  }

  const checkedAt = iso(now)
  for (const result of results) {
    run.readmes += 1
    if (result.kind === 'gone') {
      run.removed += await store.deleteRepo(db, result.repoId)
    } else if (result.kind === 'found') {
      if (result.texts.some(hasOptOut)) {
        await store.setReadmeState(db, result.repoId, 'opted_out', null, checkedAt)
        run.removed += await store.deleteRepoTasks(db, result.repoId)
      } else {
        // Texts are in the order of README_PATHS: the first badge of the first file wins.
        const badge = result.texts.map((text) => findBadge(text, siteOrigin)).find(Boolean) ?? null
        await store.setReadmeState(db, result.repoId, 'ok', badge, checkedAt)
      }
    } else {
      await store.setReadmeState(db, result.repoId, result.kind, null, checkedAt)
    }
  }
  return null
}
