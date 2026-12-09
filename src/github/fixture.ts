import scenarioA from '../../fixtures/scenario-a.json' with { type: 'json' }
import scenarioB from '../../fixtures/scenario-b.json' with { type: 'json' }
import { PAGE_SIZE } from '../config.ts'
import type { GitHubSource, ReadmeRequest, ReadmeResult, SearchPage } from './source.ts'

type FixtureReadme = { found: string[] } | 'missing' | 'too_large' | 'gone'
type Fixture = { nodes: unknown[]; readmes: Record<string, FixtureReadme> }

const SCENARIOS: Record<'a' | 'b', Fixture> = {
  a: scenarioA as unknown as Fixture,
  b: scenarioB as unknown as Fixture,
}

/** Synthetic data in the shape of the real queries, for local runs without a token. */
export class FixtureSource implements GitHubSource {
  readonly #fixture: Fixture

  constructor(scenario: string = 'a') {
    this.#fixture = SCENARIOS[scenario === 'b' ? 'b' : 'a']
  }

  async searchPage(after: string | null): Promise<SearchPage> {
    const { nodes } = this.#fixture
    const start = Number(after ?? 0)
    const end = start + PAGE_SIZE
    return {
      issueCount: nodes.length,
      hasNextPage: end < nodes.length,
      endCursor: String(Math.min(end, nodes.length)),
      nodes: nodes.slice(start, end),
      rateRemaining: 5000,
      rateResetAt: '2000-01-01T00:00:00Z',
    }
  }

  async readmes(repos: ReadmeRequest[]): Promise<ReadmeResult[]> {
    return repos.map((repo): ReadmeResult => {
      const readme = this.#fixture.readmes[`${repo.owner}/${repo.name}`] ?? 'missing'
      return typeof readme === 'string'
        ? { repoId: repo.id, kind: readme }
        : { repoId: repo.id, kind: 'found', texts: readme.found }
    })
  }
}
