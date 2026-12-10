// Activity graphs (docs/design.md 6.7). Independent of the task collector: it never touches tasks.
import {
  GRAPH_MAX_AGE_MS,
  GRAPH_REPO_BATCH,
  GRAPH_RETRY_MS,
  GRAPH_TTL_MS,
  GRAPH_USER_BATCH,
  MIN_RATE_REMAINING,
} from './config.ts'
import * as store from './db.ts'
import type { Db, GraphUpdate } from './db.ts'
import { SourceError, type GraphSource } from './github/source.ts'
import { iso, isoBefore } from './text.ts'

const LEVELS = /^[0-4]{1,371}$/
// GitHub Primer's contribution scales. The image cannot read the page's colour mode, so the page
// shows both (one hidden by CSS) and this picks by `?theme=`.
const COLOURS = {
  dark: ['#151b23', '#033a16', '#196c2e', '#2ea043', '#56d364'],
  light: ['#ebedf0', '#aceebb', '#4ac26b', '#2da44e', '#116329'],
}
export type GraphTheme = keyof typeof COLOURS
const CELL = 8
const STEP = 10

export type GraphSummary = { users: number; repos: number; errors: string[] }

export async function runGraphCollector(
  db: Db,
  source: GraphSource,
  now: Date,
): Promise<GraphSummary> {
  const summary: GraphSummary = { users: 0, repos: 0, errors: [] }
  // First, and also while backing off: nothing is kept about someone who is no longer listed.
  await store.deleteUnwantedGraphs(db)
  const state = await store.getState(db)
  const stamp = iso(now)
  const waiting = ['backoff_until', 'graph_backoff_until'].some((key) => {
    const until = state.get(key)
    return until !== undefined && until > stamp
  })
  if (waiting) return summary

  const due = (kind: 'user' | 'repo', limit: number) =>
    store.dueGraphs(db, kind, isoBefore(now, GRAPH_TTL_MS), isoBefore(now, GRAPH_RETRY_MS), limit)
  const users = await due('user', GRAPH_USER_BATCH)
  const repos = await due('repo', GRAPH_REPO_BATCH)

  const updates: GraphUpdate[] = []
  const tried = (key: string, levels: string | null | undefined) =>
    updates.push({ key, levels: levels && LEVELS.test(levels) ? levels : null })
  let backoff: string | null = null
  /** Records a failed request and says whether GitHub asked us to stop. */
  const failed = (error: unknown): boolean => {
    if (!(error instanceof SourceError)) throw error
    summary.errors.push(error.message)
    if (error.retryAfter) backoff = error.retryAfter
    return error.retryAfter !== undefined
  }

  if (users.length > 0) {
    try {
      const answer = await source.userGraphs(users)
      for (const login of users) tried(login, answer.levels[login])
      summary.users = users.length
      if (answer.rateRemaining < MIN_RATE_REMAINING) backoff = answer.rateResetAt
    } catch (error) {
      if (!failed(error)) for (const login of users) tried(login, null)
    }
  }
  for (const key of repos) {
    if (backoff) break
    const [owner = '', name = ''] = key.split('/')
    try {
      tried(key, await source.repoGraph(owner, name, now))
      summary.repos += 1
    } catch (error) {
      if (!failed(error)) tried(key, null)
    }
  }

  if (updates.length > 0) await store.saveGraphs(db, updates, stamp)
  if (backoff) await store.setState(db, { graph_backoff_until: backoff }).run()
  return summary
}

/** The stored levels of a graph that may be shown now, or null. */
export function readGraph(db: Db, key: string, now: Date): Promise<string | null> {
  return store.visibleGraph(db, key, isoBefore(now, GRAPH_MAX_AGE_MS), now)
}

/** One square per day, a column per week. Built from the digits and constants only. */
export function graphSvg(levels: string, weeks: number, theme: GraphTheme = 'dark'): string {
  const days = LEVELS.test(levels) ? levels : ''
  const columns = Math.ceil(days.length / 7)
  const first = Math.max(0, columns - weeks)
  const width = Math.max(0, columns - first) * STEP - (STEP - CELL)
  const height = 7 * STEP - (STEP - CELL)
  let cells = ''
  for (let day = first * 7; day < days.length; day += 1) {
    const x = (Math.floor(day / 7) - first) * STEP
    const y = (day % 7) * STEP
    cells += `<rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2" fill="${COLOURS[theme][Number(days[day])]}"/>`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${cells}</svg>`
}
