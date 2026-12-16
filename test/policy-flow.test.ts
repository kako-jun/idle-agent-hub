// The AI contribution policy of a repository, from the files to the card (docs/design.md 6.10, #5).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { english, japanese } from './helpers/english.ts'
import { runCollector } from '../src/collector.ts'
import { listVisibleTasks } from '../src/db.ts'
import { GraphQLSource } from '../src/github/graphql.ts'
import { SourceError } from '../src/github/source.ts'
import { app } from '../src/index.ts'
import { POLICY_PATHS } from '../src/policy.ts'
import {
  BADGE_README,
  FakeSource,
  found,
  issue,
  ORIGIN,
  ownIssue,
  repository,
} from './helpers/data.ts'
import { createTestDb, type SqliteD1 } from './helpers/sqlite-d1.ts'

const MINUTE = 60 * 1000
const BASE = Date.now()
const at = (minutes: number) => new Date(BASE + minutes * MINUTE)
const run = (db: SqliteD1, source: FakeSource, minutes: number) =>
  runCollector(db, source, at(minutes), { siteOrigin: ORIGIN, readmeTtlMinutes: 0 })

const policy = (...files: [string, string][]) => ({
  kind: 'found' as const,
  files: files.map(([path, text]) => ({ path, text })),
})
const WELCOME = policy([
  'CONTRIBUTING.md',
  '# Contributing\n\nAI-assisted pull requests are welcome.\n',
])
const REFUSAL = policy([
  'CONTRIBUTING.md',
  '# Contributing\n\nAI-generated pull requests are not accepted.\n',
])

const ids = async (db: SqliteD1, minutes: number) =>
  (await listVisibleTasks(db, at(minutes))).map((t) => t.id).sort((a, b) => a - b)
const request = (db: SqliteD1, path: string) =>
  app.request(path, {}, { DB: db, SITE_ORIGIN: ORIGIN })
const policyRow = (db: SqliteD1) =>
  db.raw
    .prepare(
      'SELECT policy_state, policy_quote, policy_path, policy_line, policy_checked_at FROM repos',
    )
    .get() as Record<string, unknown>

test('a repository is not listed before its policy has been read', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.readmeError = new SourceError(
    'GitHub responded 429',
    new Date(BASE + 60 * MINUTE).toISOString(),
  )
  await run(db, source, 0)
  assert.deepEqual(db.raw.prepare('SELECT id FROM tasks').all().length, 1)
  assert.deepEqual(await ids(db, 0), [])
  // Once it is read (here: nothing is stated), it is listed.
  const next = new FakeSource([issue({ id: 1 })])
  await run(db, next, 61)
  assert.deepEqual(await ids(db, 61), [1])
  assert.equal(policyRow(db).policy_state, 'unstated')
})

test('a welcome is shown with its quote and the address of the file; unstated says so', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 }), issue({ id: 2, name: 'other', repoId: 2 })])
  source.policyFor = (repo) => (repo.id === 1 ? WELCOME : { kind: 'missing' })
  await run(db, source, 0)
  const tasks = await listVisibleTasks(db, at(0))
  const byId = Object.fromEntries(tasks.map((t) => [t.id, t.policy]))
  assert.deepEqual(byId[1], {
    state: 'allowed',
    quote: 'AI-assisted pull requests are welcome.',
    url: 'https://github.com/example-org/tool/blob/HEAD/CONTRIBUTING.md#L3',
  })
  assert.deepEqual(byId[2], { state: 'unstated', quote: null, url: null })
  assert.deepEqual(policyRow(db).policy_path, 'CONTRIBUTING.md')

  const body = (await (await request(db, '/api/tasks.json')).json()) as any
  // The page and the JSON use the real clock; the run above is in the (near) present.
  const api = Object.fromEntries(body.tasks.map((t: any) => [t.number, t.ai_policy]))
  assert.equal(api[1].state, 'allowed')
  assert.equal(api[1].quote, 'AI-assisted pull requests are welcome.')
  assert.equal(api[2].state, 'unstated')
  assert.ok(!JSON.stringify(body).includes('prohibited'))
})

test('the card shows welcome with source link, unstated plainly, and an unchecked read as not checked', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 }), issue({ id: 2, name: 'other', repoId: 2 })])
  source.policyFor = (repo) => (repo.id === 1 ? WELCOME : { kind: 'missing' })
  await run(db, source, 0)
  const html = await (await request(db, '/')).text().then(english)
  assert.match(html, /<span class="pill welcome"\s*>AI contributions welcome<\/span\s*>/)
  assert.match(html, /<q>AI-assisted pull requests are welcome\.<\/q>/)
  assert.match(
    html,
    /href="https:\/\/github\.com\/example-org\/tool\/blob\/HEAD\/CONTRIBUTING\.md#L3"\s+target="_blank"\s+rel="noopener noreferrer nofollow ugc"/,
  )
  assert.match(html, /<span class="pill"\s*>No AI policy stated<\/span\s*>/)
  assert.ok(!html.includes('AI policy not checked'))
  // A failed read: the old verdicts are no longer trusted.
  const failing = new FakeSource([issue({ id: 1 }), issue({ id: 2, name: 'other', repoId: 2 })])
  failing.policyError = new SourceError('GitHub responded 502')
  await run(db, failing, 1)
  const later = await (await request(db, '/')).text().then(english)
  assert.equal(later.split('AI policy not checked').length - 1, 2)
  assert.ok(!later.includes('AI contributions welcome'))
  assert.ok(!later.includes('<q>'))
  assert.match(later, /the repository says nothing|not checked/i)
  const ja = await (await request(db, '/')).text().then(japanese)
  assert.ok(ja.includes('AI の方針は未確認'))
})

test('a repository that refuses is not listed, labelled or badge-listed, and goes at the next read', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 }), issue({ id: 2, name: 'good', repoId: 2 })])
  source.policyFor = () => WELCOME
  await run(db, source, 0)
  assert.deepEqual(await ids(db, 0), [1, 2])
  // The policy of repository 1 changes: the next read takes it off the list.
  source.policyFor = (repo) => (repo.id === 1 ? REFUSAL : WELCOME)
  await run(db, source, 1)
  assert.deepEqual(await ids(db, 1), [2])
  assert.equal(policyRow(db).policy_state, 'prohibited')
  const html = await (await request(db, '/')).text().then(english)
  assert.ok(!html.includes('Task 1'))

  // A repository listed by its badge is held to the same rule.
  const badge = createTestDb()
  const scan = new FakeSource()
  scan.badgeRepos = [repository(1)]
  scan.readmeFor = () => found(BADGE_README)
  scan.issuesFor = () => [ownIssue(5)]
  scan.policyFor = () => REFUSAL
  for (let i = 0; i < 4; i++) await run(badge, scan, i)
  assert.deepEqual(await ids(badge, 4), [])
  assert.equal(badge.raw.prepare('SELECT count(*) AS n FROM tasks').get()!.n, 1)
  scan.policyFor = () => WELCOME
  for (let i = 4; i < 8; i++) await run(badge, scan, i)
  assert.deepEqual(await ids(badge, 8), [5])
})

test('a failed read never revives a refusal, and never lets an old verdict stand', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.policyFor = () => REFUSAL
  await run(db, source, 0)
  assert.deepEqual(await ids(db, 0), [])
  for (const failing of [
    (s: FakeSource) => (s.policyError = new SourceError('GitHub responded 502')),
    (s: FakeSource) =>
      (s.policyError = new SourceError('GitHub responded 429', at(1.5).toISOString())),
    (s: FakeSource) => (s.policyFor = () => ({ kind: 'error' })),
    (s: FakeSource) => (s.policyFor = () => ({ kind: 'too_large' })),
    // An answer with no file in it is not believed for a repository that refused.
    (s: FakeSource) => (s.policyFor = () => ({ kind: 'missing' })),
  ]) {
    const next = new FakeSource([issue({ id: 1 })])
    failing(next)
    await run(db, next, 1)
    assert.deepEqual(await ids(db, 1), [])
    assert.equal(policyRow(db).policy_state, 'prohibited')
  }
  // A read that sees a changed file lifts it, at once.
  const changed = new FakeSource([issue({ id: 1 })])
  changed.policyFor = () => WELCOME
  await run(db, changed, 2)
  assert.deepEqual(await ids(db, 2), [1])
})

test('a failed read turns a welcome into "not checked" at once; an old read does after 24 hours', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.policyFor = () => WELCOME
  await run(db, source, 0)
  // The label listing itself goes stale after 6 hours: keep it fresh to look at the policy alone.
  db.raw.exec(`UPDATE tasks SET label_verified_at = '2999-01-01T00:00:00Z'`)
  assert.equal((await listVisibleTasks(db, at(0)))[0]!.policy.state, 'allowed')
  assert.equal((await listVisibleTasks(db, at(24 * 60 - 1)))[0]!.policy.state, 'allowed')
  const old = (await listVisibleTasks(db, at(24 * 60 + 1)))[0]!
  assert.deepEqual(old.policy, { state: 'unchecked', quote: null, url: null })

  const failing = new FakeSource([issue({ id: 1 })])
  failing.policyFor = () => ({ kind: 'error' })
  await run(db, failing, 5)
  assert.equal((await listVisibleTasks(db, at(5)))[0]!.policy.state, 'unchecked')
  // The verdict itself is kept for the next successful read to replace.
  assert.equal(policyRow(db).policy_state, 'allowed')
  await run(db, source, 6)
  assert.equal((await listVisibleTasks(db, at(6)))[0]!.policy.state, 'allowed')
})

test('a failing policy read does not spoil the README check or the listing of the others', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 }), issue({ id: 2, name: 'b', repoId: 2 })])
  source.policyFor = (repo) => (repo.id === 1 ? { kind: 'error' } : WELCOME)
  const result = await run(db, source, 0)
  assert.equal(result.status, 'ok')
  assert.match(result.detail, /policy check failed for example-org\/tool/)
  assert.deepEqual(
    db.raw
      .prepare('SELECT readme_state FROM repos ORDER BY id')
      .all()
      .map((r) => r.readme_state),
    ['ok', 'ok'],
  )
  // Never read: not listed. The other one is.
  assert.deepEqual(await ids(db, 0), [2])
  source.policyFor = () => WELCOME
  await run(db, source, 1)
  assert.deepEqual(await ids(db, 1), [1, 2])
  source.policyFor = (repo) => (repo.id === 1 ? { kind: 'error' } : WELCOME)
  await run(db, source, 2)
  const states = (await listVisibleTasks(db, at(2))).map((t) => [t.id, t.policy.state])
  assert.deepEqual(states.sort(), [
    [1, 'unchecked'],
    [2, 'allowed'],
  ])
})

test('the quote is third-party text: escaped on the page, and the address is built, not copied', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.policyFor = () =>
    policy([
      'CONTRIBUTING.md',
      'AI-assisted pull requests are welcome <script>alert(1)</script> "x" & [here](javascript:alert(1)) https://evil.example/p.',
    ])
  await run(db, source, 0)
  const html = await (await request(db, '/')).text().then(english)
  assert.ok(!html.includes('<script>alert(1)'))
  assert.ok(!html.includes('javascript:'))
  assert.ok(!html.includes('evil.example'))
  assert.match(html, /<q>AI-assisted pull requests are welcome[^<]*<\/q>/)
  // A path that is not one of ours is never stored or linked.
  db.raw.exec(`UPDATE repos SET policy_path = '../../evil'`)
  const task = (await listVisibleTasks(db, at(0)))[0]!
  assert.deepEqual(task.policy, { state: 'unchecked', quote: null, url: null })
})

test('GraphQL: the policy query asks for the policy paths with variables only, and maps like READMEs', async () => {
  const calls: { body: any }[] = []
  const answers = [
    // Sizes of repository 11 (two files, one of them large but within the bound) and 12 (none).
    {
      data: {
        r0: { databaseId: 11, p8: { byteSize: 100, isTruncated: false, isBinary: false } },
        r1: { databaseId: 12 },
      },
    },
    {
      data: {
        r0: {
          databaseId: 11,
          p8: { byteSize: 100, isTruncated: false, isBinary: false, text: 'hi' },
        },
      },
    },
  ]
  const source = new GraphQLSource('t', (async (_url: unknown, init: RequestInit) => {
    calls.push({ body: JSON.parse(String(init.body)) })
    return new Response(JSON.stringify(answers.shift()))
  }) as typeof fetch)
  const repos = [
    { id: 11, owner: 'example-org', name: 'secret-name-one' },
    { id: 12, owner: 'example-user', name: 'secret-name-two' },
  ]
  const results = await source.policyFiles(repos)
  assert.deepEqual(results, [
    { repoId: 12, kind: 'missing' },
    { repoId: 11, kind: 'found', files: [{ path: POLICY_PATHS[8], text: 'hi' }] },
  ])
  const query: string = calls[0]!.body.query
  assert.ok(!/example-|secret-name/.test(query))
  const paths = [...query.matchAll(/p\d+: object\(expression: "HEAD:([^"]+)"\)/g)].map((m) => m[1])
  assert.deepEqual(
    paths,
    [...POLICY_PATHS, ...POLICY_PATHS]
      .slice(0, POLICY_PATHS.length * 2)
      .filter((_, i) => i < paths.length),
  )
  assert.deepEqual(paths.slice(0, POLICY_PATHS.length), [...POLICY_PATHS])
  // Too much text in total is not read at all.
  const big = new GraphQLSource(
    't',
    (async () =>
      new Response(
        JSON.stringify({
          data: {
            r0: { databaseId: 11, p0: { byteSize: 262145, isTruncated: false, isBinary: false } },
          },
        }),
      )) as typeof fetch,
  )
  assert.deepEqual(await big.policyFiles([repos[0]!]), [{ repoId: 11, kind: 'too_large' }])
})

// ---- Review S5 and S7.

const README_REFUSAL = policy(['README.md', 'We do not accept AI-generated pull requests.\n'])
const ONLY_CONTRIBUTING = policy(['CONTRIBUTING.md', '# Contributing\n\nThanks for helping.\n'])

test('a refusal is lifted only by a read that sees the file that carried it, or by two reads in a row', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.policyFor = () => README_REFUSAL
  await run(db, source, 0)
  assert.deepEqual(await ids(db, 0), [])

  // A read in which that file did not come back is not believed once...
  source.policyFor = () => ONLY_CONTRIBUTING
  await run(db, source, 1)
  assert.deepEqual(await ids(db, 1), [])
  assert.equal(policyRow(db).policy_state, 'prohibited')
  // ...a failure in between does not count as a clean read...
  source.policyFor = () => ({ kind: 'error' })
  await run(db, source, 2)
  source.policyFor = () => ONLY_CONTRIBUTING
  assert.deepEqual(await ids(db, 2), [])
  // ...and breaks the run of clean reads: one more is not enough, the next one lifts it.
  await run(db, source, 3)
  assert.deepEqual(await ids(db, 3), [])
  await run(db, source, 4)
  assert.deepEqual(await ids(db, 4), [1])
  assert.equal(policyRow(db).policy_state, 'unstated')

  // The file that carried the refusal is read again and no longer refuses: lifted at once.
  const again = new FakeSource([issue({ id: 2, name: 'b', repoId: 2 })])
  again.policyFor = () => README_REFUSAL
  await run(db, again, 5)
  again.policyFor = () => policy(['README.md', '# Hello\n'])
  await run(db, again, 6)
  assert.ok((await ids(db, 6)).includes(2))
})

test('a refusal that comes back after one clean read starts the count again', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.policyFor = () => README_REFUSAL
  await run(db, source, 0)
  source.policyFor = () => ONLY_CONTRIBUTING
  await run(db, source, 1)
  source.policyFor = () => README_REFUSAL
  await run(db, source, 2)
  assert.equal(db.raw.prepare('SELECT policy_clear AS c FROM repos').get()!.c, 0)
  source.policyFor = () => ONLY_CONTRIBUTING
  await run(db, source, 3)
  assert.deepEqual(await ids(db, 3), [])
})

test('a repository whose last successful read is over 72 hours old is not listed', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.policyFor = () => WELCOME
  await run(db, source, 0)
  const failing = new FakeSource([issue({ id: 1 })])
  failing.policyFor = () => ({ kind: 'error' })
  db.raw.exec(`UPDATE tasks SET label_verified_at = '2999-01-01T00:00:00Z'`)
  await run(db, failing, 1)
  db.raw.exec(`UPDATE tasks SET label_verified_at = '2999-01-01T00:00:00Z'`)
  // The failure does not erase the time of the last good read.
  assert.equal(
    policyRow(db).policy_checked_at,
    new Date(BASE).toISOString().replace(/\.\d{3}Z$/, 'Z'),
  )
  assert.equal((await listVisibleTasks(db, at(60)))[0]!.policy.state, 'unchecked')
  assert.deepEqual(await ids(db, 72 * 60 - 1), [1])
  assert.deepEqual(await ids(db, 72 * 60 + 1), [])
})

// ---- Review M5: a text cut short is a failed read.

const HUGE = `${'Lorem ipsum dolor sit amet consectetur. '.repeat(4000)}\n\nAI-generated contributions are not accepted.\n`

test('a repository whose policy file is too large to read is not listed (new) or "not checked" (known)', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.policyFor = () => policy(['CONTRIBUTING.md', HUGE])
  await run(db, source, 0)
  assert.deepEqual(await ids(db, 0), [])
  assert.equal(policyRow(db).policy_state, null)

  source.policyFor = () => WELCOME
  await run(db, source, 1)
  assert.deepEqual(await ids(db, 1), [1])
  source.policyFor = () => policy(['CONTRIBUTING.md', HUGE])
  await run(db, source, 2)
  assert.equal((await listVisibleTasks(db, at(2)))[0]!.policy.state, 'unchecked')
})

test('a refusal is not lifted by a read that was cut short, even if it sees the file', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.policyFor = () => REFUSAL
  await run(db, source, 0)
  assert.deepEqual(await ids(db, 0), [])
  // The file that carried the refusal grows past the limit: its end is not read.
  source.policyFor = () => policy(['CONTRIBUTING.md', HUGE.replace('not accepted', 'fine')])
  for (const minute of [1, 2, 3]) {
    await run(db, source, minute)
    assert.deepEqual(await ids(db, minute), [])
  }
  assert.equal(policyRow(db).policy_state, 'prohibited')
})
