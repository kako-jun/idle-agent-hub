export type SearchPage = {
  issueCount: number
  hasNextPage: boolean
  endCursor: string | null
  nodes: unknown[]
  /** How many results GitHub reported an error for; they are null in `nodes`. */
  skipped?: number
  rateRemaining: number
  rateResetAt: string
}

/** One page of the repository search for the badge address. The nodes are only candidates. */
export type RepoPage = Omit<SearchPage, 'issueCount'>

export type ReadmeRequest = { id: number; owner: string; name: string }

export type ReadmeFile = { path: string; text: string }

/** The README that GitHub displays on the repository page, as HTML. */
export type RenderedReadme =
  { kind: 'found'; path: string; html: string } | { kind: 'missing' } | { kind: 'too_large' }

export type ReadmeResult = { repoId: number } & (
  | { kind: 'found'; files: ReadmeFile[] } // all candidate files found (text, not truncated)
  | { kind: 'missing' } // none of the paths exist
  | { kind: 'too_large' } // a candidate truncated or binary, or all together over README_MAX_BYTES
  | { kind: 'gone' } // repository no longer resolvable
  | { kind: 'error' } // GitHub reported an error for this repository only
)

/** The policy files of a repository that exist; none at all is an answer too (`missing`). */
export type PolicyResult = ReadmeResult

export type IssuesResult = { repoId: number } & (
  | { kind: 'found'; repository: unknown; issues: unknown[] } // newest open, unassigned issues
  | { kind: 'gone' }
  | { kind: 'error' }
)

/** A listed issue to ask about, by its address (the answer is matched by `id`, the issue's databaseId). */
export type ClaimRequest = { id: number; owner: string; name: string; number: number }

/** `issue` is the raw node of the claims query; docs/design.md 6.9. */
export type ClaimResult = { id: number; issue: unknown }

export type ClaimAnswer = { results: ClaimResult[]; rateRemaining: number; rateResetAt: string }

export type UserGraphs = {
  /** Per login: one digit 0-4 per day from a Sunday, or null when there is no data. */
  levels: Record<string, string | null>
  rateRemaining: number
  rateResetAt: string
}

/** Activity graphs, used only by the graph stage. Every method throws SourceError. */
export interface GraphSource {
  userGraphs(logins: string[]): Promise<UserGraphs>
  /** null while GitHub has no statistics (still computing, empty or gone). */
  repoGraph(owner: string, name: string, now: Date): Promise<string | null>
}

/** Every method throws SourceError. */
export interface GitHubSource {
  searchPage(after: string | null, first?: number): Promise<SearchPage>
  repoSearchPage(host: string, after: string | null): Promise<RepoPage>
  readmes(repos: ReadmeRequest[]): Promise<ReadmeResult[]>
  /** The files of POLICY_PATHS that exist in each repository (docs/design.md 6.10). */
  policyFiles(repos: ReadmeRequest[]): Promise<PolicyResult[]>
  renderedReadme(owner: string, name: string): Promise<RenderedReadme>
  openIssues(repos: ReadmeRequest[]): Promise<IssuesResult[]>
  /**
   * Comments and pull request references of listed issues, in one request. An issue that cannot be
   * read (an error under it, not found) is left out of the results.
   */
  claims(issues: ClaimRequest[]): Promise<ClaimAnswer>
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
