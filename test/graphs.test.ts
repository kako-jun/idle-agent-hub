import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { english } from './helpers/english.ts'
import { runCollector } from '../src/collector.ts'
import { GraphQLSource } from '../src/github/graphql.ts'
import { SourceError, type GraphSource, type UserGraphs } from '../src/github/source.ts'
import type { Db } from '../src/db.ts'
import { graphSvg, readGraph, runGraphCollector } from '../src/graphs.ts'
import { app } from '../src/index.ts'
import { FakeSource, issue, ORIGIN } from './helpers/data.ts'
import { createTestDb, type SqliteD1 } from './helpers/sqlite-d1.ts'

const NOW = new Date()
const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000)
const LEVELS = '0123401'.repeat(52)

class FakeGraphs implements GraphSource {
  userCalls: string[][] = []
  repoCalls: string[] = []
  levels: string | null = LEVELS
  userError: Error | null = null
  repoError: Error | null = null
  rateRemaining = 5000

  async userGraphs(logins: string[]): Promise<UserGraphs> {
    this.userCalls.push(logins)
    if (this.userError) throw this.userError
    return {
      levels: Object.fromEntries(logins.map((login) => [login, this.levels])),
      rateRemaining: this.rateRemaining,
      rateResetAt: '2999-01-01T00:00:00Z',
    }
  }

  async repoGraph(owner: string, name: string): Promise<string | null> {
    this.repoCalls.push(`${owner}/${name}`)
    if (this.repoError) throw this.repoError
    return this.levels
  }
}

const owned = (id: number, owner: string, type: string, name = 'tool') =>
  issue({ id, owner, name, repoId: id, repo: { owner: { __typename: type, login: owner } } })

async function listed(nodes = [owned(1, 'Alice', 'User'), owned(2, 'Acme', 'Organization')]) {
  const db = createTestDb()
  await runCollector(db, new FakeSource(nodes), NOW, { siteOrigin: ORIGIN })
  return db
}

const rows = (db: SqliteD1) =>
  db.raw
    .prepare('SELECT key, levels, fetched_at FROM graphs ORDER BY key')
    .all()
    .map((row) => ({ ...row }))
const keys = (db: SqliteD1) => rows(db).map((row) => row.key)
const taskCount = (db: SqliteD1) =>
  db.raw.prepare('SELECT count(*) AS n FROM tasks').get()!.n as number

const request = (db: SqliteD1, path: string) =>
  app.request(path, {}, { DB: db, SITE_ORIGIN: ORIGIN })
const page = async (db: SqliteD1) => (await request(db, '/')).text().then(english)

test('a user gets their own graph, an organisation the repository commits, labelled so', async () => {
  const db = await listed()
  const source = new FakeGraphs()
  await runGraphCollector(db, source, NOW)
  assert.deepEqual(source.userCalls, [['alice']])
  assert.deepEqual(source.repoCalls, ['acme/tool'])
  const html = await page(db)
  assert.ok(html.includes('Alice&#39;s activity'))
  assert.ok(html.includes('Commits in Acme/tool'))
  assert.match(html, /<img src="\/graph\/alice\.svg" alt="[^"]+" loading="lazy" \/>/)
  assert.ok(html.includes('srcset="/graph/acme/tool.svg?weeks=26"'))
  // Both palettes are on the page, each lazy; style.css shows the one that fits.
  assert.match(html, /<img src="\/graph\/alice\.svg\?theme=light" alt="[^"]+" loading="lazy" \/>/)
  assert.ok(html.includes('srcset="/graph/acme/tool.svg?theme=light&amp;weeks=26"'))
  assert.equal(html.split('class="graph-light"').length, html.split('class="graph-dark"').length)
})

test('the graph has a light palette on ?theme=light and the dark one otherwise', async () => {
  const db = await listed()
  await runGraphCollector(db, new FakeGraphs(), NOW)
  const dark = await (await request(db, '/graph/alice.svg')).text().then(english)
  const light = await request(db, '/graph/alice.svg?theme=light')
  assert.equal(light.status, 200)
  assert.equal(light.headers.get('Content-Type'), 'image/svg+xml; charset=utf-8')
  assert.equal(light.headers.get('Cache-Control'), 'public, max-age=3600')
  const lightText = await light.text().then(english)
  assert.ok(lightText.includes('#ebedf0') && !lightText.includes('#151b23'))
  assert.ok(dark.includes('#151b23') && !dark.includes('#ebedf0'))
  assert.equal(await (await request(db, '/graph/alice.svg?theme=other')).text().then(english), dark)
  assert.ok(graphSvg('0124', 53, 'light').includes('#116329'))
})

test('without data there is no graph and no label, and the tasks are there', async () => {
  const db = await listed()
  assert.ok(!(await page(db)).includes('class="activity"'))
  const source = new FakeGraphs()
  source.levels = null
  await runGraphCollector(db, source, NOW)
  const html = await page(db)
  assert.ok(!html.includes('class="activity"'))
  assert.equal(html.split('<li class="task">').length - 1, 2)
  assert.equal((await request(db, '/graph/alice.svg')).status, 404)
})

test('an unknown owner type gets no graph', async () => {
  const db = await listed([issue({ id: 1 })])
  const source = new FakeGraphs()
  await runGraphCollector(db, source, NOW)
  assert.deepEqual([source.userCalls, source.repoCalls], [[], []])
})

test('refreshed daily, retried hourly without data, in bounded batches', async () => {
  const db = await listed([
    ...[1, 2, 3, 4, 5, 6].map((i) => owned(i, `user${i}`, 'User')),
    ...[11, 12, 13, 14].map((i) => owned(i, 'acme', 'Organization', `r${i}`)),
  ])
  const source = new FakeGraphs()
  await runGraphCollector(db, source, NOW)
  assert.equal(source.userCalls[0]!.length, 4)
  assert.equal(source.repoCalls.length, 3)
  await runGraphCollector(db, source, later(0.2))
  assert.deepEqual(source.userCalls[1], ['user5', 'user6'])
  assert.equal(source.repoCalls.length, 4)
  await runGraphCollector(db, source, later(23))
  assert.equal(source.userCalls.length, 2)
  await runGraphCollector(db, source, later(25))
  assert.equal(source.userCalls.length, 3)

  const empty = await listed()
  const none = new FakeGraphs()
  none.levels = null
  await runGraphCollector(empty, none, NOW)
  await runGraphCollector(empty, none, later(0.5))
  assert.equal(none.repoCalls.length, 1)
  await runGraphCollector(empty, none, later(1))
  assert.equal(none.repoCalls.length, 2)
})

test('a failing source keeps tasks and old graphs; a rate limit stops the stage', async () => {
  const db = await listed()
  const source = new FakeGraphs()
  await runGraphCollector(db, source, NOW)
  source.userError = new SourceError('boom')
  source.repoError = new SourceError('boom')
  const summary = await runGraphCollector(db, source, later(25))
  assert.equal(summary.errors.length, 2)
  assert.deepEqual(
    rows(db).map((row) => row.levels),
    [LEVELS, LEVELS],
  )
  assert.equal(taskCount(db), 2)

  source.userError = new SourceError('limited', '2999-01-01T00:00:00Z')
  source.repoCalls = []
  await runGraphCollector(db, source, later(50))
  assert.deepEqual(source.repoCalls, [])
  const calls = source.userCalls.length
  await runGraphCollector(db, source, later(75))
  assert.equal(source.userCalls.length, calls)
  // The task collector is not held back by the graphs.
  const state = db.raw.prepare('SELECT key FROM collector_state').all()
  assert.ok(!state.some((row) => row.key === 'backoff_until'))
})

test('a low GraphQL budget or the collector backing off stops fetching', async () => {
  const db = await listed()
  const source = new FakeGraphs()
  source.rateRemaining = 10
  await runGraphCollector(db, source, NOW)
  assert.deepEqual(source.repoCalls, [])

  const other = await listed()
  other.raw.exec(`INSERT INTO collector_state VALUES ('backoff_until', '2999-01-01T00:00:00Z')`)
  const idle = new FakeGraphs()
  await runGraphCollector(other, idle, NOW)
  assert.equal(idle.userCalls.length, 0)
})

test('graphs of those no longer listed or blocked are deleted and not served', async () => {
  const db = await listed()
  await runGraphCollector(db, new FakeGraphs(), NOW)
  assert.deepEqual(keys(db), ['acme/tool', 'alice'])
  db.raw.exec(`INSERT INTO blocklist (kind, value) VALUES ('owner', 'alice')`)
  assert.equal((await request(db, '/graph/alice.svg')).status, 404)
  await runGraphCollector(db, new FakeGraphs(), NOW)
  assert.deepEqual(keys(db), ['acme/tool'])
  db.raw.exec('DELETE FROM tasks')
  assert.equal((await request(db, '/graph/acme/tool.svg')).status, 404)
  await runGraphCollector(db, new FakeGraphs(), NOW)
  assert.deepEqual(keys(db), [])
})

test('a graph older than a week is not shown', async () => {
  const db = await listed()
  await runGraphCollector(db, new FakeGraphs(), later(-24 * 8))
  assert.ok(!(await page(db)).includes('class="activity"'))
  assert.equal((await request(db, '/graph/alice.svg')).status, 404)
})

test('the SVG route serves squares only, with the strict headers', async () => {
  const db = await listed()
  await runGraphCollector(db, new FakeGraphs(), NOW)
  const response = await request(db, '/graph/alice.svg')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('Content-Type')!, /^image\/svg\+xml/)
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=3600')
  assert.equal(
    response.headers.get('Content-Security-Policy'),
    "default-src 'none'; frame-ancestors 'none'",
  )
  const svg = await response.text().then(english)
  assert.equal(svg.split('<rect').length - 1, 364)
  assert.ok(!/style|<text|<script|href/.test(svg))
  const half = await (await request(db, '/graph/alice.svg?weeks=26')).text().then(english)
  assert.equal(half.split('<rect').length - 1, 182)
  for (const path of ['/graph/Alice.svg', '/graph/nobody.svg', '/graph/acme/...svg', '/graph/a']) {
    assert.equal((await request(db, path)).status, 404, path)
  }
  assert.ok(!graphSvg('<script>', 53).includes('script'))
})

const fakeFetch = (reply: () => Response) => {
  const urls: string[] = []
  const impl = (async (url: string) => {
    urls.push(url)
    return reply()
  }) as unknown as typeof fetch
  return { urls, source: new GraphQLSource('secret-token', impl) }
}

test('commit activity: levels without future days; 202 and 404 are no data', async () => {
  const sunday = Date.UTC(2026, 11, 6) / 1000
  const weeks = [{ week: sunday, days: [0, 1, 4, 8, 0, 0, 0], total: 13 }]
  const ok = fakeFetch(() => Response.json(weeks))
  const wednesday = new Date('2026-12-09T12:00:00Z')
  assert.equal(await ok.source.repoGraph('acme', 'tool', wednesday), '0124')
  assert.deepEqual(ok.urls, ['https://api.github.com/repos/acme/tool/stats/commit_activity'])
  for (const status of [202, 204, 404]) {
    const { source } = fakeFetch(() => new Response(status === 204 ? null : '{}', { status }))
    assert.equal(await source.repoGraph('acme', 'tool', wednesday), null)
  }
})

test('commit activity: only a rate limit asks to back off, without leaking the token', async () => {
  const fail = async (status: number, headers: Record<string, string>) => {
    const { source } = fakeFetch(() => new Response('{}', { status, headers }))
    return source.repoGraph('acme', 'tool', NOW).then(
      () => assert.fail('no error'),
      (error: SourceError) => error,
    )
  }
  assert.ok((await fail(429, {})).retryAfter)
  assert.ok((await fail(403, { 'x-ratelimit-remaining': '0' })).retryAfter)
  const blocked = await fail(403, { 'x-ratelimit-remaining': '4000' })
  assert.equal(blocked.retryAfter, undefined)
  assert.ok(!blocked.message.includes('secret-token'))
})

test('contribution calendar: GitHub levels become digits; other shapes are no data', async () => {
  const day = (weekday: number, contributionLevel: string) => ({ weekday, contributionLevel })
  const calendar = (days: unknown[]) => ({
    __typename: 'User',
    contributionsCollection: { contributionCalendar: { weeks: [{ contributionDays: days }] } },
  })
  const { source } = fakeFetch(() =>
    Response.json({
      data: {
        rateLimit: { remaining: 4999, resetAt: '2026-12-09T11:00:00Z' },
        r0: calendar([day(0, 'NONE'), day(1, 'FIRST_QUARTILE'), day(2, 'FOURTH_QUARTILE')]),
        r1: { __typename: 'Organization' },
        r2: calendar([day(3, 'NONE')]),
        r3: null,
      },
    }),
  )
  const answer = await source.userGraphs(['a', 'b', 'c', 'd'])
  assert.deepEqual(answer.levels, { a: '014', b: null, c: null, d: null })
})

test('text colours of every palette block reach 4.5:1', () => {
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8')
  const block = (selector: string) => {
    const at = css.indexOf(selector)
    assert.ok(at >= 0, selector)
    const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at))
    return Object.fromEntries(
      [...body.matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!]),
    )
  }
  const root = block(':root')
  const blocks = {
    dark: root,
    light: { ...root, ...block("html[data-color-mode='light']") },
    'auto in a light system': { ...root, ...block("html[data-color-mode='auto']") },
  }
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => {
      const value = parseInt(hex.slice(at, at + 2), 16) / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const pairs = [
    ['button-text', 'primary'],
    ...['text', 'muted', 'link'].flatMap((fg) => [
      [fg, 'bg'],
      [fg, 'panel'],
    ]),
  ]
  for (const [name, vars] of Object.entries(blocks)) {
    for (const [fg, bg] of pairs) {
      assert.match(vars[fg!]!, /^#[0-9a-f]{6}$/, `${name} ${fg}`)
      const [high, low] = [luminance(vars[fg!]!), luminance(vars[bg!]!)].sort((a, b) => b - a)
      const ratio = (high! + 0.05) / (low! + 0.05)
      assert.ok(ratio >= 4.5, `${name}: ${fg} on ${bg}: ${ratio.toFixed(2)}`)
    }
  }
})

test('a graph request looks up only its own repositories, through indexes', async () => {
  const db = createTestDb()
  const queries: [string, unknown[]][] = []
  const spy: Db = {
    batch: (statements) => db.batch(statements),
    prepare(sql) {
      const statement = db.prepare(sql)
      return {
        ...statement,
        bind(...values: unknown[]) {
          queries.push([sql, values])
          return statement.bind(...values)
        },
      }
    },
  }
  for (const key of ['someone', 'org/project']) await readGraph(spy, key, new Date())
  assert.equal(queries.length, 2)
  for (const [sql, values] of queries) {
    const plan = db.raw
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...(values as string[]))
      .map((row) => String(row.detail))
    // The blocklist is the operator's short list; tasks and repos must never be scanned.
    assert.ok(!plan.some((step) => /^SCAN (t|r|tasks|repos)\b/.test(step)), plan.join('\n'))
    assert.ok(
      plan.some((step) => /^SEARCH r .*INDEX/.test(step)),
      plan.join('\n'),
    )
  }
})
