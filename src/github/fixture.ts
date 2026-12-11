import scenarioA from '../../fixtures/scenario-a.json' with { type: 'json' }
import scenarioB from '../../fixtures/scenario-b.json' with { type: 'json' }
import { BADGE_ISSUE_PAGE, PAGE_SIZE, README_PATHS, REPO_PAGE_SIZE } from '../config.ts'
import { POLICY_PATHS } from '../policy.ts'
import type {
  ClaimAnswer,
  ClaimRequest,
  GitHubSource,
  GraphSource,
  UserGraphs,
  IssuesResult,
  PolicyResult,
  ReadmeRequest,
  ReadmeResult,
  RenderedReadme,
  RepoPage,
  SearchPage,
} from './source.ts'

type FixtureReadme = { found: string[] } | 'missing' | 'too_large' | 'gone'
type Repository = { databaseId: number; name: string; owner: { login: string } }
type Fixture = {
  nodes: unknown[]
  badgeRepos: Repository[]
  /** Open issues per owner/name, newest first, as the scan would get them. */
  issues: Record<string, { repository: Repository; nodes: unknown[] }>
  readmes: Record<string, FixtureReadme>
  /** Per owner/name: the policy files that exist, by path; a repository without an entry has none. */
  policies?: Record<string, Record<string, string> | 'error'>
  /** Per owner/name: the images that GitHub's rendering of README.md would display. */
  rendered: Record<string, string[]>
  /** Levels per graph key (user login, or owner/name); a key without data has none. */
  graphs: Record<string, string>
  /** Per owner/name#number: who has taken it and how long ago (turned into times at the call). */
  claims?: Record<string, { kind: 'comment' | 'pr'; by: string; daysAgo: number; number?: number }>
}

const RATE = { rateRemaining: 5000, rateResetAt: '2000-01-01T00:00:00Z' }

function paginate(all: unknown[], after: string | null, size: number): RepoPage {
  const start = Number(after ?? 0)
  const end = start + size
  return {
    hasNextPage: end < all.length,
    endCursor: String(Math.min(end, all.length)),
    nodes: all.slice(start, end),
    ...RATE,
  }
}

const SCENARIOS: Record<'a' | 'b', Fixture> = {
  a: scenarioA as unknown as Fixture,
  b: scenarioB as unknown as Fixture,
}

/** Synthetic data in the shape of the real queries, for local runs without a token. */
export class FixtureSource implements GitHubSource, GraphSource {
  readonly #fixture: Fixture

  constructor(scenario: string = 'a') {
    this.#fixture = SCENARIOS[scenario === 'b' ? 'b' : 'a']
  }

  async userGraphs(logins: string[]): Promise<UserGraphs> {
    const { graphs } = this.#fixture
    const levels = Object.fromEntries(logins.map((login) => [login, graphs[login] ?? null]))
    return { levels, ...RATE }
  }

  async repoGraph(owner: string, name: string): Promise<string | null> {
    return this.#fixture.graphs[`${owner}/${name}`] ?? null
  }

  async claims(issues: ClaimRequest[]): Promise<ClaimAnswer> {
    const day = 24 * 60 * 60 * 1000
    const results = issues.map((issue) => {
      const claim = this.#fixture.claims?.[`${issue.owner}/${issue.name}#${issue.number}`]
      const author = { __typename: 'User', login: claim?.by }
      const createdAt = new Date(Date.now() - (claim?.daysAgo ?? 0) * day).toISOString()
      const comments =
        claim?.kind === 'comment'
          ? [{ createdAt, body: 'idle-agent-hub: taking this', author }]
          : []
      const references =
        claim?.kind === 'pr'
          ? [
              {
                __typename: 'CrossReferencedEvent',
                source: {
                  __typename: 'PullRequest',
                  number: claim.number ?? 1,
                  state: 'OPEN',
                  createdAt,
                  author,
                  repository: { name: issue.name, owner: { login: issue.owner } },
                },
              },
            ]
          : []
      return {
        id: issue.id,
        issue: {
          state: 'OPEN',
          author: { __typename: 'User', login: 'reporter' },
          comments: { nodes: comments },
          timelineItems: { nodes: references },
        },
      }
    })
    return { results, ...RATE }
  }

  async searchPage(after: string | null, first = PAGE_SIZE): Promise<SearchPage> {
    const { nodes } = this.#fixture
    return { issueCount: nodes.length, ...paginate(nodes, after, first) }
  }

  async renderedReadme(owner: string, name: string): Promise<RenderedReadme> {
    const images = this.#fixture.rendered[`${owner}/${name}`] ?? []
    const html = images.map((src) => `<img src="x" data-canonical-src="${src}">`).join('')
    return { kind: 'found', path: 'README.md', html }
  }

  async repoSearchPage(_host: string, after: string | null): Promise<RepoPage> {
    return paginate(this.#fixture.badgeRepos, after, REPO_PAGE_SIZE)
  }

  async openIssues(repos: ReadmeRequest[]): Promise<IssuesResult[]> {
    return repos.map((repo): IssuesResult => {
      const found = this.#fixture.issues[`${repo.owner}/${repo.name}`]
      // Most fixture repositories have no scan data: they have no open unassigned issues.
      const repository = found?.repository ?? {
        databaseId: repo.id,
        name: repo.name,
        owner: { login: repo.owner },
        isPrivate: false,
        isArchived: false,
        isFork: false,
        isDisabled: false,
        stargazerCount: 0,
        primaryLanguage: null,
      }
      const issues = (found?.nodes ?? []).slice(0, BADGE_ISSUE_PAGE)
      return { repoId: repo.id, kind: 'found', repository, issues }
    })
  }

  async policyFiles(repos: ReadmeRequest[]): Promise<PolicyResult[]> {
    return repos.map((repo): PolicyResult => {
      const entry = this.#fixture.policies?.[`${repo.owner}/${repo.name}`]
      if (entry === 'error') return { repoId: repo.id, kind: 'error' }
      const files = POLICY_PATHS.flatMap((path) =>
        entry?.[path] === undefined ? [] : [{ path, text: entry[path] }],
      )
      return files.length === 0
        ? { repoId: repo.id, kind: 'missing' }
        : { repoId: repo.id, kind: 'found', files }
    })
  }

  async readmes(repos: ReadmeRequest[]): Promise<ReadmeResult[]> {
    return repos.map((repo): ReadmeResult => {
      const readme = this.#fixture.readmes[`${repo.owner}/${repo.name}`] ?? 'missing'
      return typeof readme === 'string'
        ? { repoId: repo.id, kind: readme }
        : {
            repoId: repo.id,
            kind: 'found',
            files: readme.found.map((text, i) => ({ path: README_PATHS[i]!, text })),
          }
    })
  }
}
