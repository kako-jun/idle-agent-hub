// Synthetic search nodes (shape of docs/design.md 6.3) and a scriptable source.
import { PAGE_SIZE } from '../../src/config.ts'
import type {
  GitHubSource,
  IssuesResult,
  ReadmeRequest,
  ReadmeResult,
  RepoPage,
  SearchPage,
} from '../../src/github/source.ts'

export const LABEL = 'idle-agent-welcome'
export const ORIGIN = 'https://idle-agent-hub.llll-ll.com'

export const labeled = (login: string | null, type = 'User', name = LABEL) => ({
  __typename: 'LabeledEvent',
  createdAt: '2026-12-01T00:00:00Z',
  actor: login === null ? null : { __typename: type, login },
  label: { name },
})

export const unlabeled = (name = LABEL) => ({
  __typename: 'UnlabeledEvent',
  createdAt: '2026-12-02T00:00:00Z',
  label: { name },
})

export type IssueSpec = {
  id: number
  owner?: string
  name?: string
  repoId?: number
  number?: number
  patch?: Record<string, unknown>
  repo?: Record<string, unknown>
}

export function issue(spec: IssueSpec): Record<string, unknown> {
  const { id, owner = 'example-org', name = 'tool', repoId = 1, number = id } = spec
  return {
    __typename: 'Issue',
    databaseId: id,
    number,
    title: `Task ${id}`,
    url: 'https://evil.example/not-used',
    state: 'OPEN',
    locked: false,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-02T00:00:00Z',
    body: 'Please do this.',
    authorAssociation: 'NONE',
    author: { __typename: 'User', login: 'reporter' },
    comments: { totalCount: 3 },
    labels: { nodes: [{ name: LABEL }, { name: 'docs' }] },
    timelineItems: { nodes: [labeled('maintainer-a')] },
    repository: {
      databaseId: repoId,
      name,
      owner: { login: owner },
      url: 'https://evil.example/not-used',
      isPrivate: false,
      isArchived: false,
      isFork: false,
      isDisabled: false,
      stargazerCount: 10,
      primaryLanguage: { name: 'TypeScript' },
      ...spec.repo,
    },
    ...spec.patch,
  }
}

/** A repository as the badge search and the issue scan return it. */
export function repository(id = 1, name = 'tool', patch: Record<string, unknown> = {}) {
  return {
    databaseId: id,
    name,
    owner: { login: 'example-org' },
    isPrivate: false,
    isArchived: false,
    isFork: false,
    isDisabled: false,
    stargazerCount: 10,
    primaryLanguage: { name: 'TypeScript' },
    ...patch,
  }
}

/** An open issue as the scan returns it: by default an unassigned one written by the owner. */
export function ownIssue(id: number, patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    __typename: 'Issue',
    databaseId: id,
    number: id,
    title: `Own ${id}`,
    state: 'OPEN',
    locked: false,
    createdAt: new Date(Date.UTC(2026, 9, 1) + id * 60_000).toISOString(),
    updatedAt: '2026-11-02T00:00:00Z',
    body: 'To do.',
    authorAssociation: 'OWNER',
    author: { __typename: 'User', login: 'example-owner' },
    assignees: { totalCount: 0 },
    comments: { totalCount: 0 },
    labels: { nodes: [] },
    ...patch,
  }
}

export const BADGE_README = `# readme\n\n![w](${ORIGIN}/badge.svg)\n`

type Readme = ReadmeResult extends infer R ? (R extends unknown ? Omit<R, 'repoId'> : never) : never

/** Serves `nodes` in pages; every part can be overridden to inject failures. */
export class FakeSource implements GitHubSource {
  nodes: unknown[]
  readmeFor: (repo: ReadmeRequest) => Readme = () => ({ kind: 'found', texts: ['# readme'] })
  searchError: Error | null = null
  readmeError: Error | null = null
  page: Partial<SearchPage> = {}
  searches: (string | null)[] = []
  readmeCalls: ReadmeRequest[][] = []
  /** What the badge repository search returns. */
  badgeRepos: unknown[] = []
  repoPage: Partial<RepoPage> = {}
  repoSearchError: Error | null = null
  repoSearches: [string, string | null][] = []
  /** Open issues of a scanned repository; `scanFor` overrides the whole answer. */
  issuesFor: (repo: ReadmeRequest) => unknown[] = () => []
  scanFor: ((repo: ReadmeRequest) => Record<string, unknown>) | null = null
  scanError: Error | null = null
  scanCalls: ReadmeRequest[][] = []

  constructor(nodes: unknown[] = []) {
    this.nodes = nodes
  }

  async searchPage(after: string | null): Promise<SearchPage> {
    this.searches.push(after)
    if (this.searchError) throw this.searchError
    const start = Number(after ?? 0)
    const end = start + PAGE_SIZE
    return {
      issueCount: this.nodes.length,
      hasNextPage: end < this.nodes.length,
      endCursor: String(end),
      nodes: this.nodes.slice(start, end),
      rateRemaining: 5000,
      rateResetAt: '2026-12-09T11:00:00Z',
      ...this.page,
    }
  }

  async readmes(repos: ReadmeRequest[]): Promise<ReadmeResult[]> {
    this.readmeCalls.push(repos)
    if (this.readmeError) throw this.readmeError
    return repos.map((repo) => ({ repoId: repo.id, ...this.readmeFor(repo) }) as ReadmeResult)
  }

  async repoSearchPage(host: string, after: string | null): Promise<RepoPage> {
    this.repoSearches.push([host, after])
    if (this.repoSearchError) throw this.repoSearchError
    return {
      hasNextPage: false,
      endCursor: null,
      nodes: this.badgeRepos,
      rateRemaining: 5000,
      rateResetAt: '2026-12-09T11:00:00Z',
      ...this.repoPage,
    }
  }

  async openIssues(repos: ReadmeRequest[]): Promise<IssuesResult[]> {
    this.scanCalls.push(repos)
    if (this.scanError) throw this.scanError
    return repos.map((repo) => {
      const answer = this.scanFor?.(repo) ?? {
        kind: 'found',
        repository: repository(repo.id, repo.name, { owner: { login: repo.owner } }),
        issues: this.issuesFor(repo),
      }
      return { repoId: repo.id, ...answer } as IssuesResult
    })
  }
}
