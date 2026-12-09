import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runCollector } from '../src/collector.ts'
import { listVisibleTasks } from '../src/db.ts'
import { FixtureSource } from '../src/github/fixture.ts'
import { SourceError } from '../src/github/source.ts'
import worker from '../src/index.ts'
import { FakeSource, issue, labeled, ORIGIN } from './helpers/data.ts'
import { createTestDb, type SqliteD1 } from './helpers/sqlite-d1.ts'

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
  Object.fromEntries(rows(db, 'SELECT * FROM collector_state').map((r) => [r.key, r.value]))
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
const EXPECTED_A = [
  'example-org/tool#1',
  'example-org/tool#2',
  'example-org/tool#5',
  'example-org/tool#8',
  'example-user/badge#1',
  'example-user/bare#1',
  'example-user/sample-mint#1',
  'example-user/sample-navy#1',
  'example-user/sample-orange#1',
  'example-user/sample-silver#1',
  ...bulk,
].sort()

async function sweepFixture(db: SqliteD1, scenario: string, start: number, ttl = 360) {
  const source = new FixtureSource(scenario)
  const options = { siteOrigin: ORIGIN, readmeTtlMinutes: ttl }
  const first = await runCollector(db, source, at(start), options)
  const second = await runCollector(db, source, at(start + 10 * MINUTE), options)
  return [first, second] as const
}

test('scenario a: two runs finish the sweep with the exact visible set', async () => {
  const db = seeded()
  const source = new FixtureSource('a')
  const first = await runCollector(db, source, at(0))
  assert.equal(first.status, 'ok')
  assert.equal(state(db).cursor, '50')
  const second = await runCollector(db, source, at(10 * MINUTE))
  assert.equal(second.status, 'ok')
  assert.equal(state(db).cursor, undefined)
  assert.equal(state(db).sweep_id, '1')

  assert.deepEqual(await visible(db, at(10 * MINUTE)), EXPECTED_A)

  const rejected: Record<string, number> = {}
  for (const run of [first, second]) {
    for (const [key, count] of Object.entries(run.rejected)) {
      rejected[key] = (rejected[key] ?? 0) + count
    }
  }
  assert.equal(rejected.self_labeled_non_maintainer, 1)
  assert.equal(rejected.bot_actor, 1)
  assert.equal(rejected.issue_opt_out, 1)
  assert.equal(rejected.archived, 1)
  assert.equal(rejected.closed, 1)
  assert.equal(rejected.label_missing, 1)
  assert.equal(rejected.blocked, 1)
  assert.equal(rejected.not_issue, 2)
  assert.equal(rejected.repo_cap, 25)

  assert.deepEqual(rows(db, `SELECT readme_state FROM repos WHERE name = 'quiet'`), [
    { readme_state: 'opted_out' },
  ])
  assert.deepEqual(rows(db, 'SELECT id FROM tasks WHERE repo_id = 1004'), [])
  assert.deepEqual(rows(db, 'SELECT name, badge FROM repos WHERE badge IS NOT NULL ORDER BY id'), [
    { name: 'badge', badge: 'text' },
    { name: 'sample-mint', badge: 'mint' },
    { name: 'sample-silver', badge: 'silver' },
    { name: 'sample-navy', badge: 'navy' },
    { name: 'sample-orange', badge: 'orange' },
  ])
  assert.deepEqual(rows(db, 'SELECT marker_basis FROM tasks WHERE id IN (5000, 5001)'), [
    { marker_basis: 'labeled_by_other' },
    { marker_basis: 'labeled_by_maintainer_author' },
  ])
  const hostile = rows(db, 'SELECT title FROM tasks WHERE id = 5012')[0]!.title as string
  assert.ok(hostile.startsWith('<img src=x onerror=alert(1)>'))
  assert.ok(!/[​-‏‪-‮⁦-⁩]/.test(hostile))
})

test('scenario b afterwards removes the closed, unlabelled and opted-out tasks', async () => {
  const db = seeded()
  await sweepFixture(db, 'a', 0, 0)
  const [first] = await sweepFixture(db, 'b', 20 * MINUTE, 0)

  assert.ok(first.removed > 0)
  const gone = ['example-org/tool#1', 'example-org/tool#2', 'example-user/badge#1']
  assert.deepEqual(
    await visible(db, at(30 * MINUTE)),
    EXPECTED_A.filter((task) => !gone.includes(task)),
  )
  for (const id of [5000, 5001, 5010]) assert.ok(!taskIds(db).includes(id), String(id))
})

test('a README opt-out takes effect once README_TTL has passed, and stays', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  await runCollector(db, source, at(0))
  source.readmeFor = () => ({ kind: 'found', texts: ['fine', 'idle-agent-hub: no'] })

  await runCollector(db, source, at(6 * HOUR - MINUTE))
  assert.deepEqual(taskIds(db), [1])
  await runCollector(db, source, at(6 * HOUR))
  assert.deepEqual(taskIds(db), [])

  // The search keeps returning the issue: it is stored again but never shown.
  for (let i = 1; i <= 3; i++) {
    const now = at(6 * HOUR + i * 10 * MINUTE)
    await runCollector(db, source, now)
    assert.deepEqual(await visible(db, now), [])
  }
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
  assert.deepEqual(source.searches, [null, '50'])
  assert.ok(!taskIds(db).includes(900))
  assert.equal(taskIds(db).length, 56)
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
  // 10 accepted on page 1, 40 others, then 15 more of the same repository on page 2.
  const same = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => issue({ id: from + i }))
  const filler = Array.from({ length: 40 }, () => null)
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
  assert.equal(state(db).cursor, '50')
  assert.equal(state(db).sweep_id, '1')
  assert.deepEqual(snapshot(db), before)

  // After the backoff the sweep resumes at the kept cursor.
  source.searchError = null
  await runCollector(db, source, at(HOUR))
  assert.equal(source.searches.at(-1), '50')
})

test('repeated search errors delete nothing before 7 d, and the purge still runs after', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  await runCollector(db, source, at(0))
  const before = snapshot(db)
  source.searchError = new SourceError('GitHub responded 500')
  for (const day of [1, 6]) await runCollector(db, source, at(day * 24 * HOUR))
  assert.deepEqual(snapshot(db), before)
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

test('the purge also runs while backing off, and keeps a remembered opt-out', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 }), issue({ id: 2, repoId: 2, name: 'quiet' })])
  source.readmeFor = (repo) =>
    repo.name === 'quiet' ? { kind: 'found', texts: ['idle-agent-hub: no'] } : { kind: 'missing' }
  await runCollector(db, source, at(0))
  db.raw.exec(`INSERT INTO collector_state VALUES ('backoff_until', '2027-01-01T00:00:00Z')`)
  const run = await runCollector(db, source, at(8 * 24 * HOUR))
  assert.equal(run.status, 'skipped')
  assert.equal(run.removed, 1)
  assert.deepEqual(taskIds(db), [])
  assert.deepEqual(rows(db, 'SELECT name FROM repos'), [{ name: 'quiet' }])
})

test('a repository whose README errors is hidden, goes to the back, and blocks nobody', async () => {
  const db = createTestDb()
  const source = new FakeSource(
    Array.from({ length: 7 }, (_, i) => issue({ id: i + 1, repoId: i + 1, name: `r${i + 1}` })),
  )
  source.readmeFor = (repo) => (repo.id === 1 ? { kind: 'error' } : { kind: 'missing' })
  const first = await runCollector(db, source, at(0), { readmeTtlMinutes: 0 })
  assert.equal(first.status, 'ok')
  assert.equal(first.detail, 'readme check failed for example-org/r1')
  assert.equal((await visible(db, at(0))).length, 4)
  await runCollector(db, source, at(10 * MINUTE), { readmeTtlMinutes: 0 })
  assert.deepEqual(
    source.readmeCalls[1]!.map((r) => r.id),
    [6, 7, 1, 2, 3],
  )
  const shown = await visible(db, at(10 * MINUTE))
  assert.equal(shown.length, 6)
  assert.ok(!shown.includes('example-org/r1#1'))
})

test('a previously shown repository is hidden when its README check errors', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  await runCollector(db, source, at(0))
  assert.equal((await visible(db, at(0))).length, 1)
  source.readmeFor = () => ({ kind: 'error' })
  await runCollector(db, source, at(6 * HOUR))
  assert.deepEqual(await visible(db, at(6 * HOUR)), [])
  assert.deepEqual(taskIds(db), [1])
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

test('SourceError on the README stage keeps page rows; unchecked repos stay hidden', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.readmeError = new SourceError('GitHub responded 429', '2026-12-09T01:00:00Z')
  const run = await runCollector(db, source, at(0))
  assert.equal(run.status, 'ok')
  assert.deepEqual(taskIds(db), [1])
  assert.match(run.detail, /429/)
  assert.equal(state(db).backoff_until, '2026-12-09T01:00:00Z')
  assert.deepEqual(rows(db, 'SELECT readme_state FROM repos'), [{ readme_state: 'unchecked' }])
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

test('README gone deletes the repository; too_large hides it; missing shows it', async () => {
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
  await runCollector(db, source, at(0))
  assert.deepEqual(rows(db, 'SELECT name, readme_state FROM repos ORDER BY id'), [
    { name: 'big', readme_state: 'too_large' },
    { name: 'none', readme_state: 'missing' },
  ])
  assert.deepEqual(taskIds(db), [2, 3])
  assert.deepEqual(await visible(db, at(0)), ['example-org/none#3'])
})

test('the badge that appears first wins, and a later README change replaces it', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  const badge = () => rows(db, 'SELECT badge FROM repos')[0]!.badge
  const image = (path: string) => `![w](${ORIGIN}/${path})`
  const cases: [string[], string | null][] = [
    [[`${image('badge/navy.webp')} ${image('badge/mint.webp')}`], 'navy'],
    [[`${image('badge.svg')} ${image('badge/mint.webp')}`], 'text'],
    [['# no badge', image('badge/orange.webp'), image('badge/mint.webp')], 'orange'],
    [['# no badge'], null],
  ]
  for (const [i, [texts, expected]] of cases.entries()) {
    source.readmeFor = () => ({ kind: 'found', texts })
    await runCollector(db, source, at(i * MINUTE), { siteOrigin: ORIGIN, readmeTtlMinutes: 0 })
    assert.equal(badge(), expected, texts.join())
  }
})

test('README stage: at most 5 repositories per run, unchecked first', async () => {
  const db = createTestDb()
  const source = new FakeSource(
    Array.from({ length: 7 }, (_, i) => issue({ id: i + 1, repoId: i + 1, name: `r${i + 1}` })),
  )
  await runCollector(db, source, at(0), { readmeTtlMinutes: 0 })
  await runCollector(db, source, at(10 * MINUTE), { readmeTtlMinutes: 0 })
  assert.deepEqual(
    source.readmeCalls.map((call) => call.map((r) => r.id)),
    [
      [1, 2, 3, 4, 5],
      [6, 7, 1, 2, 3],
    ],
  )
})

test('recreated repositories and issues do not block later runs; first_seen_at is kept', async () => {
  const db = createTestDb()
  await runCollector(db, new FakeSource([issue({ id: 1, number: 4 })]), at(0))
  await runCollector(db, new FakeSource([issue({ id: 2, number: 4 })]), at(10 * MINUTE))
  assert.deepEqual(taskIds(db), [2])
  const renamed = new FakeSource([issue({ id: 3, repoId: 9, number: 4 })])
  await runCollector(db, renamed, at(20 * MINUTE))
  await runCollector(db, renamed, at(30 * MINUTE))
  assert.deepEqual(rows(db, 'SELECT id, repo_id, first_seen_at, verified_at FROM tasks'), [
    {
      id: 3,
      repo_id: 9,
      first_seen_at: '2026-12-09T00:20:00Z',
      verified_at: '2026-12-09T00:30:00Z',
    },
  ])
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
      { status: 'error', detail: 'GITHUB_TOKEN not set' },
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
