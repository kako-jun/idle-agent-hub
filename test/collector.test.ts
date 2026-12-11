import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runCollector } from '../src/collector.ts'
import type { GraphSource } from '../src/github/source.ts'
import { runGraphCollector } from '../src/graphs.ts'
import { listVisibleTasks, type Db, type DbStatement } from '../src/db.ts'
import { FixtureSource } from '../src/github/fixture.ts'
import { GraphQLSource } from '../src/github/graphql.ts'
import { SourceError } from '../src/github/source.ts'
import worker from '../src/index.ts'
import {
  BADGE_README,
  claimComment,
  claimNode,
  FakeSource,
  issue,
  found,
  LABEL,
  labeled,
  ORIGIN,
  ownIssue,
  repository,
} from './helpers/data.ts'
import { createTestDb, markPoliciesRead, type SqliteD1 } from './helpers/sqlite-d1.ts'

const START = Date.parse('2026-12-09T00:00:00Z')
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const at = (ms: number) => new Date(START + ms)

const rows = (db: SqliteD1, sql: string) =>
  db.raw
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }))
const state = (db: SqliteD1) =>
  Object.fromEntries(
    rows(db, `SELECT * FROM collector_state WHERE value <> ''`).map((r) => [r.key, r.value]),
  )
// Which repositories a request asked about; the order inside a batch means nothing.
const batches = (calls: { id: number }[][]) =>
  calls.map((call) => call.map((r) => r.id).sort((a, b) => a - b))
const taskIds = (db: SqliteD1) => rows(db, 'SELECT id FROM tasks ORDER BY id').map((r) => r.id)
const snapshot = (db: SqliteD1) => ({
  tasks: rows(db, 'SELECT * FROM tasks ORDER BY id'),
  repos: rows(db, 'SELECT * FROM repos ORDER BY id'),
})
const visible = async (db: SqliteD1, now: Date) =>
  (await listVisibleTasks(db, now)).map((t) => `${t.owner}/${t.name}#${t.number}`).sort()

function seeded() {
  const db = createTestDb()
  db.raw.exec(readFileSync(new URL('../fixtures/seed-local.sql', import.meta.url), 'utf8'))
  return db
}

const bulk = Array.from({ length: 20 }, (_, i) => `example-org/bulk#${i + 1}`)
const user = (name: string, ...numbers: number[]) => numbers.map((n) => `example-user/${name}#${n}`)
const EXPECTED_A_LABEL = [
  'example-org/tool#1',
  'example-org/tool#2',
  'example-org/tool#5',
  'example-org/tool#8',
  // user/quiet refuses AI contributions in scenario a (fixtures/scenario-a.json): not listed.
  ...user('badge', 1),
  ...user('bare', 1),
  ...user('sample-mint', 1),
  ...user('sample-navy', 1),
  ...user('sample-orange', 1),
  ...user('sample-silver', 1),
  ...bulk,
  ...user('open-house', 5, 11),
  ...user('shut', 2),
  ...user('huge', 1),
  ...user('leaving', 2),
  ...user('prolific', 26, 27, 28),
]
// 3 labelled in prolific leave 17 places, filled by its newest own issues (9..25).
const EXPECTED_A_BADGE = [
  ...user('open-house', 1, 2, 3),
  ...user('leaving', 1),
  ...user('prolific', ...Array.from({ length: 17 }, (_, i) => i + 9)),
]
const EXPECTED_A = [...EXPECTED_A_LABEL, ...EXPECTED_A_BADGE].sort()

const listedBy = async (db: SqliteD1, now: Date, by: string) =>
  (await listVisibleTasks(db, now))
    .filter((t) => t.listed_by === by)
    .map((t) => `${t.owner}/${t.name}#${t.number}`)
    .sort()

/** Six runs: enough for both label search pages and for the README and issue queues. */
async function sweepFixture(db: SqliteD1, scenario: string, start: number, ttl = 360) {
  const source = new FixtureSource(scenario)
  const options = { siteOrigin: ORIGIN, readmeTtlMinutes: ttl }
  const runs = []
  for (let i = 0; i < 6; i++) {
    runs.push(await runCollector(db, source, at(start + i * 10 * MINUTE), options))
  }
  return runs
}

test('scenario a: the exact visible set, and how each task is listed', async () => {
  const db = seeded()
  const runs = await sweepFixture(db, 'a', 0)
  assert.deepEqual(
    runs.map((run) => [run.status, run.detail]),
    runs.map(() => ['ok', '']),
  )
  const now = at(50 * MINUTE)
  assert.deepEqual(await visible(db, now), EXPECTED_A)
  assert.deepEqual(await listedBy(db, now, 'label'), [...EXPECTED_A_LABEL].sort())
  assert.deepEqual(await listedBy(db, now, 'badge'), [...EXPECTED_A_BADGE].sort())

  const first = runs[0]!
  const rejected: Record<string, number> = {}
  for (const run of [first, runs[1]!]) {
    for (const [key, count] of Object.entries(run.rejected)) {
      rejected[key] = (rejected[key] ?? 0) + count
    }
  }
  assert.equal(rejected.self_labeled_non_maintainer, 1)
  assert.equal(rejected.bot_actor, 1)
  assert.equal(rejected.archived, 1)
  assert.equal(rejected.label_missing, 1)
  assert.equal(rejected.not_issue, 2)

  assert.deepEqual(rows(db, `SELECT readme_state, badge FROM repos WHERE name = 'shut'`), [
    { readme_state: 'opted_out', badge: null },
  ])
  assert.deepEqual(rows(db, 'SELECT name, badge FROM repos WHERE badge IS NOT NULL ORDER BY id'), [
    { name: 'badge', badge: 'text' },
    { name: 'sample-mint', badge: 'mint' },
    { name: 'sample-silver', badge: 'silver' },
    { name: 'sample-navy', badge: 'navy' },
    { name: 'sample-orange', badge: 'orange' },
    { name: 'open-house', badge: 'mint' },
    { name: 'leaving', badge: 'navy' },
    { name: 'prolific', badge: 'silver' },
  ])
  // The search returned the fork too; it is not even stored.
  assert.deepEqual(rows(db, `SELECT * FROM repos WHERE name = 'forked'`), [])
  assert.deepEqual(rows(db, 'SELECT marker_basis FROM tasks WHERE id IN (5000, 5001)'), [
    { marker_basis: 'labeled_by_other' },
    { marker_basis: 'labeled_by_maintainer_author' },
  ])
  const hostile = rows(db, 'SELECT title FROM tasks WHERE id = 5012')[0]!.title as string
  assert.ok(hostile.startsWith('<img src=x onerror=alert(1)>'))
  assert.ok(!/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(hostile))
})

test('scenario b: closed, unlabelled and no-longer-badged tasks go; labelled ones stay', async () => {
  const db = seeded()
  await sweepFixture(db, 'a', 0, 0)
  const runs = await sweepFixture(db, 'b', 60 * MINUTE, 0)

  assert.ok(runs.some((run) => run.removed > 0))
  const gone = [
    'example-org/tool#1',
    'example-org/tool#2',
    ...user('leaving', 1),
    ...user('open-house', 1),
  ]
  const now = at(110 * MINUTE)
  // Scenario b also changes policies: quiet now welcomes AI (listed), sample-mint refuses (taken off),
  // and the policy read of example-org/tool fails (still listed, but "not checked").
  const policyChanged = [...user('quiet', 1)]
  assert.deepEqual(
    await visible(db, now),
    [
      ...EXPECTED_A.filter((task) => !gone.includes(task) && !task.includes('sample-mint')),
      ...policyChanged,
    ].sort(),
  )
  const states = Object.fromEntries(
    (await listVisibleTasks(db, now)).map((t) => [`${t.owner}/${t.name}`, t.policy.state]),
  )
  assert.equal(states['example-org/tool'], 'unchecked')
  assert.equal(states['example-user/quiet'], 'allowed')
  assert.equal(states['example-user/bare'], 'allowed')
  // The opt-out added to the badge README takes the badge mark, not the labelled task.
  const badge = (await listVisibleTasks(db, now)).find((t) => t.name === 'badge')
  assert.equal(badge?.listed_by, 'label')
  assert.equal(badge?.badge, null)
  for (const id of [5000, 5001, 30001, 30031]) assert.ok(!taskIds(db).includes(id), String(id))
})

test('nothing is deleted after an incomplete page', async () => {
  const db = createTestDb()
  await runCollector(db, new FakeSource([issue({ id: 900 })]), at(0))
  const nodes = Array.from({ length: 56 }, (_, i) =>
    issue({ id: i + 1, repoId: i + 1, name: `r${i}` }),
  )
  const source = new FakeSource(nodes)

  await runCollector(db, source, at(20 * MINUTE))
  assert.ok(taskIds(db).includes(900))
  await runCollector(db, source, at(30 * MINUTE))
  assert.deepEqual(source.searches, [null, '25'])
  assert.ok(taskIds(db).includes(900))
  await runCollector(db, source, at(40 * MINUTE))
  assert.ok(!taskIds(db).includes(900))
  assert.equal(taskIds(db).length, 56)
})

/** The real response handling over `nodes`, where the results chosen by `bad` are FORBIDDEN. */
function forbidding(nodes: unknown[], bad: (index: number) => boolean) {
  return new GraphQLSource('test-token', async (_, init) => {
    const { variables } = JSON.parse(String(init!.body))
    const start = Number(variables.after ?? 0)
    const end = start + variables.first
    const page = nodes.slice(start, end)
    const errors = page.flatMap((_, i) =>
      bad(start + i) ? [{ type: 'FORBIDDEN', path: ['search', 'nodes', i] }] : [],
    )
    return Response.json({
      data: {
        rateLimit: { remaining: 5000, resetAt: '2026-12-09T11:00:00Z' },
        search: {
          issueCount: nodes.length,
          pageInfo: { hasNextPage: end < nodes.length, endCursor: String(end) },
          nodes: page.map((node, i) => (bad(start + i) ? null : node)),
        },
      },
      errors: errors.length > 0 ? errors : undefined,
    })
  })
}

test('a result GitHub cannot give is skipped: later issues stay, nothing is removed', async () => {
  const db = createTestDb()
  await runCollector(db, new FakeSource([issue({ id: 900 })]), at(0))
  const nodes = Array.from({ length: 100 }, (_, i) =>
    issue({ id: i + 1, repoId: i + 1, name: `r${i}` }),
  )
  const github = forbidding(nodes, (index) => index === 30)
  const source = new FakeSource()
  source.searchPage = (after, first) => github.searchPage(after, first)

  for (let i = 1; i <= 4; i++) await runCollector(db, source, at(i * 10 * MINUTE))
  markPoliciesRead(
    db,
    at(40 * MINUTE)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z'),
  )
  assert.equal(state(db).cursor, undefined)
  const others = nodes.map((_, i) => i + 1).filter((id) => id !== 31)
  assert.deepEqual(taskIds(db), [...others, 900])
  assert.equal((await visible(db, at(40 * MINUTE))).length, 100)

  // The next sweep that sees everything removes again.
  for (let i = 5; i <= 8; i++) await runCollector(db, new FakeSource(nodes), at(i * 10 * MINUTE))
  assert.ok(!taskIds(db).includes(900))
})

test('every result failing shrinks the page, and a lone one is then skipped', async () => {
  const db = createTestDb()
  const nodes = Array.from({ length: 30 }, (_, i) => issue({ id: i + 1 }))
  const github = forbidding(nodes, () => true)
  const source = new FakeSource()
  source.searchPage = (after, first) => github.searchPage(after, first)

  for (let i = 1; i <= 4; i++) {
    assert.equal((await runCollector(db, source, at(i * 10 * MINUTE))).status, 'error')
  }
  const run = await runCollector(db, source, at(50 * MINUTE))
  assert.equal(run.status, 'ok')
  assert.match(run.detail, /skipped 1 unreadable search result/)
  assert.equal(state(db).cursor, '1')
})

test('every page of a sweep records its own skipped results', async () => {
  const db = createTestDb()
  const nodes = Array.from({ length: 50 }, (_, i) => issue({ id: i + 1 }))
  const github = forbidding(nodes, (index) => index === 3 || index === 30)
  const source = new FakeSource()
  source.searchPage = (after, first) => github.searchPage(after, first)

  for (let i = 1; i <= 2; i++) {
    const run = await runCollector(db, source, at(i * 10 * MINUTE))
    assert.match(run.detail, /skipped 1 unreadable search result/, `page ${i}`)
  }
})

test('a stored task is deleted at once when it is rejected, even mid-sweep', async () => {
  const patches: Record<string, unknown>[] = [
    { state: 'CLOSED' },
    { labels: { nodes: [] } },
    { body: 'idle-agent-hub: no' },
    { authorAssociation: 'NONE', timelineItems: { nodes: [labeled('reporter')] } },
  ]
  for (const patch of patches) {
    const db = createTestDb()
    await runCollector(db, new FakeSource([issue({ id: 1 })]), at(0))
    const source = new FakeSource([issue({ id: 1, patch })])
    source.page = { hasNextPage: true, issueCount: 80 }
    const run = await runCollector(db, source, at(10 * MINUTE))
    assert.deepEqual(taskIds(db), [], JSON.stringify(patch))
    assert.equal(run.removed, 1)
  }
})

test('a new blocklist entry hides at once and deletes on the next evaluation', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  await runCollector(db, source, at(0))
  db.raw.exec(`INSERT INTO blocklist (kind, value) VALUES ('owner', 'example-org')`)
  assert.deepEqual(await visible(db, at(MINUTE)), [])
  await runCollector(db, source, at(10 * MINUTE))
  assert.deepEqual(taskIds(db), [])
})

test('repo cap holds across pages of one sweep', async () => {
  const db = createTestDb()
  // 10 accepted on page 1, 15 others, then 15 more of the same repository on page 2.
  const same = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => issue({ id: from + i }))
  const filler = Array.from({ length: 15 }, () => null)
  const source = new FakeSource([...same(1, 10), ...filler, ...same(11, 15)])
  await runCollector(db, source, at(0))
  const second = await runCollector(db, source, at(10 * MINUTE))
  assert.equal(taskIds(db).length, 20)
  assert.equal(second.rejected.repo_cap, 5)
})

test('SourceError with retryAfter: backoff, then skipped; cursor and rows unchanged', async () => {
  const db = seeded()
  await runCollector(db, new FixtureSource('a'), at(0))
  const before = snapshot(db)
  const source = new FakeSource()
  source.searchError = new SourceError('GitHub responded 403', '2026-12-09T01:00:00Z')

  const failed = await runCollector(db, source, at(10 * MINUTE))
  assert.equal(failed.status, 'error')
  assert.equal(state(db).backoff_until, '2026-12-09T01:00:00Z')

  const skipped = await runCollector(db, source, at(20 * MINUTE))
  assert.equal(skipped.status, 'skipped')
  assert.equal(source.searches.length, 1)
  assert.equal(state(db).cursor, '25')
  // A rate limit says nothing about the page: the attempt does not count.
  assert.equal(state(db).cursor_tries, '0')
  assert.equal(state(db).sweep_id, '1')
  assert.deepEqual(snapshot(db), before)

  // After the backoff the sweep resumes at the kept cursor.
  source.searchError = null
  await runCollector(db, source, at(HOUR))
  assert.equal(source.searches.at(-1), '25')
})

test('repeated search errors delete nothing before 7 d, and the purge still runs after', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  await runCollector(db, source, at(0))
  const before = snapshot(db)
  source.searchError = new SourceError('GitHub responded 500')
  for (const day of [1, 6]) await runCollector(db, source, at(day * 24 * HOUR))
  assert.deepEqual(snapshot(db).tasks, before.tasks)
  const late = await runCollector(db, source, at(8 * 24 * HOUR))
  assert.equal(late.status, 'error')
  assert.equal(late.removed, 1)
  assert.deepEqual(snapshot(db), { tasks: [], repos: [] })
  assert.equal(state(db).backoff_until, undefined)
  assert.deepEqual(rows(db, 'SELECT DISTINCT status FROM collector_runs ORDER BY status'), [
    { status: 'error' },
    { status: 'ok' },
  ])
})

test('the purge also runs while backing off', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  await runCollector(db, source, at(0))
  db.raw.exec(`INSERT INTO collector_state VALUES ('backoff_until', '2027-01-01T00:00:00Z')`)
  const run = await runCollector(db, source, at(8 * 24 * HOUR))
  assert.equal(run.status, 'skipped')
  assert.equal(run.removed, 1)
  assert.deepEqual(snapshot(db), { tasks: [], repos: [] })
})

test('a repository whose README errors goes to the back and blocks nobody', async () => {
  const db = createTestDb()
  const source = new FakeSource()
  source.badgeRepos = Array.from({ length: 7 }, (_, i) => repository(i + 1, `r${i + 1}`))
  source.readmeFor = (repo) => (repo.id === 1 ? { kind: 'error' } : found(BADGE_README))
  source.issuesFor = (repo) => [ownIssue(repo.id)]
  const options = { siteOrigin: ORIGIN, readmeTtlMinutes: 0 }
  const first = await runCollector(db, source, at(0), options)
  assert.equal(first.status, 'ok')
  assert.equal(first.detail, 'readme check failed for example-org/r1')
  await runCollector(db, source, at(10 * MINUTE), options)
  await runCollector(db, source, at(20 * MINUTE), options)
  assert.deepEqual(batches(source.readmeCalls), [
    [1, 2, 3],
    [4, 5, 6],
    [1, 2, 7],
  ])
  const shown = await visible(db, at(10 * MINUTE))
  assert.equal(shown.length, 6)
  assert.ok(!shown.includes('example-org/r1#1'))
})

test('an unreadable README hides badge listings (kept), never labelled ones', async () => {
  for (const kind of ['error', 'too_large'] as const) {
    const db = createTestDb()
    const source = badgeAndLabel()
    await runCollector(db, source, at(0), BADGE)
    assert.equal((await visible(db, at(0))).length, 2)
    source.readmeFor = () => ({ kind })
    await runCollector(db, source, at(6 * HOUR), BADGE)
    assert.deepEqual(await visible(db, at(6 * HOUR)), ['example-org/tool#1'], kind)
    assert.deepEqual(taskIds(db), [1, 2], kind)
  }
})

test('an unexpected exception is recorded, rethrown and deletes nothing', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  await runCollector(db, source, at(0))
  source.searchError = new Error('boom')
  await assert.rejects(runCollector(db, source, at(10 * MINUTE)), /boom/)
  assert.deepEqual(taskIds(db), [1])
  assert.deepEqual(rows(db, 'SELECT status, detail FROM collector_runs ORDER BY id DESC LIMIT 1'), [
    { status: 'error', detail: 'boom' },
  ])
})

test('SourceError on the README stage keeps page rows; labelled tasks need no README', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.readmeError = new SourceError('GitHub responded 429', '2026-12-09T01:00:00Z')
  const run = await runCollector(db, source, at(0))
  assert.equal(run.status, 'ok')
  assert.deepEqual(taskIds(db), [1])
  assert.match(run.detail, /^readme check failed: .*429/)
  assert.equal(state(db).backoff_until, '2026-12-09T01:00:00Z')
  assert.deepEqual(rows(db, 'SELECT readme_state FROM repos'), [{ readme_state: 'unchecked' }])
  // The policy was not read either (the run backs off), so nothing is listed yet.
  assert.deepEqual(await visible(db, at(0)), [])
})

test('rateRemaining below 200 backs off to rateResetAt after processing the page', async () => {
  for (const [remaining, expected] of [
    [200, undefined],
    [199, '2026-12-09T11:00:00Z'],
  ] as const) {
    const db = createTestDb()
    const source = new FakeSource([issue({ id: 1 })])
    source.page = { rateRemaining: remaining }
    await runCollector(db, source, at(0))
    assert.deepEqual(taskIds(db), [1])
    assert.equal(state(db).backoff_until, expected)
  }
})

test('issueCount over 1000 never deletes by sweep; 1000 does', async () => {
  for (const [issueCount, remaining] of [
    [1001, [1, 2]],
    [1000, [2]],
  ] as const) {
    const db = createTestDb()
    await runCollector(db, new FakeSource([issue({ id: 1 })]), at(0))
    const source = new FakeSource([issue({ id: 2 })])
    source.page = { issueCount }
    await runCollector(db, source, at(10 * MINUTE))
    assert.deepEqual(taskIds(db), remaining)
  }
})

test('the sweep ends at 1000 seen results without deleting', async () => {
  const db = createTestDb()
  await runCollector(db, new FakeSource([issue({ id: 1 })]), at(0))
  const source = new FakeSource()
  source.page = {
    nodes: Array.from({ length: 50 }, () => null),
    issueCount: 1500,
    hasNextPage: true,
    endCursor: 'more',
  }
  for (let i = 1; i <= 19; i++) await runCollector(db, source, at(i * MINUTE))
  assert.equal(state(db).cursor, 'more')
  await runCollector(db, source, at(20 * MINUTE))
  assert.equal(state(db).cursor, undefined)
  assert.deepEqual(taskIds(db), [1])
})

test('an unseen task is hidden after 6 h and purged after 7 d', async () => {
  const db = createTestDb()
  await runCollector(db, new FakeSource([issue({ id: 1 })]), at(0))
  const truncated = new FakeSource()
  truncated.page = { issueCount: 5000 }

  assert.equal((await visible(db, at(6 * HOUR))).length, 1)
  assert.equal((await visible(db, at(6 * HOUR + 1000))).length, 0)
  await runCollector(db, truncated, at(7 * 24 * HOUR))
  assert.deepEqual(taskIds(db), [1])
  await runCollector(db, truncated, at(7 * 24 * HOUR + 1000))
  assert.deepEqual(taskIds(db), [])
  assert.deepEqual(rows(db, 'SELECT * FROM repos'), [])
})

test('README gone deletes the repository; too_large and missing keep labelled tasks', async () => {
  const db = createTestDb()
  const source = new FakeSource(
    ['gone', 'big', 'none'].map((name, i) => issue({ id: i + 1, repoId: i + 1, name })),
  )
  source.readmeFor = (repo) =>
    repo.name === 'gone'
      ? { kind: 'gone' }
      : repo.name === 'big'
        ? { kind: 'too_large' }
        : { kind: 'missing' }
  const run = await runCollector(db, source, at(0))
  assert.equal(run.removed, 1)
  assert.deepEqual(rows(db, 'SELECT name, readme_state FROM repos ORDER BY id'), [
    { name: 'big', readme_state: 'too_large' },
    { name: 'none', readme_state: 'missing' },
  ])
  assert.deepEqual(taskIds(db), [2, 3])
  assert.deepEqual(await visible(db, at(0)), ['example-org/big#2', 'example-org/none#3'])
})

test('the badge that appears first wins, and a later README change replaces it', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  const badge = () => rows(db, 'SELECT badge FROM repos')[0]!.badge
  const image = (path: string) => `![w](${ORIGIN}/${path})`
  const cases: [string[], string | null][] = [
    [[`${image('badge/navy.webp')} ${image('badge/mint.webp')}`], 'navy'],
    [[`${image('badge.svg')} ${image('badge/mint.webp')}`], 'text'],
    // Only the README that GitHub displays carries the badge.
    [['# no badge', image('badge/orange.webp')], null],
    [[image('badge/orange.webp'), image('badge/mint.webp')], 'orange'],
    [['# no badge'], null],
  ]
  for (const [i, [texts, expected]] of cases.entries()) {
    source.readmeFor = () => found(...texts)
    await runCollector(db, source, at(i * MINUTE), { siteOrigin: ORIGIN, readmeTtlMinutes: 0 })
    assert.equal(badge(), expected, texts.join())
  }
})

test('README stage: at most 3 repositories per run, unchecked first', async () => {
  const db = createTestDb()
  const source = new FakeSource(
    Array.from({ length: 5 }, (_, i) => issue({ id: i + 1, repoId: i + 1, name: `r${i + 1}` })),
  )
  await runCollector(db, source, at(0), { readmeTtlMinutes: 0 })
  await runCollector(db, source, at(10 * MINUTE), { readmeTtlMinutes: 0 })
  assert.deepEqual(batches(source.readmeCalls), [
    [1, 2, 3],
    [1, 4, 5],
  ])
})

test('recreated repositories and issues do not block later runs; first_seen_at is kept', async () => {
  const db = createTestDb()
  await runCollector(db, new FakeSource([issue({ id: 1, number: 4 })]), at(0))
  await runCollector(db, new FakeSource([issue({ id: 2, number: 4 })]), at(10 * MINUTE))
  assert.deepEqual(taskIds(db), [2])
  const renamed = new FakeSource([issue({ id: 3, repoId: 9, number: 4 })])
  await runCollector(db, renamed, at(20 * MINUTE))
  await runCollector(db, renamed, at(30 * MINUTE))
  assert.deepEqual(
    rows(db, 'SELECT id, repo_id, first_seen_at, label_verified_at AS verified_at FROM tasks'),
    [
      {
        id: 3,
        repo_id: 9,
        first_seen_at: '2026-12-09T00:20:00Z',
        verified_at: '2026-12-09T00:30:00Z',
      },
    ],
  )
})

test('only the newest 500 run records are kept', async () => {
  const db = createTestDb()
  const insert = db.raw.prepare(`INSERT INTO collector_runs (started_at, status) VALUES ('x','ok')`)
  for (let i = 0; i < 510; i++) insert.run()
  await runCollector(db, new FakeSource(), at(0))
  assert.deepEqual(rows(db, 'SELECT count(*) AS n, max(id) AS last FROM collector_runs'), [
    { n: 500, last: 511 },
  ])
})

test('github mode without GITHUB_TOKEN: error row and no fetch', async (t) => {
  const fetched = t.mock.method(globalThis, 'fetch', async () => new Response('{}'))
  t.mock.method(console, 'log', () => {})
  for (const COLLECTOR_SOURCE of ['github', undefined]) {
    const db = createTestDb()
    await worker.scheduled(null, { DB: db, COLLECTOR_SOURCE })
    assert.deepEqual(rows(db, 'SELECT status, detail FROM collector_runs'), [
      {
        status: 'error',
        detail: 'GITHUB_TOKEN not set; badge search failed: GITHUB_TOKEN not set',
      },
    ])
  }
  assert.equal(fetched.mock.callCount(), 0)
})

test('the token reaches neither the database nor the log', async (t) => {
  const token = 'test-token-not-a-real-secret'
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(JSON.stringify({ errors: [{ message: `echo ${token}` }] })),
  )
  const log = t.mock.method(console, 'log', () => {})
  const db = createTestDb()
  await worker.scheduled(null, { DB: db, COLLECTOR_SOURCE: 'github', GITHUB_TOKEN: token })
  const stored = JSON.stringify([
    rows(db, 'SELECT * FROM collector_runs'),
    rows(db, 'SELECT * FROM collector_state'),
  ])
  assert.match(stored, /echo/)
  assert.ok(!stored.includes(token))
  assert.ok(!JSON.stringify(log.mock.calls.map((c) => c.arguments)).includes(token))
})

// ---- Precedence (docs/design.md 4): the deeper level wins.

const BADGE = { siteOrigin: ORIGIN }
const NO = 'idle-agent-hub: no'

/** One repository with a badge: issue 1 is labelled, issue 2 is the owner's own. */
function badgeAndLabel() {
  const source = new FakeSource([issue({ id: 1 })])
  source.readmeFor = () => found(BADGE_README)
  source.issuesFor = () => [ownIssue(2), ownIssue(1, { labels: { nodes: [{ name: LABEL }] } })]
  return source
}

type Case = {
  row: string
  /** README text, or null for a README that cannot be read. */
  readme: string | null
  labelled?: boolean
  issue?: Record<string, unknown>
  blocked?: boolean
  expected: 'label' | 'badge' | null
}

const PRECEDENCE: Case[] = [
  { row: 'badge, own issue', readme: BADGE_README, expected: 'badge' },
  {
    row: 'badge, member',
    readme: BADGE_README,
    issue: { authorAssociation: 'MEMBER' },
    expected: 'badge',
  },
  {
    row: 'badge, collaborator',
    readme: BADGE_README,
    issue: { authorAssociation: 'COLLABORATOR' },
    expected: 'badge',
  },
  ...['CONTRIBUTOR', 'NONE', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', 'MANNEQUIN'].map(
    (authorAssociation): Case => ({
      row: `badge, ${authorAssociation}`,
      readme: BADGE_README,
      issue: { authorAssociation },
      expected: null,
    }),
  ),
  {
    row: 'badge, bot author',
    readme: BADGE_README,
    issue: { author: { __typename: 'Bot', login: 'x' } },
    expected: null,
  },
  { row: 'badge, deleted author', readme: BADGE_README, issue: { author: null }, expected: null },
  {
    row: 'badge, assigned',
    readme: BADGE_README,
    issue: { assignees: { totalCount: 1 } },
    expected: null,
  },
  { row: 'badge, locked', readme: BADGE_README, issue: { locked: true }, expected: null },
  { row: 'badge, closed', readme: BADGE_README, issue: { state: 'CLOSED' }, expected: null },
  { row: 'badge, body no', readme: BADGE_README, issue: { body: NO }, expected: null },
  { row: 'no badge, own issue', readme: '# plain', expected: null },
  { row: 'README no', readme: NO, expected: null },
  { row: 'README badge and no', readme: `${BADGE_README}\n${NO}`, expected: null },
  { row: 'README unreadable', readme: null, expected: null },
  { row: 'label, no badge', readme: '# plain', labelled: true, expected: 'label' },
  { row: 'label over README no', readme: NO, labelled: true, expected: 'label' },
  {
    row: 'label over badge and no',
    readme: `${BADGE_README}\n${NO}`,
    labelled: true,
    expected: 'label',
  },
  { row: 'label, README unreadable', readme: null, labelled: true, expected: 'label' },
  {
    row: 'label, assigned',
    readme: BADGE_README,
    labelled: true,
    issue: { assignees: { totalCount: 1 } },
    expected: 'label',
  },
  {
    row: 'label, outside author',
    readme: BADGE_README,
    labelled: true,
    issue: { authorAssociation: 'NONE' },
    expected: 'label',
  },
  {
    row: 'label and body no',
    readme: BADGE_README,
    labelled: true,
    issue: { body: NO },
    expected: null,
  },
  { row: 'blocklist over badge', readme: BADGE_README, blocked: true, expected: null },
  {
    row: 'blocklist over label',
    readme: BADGE_README,
    labelled: true,
    blocked: true,
    expected: null,
  },
]

test('precedence: every row, with both sources seeing the issue', async () => {
  for (const c of PRECEDENCE) {
    const db = createTestDb()
    if (c.blocked) {
      db.raw.exec(`INSERT INTO blocklist (kind, value) VALUES ('issue', 'example-org/tool#1')`)
    }
    const labels = { nodes: c.labelled ? [{ name: LABEL }] : [] }
    const patch = { labels, ...c.issue }
    // The label search returns it only when labelled; the repository is a search candidate.
    const labelNode = issue({ id: 1, patch: { authorAssociation: 'OWNER', ...patch } })
    const source = new FakeSource(c.labelled ? [labelNode] : [])
    source.badgeRepos = [repository()]
    source.readmeFor = () => (c.readme === null ? { kind: 'too_large' } : found(c.readme))
    const assigned = Boolean(c.issue?.assignees)
    // GitHub filters assigned and closed issues out of the scan, but they are checked again.
    source.issuesFor = () => (c.issue?.state && !assigned ? [] : [ownIssue(1, patch)])
    for (let i = 0; i < 3; i++) await runCollector(db, source, at(i * 10 * MINUTE), BADGE)
    const shown = (await listVisibleTasks(db, at(20 * MINUTE))).map((t) => t.listed_by)
    assert.deepEqual(shown, c.expected ? [c.expected] : [], c.row)
  }
})

test('removing the badge unlists badge-listed issues and keeps labelled ones', async () => {
  const removals = [
    found('# no badge any more'),
    found(`<!-- ![w](${ORIGIN}/badge.svg) -->`),
    found(`${BADGE_README}\n${NO}`),
    { kind: 'missing' as const },
  ]
  for (const readme of removals) {
    const db = createTestDb()
    const source = badgeAndLabel()
    await runCollector(db, source, at(0), BADGE)
    assert.deepEqual(await visible(db, at(0)), ['example-org/tool#1', 'example-org/tool#2'])
    source.readmeFor = () => readme
    const run = await runCollector(db, source, at(6 * HOUR), BADGE)
    assert.equal(run.removed, 1, JSON.stringify(readme))
    assert.deepEqual(taskIds(db), [1], JSON.stringify(readme))
    assert.deepEqual(rows(db, 'SELECT badge_verified_at AS b FROM tasks'), [{ b: null }])
  }
})

test('removing the label keeps an issue that the badge also lists, as a badge listing', async () => {
  const db = createTestDb()
  const source = badgeAndLabel()
  await runCollector(db, source, at(0), BADGE)
  source.nodes = []
  await runCollector(db, source, at(10 * MINUTE), BADGE)
  const tasks = await listVisibleTasks(db, at(10 * MINUTE))
  assert.deepEqual(
    tasks.map((t) => [t.id, t.listed_by, t.marked_at]),
    [
      [2, 'badge', null],
      [1, 'badge', null],
    ],
  )
})

test('a refused label does not delete the badge listing of the same issue', async () => {
  const refusals = [
    { labels: { nodes: [] } },
    { timelineItems: { nodes: [labeled('helper', 'Bot')] } },
  ]
  for (const patch of refusals) {
    const db = createTestDb()
    const source = badgeAndLabel()
    await runCollector(db, source, at(0), BADGE)
    source.nodes = [issue({ id: 1, patch })]
    source.page = { hasNextPage: true, issueCount: 80 }
    source.scanError = new SourceError('GitHub responded 502')
    await runCollector(db, source, at(10 * MINUTE), BADGE)
    assert.deepEqual(rows(db, 'SELECT id, marker_basis FROM tasks ORDER BY id'), [
      { id: 1, marker_basis: null },
      { id: 2, marker_basis: null },
    ])
  }
})

test('an issue-level opt-out seen by the scan alone deletes a labelled task too', async () => {
  const db = createTestDb()
  const source = badgeAndLabel()
  await runCollector(db, source, at(0), BADGE)
  source.searchError = new SourceError('GitHub responded 500')
  source.issuesFor = () => [ownIssue(1, { body: NO }), ownIssue(2)]
  await runCollector(db, source, at(10 * MINUTE), BADGE)
  assert.deepEqual(taskIds(db), [2])
})

test('a failing or empty source never deletes what the other one listed', async () => {
  const failures: ((source: FakeSource) => void)[] = [
    (s) => (s.searchError = new SourceError('GitHub responded 500')),
    (s) => (s.repoSearchError = new SourceError('GitHub responded 500')),
    (s) => (s.badgeRepos = []),
    (s) => (s.scanError = new SourceError('GitHub responded 500')),
    (s) => (s.scanFor = () => ({ kind: 'error' })),
    (s) => (s.scanFor = () => ({ kind: 'found', repository: {}, issues: [] })),
    (s) => (s.readmeError = new SourceError('GitHub responded 500')),
  ]
  for (const [i, fail] of failures.entries()) {
    const db = createTestDb()
    const source = badgeAndLabel()
    await runCollector(db, source, at(0), BADGE)
    fail(source)
    // Past the README interval, so that every stage has work.
    for (let n = 0; n < 3; n++) await runCollector(db, source, at(6 * HOUR + n * MINUTE), BADGE)
    assert.deepEqual(taskIds(db), [1, 2], `case ${i}`)
  }
})

test('a complete label sweep with no results leaves badge listings alone', async () => {
  const db = createTestDb()
  const source = badgeAndLabel()
  source.nodes = []
  source.issuesFor = () => [ownIssue(2)]
  source.badgeRepos = [repository()]
  for (let i = 0; i < 3; i++) await runCollector(db, source, at(i * 10 * MINUTE), BADGE)
  assert.deepEqual(await visible(db, at(20 * MINUTE)), ['example-org/tool#2'])
})

test('badge listings: stale after 24 h without a scan, purged after 7 d', async () => {
  const db = createTestDb()
  const source = badgeAndLabel()
  source.nodes = []
  source.badgeRepos = [repository()]
  await runCollector(db, source, at(0), BADGE)
  source.scanError = new SourceError('GitHub responded 500')
  await runCollector(db, source, at(23 * HOUR), BADGE)
  assert.equal((await visible(db, at(24 * HOUR))).length, 2)
  assert.equal((await visible(db, at(24 * HOUR + 1000))).length, 0)
  await runCollector(db, source, at(7 * 24 * HOUR), BADGE)
  assert.equal(taskIds(db).length, 2)
  await runCollector(db, source, at(7 * 24 * HOUR + 1000), BADGE)
  assert.deepEqual(taskIds(db), [])
})

test('a closed or assigned issue leaves the badge list at the next scan', async () => {
  const db = createTestDb()
  const source = badgeAndLabel()
  source.nodes = []
  source.badgeRepos = [repository()]
  await runCollector(db, source, at(0), BADGE)
  source.issuesFor = () => [ownIssue(1)]
  const run = await runCollector(db, source, at(10 * MINUTE), BADGE)
  assert.deepEqual(taskIds(db), [1])
  assert.equal(run.removed, 1)
})

test('a scanned repository that is a fork, archived or gone lists nothing by badge', async () => {
  const answers = [
    { kind: 'found', repository: repository(1, 'tool', { isFork: true }), issues: [ownIssue(2)] },
    { kind: 'found', repository: repository(1, 'tool', { isArchived: true }), issues: [] },
    { kind: 'gone' },
  ]
  for (const answer of answers) {
    const db = createTestDb()
    const source = badgeAndLabel()
    source.nodes = []
    source.badgeRepos = [repository()]
    await runCollector(db, source, at(0), BADGE)
    source.scanFor = () => answer
    await runCollector(db, source, at(10 * MINUTE), BADGE)
    assert.deepEqual(taskIds(db), [], JSON.stringify(answer))
  }
})

test('discovery: quoted host, forks and blocked ones ignored, a mention lists nothing', async () => {
  const db = createTestDb()
  db.raw.exec(`INSERT INTO blocklist (kind, value) VALUES ('repo', 'example-org/blocked')`)
  const source = new FakeSource()
  source.badgeRepos = [
    repository(1, 'mention'),
    repository(2, 'copy', { isFork: true }),
    repository(3, 'blocked'),
    repository(4, 'old', { isArchived: true }),
    null,
  ]
  source.readmeFor = () => found(`see ${ORIGIN}/badge.svg`)
  await runCollector(db, source, at(0), BADGE)
  assert.deepEqual(source.repoSearches, [['idle-agent-hub.llll-ll.com', null]])
  assert.deepEqual(rows(db, 'SELECT name, badge FROM repos'), [{ name: 'mention', badge: null }])
  assert.deepEqual(source.scanCalls, [])
  // Remembered while the search returns it, so that it is not read again on every sweep.
  await runCollector(db, source, at(10 * MINUTE), BADGE)
  assert.equal(source.readmeCalls.length, 1)
  source.badgeRepos = []
  await runCollector(db, source, at(8 * 24 * HOUR), BADGE)
  assert.deepEqual(rows(db, 'SELECT * FROM repos'), [])
})

test('discovery pages across runs with its own cursor', async () => {
  const db = createTestDb()
  const source = new FakeSource()
  source.badgeRepos = [repository(1, 'a')]
  source.repoPage = { hasNextPage: true, endCursor: 'next' }
  await runCollector(db, source, at(0), BADGE)
  source.repoPage = {}
  await runCollector(db, source, at(10 * MINUTE), BADGE)
  await runCollector(db, source, at(20 * MINUTE), BADGE)
  assert.deepEqual(
    source.repoSearches.map(([, after]) => after),
    [null, 'next', null],
  )
})

test('badge repositories rotate fairly through the issue scan, failures included', async () => {
  const db = createTestDb()
  const source = new FakeSource()
  source.badgeRepos = Array.from({ length: 5 }, (_, i) => repository(i + 1, `r${i + 1}`))
  source.readmeFor = () => found(BADGE_README)
  source.scanFor = (repo) =>
    repo.id === 1
      ? { kind: 'error' }
      : { kind: 'found', repository: repository(repo.id, repo.name), issues: [] }
  for (let i = 0; i < 5; i++) await runCollector(db, source, at(i * 10 * MINUTE), BADGE)
  // The READMEs are checked three at a time, so the later two join from the second run on.
  assert.deepEqual(batches(source.scanCalls), [
    [1, 2, 3],
    [1, 4, 5],
    [2, 3, 4],
    [1, 2, 5],
    [1, 3, 4],
  ])
})

test('a flood of new candidates does not starve the re-checks', async () => {
  const db = createTestDb()
  const source = new FakeSource()
  const repos = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => repository(from + i, `r${from + i}`))
  source.badgeRepos = repos(1, 3)
  await runCollector(db, source, at(0), BADGE)
  source.badgeRepos = repos(100, 50)
  await runCollector(db, source, at(7 * HOUR), BADGE)
  assert.deepEqual(batches(source.readmeCalls)[1], [1, 2, 3])
})

test('cap: 20 per repository for both sources together, labelled first', async () => {
  const db = createTestDb()
  const labelledNodes = Array.from({ length: 8 }, (_, i) => issue({ id: 100 + i }))
  const source = new FakeSource(labelledNodes)
  source.readmeFor = () => found(BADGE_README)
  source.issuesFor = () => Array.from({ length: 30 }, (_, i) => ownIssue(30 - i))
  await runCollector(db, source, at(0), BADGE)
  const tasks = await listVisibleTasks(db, at(0))
  assert.equal(tasks.length, 20)
  assert.equal(tasks.filter((t) => t.listed_by === 'label').length, 8)
  assert.deepEqual(
    tasks.filter((t) => t.listed_by === 'badge').map((t) => t.id),
    Array.from({ length: 12 }, (_, i) => 30 - i),
  )
})

const limitedGraphs: GraphSource = {
  userGraphs: async () => ({
    levels: {},
    rateRemaining: 1,
    rateResetAt: '2000-01-01T00:00:00Z',
  }),
  repoGraph: async () => null,
}

test('a run stays within 50 D1 statements with every stage busy', async () => {
  const inner = createTestDb()
  let statements = 0
  const counting = (statement: DbStatement): DbStatement => ({
    bind: (...values) => counting(statement.bind(...values)),
    all: <T>() => (statements++, statement.all<T>()),
    first: <T>() => (statements++, statement.first<T>()),
    run: () => (statements++, statement.run()),
    // For batch, which counts them itself.
    ...{ inner: statement },
  })
  const db: Db = {
    prepare: (sql) => counting(inner.prepare(sql)),
    batch: (list) => {
      statements += list.length
      return inner.batch(list.map((s) => (s as unknown as { inner: DbStatement }).inner))
    },
  }
  const source = badgeAndLabel()
  // The claim stage writes too: every listed task has a claim.
  for (let id = 1; id < 400; id++)
    source.claimNodes.set(id, claimNode([claimComment('alice', '2026-12-08T00:00:00Z')]))
  source.badgeRepos = Array.from({ length: 50 }, (_, i) => repository(i + 10, `r${i}`))
  source.readmeFor = (repo) =>
    repo.id === 10 ? { kind: 'gone' } : repo.id === 11 ? { kind: 'missing' } : found(BADGE_README)
  for (let i = 0; i < 3; i++) {
    statements = 0
    // The last run also has to store a backoff.
    if (i === 2) source.repoPage = { rateRemaining: 1 }
    await runCollector(db, source, at(i * 10 * MINUTE), { ...BADGE, readmeTtlMinutes: 0 })
    // The graph stage shares the invocation: give it work and a failure to record.
    inner.raw.exec(`UPDATE repos SET owner_type = 'Organization'`)
    inner.raw.exec(`UPDATE repos SET owner_type = 'User' WHERE id % 2 = 0`)
    await runGraphCollector(db, limitedGraphs, at(i * 10 * MINUTE))
    assert.ok(statements < 50, `${statements} statements`)
  }
})

// ---- Regressions: progress is durable, and no repository or page can hold a queue.

/** Stands for a run killed by the CPU limit: not a SourceError, nothing after it happens. */
const KILLED = new Error('killed')

test('a run killed while working on a batch does not get the same batch next time', async () => {
  const db = createTestDb()
  const source = new FakeSource()
  source.badgeRepos = Array.from({ length: 5 }, (_, i) => repository(i + 1, `r${i + 1}`))
  source.readmeError = KILLED
  const options = { siteOrigin: ORIGIN, readmeTtlMinutes: 0 }
  await assert.rejects(runCollector(db, source, at(0), options))
  // The turn is recorded, but nothing counts as checked.
  assert.deepEqual(
    rows(db, 'SELECT count(readme_tried_at) AS tried, count(readme_checked_at) AS ok FROM repos'),
    [{ tried: 3, ok: 0 }],
  )
  source.readmeError = null
  await runCollector(db, source, at(10 * MINUTE), options)
  assert.deepEqual(batches(source.readmeCalls)[1], [1, 4, 5])
})

test('each stage saves its own progress: a later stage failing hard loses none of it', async () => {
  const db = createTestDb()
  const source = new FakeSource(Array.from({ length: 30 }, (_, i) => issue({ id: i + 1 })))
  source.badgeRepos = [repository()]
  source.repoPage = { hasNextPage: true, endCursor: 'next' }
  source.readmeError = KILLED
  await assert.rejects(runCollector(db, source, at(0)))
  assert.equal(state(db).cursor, '25')
  assert.equal(state(db).sweep_id, '1')
  assert.equal(state(db).badge_cursor, 'next')
  assert.equal(state(db).cursor_tries, undefined)
})

test('a search page that keeps killing the run is retried smaller, then abandoned', async () => {
  const db = createTestDb()
  const source = new FakeSource(Array.from({ length: 60 }, (_, i) => issue({ id: i + 1 })))
  await runCollector(db, source, at(0))
  source.searchError = KILLED
  for (let i = 1; i <= 5; i++) await assert.rejects(runCollector(db, source, at(i * MINUTE)))
  assert.deepEqual(source.pageSizes.slice(1), [25, 12, 6, 3, 1])
  source.searchError = null
  await runCollector(db, source, at(10 * MINUTE))
  assert.equal(source.searches.at(-1), null)
  assert.equal(source.pageSizes.at(-1), 25)
  assert.equal(state(db).sweep_id, '2')
})

test('a smaller retry that succeeds moves on', async () => {
  const db = createTestDb()
  const source = new FakeSource(Array.from({ length: 60 }, (_, i) => issue({ id: i + 1 })))
  source.searchError = new SourceError('GitHub responded 502')
  await runCollector(db, source, at(0))
  source.searchError = null
  await runCollector(db, source, at(10 * MINUTE))
  assert.equal(state(db).cursor, '12')
  assert.equal(state(db).cursor_tries, undefined)
})

test('a repository search page that keeps failing is abandoned', async () => {
  const db = createTestDb()
  const source = new FakeSource()
  source.repoPage = { hasNextPage: true, endCursor: 'stuck' }
  await runCollector(db, source, at(0), BADGE)
  source.repoSearchError = new SourceError('GitHub responded 502')
  for (let i = 1; i <= 6; i++) await runCollector(db, source, at(i * MINUTE), BADGE)
  assert.deepEqual(
    source.repoSearches.map(([, after]) => after),
    [null, 'stuck', 'stuck', 'stuck', 'stuck', 'stuck', null],
  )
})

test('one repository that fails the whole request does not spoil the others', async () => {
  const db = createTestDb()
  const source = new FakeSource()
  source.badgeRepos = [repository(1, 'a'), repository(2, 'poison'), repository(3, 'c')]
  source.readmeFor = (repo) => {
    if (repo.name === 'poison') throw new SourceError('GitHub responded 502')
    return found(BADGE_README)
  }
  source.scanFor = (repo) => {
    if (repo.name === 'a') throw new SourceError('GitHub responded 502')
    return { kind: 'found', repository: repository(repo.id, repo.name), issues: [] }
  }
  const run = await runCollector(db, source, at(0), BADGE)
  assert.equal(
    run.detail,
    'readme check failed for example-org/poison; badge issue scan failed for example-org/a',
  )
  assert.deepEqual(rows(db, 'SELECT name, badge FROM repos ORDER BY id'), [
    { name: 'a', badge: 'text' },
    { name: 'poison', badge: null },
    { name: 'c', badge: 'text' },
  ])
})

test('failed and unanswered repositories wait their turn like the others', async () => {
  const db = createTestDb()
  const source = new FakeSource()
  source.badgeRepos = Array.from({ length: 6 }, (_, i) => repository(i + 1, `r${i + 1}`))
  const options = { siteOrigin: ORIGIN, readmeTtlMinutes: 0 }
  source.readmeError = new SourceError('GitHub responded 502')
  await runCollector(db, source, at(0), options)
  source.readmeError = null
  // A null alias without an error: the source leaves the repository out.
  const answer = source.readmes.bind(source)
  source.readmes = async (repos) => (await answer(repos)).filter(() => false)
  await runCollector(db, source, at(10 * MINUTE), options)
  await runCollector(db, source, at(20 * MINUTE), options)
  assert.deepEqual(batches(source.readmeCalls.slice(-2)), [
    [4, 5, 6],
    [1, 2, 3],
  ])
  assert.deepEqual(rows(db, 'SELECT count(readme_checked_at) AS n FROM repos'), [{ n: 0 }])
})

test('the rendered README is asked for only when it could matter', async () => {
  const db = createTestDb()
  const source = new FakeSource()
  source.badgeRepos = ['plain', 'no', 'badge'].map((name, i) => repository(i + 1, name))
  source.readmeFor = (repo) =>
    found(
      repo.name === 'plain'
        ? '# x'
        : repo.name === 'no'
          ? `${BADGE_README}\n<!-- ${NO} -->`
          : BADGE_README,
    )
  await runCollector(db, source, at(0), BADGE)
  assert.deepEqual(source.renderedCalls, ['example-org/badge'])
})

test('the rendering decides; if it cannot be had, nothing changes and the badge expires', async () => {
  const db = createTestDb()
  const source = badgeAndLabel()
  source.nodes = []
  source.badgeRepos = [repository()]
  const options = { siteOrigin: ORIGIN, readmeTtlMinutes: 0 }
  const badge = () => rows(db, 'SELECT badge, readme_state, readme_checked_at AS at FROM repos')[0]!
  // The source mentions the badge, but GitHub does not display it.
  source.renderedFor = () => ({ kind: 'found', path: 'README.md', html: '<pre>x</pre>' })
  await runCollector(db, source, at(0), options)
  assert.equal(badge().badge, null)
  source.renderedFor = null
  await runCollector(db, source, at(10 * MINUTE), options)
  assert.equal(badge().badge, 'text')
  const before = badge()

  source.renderedError = new SourceError('GitHub responded 502')
  const run = await runCollector(db, source, at(20 * MINUTE), options)
  assert.equal(run.detail, 'readme check failed for example-org/tool')
  assert.deepEqual(badge(), before)
  assert.deepEqual(await visible(db, at(25 * HOUR)), [])

  source.renderedError = new SourceError('GitHub responded 429', '2026-12-09T02:00:00Z')
  await runCollector(db, source, at(30 * MINUTE), options)
  assert.equal(state(db).backoff_until, '2026-12-09T02:00:00Z')
  assert.deepEqual(badge(), before)
})

test('rendered README missing, too large or of an unchecked file gives no badge', async () => {
  const answers = [
    [{ kind: 'missing' }, 'ok'],
    [{ kind: 'too_large' }, 'too_large'],
    [{ kind: 'found', path: 'README.adoc', html: `<img src="${ORIGIN}/badge.svg">` }, 'ok'],
  ] as const
  for (const [answer, readme_state] of answers) {
    const db = createTestDb()
    const source = badgeAndLabel()
    source.renderedFor = () => answer
    await runCollector(db, source, at(0), BADGE)
    assert.deepEqual(rows(db, 'SELECT badge, readme_state FROM repos'), [
      { badge: null, readme_state },
    ])
  }
})

test('a fork never has a badge: not shown, not in the JSON, not scanned', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1, repo: { isFork: true } })])
  source.readmeFor = () => found(BADGE_README)
  await runCollector(db, source, at(0), BADGE)
  const [task] = await listVisibleTasks(db, at(0))
  assert.equal(task!.listed_by, 'label')
  assert.equal(task!.badge, null)
  assert.deepEqual(rows(db, 'SELECT badge, readme_state FROM repos'), [
    { badge: null, readme_state: 'ok' },
  ])
  assert.deepEqual(source.scanCalls, [])
  assert.deepEqual(source.renderedCalls, [])
  // Even a stored badge would not be shown for a fork.
  db.raw.exec(`UPDATE repos SET badge = 'mint'`)
  assert.equal((await listVisibleTasks(db, at(0)))[0]!.badge, null)
})

test('a blocklist value with capitals works like any other', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  await runCollector(db, source, at(0))
  db.raw.exec(`INSERT INTO blocklist (kind, value) VALUES ('repo', 'Example-Org/TOOL')`)
  assert.deepEqual(await visible(db, at(0)), [])
  await runCollector(db, source, at(10 * MINUTE))
  assert.deepEqual(taskIds(db), [])
})
