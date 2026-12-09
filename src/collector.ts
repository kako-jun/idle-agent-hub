import {
  BADGE_SCAN_BATCH,
  DEFAULT_SITE_ORIGIN,
  MAX_TASKS_PER_REPO,
  MIN_RATE_REMAINING,
  README_BATCH,
  README_MAX_AGE_MS,
  README_TTL_MINUTES,
  SEARCH_CAP,
} from './config.ts'
import * as store from './db.ts'
import type {
  BadgeTaskRow,
  BlockEntry,
  Db,
  DbStatement,
  ReadmeUpdate,
  RepoRow,
  RunRecord,
  TaskRow,
} from './db.ts'
import { SourceError, type GitHubSource, type RepoPage, type SearchPage } from './github/source.ts'
import {
  evaluateBadgeIssue,
  evaluateIssue,
  evaluateRepository,
  findBadge,
  hasOptOut,
} from './markers.ts'
import { iso, isoBefore } from './text.ts'

export type CollectorOptions = { siteOrigin?: string; readmeTtlMinutes?: number }
export type RunSummary = RunRecord

type Context = {
  db: Db
  source: GitHubSource
  now: Date
  siteOrigin: string
  readmeTtlMinutes: number
  run: RunSummary
  state: Map<string, string>
  /** collector_state keys to write at the end of the run. */
  next: Record<string, string | null>
  notes: string[]
  /** Set when GitHub asks us to stop: the remaining stages are skipped. */
  limited: boolean
}

/**
 * One scheduled run: one page of labelled issues, one page of the badge repository search, one batch
 * of READMEs and one batch of badge repositories' issues (docs/design.md 6.5). Every run is
 * recorded in collector_runs.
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
      const context: Context = {
        db,
        source,
        now,
        siteOrigin: options.siteOrigin ?? DEFAULT_SITE_ORIGIN,
        readmeTtlMinutes: options.readmeTtlMinutes ?? README_TTL_MINUTES,
        run,
        state: await store.getState(db),
        next: {},
        notes: [],
        limited: false,
      }
      await collect(context)
    } finally {
      // Whatever happened (a failing search, a backoff), old rows must still be deleted.
      run.removed += await store.purge(db, now)
    }
  } catch (error) {
    run.status = 'error'
    run.detail = error instanceof Error ? error.message : String(error)
    await store.finishRun(db, runId, run, iso(now))
    throw error
  }
  await store.finishRun(db, runId, run, iso(now))
  return run
}

async function collect(context: Context): Promise<void> {
  const { db, state, now, run, next, notes } = context
  const backoffUntil = state.get('backoff_until')
  if (backoffUntil && backoffUntil > iso(now)) {
    run.status = 'skipped'
    run.detail = `backing off until ${backoffUntil}`
    return
  }

  // Each stage is independent: one that fails changes nothing of its own and stops nobody else.
  const blocklist = await store.listBlocklist(db)
  const stages: [string, () => Promise<void>][] = [
    ['', () => labelStage(context, blocklist)],
    ['badge search failed: ', () => discoveryStage(context, blocklist)],
    ['readme check failed: ', () => readmeStage(context)],
    ['badge issue scan failed: ', () => issueStage(context, blocklist)],
  ]
  for (const [prefix, stage] of stages) {
    if (context.limited) break
    try {
      await stage()
    } catch (error) {
      // An API failure is an expected outcome; anything else is a bug and must surface.
      if (!(error instanceof SourceError)) throw error
      notes.push(prefix + error.message)
      if (prefix === '') run.status = 'error'
      if (error.retryAfter) {
        next.backoff_until = error.retryAfter
        context.limited = true
      }
    }
  }
  run.detail = notes.join('; ')
  await store.setState(db, next)
}

/** Remember to back off if the answer says that the budget is nearly used up. */
function checkRate(context: Context, page: RepoPage): void {
  if (page.rateRemaining < MIN_RATE_REMAINING) context.next.backoff_until = page.rateResetAt
}

async function labelStage(context: Context, blocklist: BlockEntry[]): Promise<void> {
  const { db, source, state, now, run, next } = context
  // Start a new sweep, or continue the one that has a cursor.
  const cursor = state.get('cursor') ?? null
  let sweep = Number(state.get('sweep_id') ?? 0)
  let seen = Number(state.get('sweep_seen') ?? 0)
  if (cursor === null) {
    sweep += 1
    seen = 0
  }
  run.sweepId = sweep

  // A failure here keeps the sweep and the cursor.
  const page = await source.searchPage(cursor)
  checkRate(context, page)
  await applyLabelPage(db, page, blocklist, sweep, now, run)

  seen += page.nodes.length
  let nextCursor: string | null = null
  if (page.hasNextPage && page.endCursor !== null && seen < SEARCH_CAP) {
    nextCursor = page.endCursor
  } else if (!page.hasNextPage && page.issueCount <= SEARCH_CAP) {
    // Only a sweep that saw every result may unlist what it did not see.
    const results = await db.batch(store.unlistUnseen(db, sweep))
    run.removed += results[0]?.meta.changes ?? 0
  }
  Object.assign(next, { sweep_id: String(sweep), sweep_seen: String(seen), cursor: nextCursor })
}

/** Evaluate a search page and write the outcome in one batch. */
async function applyLabelPage(
  db: Db,
  page: SearchPage,
  blocklist: BlockEntry[],
  sweep: number,
  now: Date,
  run: RunSummary,
): Promise<void> {
  const sweepAccepted = await store.acceptedInSweep(db, sweep)
  const repos = new Map<number, RepoRow>()
  const tasks = new Map<number, TaskRow>()
  const remove: number[] = []
  const unlabel: number[] = []

  for (const node of page.nodes) {
    const result = evaluateIssue(node, blocklist, sweepAccepted)
    if ('accept' in result) {
      repos.set(result.accept.repo.id, result.accept.repo)
      tasks.set(result.accept.task.id, result.accept.task)
    } else {
      count(run, result.reject)
      if (result.issueId !== undefined) {
        ;(result.labelOnly ? unlabel : remove).push(result.issueId)
      }
    }
  }
  run.accepted += tasks.size

  const results = await db.batch([
    store.deleteTasks(db, remove),
    ...store.unlistLabel(db, unlabel),
    ...store.upsertRepos(db, [...repos.values()], iso(now)),
    ...store.upsertLabelTasks(db, [...tasks.values()], sweep, iso(now)),
  ])
  run.removed += (results[0]?.meta.changes ?? 0) + (results[1]?.meta.changes ?? 0)
}

function count(run: RunSummary, reason: string): void {
  run.rejected[reason] = (run.rejected[reason] ?? 0) + 1
}

/**
 * One page of the repository search for our address. It only adds candidates: the search is not
 * exact and perhaps not complete, so nothing is removed on its word.
 */
async function discoveryStage(context: Context, blocklist: BlockEntry[]): Promise<void> {
  const { db, source, state, now, next, siteOrigin } = context
  const cursor = state.get('badge_cursor') ?? null
  const page = await source.repoSearchPage(new URL(siteOrigin).host, cursor)
  checkRate(context, page)

  const repos = new Map<number, RepoRow>()
  for (const node of page.nodes) {
    const found = evaluateRepository(node)
    if (!found || found.isPrivate || found.isArchived || found.isDisabled || found.isFork) continue
    const owner = found.owner.toLowerCase()
    const full = `${owner}/${found.name.toLowerCase()}`
    const blocked = blocklist.some(
      (entry) =>
        (entry.kind === 'owner' && entry.value === owner) ||
        (entry.kind === 'repo' && entry.value === full),
    )
    if (blocked) continue
    const { id, name, stars, primary_language } = found
    repos.set(id, { id, owner: found.owner, name, stars, primary_language })
  }
  if (repos.size > 0) {
    await db.batch(store.upsertRepos(db, [...repos.values()], iso(now), true))
  }

  const seen = (cursor === null ? 0 : Number(state.get('badge_seen') ?? 0)) + page.nodes.length
  const more = page.hasNextPage && page.endCursor !== null && seen < SEARCH_CAP
  Object.assign(next, { badge_cursor: more ? page.endCursor : null, badge_seen: String(seen) })
}

/** Check one batch of READMEs: opt-out and badge. */
async function readmeStage(context: Context): Promise<void> {
  const { db, source, now, run, notes, siteOrigin } = context
  const repos = await store.reposNeedingReadme(
    db,
    isoBefore(now, context.readmeTtlMinutes * 60 * 1000),
    README_BATCH,
  )
  if (repos.length === 0) return
  const results = await source.readmes(repos)
  noteFailed(notes, 'readme check failed for ', repos, results)

  const updates: ReadmeUpdate[] = []
  const gone: number[] = []
  const noBadge: number[] = []
  for (const result of results) {
    run.readmes += 1
    const id = result.repoId
    if (result.kind === 'gone') {
      gone.push(id)
    } else if (result.kind === 'found') {
      const optedOut = result.texts.some(hasOptOut)
      // Texts are in the order of README_PATHS: the first badge of the first file wins.
      const badge = optedOut
        ? null
        : (result.texts.map((text) => findBadge(text, siteOrigin)).find(Boolean) ?? null)
      updates.push({ id, state: optedOut ? 'opted_out' : 'ok', badge })
      if (!badge) noBadge.push(id)
    } else {
      updates.push({ id, state: result.kind, badge: null })
      // A missing README certainly has no badge. An unreadable one only hides the listing.
      if (result.kind === 'missing') noBadge.push(id)
    }
  }
  const batch = await db.batch([
    ...store.deleteRepos(db, gone),
    ...store.unlistBadge(db, noBadge),
    store.setReadmeStates(db, updates, iso(now)),
  ])
  run.removed += (batch[0]?.meta.changes ?? 0) + (batch[2]?.meta.changes ?? 0)
}

function noteFailed(
  notes: string[],
  prefix: string,
  repos: { id: number; owner: string; name: string }[],
  results: { repoId: number; kind: string }[],
): void {
  const failed = repos.filter((repo) =>
    results.some((result) => result.repoId === repo.id && result.kind === 'error'),
  )
  if (failed.length > 0) {
    notes.push(prefix + failed.map((repo) => `${repo.owner}/${repo.name}`).join(', '))
  }
}

/** Read the open issues of a few badge repositories, the longest-waiting first. */
async function issueStage(context: Context, blocklist: BlockEntry[]): Promise<void> {
  const { db, source, now, run, notes } = context
  const repos = await store.reposNeedingIssueScan(
    db,
    isoBefore(now, README_MAX_AGE_MS),
    BADGE_SCAN_BATCH,
  )
  if (repos.length === 0) return
  const results = await source.openIssues(repos)
  noteFailed(notes, 'badge issue scan failed for ', repos, results)

  const rows = new Map<number, RepoRow>()
  const tasks: BadgeTaskRow[] = []
  const scanned: number[] = []
  const gone: number[] = []
  const remove: number[] = []
  for (const result of results) {
    if (result.kind === 'gone') gone.push(result.repoId)
    if (result.kind !== 'found') continue
    const repository = evaluateRepository(result.repository)
    // An answer that cannot be understood changes nothing.
    if (!repository || repository.id !== result.repoId) continue
    scanned.push(repository.id)
    const { id, owner, name, stars, primary_language } = repository
    rows.set(id, { id, owner, name, stars, primary_language })
    let accepted = 0
    for (const node of result.issues) {
      const evaluation = evaluateBadgeIssue(node, repository, blocklist)
      if ('reject' in evaluation) {
        count(run, evaluation.reject)
        if (evaluation.remove) remove.push(evaluation.issueId!)
      } else if (accepted < MAX_TASKS_PER_REPO) {
        accepted += 1
        tasks.push(evaluation.accept)
      }
    }
  }
  run.accepted += tasks.length

  const statements: DbStatement[] = [
    store.deleteTasks(db, remove),
    ...store.deleteRepos(db, gone),
    // For each repository read, this page is its whole badge listing.
    ...store.unlistBadge(
      db,
      scanned,
      tasks.map((task) => task.id),
    ),
    ...store.upsertRepos(db, [...rows.values()], iso(now)),
    ...store.upsertBadgeTasks(db, tasks, iso(now)),
    // Also after an error, so that a repository that keeps failing waits its turn.
    store.setIssuesChecked(
      db,
      results.map((result) => result.repoId),
      iso(now),
    ),
  ]
  const batch = await db.batch(statements)
  run.removed +=
    (batch[0]?.meta.changes ?? 0) + (batch[1]?.meta.changes ?? 0) + (batch[3]?.meta.changes ?? 0)
}
