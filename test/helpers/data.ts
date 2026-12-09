// Synthetic search nodes (shape of docs/design.md 6.3) and a scriptable source.
import { PAGE_SIZE } from '../../src/config.ts'
import type {
  GitHubSource,
  ReadmeRequest,
  ReadmeResult,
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
}
