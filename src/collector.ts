import {
  BADGE_SCAN_BATCH,
  BADGE_STALE_AFTER_MS,
  CLAIM_BATCH,
  DEFAULT_SITE_ORIGIN,
  MAX_TASKS_PER_REPO,
  MIN_RATE_REMAINING,
  PAGE_SIZE,
  README_BATCH,
  README_MAX_AGE_MS,
  README_TTL_MINUTES,
  SEARCH_CAP,
  SEARCH_TRIES,
  STALE_AFTER_MS,
} from './config.ts'
import { evaluateClaims } from './claims.ts'
import * as store from './db.ts'
import type {
  BadgeTaskRow,
  BlockEntry,
  ClaimUpdate,
  Db,
  PolicyUpdate,
  QueuedRepo,
  ReadmeUpdate,
  RepoRow,
  RunRecord,
  TaskRow,
} from './db.ts'
import {
  SourceError,
  type GitHubSource,
  type ReadmeFile,
  type RepoPage,
  type SearchPage,
} from './github/source.ts'
import {
  evaluateBadgeIssue,
  evaluateIssue,
  evaluateRepository,
  findBadge,
  hasOptOut,
  mentionsSite,
  repoRow,
} from './markers.ts'
import { judgePolicy, POLICY_PATHS } from './policy.ts'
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
  /** collector_state keys to write at the end of the run: what no stage's own batch saves. */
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
    // Last: a failing claim check cannot hold anything else back.
    ['claim check failed: ', () => claimStage(context)],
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
      if (error.retryAfter) backOff(context, error.retryAfter)
    }
  }
  run.detail = notes.join('; ')
  if (Object.keys(next).length > 0) await store.setState(db, next).run()
}

/** GitHub asked us to stop: skip the rest of the run, and later runs until then. */
function backOff(context: Context, until: string): void {
  context.next.backoff_until = until
  context.limited = true
}

/** Remember to back off if the answer says that the budget is nearly used up. */
function checkRate(context: Context, page: RepoPage): void {
  if (page.rateRemaining < MIN_RATE_REMAINING) context.next.backoff_until = page.rateResetAt
}

/** Record in the run how many results of a page could not be read, and say if any. */
function noteSkipped(context: Context, search: string, page: RepoPage): boolean {
  if (!page.skipped) return false
  context.notes.push(`skipped ${page.skipped} unreadable ${search} result(s)`)
  return true
}

async function labelStage(context: Context, blocklist: BlockEntry[]): Promise<void> {
  const { db, source, state, next } = context
  let cursor = state.get('cursor') ?? null
  let tries = Number(state.get('cursor_tries') ?? 0)
  const start: Record<string, string | null> = {}
  if (tries >= SEARCH_TRIES) {
    // This page cannot be read: start over instead of staying here for ever.
    tries = 0
    cursor = null
    start.cursor = null
  }
  // Start a new sweep, or continue the one that has a cursor.
  let sweep = Number(state.get('sweep_id') ?? 0)
  let seen = Number(state.get('sweep_seen') ?? 0)
  let skipped = cursor !== null && state.get('sweep_skipped') === '1'
  if (cursor === null) {
    sweep += 1
    seen = 0
  }
  context.run.sweepId = sweep

  // Counted before the work, so that a run killed in the middle counts too. A failure keeps the
  // sweep and the cursor, and the next attempt asks for half as much.
  await store.setState(db, { ...start, cursor_tries: String(tries + 1) }).run()
  let page: SearchPage
  try {
    page = await source.searchPage(cursor, Math.max(1, PAGE_SIZE >> tries))
  } catch (error) {
    // A rate limit says nothing about the page.
    if (error instanceof SourceError && error.retryAfter) next.cursor_tries = String(tries)
    throw error
  }
  checkRate(context, page)

  seen += page.nodes.length
  // A result that GitHub could not give: any stored task may be the one.
  skipped = noteSkipped(context, 'search', page) || skipped
  let nextCursor: string | null = null
  let complete = false
  if (page.hasNextPage && page.endCursor !== null && seen < SEARCH_CAP) {
    nextCursor = page.endCursor
  } else {
    // Only a sweep that saw every result may unlist what it did not see.
    complete = !skipped && !page.hasNextPage && page.issueCount <= SEARCH_CAP
  }
  const progress = {
    sweep_id: String(sweep),
    sweep_seen: String(seen),
    sweep_skipped: skipped ? '1' : null,
    cursor: nextCursor,
    cursor_tries: null,
  }
  await applyLabelPage(context, page, blocklist, sweep, complete, progress)
}

/** Evaluate a search page and write the outcome and the progress in one batch. */
async function applyLabelPage(
  context: Context,
  page: SearchPage,
  blocklist: BlockEntry[],
  sweep: number,
  complete: boolean,
  progress: Record<string, string | null>,
): Promise<void> {
  const { db, now, run } = context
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

  const writes = [
    store.deleteTasks(db, remove),
    ...store.unlistLabel(db, unlabel),
    ...store.upsertRepos(db, [...repos.values()], iso(now)),
    ...store.upsertLabelTasks(db, [...tasks.values()], sweep, iso(now)),
    store.setState(db, progress),
  ]
  const results = await db.batch([...writes, ...(complete ? store.unlistUnseen(db, sweep) : [])])
  run.removed +=
    (results[0]?.meta.changes ?? 0) +
    (results[1]?.meta.changes ?? 0) +
    (results[writes.length]?.meta.changes ?? 0)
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
  let page: RepoPage
  try {
    page = await source.repoSearchPage(new URL(siteOrigin).host, cursor)
  } catch (error) {
    if (error instanceof SourceError && !error.retryAfter) {
      const tries = Number(state.get('badge_tries') ?? 0) + 1
      // A page that keeps failing must not hold the search there for ever.
      Object.assign(
        next,
        tries < SEARCH_TRIES
          ? { badge_tries: String(tries) }
          : { badge_cursor: null, badge_tries: null },
      )
    }
    throw error
  }
  checkRate(context, page)
  noteSkipped(context, 'badge search', page)

  const repos = new Map<number, RepoRow>()
  for (const node of page.nodes) {
    const found = evaluateRepository(node)
    if (!found || found.isPrivate || found.isArchived || found.isDisabled || found.is_fork) continue
    const owner = found.owner.toLowerCase()
    const full = `${owner}/${found.name.toLowerCase()}`
    const blocked = blocklist.some(
      (entry) =>
        (entry.kind === 'owner' && entry.value === owner) ||
        (entry.kind === 'repo' && entry.value === full),
    )
    if (blocked) continue
    repos.set(found.id, repoRow(found))
  }
  const seen = (cursor === null ? 0 : Number(state.get('badge_seen') ?? 0)) + page.nodes.length
  const more = page.hasNextPage && page.endCursor !== null && seen < SEARCH_CAP
  await db.batch([
    ...store.upsertRepos(db, [...repos.values()], iso(now), true),
    store.setState(db, {
      badge_cursor: more ? page.endCursor : null,
      badge_seen: String(seen),
      badge_tries: null,
    }),
  ])
}

/**
 * Ask about several repositories at once. If the whole request fails, ask about each alone, so that
 * one repository cannot spoil the answer for those queued with it. A repository that fails alone
 * is left untouched.
 */
async function ask<R>(
  context: Context,
  prefix: string,
  repos: QueuedRepo[],
  request: (repos: QueuedRepo[]) => Promise<R[]>,
): Promise<R[]> {
  try {
    return await request(repos)
  } catch (error) {
    if (!(error instanceof SourceError) || error.retryAfter || repos.length === 1) throw error
    const results: R[] = []
    const failed: QueuedRepo[] = []
    for (const repo of repos) {
      try {
        results.push(...(await request([repo])))
      } catch (alone) {
        if (!(alone instanceof SourceError) || alone.retryAfter) throw alone
        failed.push(repo)
      }
    }
    if (failed.length === repos.length) throw error
    context.notes.push(prefix + failed.map(fullName).join(', '))
    return results
  }
}

const fullName = (repo: QueuedRepo) => `${repo.owner}/${repo.name}`

type Verdict = Pick<ReadmeUpdate, 'state' | 'badge'>

/**
 * What the README of one repository says. null: it cannot be told now, so nothing changes (and the
 * listing expires if that lasts).
 */
async function judgeReadme(
  context: Context,
  repo: QueuedRepo,
  files: ReadmeFile[],
): Promise<Verdict | null> {
  const { source, siteOrigin } = context
  // The opt-out is read from the source text: it may hide in a comment.
  if (files.some((file) => hasOptOut(file.text))) return { state: 'opted_out', badge: null }
  const none: Verdict = { state: 'ok', badge: null }
  const mentioning = files.filter((file) => mentionsSite(file.text, siteOrigin))
  // A fork's README was copied from its parent: it never has a badge.
  if (repo.is_fork || mentioning.length === 0) return none
  if (context.limited) return null
  try {
    const rendered = await source.renderedReadme(repo.owner, repo.name)
    if (rendered.kind === 'missing') return none
    if (rendered.kind === 'too_large') return { state: 'too_large', badge: null }
    // Only a file whose opt-out we have just read may carry the badge.
    if (!mentioning.some((file) => file.path === rendered.path)) return none
    return { state: 'ok', badge: findBadge(rendered.html, siteOrigin) }
  } catch (error) {
    if (!(error instanceof SourceError)) throw error
    context.notes.push(`readme check failed for ${fullName(repo)}`)
    if (error.retryAfter) backOff(context, error.retryAfter)
    return null
  }
}

/**
 * Read the AI contribution policy files of the repositories whose README is being read (docs/design.md
 * 6.10): the same turn and the same D1 statement, so the budget does not change. Every repository
 * asked about counts as a failure until an answer says otherwise, so that a read that did not
 * happen never leaves an old verdict trusted. null: nothing was asked (GitHub asked us to stop).
 */
async function readPolicies(
  context: Context,
  repos: QueuedRepo[],
): Promise<Map<number, PolicyUpdate> | null> {
  const { source, notes } = context
  if (repos.length === 0 || context.limited) return null
  const failure = (repo: QueuedRepo): PolicyUpdate => ({
    id: repo.id,
    state: null,
    quote: null,
    path: null,
    line: null,
    clear: 0,
  })
  const updates = new Map(repos.map((repo) => [repo.id, failure(repo)]))
  let results
  try {
    results = await ask(context, 'policy check failed for ', repos, (some) =>
      source.policyFiles(some),
    )
  } catch (error) {
    if (!(error instanceof SourceError)) throw error
    notes.push(`policy check failed: ${error.message}`)
    if (error.retryAfter) backOff(context, error.retryAfter)
    return updates
  }
  noteFailed(notes, 'policy check failed for ', repos, results)
  for (const result of results) {
    const repo = repos.find((candidate) => candidate.id === result.repoId)
    if (!repo) continue
    // A repository that is gone is left to the README check, which deletes it.
    if (result.kind === 'gone') updates.delete(repo.id)
    // An answer with no file in it, for a repository that refused AI, is not believed.
    const empty = result.kind === 'missing' && repo.policy_state !== 'prohibited'
    if (result.kind !== 'found' && !empty) continue
    const files = result.kind === 'found' ? result.files : []
    const verdict = judgePolicy(files)
    // Cut short by a limit, and no refusal in what was read: it cannot be judged. That is a failed read
    // (a new repository stays unlisted, a known one reads "not checked"), and it never lifts a refusal.
    if (verdict.truncated) {
      notes.push(`policy text too large to judge for ${fullName(repo)}`)
      continue
    }
    if (repo.policy_state === 'prohibited' && verdict.state !== 'prohibited') {
      // A refusal is lifted only by a read that sees the file that carried it, or by two reads in a row
      // that find none: a partial answer (a file that did not come back) must not do it.
      const carried =
        repo.policy_path != null && files.some((file) => file.path === repo.policy_path)
      const clear = (repo.policy_clear ?? 0) + 1
      if (!carried && clear < 2) {
        updates.set(repo.id, {
          id: repo.id,
          state: 'prohibited',
          quote: repo.policy_quote ?? null,
          path: repo.policy_path ?? null,
          line: repo.policy_line ?? null,
          clear,
        })
        continue
      }
    }
    const known = (POLICY_PATHS as readonly string[]).includes(verdict.path ?? '')
    updates.set(repo.id, {
      id: repo.id,
      state: verdict.state,
      quote: verdict.quote,
      path: known ? verdict.path : null,
      line: verdict.line,
      clear: 0,
    })
  }
  return updates
}

/** Check one batch of READMEs: opt-out and badge (and the AI policy files of the same repositories). */
async function readmeStage(context: Context): Promise<void> {
  const { db, source, now, run, notes } = context
  const repos = await store.claimReadmeRepos(
    db,
    isoBefore(now, context.readmeTtlMinutes * 60 * 1000),
    iso(now),
    README_BATCH,
  )
  if (repos.length === 0) return
  const results = await ask(context, 'readme check failed for ', repos, (some) =>
    source.readmes(some),
  )
  noteFailed(notes, 'readme check failed for ', repos, results)
  const policies = await readPolicies(
    context,
    repos.filter((repo) => !results.some((r) => r.repoId === repo.id && r.kind === 'gone')),
  )

  const updates: ReadmeUpdate[] = []
  const gone: number[] = []
  const noBadge: number[] = []
  for (const result of results) {
    const id = result.repoId
    if (result.kind === 'gone') {
      gone.push(id)
    } else if (result.kind === 'found') {
      const repo = repos.find((candidate) => candidate.id === id)!
      const verdict = await judgeReadme(context, repo, result.files)
      if (!verdict) continue
      updates.push({ id, ...verdict })
      if (!verdict.badge) noBadge.push(id)
    } else {
      updates.push({ id, state: result.kind, badge: null })
      // A missing README certainly has no badge. An unreadable one only hides the listing.
      if (result.kind === 'missing') noBadge.push(id)
    }
    run.readmes += 1
  }
  const batch = await db.batch([
    ...store.deleteRepos(db, gone),
    ...store.unlistBadge(db, noBadge),
    store.setReadmeStates(db, updates, policies ? [...policies.values()] : [], iso(now)),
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
  const repos = await store.claimIssueScanRepos(
    db,
    isoBefore(now, README_MAX_AGE_MS),
    iso(now),
    BADGE_SCAN_BATCH,
  )
  if (repos.length === 0) return
  const results = await ask(context, 'badge issue scan failed for ', repos, (some) =>
    source.openIssues(some),
  )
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
    rows.set(repository.id, repoRow(repository))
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

  const batch = await db.batch([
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
  ])
  run.removed +=
    (batch[0]?.meta.changes ?? 0) + (batch[1]?.meta.changes ?? 0) + (batch[3]?.meta.changes ?? 0)
}

/**
 * Look at the comments and pull request references of a few listed tasks (docs/design.md 6.9), the
 * longest-unchecked first, in one small request of their own. Only claims are written; a task is
 * never added, removed or hidden here.
 */
async function claimStage(context: Context): Promise<void> {
  const { db, source, now, notes } = context
  const targets = await store.claimClaimTargets(
    db,
    isoBefore(now, STALE_AFTER_MS),
    isoBefore(now, BADGE_STALE_AFTER_MS),
    iso(now),
    CLAIM_BATCH,
  )
  if (targets.length === 0) return
  const answer = await source.claims(targets)
  if (answer.rateRemaining < MIN_RATE_REMAINING) context.next.backoff_until = answer.rateResetAt

  const byId = new Map(targets.map((target) => [target.id, target]))
  const updates: ClaimUpdate[] = []
  let unreadable = 0
  for (const { id, issue } of answer.results) {
    const claim = evaluateClaims(issue, now, byId.get(id)!)
    // An answer that cannot be understood changes nothing.
    if (claim === undefined) unreadable += 1
    else updates.push({ id, claim })
  }
  if (unreadable > 0) notes.push(`claims not understood for ${unreadable} task(s)`)
  if (updates.length > 0) await store.saveClaims(db, updates, iso(now)).run()
}
