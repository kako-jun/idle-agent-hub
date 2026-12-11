// Synthetic search nodes (shape of docs/design.md 6.3) and a scriptable source.
import { PAGE_SIZE, README_PATHS } from '../../src/config.ts'
import type {
  ClaimAnswer,
  ClaimRequest,
  GitHubSource,
  IssuesResult,
  PolicyResult,
  ReadmeRequest,
  ReadmeResult,
  RenderedReadme,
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
    bodyText: 'Please do this.',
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
    bodyText: 'To do.',
    authorAssociation: 'OWNER',
    author: { __typename: 'User', login: 'example-owner' },
    assignees: { totalCount: 0 },
    comments: { totalCount: 0 },
    labels: { nodes: [] },
    ...patch,
  }
}

export const BADGE_README = `# readme\n\n![w](${ORIGIN}/badge.svg)\n`

/** README files at the first of the README paths. */
export const found = (...texts: string[]) => ({
  kind: 'found' as const,
  files: texts.map((text, i) => ({ path: README_PATHS[i]!, text })),
})

/**
 * A stand-in for GitHub's rendering, good enough for the plain READMEs of these tests: comments
 * vanish, and images keep their address in data-canonical-src.
 */
export function render(markdown: string): string {
  const shown = markdown.replace(/<!--[^]*?-->/g, '')
  return [...shown.matchAll(/(?:!\[[^\]\n]*\]\(|<img src=")([^)"\s]+)/g)]
    .map(([, url]) => `<img src="https://camo.example/x" data-canonical-src="${url}">`)
    .join('')
}

type Readme = ReadmeResult extends infer R ? (R extends unknown ? Omit<R, 'repoId'> : never) : never

/** Serves `nodes` in pages; every part can be overridden to inject failures. */
export class FakeSource implements GitHubSource {
  nodes: unknown[]
  readmeFor: (repo: ReadmeRequest) => Readme = () => found('# readme')
  /** What GitHub displays; by default the rendering of the first README file. */
  renderedFor: ((owner: string, name: string) => RenderedReadme) | null = null
  renderedError: Error | null = null
  renderedCalls: string[] = []
  /** The page size asked for by each search. */
  pageSizes: number[] = []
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
  /** The raw claims-query node per issue id; an issue without one is left out of the answer. */
  claimNodes = new Map<number, unknown>()
  claimError: Error | null = null
  claimCalls: ClaimRequest[][] = []
  claimRate: Partial<ClaimAnswer> = {}
  /** The policy files of a repository (none by default: nothing is stated). */
  policyFor: (repo: ReadmeRequest) => Omit<PolicyResult, 'repoId'> = () => ({ kind: 'missing' })
  policyError: Error | null = null
  policyCalls: ReadmeRequest[][] = []

  constructor(nodes: unknown[] = []) {
    this.nodes = nodes
  }

  async searchPage(after: string | null, first = PAGE_SIZE): Promise<SearchPage> {
    this.searches.push(after)
    this.pageSizes.push(first)
    if (this.searchError) throw this.searchError
    const start = Number(after ?? 0)
    const end = start + first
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

  async policyFiles(repos: ReadmeRequest[]): Promise<PolicyResult[]> {
    this.policyCalls.push(repos)
    if (this.policyError) throw this.policyError
    return repos.map((repo) => ({ repoId: repo.id, ...this.policyFor(repo) }) as PolicyResult)
  }

  async renderedReadme(owner: string, name: string): Promise<RenderedReadme> {
    this.renderedCalls.push(`${owner}/${name}`)
    if (this.renderedError) throw this.renderedError
    if (this.renderedFor) return this.renderedFor(owner, name)
    const repo = this.readmeCalls.flat().find((r) => r.owner === owner && r.name === name)!
    const answer = this.readmeFor(repo)
    const file = answer.kind === 'found' ? answer.files[0]! : null
    return file ? { kind: 'found', path: file.path, html: render(file.text) } : { kind: 'missing' }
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

  async claims(issues: ClaimRequest[]): Promise<ClaimAnswer> {
    this.claimCalls.push(issues)
    if (this.claimError) throw this.claimError
    return {
      results: issues.flatMap((issue) =>
        this.claimNodes.has(issue.id)
          ? [{ id: issue.id, issue: this.claimNodes.get(issue.id) }]
          : [],
      ),
      rateRemaining: 5000,
      rateResetAt: '2026-12-09T11:00:00Z',
      ...this.claimRate,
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

// ---- Claims (docs/design.md 6.9): the answer of the claims query for one issue.

export const taker = (login: string, type = 'User') => ({ __typename: type, login })

/** A comment under an issue. */
export const claimComment = (login: string, at: string, body = 'idle-agent-hub: taking this') => ({
  createdAt: at,
  body,
  author: taker(login),
})

/** A cross-reference from a pull request. */
export const pullReference = (
  login: string,
  at: string,
  patch: Record<string, unknown> = {},
  owner = 'example-org',
  name = 'tool',
) => ({
  __typename: 'CrossReferencedEvent',
  source: {
    __typename: 'PullRequest',
    number: 7,
    state: 'OPEN',
    createdAt: at,
    author: taker(login),
    repository: { name, owner: { login: owner } },
    ...patch,
  },
})

export function claimNode(
  comments: unknown[] = [],
  references: unknown[] = [],
  patch: Record<string, unknown> = {},
) {
  return {
    state: 'OPEN',
    author: taker('reporter'),
    comments: { nodes: comments },
    timelineItems: { nodes: references },
    ...patch,
  }
}

/** The claim fields of a task that nobody has taken. */
export const NO_CLAIM = {
  claim_by: null,
  claim_kind: null,
  claim_at: null,
  claim_url: null,
  claim_more: 0,
  claim_read_at: null,
  claim_graph_key: null,
  claim: null,
} as const

/** What a card shows for a repository whose policy says nothing about AI. */
export const NO_POLICY = { policy: { state: 'unstated', quote: null, url: null } } as const
