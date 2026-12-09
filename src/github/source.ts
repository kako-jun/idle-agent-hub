export type SearchPage = {
  issueCount: number
  hasNextPage: boolean
  endCursor: string | null
  nodes: unknown[]
  rateRemaining: number
  rateResetAt: string
}

/** One page of the repository search for the badge address. The nodes are only candidates. */
export type RepoPage = Omit<SearchPage, 'issueCount'>

export type ReadmeRequest = { id: number; owner: string; name: string }

export type ReadmeResult = { repoId: number } & (
  | { kind: 'found'; texts: string[] } // all candidate blobs found (text, not truncated)
  | { kind: 'missing' } // none of the paths exist
  | { kind: 'too_large' } // any candidate truncated, binary or over README_MAX_BYTES
  | { kind: 'gone' } // repository no longer resolvable
  | { kind: 'error' } // GitHub reported an error for this repository only
)

export type IssuesResult = { repoId: number } & (
  | { kind: 'found'; repository: unknown; issues: unknown[] } // newest open, unassigned issues
  | { kind: 'gone' }
  | { kind: 'error' }
)

/** Every method throws SourceError. */
export interface GitHubSource {
  searchPage(after: string | null): Promise<SearchPage>
  repoSearchPage(host: string, after: string | null): Promise<RepoPage>
  readmes(repos: ReadmeRequest[]): Promise<ReadmeResult[]>
  openIssues(repos: ReadmeRequest[]): Promise<IssuesResult[]>
}

export class SourceError extends Error {
  /** ISO 8601 UTC time before which GitHub should not be asked again. */
  readonly retryAfter?: string

  constructor(message: string, retryAfter?: string) {
    super(message)
    this.name = 'SourceError'
    this.retryAfter = retryAfter
  }
}
