import {
  CLAIM_MAX_REQUESTS,
  CLAIM_RESPONSE_MAX_BYTES,
  PAGE_SIZE,
  README_HTML_MAX_BYTES,
  README_MAX_BYTES,
  POLICY_MAX_BYTES,
  README_PATHS,
  REPO_PAGE_SIZE,
  SEARCH_QUERY,
} from '../config.ts'
import { POLICY_PATHS } from '../policy.ts'
import { iso, isOwner, isRepoName } from '../text.ts'
import {
  BADGE_REPOS_QUERY,
  badgeSearchQuery,
  buildClaimCommentsQuery,
  buildClaimsQuery,
  buildOpenIssuesQuery,
  buildReadmeQuery,
  buildReadmeSizeQuery,
  buildUserGraphQuery,
  SEARCH_TASKS_QUERY,
} from './queries.ts'
import {
  SourceError,
  type ClaimAnswer,
  type ClaimRequest,
  type ClaimResult,
  type GitHubSource,
  type GraphSource,
  type UserGraphs,
  type ReadmeRequest,
  type RenderedReadme,
  type IssuesResult,
  type PolicyResult,
  type ReadmeResult,
  type RepoPage,
  type SearchPage,
} from './source.ts'

const ENDPOINT = 'https://api.github.com/graphql'
const REST = 'https://api.github.com'
const DEFAULT_BACKOFF_MS = 15 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
// These say that the request was too much, not that one result cannot be read.
const REQUEST_ERRORS: unknown[] = [
  'RATE_LIMITED',
  'RESOURCE_LIMITS_EXCEEDED',
  'MAX_NODE_LIMIT_EXCEEDED',
  'TIMEOUT',
]
const CONTRIBUTION_LEVELS = [
  'NONE',
  'FIRST_QUARTILE',
  'SECOND_QUARTILE',
  'THIRD_QUARTILE',
  'FOURTH_QUARTILE',
]

type GraphQLError = { type?: unknown; message?: unknown; path?: unknown }
type Answer = { repoId: number; kind: 'ok' | 'gone' | 'error'; data?: Record<string, any> }
type Body = { data?: Record<string, any> | null; errors?: GraphQLError[] }

function retryAfter(headers: Headers): string {
  const seconds = Number(headers.get('retry-after') ?? NaN)
  if (Number.isFinite(seconds) && seconds >= 0) return iso(new Date(Date.now() + seconds * 1000))
  const reset = Number(headers.get('x-ratelimit-reset') ?? NaN)
  if (Number.isFinite(reset) && reset > 0) return iso(new Date(reset * 1000))
  return iso(new Date(Date.now() + DEFAULT_BACKOFF_MS))
}

/** Levels from a GraphQL contribution calendar; null if it is not the shape we know. */
function calendarLevels(owner: unknown): string | null {
  const weeks = (owner as any)?.contributionsCollection?.contributionCalendar?.weeks
  if (!Array.isArray(weeks)) return null
  let levels = ''
  for (const week of weeks) {
    if (!Array.isArray(week?.contributionDays)) return null
    for (const day of week.contributionDays) {
      const level = CONTRIBUTION_LEVELS.indexOf(day?.contributionLevel)
      // The grid is drawn by position alone, so the days must be where a Sunday start puts them.
      if (level < 0 || day.weekday !== levels.length % 7) return null
      levels += level
    }
  }
  return levels || null
}

/** Levels from REST commit_activity: quarters of the busiest day, rounded up. */
function commitLevels(weeks: unknown, now: Date): string | null {
  if (!Array.isArray(weeks) || weeks.length === 0 || weeks.length > 53) return null
  const counts: number[] = []
  for (const week of weeks) {
    const days = week?.days
    if (typeof week?.week !== 'number' || !Array.isArray(days) || days.length !== 7) return null
    for (const [i, count] of days.entries()) {
      if (!Number.isSafeInteger(count) || count < 0) return null
      // Days still to come are reported as 0: leave them out.
      if (week.week * 1000 + i * DAY_MS <= now.getTime()) counts.push(count)
    }
  }
  const busiest = Math.max(1, ...counts)
  return counts.map((count) => Math.ceil((4 * count) / busiest)).join('') || null
}

// The start of GitHub's rendering says which file it is.
const README_PATH = /^\s*<div id="readme"[^<>]*? data-path="([^"<>]*)"/

/** The body as text, or null as soon as it is longer than `max` bytes. */
async function readBounded(response: Response, max: number): Promise<string | null> {
  if (!response.body) return ''
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > max) return null
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}

/** The blobs among the README paths of one repository answer. */
const blobsOf = (data: Record<string, any>, all: readonly string[] = README_PATHS) =>
  all.flatMap((path, p) => {
    const blob = data[`p${p}`]
    // A directory with a README name comes back as an empty object: not a blob.
    return typeof blob?.byteSize === 'number' ? [{ path, blob }] : []
  })

const unreadable = (blobs: { blob: any }[], maxBytes = README_MAX_BYTES) =>
  blobs.some(({ blob }) => blob.isTruncated || blob.isBinary) ||
  blobs.reduce((sum, { blob }) => sum + blob.byteSize, 0) > maxBytes

export class GraphQLSource implements GitHubSource, GraphSource {
  readonly #token: string
  readonly #fetch: typeof fetch

  constructor(token: string, fetchImpl: typeof fetch = (input, init) => fetch(input, init)) {
    this.#token = token
    this.#fetch = fetchImpl
  }

  /** Error messages are built here only, from fixed text and GitHub's error messages. */
  #error(message: string, retry?: string): SourceError {
    const scrubbed = this.#token ? message.replaceAll(this.#token, '[token]') : message
    return new SourceError(scrubbed.slice(0, 500), retry)
  }

  async #post(
    query: string,
    variables: Record<string, unknown>,
    tolerate: (error: GraphQLError) => boolean = () => false,
    maxBytes?: number,
  ): Promise<{ body: Body; headers: Headers }> {
    if (!this.#token) throw this.#error('GITHUB_TOKEN not set')
    // Called as a plain function: Workers reject fetch invoked with another `this`.
    const send = this.#fetch
    let response: Response
    let body: Body
    try {
      response = await send(ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.#token}`,
          'User-Agent': 'idle-agent-hub',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query, variables }),
      })
    } catch {
      throw this.#error('GitHub request failed')
    }
    if (!response.ok) {
      const limited = response.status === 403 || response.status === 429
      throw this.#error(
        `GitHub responded ${response.status}`,
        limited ? retryAfter(response.headers) : undefined,
      )
    }
    try {
      if (maxBytes === undefined) {
        body = (await response.json()) as Body
      } else {
        // Comments are third-party text of any length: an answer over the bound is not read.
        const text = await readBounded(response, maxBytes)
        if (text === null) throw new ResponseTooLarge('GitHub response is too large')
        body = JSON.parse(text) as Body
      }
    } catch (error) {
      if (error instanceof SourceError) throw error
      throw this.#error('GitHub response is not valid JSON')
    }
    const errors = Array.isArray(body?.errors) ? body.errors : []
    const fatal = errors.filter((error) => !tolerate(error))
    if (fatal.length > 0) {
      const limited = fatal.some((error) => error.type === 'RATE_LIMITED')
      throw this.#error(
        `GitHub GraphQL error: ${String(fatal[0]?.message)}`,
        limited ? retryAfter(response.headers) : undefined,
      )
    }
    if (!body?.data) throw this.#error('GitHub response has no data')
    return { body, headers: response.headers }
  }

  async #search(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<{ search: Record<string, any>; page: RepoPage }> {
    // An error under one result concerns that result only, unless it is about the whole request.
    const ofOneResult = (error: GraphQLError) =>
      !REQUEST_ERRORS.includes(error.type) &&
      Array.isArray(error.path) &&
      error.path[0] === 'search' &&
      error.path[1] === 'nodes' &&
      Number.isInteger(error.path[2])
    const { body } = await this.#post(query, variables, ofOneResult)
    const search = body.data?.search
    const rate = body.data?.rateLimit
    if (
      !Array.isArray(search?.nodes) ||
      typeof search.pageInfo?.hasNextPage !== 'boolean' ||
      typeof rate?.remaining !== 'number' ||
      Number.isNaN(Date.parse(rate.resetAt))
    ) {
      throw this.#error('GitHub search response has an unexpected shape')
    }
    // Drop a result that failed, even if part of it came: null keeps its place in the count.
    const failed = new Map<number, GraphQLError>()
    for (const error of body.errors ?? []) {
      const index = (error.path as unknown[])[2] as number
      if (index >= 0 && index < search.nodes.length) failed.set(index, error)
    }
    // All of several results failing points at the request: fail, so that a smaller page is tried.
    // A lone result is skipped, or the same one would be asked for for ever.
    if (failed.size > 1 && failed.size === search.nodes.length) {
      throw this.#error(`GitHub GraphQL error: ${String(failed.get(0)?.message)}`)
    }
    for (const index of failed.keys()) search.nodes[index] = null
    const endCursor = search.pageInfo.endCursor
    return {
      search,
      page: {
        hasNextPage: search.pageInfo.hasNextPage,
        endCursor: typeof endCursor === 'string' ? endCursor : null,
        nodes: search.nodes,
        ...(failed.size > 0 && { skipped: failed.size }),
        rateRemaining: rate.remaining,
        rateResetAt: iso(new Date(rate.resetAt)),
      },
    }
  }

  async userGraphs(logins: string[]): Promise<UserGraphs> {
    const variables = Object.fromEntries(logins.map((login, i) => [`o${i}`, login]))
    const ofOneUser = (error: GraphQLError) =>
      error.type !== 'RATE_LIMITED' &&
      Array.isArray(error.path) &&
      logins.some((_, i) => (error.path as unknown[])[0] === `r${i}`)
    const { body } = await this.#post(buildUserGraphQuery(logins.length), variables, ofOneUser)
    const rate = body.data?.rateLimit
    if (typeof rate?.remaining !== 'number' || Number.isNaN(Date.parse(rate.resetAt))) {
      throw this.#error('GitHub graph response has an unexpected shape')
    }
    return {
      levels: Object.fromEntries(
        logins.map((login, i) => [login, calendarLevels(body.data?.[`r${i}`])]),
      ),
      rateRemaining: rate.remaining,
      rateResetAt: iso(new Date(rate.resetAt)),
    }
  }

  /** A REST GET for one repository. Only a rate limit and failures throw. */
  async #get(path: string, accept: string, expected: number[]): Promise<Response> {
    if (!this.#token) throw this.#error('GITHUB_TOKEN not set')
    const send = this.#fetch
    let response: Response
    try {
      response = await send(`${REST}${path}`, {
        headers: {
          Authorization: `Bearer ${this.#token}`,
          'User-Agent': 'idle-agent-hub',
          Accept: accept,
        },
      })
    } catch {
      throw this.#error('GitHub request failed')
    }
    if (response.ok || expected.includes(response.status)) return response
    const { status, headers } = response
    // A 403 can also mean that this one repository is blocked.
    const limited =
      status === 429 ||
      (status === 403 &&
        (headers.has('retry-after') || headers.get('x-ratelimit-remaining') === '0'))
    throw this.#error(`GitHub responded ${status}`, limited ? retryAfter(headers) : undefined)
  }

  async repoGraph(owner: string, name: string, now: Date): Promise<string | null> {
    if (!isOwner(owner) || !isRepoName(name)) return null
    const response = await this.#get(
      `/repos/${owner}/${name}/stats/commit_activity`,
      'application/vnd.github+json',
      [404],
    )
    // 202: GitHub is still computing. 204: no commits. 404: gone.
    if ([202, 204, 404].includes(response.status)) return null
    try {
      return commitLevels(await response.json(), now)
    } catch {
      throw this.#error('GitHub response is not valid JSON')
    }
  }

  async renderedReadme(owner: string, name: string): Promise<RenderedReadme> {
    if (!isOwner(owner) || !isRepoName(name)) return { kind: 'missing' }
    const response = await this.#get(
      `/repos/${owner}/${name}/readme`,
      'application/vnd.github.html',
      [404],
    )
    if (response.status === 404) return { kind: 'missing' }
    let html: string | null
    try {
      html = await readBounded(response, README_HTML_MAX_BYTES)
    } catch {
      throw this.#error('GitHub request failed')
    }
    if (html === null) return { kind: 'too_large' }
    const path = README_PATH.exec(html.slice(0, 1000))?.[1]
    if (path === undefined) throw this.#error('GitHub README has an unexpected shape')
    return { kind: 'found', path, html }
  }

  async searchPage(after: string | null, first = PAGE_SIZE): Promise<SearchPage> {
    const { search, page } = await this.#search(SEARCH_TASKS_QUERY, {
      q: SEARCH_QUERY,
      first,
      after,
    })
    if (typeof search.issueCount !== 'number') {
      throw this.#error('GitHub search response has an unexpected shape')
    }
    return { issueCount: search.issueCount, ...page }
  }

  async repoSearchPage(host: string, after: string | null): Promise<RepoPage> {
    const { page } = await this.#search(BADGE_REPOS_QUERY, {
      q: badgeSearchQuery(host),
      first: REPO_PAGE_SIZE,
      after,
    })
    return page
  }

  /**
   * Run a query with one alias per repository and say, for each, what came back. A repository
   * about which nothing is known (null without an error) is left out.
   */
  async #perRepository(repos: ReadmeRequest[], query: string): Promise<Answer[]> {
    const variables: Record<string, string> = {}
    repos.forEach((repo, i) => {
      variables[`o${i}`] = repo.owner
      variables[`n${i}`] = repo.name
    })
    const notFound = (error: GraphQLError) =>
      error.type === 'NOT_FOUND' && Array.isArray(error.path) && error.path.length === 1
    // An error under one alias concerns that repository only. A rate limit concerns everything.
    const ofOneRepository = (error: GraphQLError) =>
      error.type !== 'RATE_LIMITED' &&
      Array.isArray(error.path) &&
      repos.some((_, i) => (error.path as unknown[])[0] === `r${i}`)
    const { body } = await this.#post(query, variables, ofOneRepository)
    const failedAliases = new Set(
      (body.errors ?? [])
        .filter((error) => !notFound(error))
        .map((error) => (error.path as unknown[])[0]),
    )
    const missingAliases = new Set(
      (body.errors ?? []).filter(notFound).map((error) => (error.path as unknown[])[0]),
    )

    return repos.flatMap((repo, i): Answer[] => {
      const repoId = repo.id
      const data = body.data?.[`r${i}`]
      // Even with data: a part that failed could have held the opt-out.
      if (failedAliases.has(`r${i}`)) return [{ repoId, kind: 'error' }]
      if (!data) {
        // Without a NOT_FOUND error we do not know why: leave the repository untouched.
        return missingAliases.has(`r${i}`) ? [{ repoId, kind: 'gone' }] : []
      }
      // The name now belongs to a different repository.
      if (data.databaseId !== repoId) return [{ repoId, kind: 'gone' }]
      return [{ repoId, kind: 'ok', data }]
    })
  }

  /** Two requests, so that the text of an oversized README is never downloaded. */
  async readmes(repos: ReadmeRequest[]): Promise<ReadmeResult[]> {
    return this.#files(repos, README_PATHS, README_MAX_BYTES)
  }

  async policyFiles(repos: ReadmeRequest[]): Promise<PolicyResult[]> {
    return this.#files(repos, POLICY_PATHS, POLICY_MAX_BYTES)
  }

  async #files(
    repos: ReadmeRequest[],
    all: readonly string[],
    maxBytes: number,
  ): Promise<ReadmeResult[]> {
    if (repos.length === 0) return []
    const sizes = await this.#perRepository(repos, buildReadmeSizeQuery(repos.length, all))
    const results: ReadmeResult[] = []
    const wanted: { repo: ReadmeRequest; paths: string[] }[] = []
    for (const { repoId, kind, data } of sizes) {
      if (kind !== 'ok') {
        results.push({ repoId, kind })
        continue
      }
      const blobs = blobsOf(data!, all)
      if (blobs.length === 0) results.push({ repoId, kind: 'missing' })
      else if (unreadable(blobs, maxBytes)) results.push({ repoId, kind: 'too_large' })
      else {
        const repo = repos.find((candidate) => candidate.id === repoId)!
        wanted.push({ repo, paths: blobs.map(({ path }) => path) })
      }
    }
    if (wanted.length === 0) return results

    const answers = await this.#perRepository(
      wanted.map(({ repo }) => repo),
      buildReadmeQuery(
        wanted.map(({ paths }) => paths),
        all,
      ),
    )
    for (const { repoId, kind, data } of answers) {
      if (kind !== 'ok') {
        results.push({ repoId, kind })
        continue
      }
      const blobs = blobsOf(data!, all)
      const paths = wanted.find(({ repo }) => repo.id === repoId)!.paths
      // Changed between the two requests: nothing is known now.
      if (blobs.length !== paths.length) continue
      if (unreadable(blobs, maxBytes) || blobs.some(({ blob }) => typeof blob.text !== 'string')) {
        results.push({ repoId, kind: 'too_large' })
      } else {
        const files = blobs.map(({ path, blob }) => ({ path, text: blob.text as string }))
        results.push({ repoId, kind: 'found', files })
      }
    }
    return results
  }

  async openIssues(repos: ReadmeRequest[]): Promise<IssuesResult[]> {
    if (repos.length === 0) return []
    const answers = await this.#perRepository(repos, buildOpenIssuesQuery(repos.length))
    return answers.map(({ repoId, kind, data }): IssuesResult => {
      if (kind !== 'ok') return { repoId, kind }
      const { issues, ...repository } = data!
      if (!Array.isArray(issues?.nodes)) return { repoId, kind: 'error' }
      return { repoId, kind: 'found', repository, issues: issues.nodes }
    })
  }

  /**
   * Comments and pull request references of listed issues (docs/design.md 6.9). One request; when the
   * answer is over the size bound the issues are asked again in halves, **breadth first** (both halves
   * of a batch before the halves of either), down to one issue; an issue that is too large alone is
   * left out and the others are read first. An issue with more comments than the first page holds
   * gets its older ones (up to CLAIM_COMMENTS_MAX in all) in one more request. All of it together is
   * at most CLAIM_MAX_REQUESTS requests; what the budget does not reach is left out.
   *
   * What was read is kept when a later request fails (with anything but a rate limit, which throws
   * so that the collector backs off). Only a failure of the very first request throws. With every
   * request failed or too large, `rateRemaining` stays Infinity: no rate limit was seen, so the
   * collector does not back off.
   */
  async claims(issues: ClaimRequest[]): Promise<ClaimAnswer> {
    const state: ClaimRun = { left: CLAIM_MAX_REQUESTS, remaining: Infinity, resetAt: '' }
    const results = await this.#claimBatches(issues, state)
    await this.#olderComments(issues, results, state)
    return { results, rateRemaining: state.remaining, rateResetAt: state.resetAt }
  }

  async #claimBatches(issues: ClaimRequest[], state: ClaimRun): Promise<ClaimResult[]> {
    const results: ClaimResult[] = []
    const queue = issues.length > 0 ? [issues] : []
    let first = true
    while (queue.length > 0 && state.left > 0) {
      const batch = queue.shift()!
      state.left -= 1
      try {
        results.push(...(await this.#claimBatch(batch, state)))
      } catch (error) {
        if (error instanceof ResponseTooLarge) {
          // One issue alone that is too large is given up: nothing is written for it, so its old
          // claim lapses on its own. Otherwise ask about each half, after the other batches.
          if (batch.length > 1) {
            const middle = Math.ceil(batch.length / 2)
            queue.push(batch.slice(0, middle), batch.slice(middle))
          }
        } else if (first || (error instanceof SourceError && error.retryAfter)) {
          throw error
        }
        // Any other later failure: go on with what has been read.
      }
      first = false
    }
    return results
  }

  /** One claims request (see `claims`); the nodes of the issues that came. */
  async #claimBatch(issues: ClaimRequest[], state: ClaimRun): Promise<ClaimResult[]> {
    const variables: Record<string, string | number> = {}
    issues.forEach((issue, i) => {
      variables[`o${i}`] = issue.owner
      variables[`n${i}`] = issue.name
      variables[`k${i}`] = issue.number
    })
    const answer = await this.#claimPost(
      buildClaimsQuery(issues.length),
      variables,
      issues.length,
      state,
    )
    return issues.flatMap((issue, i) => {
      const node = answer.data[`r${i}`]?.issue
      return answer.failed.has(`r${i}`) || !node ? [] : [{ id: issue.id, issue: node }]
    })
  }

  /** One of the two claim queries, size-bounded; records the rate limit in `state`. */
  async #claimPost(
    query: string,
    variables: Record<string, string | number>,
    count: number,
    state: ClaimRun,
  ): Promise<{ data: Record<string, any>; failed: Set<unknown> }> {
    // An error under one alias concerns that issue only (it is then left out). A rate limit and
    // a request that was too much concern everything.
    const ofOneIssue = (error: GraphQLError) =>
      !REQUEST_ERRORS.includes(error.type) &&
      Array.isArray(error.path) &&
      Array.from({ length: count }, (_, i) => `r${i}`).includes(
        (error.path as unknown[])[0] as string,
      )
    const { body } = await this.#post(query, variables, ofOneIssue, CLAIM_RESPONSE_MAX_BYTES)
    const rate = body.data?.rateLimit
    if (typeof rate?.remaining !== 'number' || Number.isNaN(Date.parse(rate.resetAt))) {
      throw this.#error('GitHub claims response has an unexpected shape')
    }
    if (rate.remaining < state.remaining) {
      state.remaining = rate.remaining
      state.resetAt = iso(new Date(rate.resetAt))
    }
    return {
      data: body.data!,
      failed: new Set((body.errors ?? []).map((error) => (error.path as unknown[])[0])),
    }
  }

  /** Add the older comments to the issues that have more than the first page held. */
  async #olderComments(
    issues: ClaimRequest[],
    results: ClaimResult[],
    state: ClaimRun,
  ): Promise<void> {
    const wanted = results.flatMap((result) => {
      const request = issues.find((issue) => issue.id === result.id)
      const comments = (result.issue as any)?.comments
      const cursor = comments?.pageInfo?.startCursor
      const more =
        request &&
        Array.isArray(comments?.nodes) &&
        comments.pageInfo?.hasPreviousPage === true &&
        typeof cursor === 'string'
      return more ? [{ request, comments, cursor }] : []
    })
    if (wanted.length === 0 || state.left <= 0) return
    state.left -= 1
    const variables: Record<string, string | number> = {}
    wanted.forEach(({ request, cursor }, i) => {
      variables[`o${i}`] = request.owner
      variables[`n${i}`] = request.name
      variables[`k${i}`] = request.number
      variables[`c${i}`] = cursor
    })
    let answer: { data: Record<string, any>; failed: Set<unknown> }
    try {
      answer = await this.#claimPost(
        buildClaimCommentsQuery(wanted.length),
        variables,
        wanted.length,
        state,
      )
    } catch (error) {
      // Too large, or any failure but a rate limit: those issues keep only their newest comments.
      if (error instanceof SourceError && !error.retryAfter) return
      throw error
    }
    wanted.forEach(({ comments }, i) => {
      const older = answer.data[`r${i}`]?.issue?.comments?.nodes
      if (!answer.failed.has(`r${i}`) && Array.isArray(older)) {
        comments.nodes = [...older, ...comments.nodes]
      }
    })
  }
}

type ClaimRun = { left: number; remaining: number; resetAt: string }

/** The answer was longer than the bound and was not read. */
class ResponseTooLarge extends SourceError {}
