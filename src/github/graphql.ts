import {
  PAGE_SIZE,
  README_MAX_BYTES,
  README_PATHS,
  REPO_PAGE_SIZE,
  SEARCH_QUERY,
} from '../config.ts'
import { iso } from '../text.ts'
import {
  BADGE_REPOS_QUERY,
  badgeSearchQuery,
  buildOpenIssuesQuery,
  buildReadmeQuery,
  SEARCH_TASKS_QUERY,
} from './queries.ts'
import {
  SourceError,
  type GitHubSource,
  type ReadmeRequest,
  type IssuesResult,
  type ReadmeResult,
  type RepoPage,
  type SearchPage,
} from './source.ts'

const ENDPOINT = 'https://api.github.com/graphql'
const DEFAULT_BACKOFF_MS = 15 * 60 * 1000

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

export class GraphQLSource implements GitHubSource {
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
      body = (await response.json()) as Body
    } catch {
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
    const { body } = await this.#post(query, variables)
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
    const endCursor = search.pageInfo.endCursor
    return {
      search,
      page: {
        hasNextPage: search.pageInfo.hasNextPage,
        endCursor: typeof endCursor === 'string' ? endCursor : null,
        nodes: search.nodes,
        rateRemaining: rate.remaining,
        rateResetAt: iso(new Date(rate.resetAt)),
      },
    }
  }

  async searchPage(after: string | null): Promise<SearchPage> {
    const { search, page } = await this.#search(SEARCH_TASKS_QUERY, {
      q: SEARCH_QUERY,
      first: PAGE_SIZE,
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

  async readmes(repos: ReadmeRequest[]): Promise<ReadmeResult[]> {
    if (repos.length === 0) return []
    const answers = await this.#perRepository(repos, buildReadmeQuery(repos.length))
    return answers.map(({ repoId, kind, data }): ReadmeResult => {
      if (kind !== 'ok') return { repoId, kind }
      // A directory with a README name comes back as an empty object: not a blob.
      const blobs = README_PATHS.map((_, p) => data![`p${p}`]).filter(
        (blob) => typeof blob?.byteSize === 'number',
      )
      const unreadable = blobs.some(
        (blob) =>
          blob.isTruncated ||
          blob.isBinary ||
          blob.byteSize > README_MAX_BYTES ||
          typeof blob.text !== 'string',
      )
      if (blobs.length === 0) return { repoId, kind: 'missing' }
      if (unreadable) return { repoId, kind: 'too_large' }
      return { repoId, kind: 'found', texts: blobs.map((blob) => blob.text as string) }
    })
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
}
