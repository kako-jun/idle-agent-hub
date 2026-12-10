import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activeClaim, evaluateClaims, hasClaimLine } from '../src/claims.ts'
import { runCollector } from '../src/collector.ts'
import { CLAIM_BATCH, CLAIM_VALID_MS } from '../src/config.ts'
import { listVisibleTasks } from '../src/db.ts'
import { GraphQLSource } from '../src/github/graphql.ts'
import { SourceError, type GraphSource } from '../src/github/source.ts'
import { runGraphCollector } from '../src/graphs.ts'
import { app } from '../src/index.ts'
import { buildInstruction } from '../src/instruction.ts'
import {
  claimComment,
  claimNode,
  FakeSource,
  issue,
  ORIGIN,
  pullReference,
  taker,
} from './helpers/data.ts'
import { createTestDb, type SqliteD1 } from './helpers/sqlite-d1.ts'

const MARKER = 'idle-agent-hub: taking this'
const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = new Date('2026-12-10T12:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()

// ---- The marker line.

test('the marker must be a whole line, without case, with spaces around it allowed', () => {
  assert.ok(hasClaimLine(MARKER))
  assert.ok(hasClaimLine(`  \t${MARKER}  `))
  assert.ok(hasClaimLine('IDLE-AGENT-HUB: Taking This'))
  assert.ok(hasClaimLine(`Hello\r\n${MARKER}\r\nthanks`))
  assert.ok(hasClaimLine(`Hello\r${MARKER}`))
})

test('the marker mixed into other text, quoted or with something after it does not count', () => {
  assert.ok(!hasClaimLine(`I am ${MARKER}`))
  assert.ok(!hasClaimLine(`${MARKER} please`))
  assert.ok(!hasClaimLine(`${MARKER}.`))
  assert.ok(!hasClaimLine(`> ${MARKER}`))
  assert.ok(!hasClaimLine(`- ${MARKER}`))
  assert.ok(!hasClaimLine(`"${MARKER}"`))
  assert.ok(!hasClaimLine(`idle-agent-hub:  taking this`))
  assert.ok(!hasClaimLine('idle-agent-hub: no'))
  assert.ok(!hasClaimLine(''))
})

test('the marker inside a code fence is a quotation, not a claim', () => {
  assert.ok(!hasClaimLine(`\`\`\`\n${MARKER}\n\`\`\``))
  assert.ok(!hasClaimLine(`~~~text\n${MARKER}\n~~~`))
  // An unclosed fence hides the rest; a closed one hides only what is inside.
  assert.ok(!hasClaimLine(`\`\`\`\n${MARKER}`))
  assert.ok(hasClaimLine(`\`\`\`\ncode\n\`\`\`\n${MARKER}`))
  // A shorter or different mark does not close a fence.
  assert.ok(!hasClaimLine(`\`\`\`\`\n\`\`\`\n${MARKER}\n\`\`\`\``))
  assert.ok(!hasClaimLine(`\`\`\`\n~~~\n${MARKER}`))
})

test('only the start of a very long comment is looked at: 1,000 characters, 40 lines', () => {
  assert.ok(hasClaimLine(`${'\n'.repeat(38)}${MARKER}`))
  assert.ok(!hasClaimLine(`${'\n'.repeat(40)}${MARKER}`))
  assert.ok(!hasClaimLine(`${'x\n'.repeat(5000)}${MARKER}`))
})

// ---- Evaluating an answer.

const eval_ = (node: unknown) => evaluateClaims(node, NOW)

test('a valid comment claim keeps the login, the kind and the time, and nothing else', () => {
  const claim = eval_(
    claimNode([claimComment('alice', ago(2 * DAY), `Hi\n${MARKER}\nsecret text`)]),
  )
  assert.deepEqual(claim, {
    by: 'alice',
    kind: 'comment',
    at: ago(2 * DAY).replace('.000Z', 'Z'),
    url: null,
    more: 0,
  })
  assert.ok(!JSON.stringify(claim).includes('secret'))
})

test('a comment claim lasts 7 days: 6 days 23 hours holds, 7 days and a minute does not', () => {
  assert.equal(eval_(claimNode([claimComment('alice', ago(6 * DAY + 23 * HOUR))]))?.by, 'alice')
  assert.equal(eval_(claimNode([claimComment('alice', ago(7 * DAY + 60_000))])), null)
  assert.equal(eval_(claimNode([claimComment('alice', ago(CLAIM_VALID_MS))])), null)
})

test('the issue author, bots and ordinary comments never claim', () => {
  const node = (comment: unknown, patch = {}) => eval_(claimNode([comment], [], patch))
  assert.equal(node(claimComment('reporter', ago(HOUR))), null)
  assert.equal(node(claimComment('REPORTER', ago(HOUR))), null)
  assert.equal(node({ ...claimComment('x-bot', ago(HOUR)), author: taker('x-bot', 'Bot') }), null)
  assert.equal(node({ ...claimComment('x', ago(HOUR)), author: null }), null)
  assert.equal(node(claimComment('alice', ago(HOUR), 'I will do it')), null)
  assert.equal(node(claimComment('bad login!', ago(HOUR))), null)
  // Without an author (deleted account) nobody is excluded as the author.
  assert.equal(node(claimComment('alice', ago(HOUR)), { author: null })?.by, 'alice')
})

test('an open pull request claims, a closed or merged one, the author and a bot do not', () => {
  const pr = (patch: Record<string, unknown>, login = 'alice') =>
    eval_(claimNode([], [pullReference(login, ago(3 * DAY), patch)]))
  assert.deepEqual(pr({}), {
    by: 'alice',
    kind: 'pr',
    at: ago(3 * DAY).replace('.000Z', 'Z'),
    url: 'https://github.com/example-org/tool/pull/7',
    more: 0,
  })
  // A draft is work in progress: it counts. A pull request opened long ago counts while open.
  assert.equal(pr({ isDraft: true })?.by, 'alice')
  assert.equal(eval_(claimNode([], [pullReference('alice', ago(40 * DAY))]))?.by, 'alice')
  assert.equal(pr({ state: 'CLOSED' }), null)
  assert.equal(pr({ state: 'MERGED' }), null)
  assert.equal(pr({}, 'reporter'), null)
  assert.equal(pr({ author: taker('dependabot', 'Bot') }), null)
  assert.equal(pr({ __typename: 'Issue' }), null)
})

test('the pull request address is built from validated parts, never from the answer', () => {
  const claim = eval_(
    claimNode(
      [],
      [
        pullReference(
          'alice',
          ago(DAY),
          { url: 'https://evil.example/x' },
          'fork-owner',
          'my.fork',
        ),
      ],
    ),
  )
  assert.equal(claim?.url, 'https://github.com/fork-owner/my.fork/pull/7')
  assert.equal(eval_(claimNode([], [pullReference('alice', ago(DAY), { number: 0 })])), null)
  assert.equal(eval_(claimNode([], [pullReference('alice', ago(DAY), {}, 'bad owner!')])), null)
  assert.equal(eval_(claimNode([], [pullReference('alice', ago(DAY), {}, 'o', '..')])), null)
})

test('the earliest valid claim wins and the other people are counted once each', () => {
  const claim = eval_(
    claimNode(
      [
        claimComment('carol', ago(DAY)),
        claimComment('bob', ago(2 * DAY)),
        claimComment('Bob', ago(HOUR)),
      ],
      [pullReference('alice', ago(3 * DAY)), pullReference('alice', ago(HOUR))],
    ),
  )
  assert.equal(claim?.by, 'alice')
  assert.equal(claim?.kind, 'pr')
  assert.equal(claim?.more, 2)
})

test('an answer of an unknown shape changes nothing, and a closed issue is free', () => {
  assert.equal(eval_(null), undefined)
  assert.equal(eval_({}), undefined)
  assert.equal(eval_({ comments: {}, timelineItems: {} }), undefined)
  assert.equal(eval_(claimNode([claimComment('alice', ago(HOUR))], [], { state: 'CLOSED' })), null)
})

test('display time decides: a stored comment claim expires without a new collection', () => {
  const stored = {
    claim_by: 'alice',
    claim_kind: 'comment' as const,
    claim_at: ago(6 * DAY),
    claim_url: null,
    claim_more: 1,
    claim_read_at: ago(HOUR),
  }
  assert.equal(activeClaim(stored, NOW)?.by, 'alice')
  assert.equal(activeClaim(stored, new Date(NOW.getTime() + 2 * DAY)), null)
  // A claim that no answer has confirmed for a day is not shown, even a pull request.
  const pr = {
    ...stored,
    claim_kind: 'pr' as const,
    claim_at: ago(30 * DAY),
    claim_read_at: ago(DAY),
  }
  assert.equal(activeClaim(pr, NOW), null)
  assert.equal(activeClaim({ ...pr, claim_read_at: ago(23 * HOUR) }, NOW)?.kind, 'pr')
  assert.equal(activeClaim({ ...stored, claim_by: null }, NOW), null)
  assert.equal(activeClaim({ ...stored, claim_read_at: null }, NOW), null)
})

// ---- The collector.

const claims = (db: SqliteD1) =>
  db.raw
    .prepare(
      'SELECT id, claim_by, claim_kind, claim_at, claim_url, claim_more, claim_tried_at, claim_read_at FROM tasks ORDER BY id',
    )
    .all()
    .map((row) => ({ ...row }))

async function listed(count = 2) {
  const db = createTestDb()
  const source = new FakeSource(Array.from({ length: count }, (_, i) => issue({ id: i + 1 })))
  await runCollector(db, source, NOW, { siteOrigin: ORIGIN })
  return { db, source }
}

test('a run asks about the listed tasks in one request and stores only the claim', async () => {
  const { db, source } = await listed()
  assert.equal(source.claimCalls.length, 1)
  assert.deepEqual(
    source.claimCalls[0]!.map(({ id, owner, name, number }) => [id, owner, name, number]),
    [
      [1, 'example-org', 'tool', 1],
      [2, 'example-org', 'tool', 2],
    ],
  )
  source.claimNodes.set(1, claimNode([claimComment('alice', ago(DAY), `${MARKER}\nprivate words`)]))
  source.claimNodes.set(2, claimNode([claimComment('carol', ago(DAY), 'just a comment')]))
  await runCollector(db, source, NOW, { siteOrigin: ORIGIN })
  const [one, two] = claims(db)
  assert.deepEqual(
    [one!.claim_by, one!.claim_kind, one!.claim_url, one!.claim_more, one!.claim_read_at],
    ['alice', 'comment', null, 0, NOW.toISOString().replace('.000Z', 'Z')],
  )
  assert.equal(two!.claim_by, null)
  assert.equal(two!.claim_read_at, NOW.toISOString().replace('.000Z', 'Z'))
  // No text of the comment is kept anywhere in the database.
  const dump = JSON.stringify(db.raw.prepare('SELECT * FROM tasks').all())
  assert.ok(!dump.includes('private words'))
})

test('a deleted comment frees the task at the next collection', async () => {
  const { db, source } = await listed(1)
  source.claimNodes.set(1, claimNode([claimComment('alice', ago(HOUR))]))
  await runCollector(db, source, NOW, { siteOrigin: ORIGIN })
  assert.equal(claims(db)[0]!.claim_by, 'alice')
  source.claimNodes.set(1, claimNode([]))
  await runCollector(db, source, new Date(NOW.getTime() + 10 * 60_000), { siteOrigin: ORIGIN })
  assert.equal(claims(db)[0]!.claim_by, null)
})

test('the queue goes to the longest-unchecked tasks first, CLAIM_BATCH at a time', async () => {
  const db = createTestDb()
  const source = new FakeSource(
    Array.from({ length: CLAIM_BATCH + 5 }, (_, i) =>
      issue({ id: i + 1, name: `r${i + 1}`, repoId: i + 1 }),
    ),
  )
  source.page = {}
  await runCollector(db, source, NOW, { siteOrigin: ORIGIN })
  assert.equal(source.claimCalls[0]!.length, CLAIM_BATCH)
  const first = new Set(source.claimCalls[0]!.map((target) => target.id))
  await runCollector(db, source, new Date(NOW.getTime() + 10 * 60_000), { siteOrigin: ORIGIN })
  const second = source.claimCalls[1]!.map((target) => target.id)
  // The five that were not asked about come first; then the longest waiting of the others.
  assert.deepEqual(
    second.filter((id) => !first.has(id)),
    [21, 22, 23, 24, 25],
  )
  assert.equal(second.length, CLAIM_BATCH)
})

test('a failing claim request leaves every claim and every task alone and does not fail the run', async () => {
  const { db, source } = await listed(1)
  source.claimNodes.set(1, claimNode([claimComment('alice', ago(HOUR))]))
  await runCollector(db, source, NOW, { siteOrigin: ORIGIN })
  source.claimError = new SourceError('boom')
  const run = await runCollector(db, source, new Date(NOW.getTime() + 10 * 60_000), {
    siteOrigin: ORIGIN,
  })
  assert.equal(run.status, 'ok')
  assert.match(run.detail, /claim check failed: boom/)
  const [row] = claims(db)
  assert.equal(row!.claim_by, 'alice')
  // The turn was taken, the answer was not.
  assert.equal(row!.claim_read_at, NOW.toISOString().replace('.000Z', 'Z'))
  assert.notEqual(row!.claim_tried_at, row!.claim_read_at)
  assert.equal(db.raw.prepare('SELECT count(*) AS n FROM tasks').get()!.n, 1)
})

test('a rate limit in the claim stage backs the collector off; a low quota too', async () => {
  const { db, source } = await listed(1)
  source.claimError = new SourceError('limited', '2999-01-01T00:00:00Z')
  await runCollector(db, source, new Date(NOW.getTime() + 10 * 60_000), { siteOrigin: ORIGIN })
  assert.equal(
    db.raw.prepare(`SELECT value FROM collector_state WHERE key = 'backoff_until'`).get()!.value,
    '2999-01-01T00:00:00Z',
  )
  const low = await listed(1)
  low.source.claimRate = { rateRemaining: 1, rateResetAt: '2999-02-01T00:00:00Z' }
  await runCollector(low.db, low.source, new Date(NOW.getTime() + 10 * 60_000), {
    siteOrigin: ORIGIN,
  })
  assert.equal(
    low.db.raw.prepare(`SELECT value FROM collector_state WHERE key = 'backoff_until'`).get()!
      .value,
    '2999-02-01T00:00:00Z',
  )
})

test('an unreadable answer for one task changes only that task', async () => {
  const { db, source } = await listed(2)
  source.claimNodes.set(1, { nonsense: true })
  source.claimNodes.set(2, claimNode([claimComment('alice', ago(HOUR))]))
  const run = await runCollector(db, source, NOW, { siteOrigin: ORIGIN })
  assert.match(run.detail, /claims not understood for 1 task/)
  assert.deepEqual(
    claims(db).map((row) => [row.claim_by, row.claim_read_at === null]),
    [
      [null, true],
      ['alice', false],
    ],
  )
})

test('the claim goes with the task on every path that removes it, and is not brought back', async () => {
  const { db, source } = await listed(2)
  source.claimNodes.set(1, claimNode([claimComment('alice', ago(HOUR))]))
  source.claimNodes.set(2, claimNode([claimComment('bob', ago(HOUR))]))
  await runCollector(db, source, NOW, { siteOrigin: ORIGIN })
  // The label is gone from the search: the task is deleted with its claim.
  source.nodes = [issue({ id: 2 })]
  const later = new Date(NOW.getTime() + 20 * 60_000)
  await runCollector(db, source, later, { siteOrigin: ORIGIN })
  await runCollector(db, source, later, { siteOrigin: ORIGIN })
  assert.deepEqual(
    claims(db).map((row) => row.id),
    [2],
  )
  // A repository's removal (opt-out in the README, gone, ..) deletes tasks the same way.
  db.raw.exec('DELETE FROM repos')
  assert.equal(db.raw.prepare('SELECT count(*) AS n FROM tasks').get()!.n, 0)
})

test('the blocklist stops both the asking and the showing', async () => {
  const { db, source } = await listed(1)
  source.claimNodes.set(1, claimNode([claimComment('alice', ago(HOUR))]))
  await runCollector(db, source, NOW, { siteOrigin: ORIGIN })
  assert.equal((await listVisibleTasks(db, NOW))[0]!.claim?.by, 'alice')
  db.raw.exec(`INSERT INTO blocklist (kind, value) VALUES ('owner', 'Example-Org')`)
  assert.deepEqual(await listVisibleTasks(db, NOW), [])
  const calls = source.claimCalls.length
  await runCollector(db, source, new Date(NOW.getTime() + 60_000), { siteOrigin: ORIGIN })
  assert.ok(!source.claimCalls.slice(calls).some((call) => call.length > 0))
})

// ---- The list, the page and the JSON.

async function claimedPair() {
  const { db, source } = await listed(3)
  // Task 1 (the newest label first is task 1 by id desc? order is checked below) is taken.
  source.claimNodes.set(3, claimNode([claimComment('alice', ago(2 * DAY))]))
  source.claimNodes.set(2, claimNode([], [pullReference('bob', ago(3 * DAY), { number: 41 })]))
  await runCollector(db, source, NOW, { siteOrigin: ORIGIN })
  return { db, source }
}

const ids = async (db: SqliteD1, now = NOW) =>
  (await listVisibleTasks(db, now)).map((t) => t.number)

test('taken tasks stay in the list after the free ones, in their old order', async () => {
  const { db } = await listed(3)
  const before = await ids(db)
  assert.equal(before.length, 3)
  const { db: claimed } = await claimedPair()
  const after = await ids(claimed)
  assert.equal(after.length, 3)
  const free = before.filter((n) => n === 1)
  assert.deepEqual(after.slice(0, 1), free)
  assert.deepEqual(new Set(after.slice(1)), new Set([2, 3]))
})

test('after the week the comment claim is gone from the list and the page without a collection', async () => {
  const { db } = await claimedPair()
  const week = new Date(NOW.getTime() + 6 * DAY)
  // Still listed, so that only the claims are in question.
  db.raw.exec(`UPDATE tasks SET label_verified_at = '${week.toISOString()}'`)
  const tasks = await listVisibleTasks(db, week)
  assert.equal(tasks.find((t) => t.number === 3)?.claim, null)
  // The pull request has not been confirmed for a day either by then.
  assert.equal(tasks.find((t) => t.number === 2)?.claim, null)
})

const request = (db: SqliteD1, path: string) =>
  app.request(path, {}, { DB: db, SITE_ORIGIN: ORIGIN })

test('/api/tasks.json has claim: {by, kind, at, url} or null', async () => {
  const { db } = await claimedPair()
  // The page and the JSON look at the real clock: store the answers as just read.
  db.raw.exec(`UPDATE tasks SET claim_read_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
    claim_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-2 days'),
    label_verified_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
    marked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`)
  const body = (await (await request(db, '/api/tasks.json')).json()) as any
  const byNumber = Object.fromEntries(body.tasks.map((t: any) => [t.number, t]))
  assert.equal(byNumber[1].claim, null)
  assert.deepEqual(Object.keys(byNumber[3].claim), ['by', 'kind', 'at', 'url'])
  assert.equal(byNumber[3].claim.by, 'alice')
  assert.equal(byNumber[3].claim.kind, 'comment')
  assert.equal(byNumber[2].claim.url, 'https://github.com/example-org/tool/pull/41')
  // The instruction of a taken task is the same text as of a free one: no login, no text.
  for (const number of [1, 2, 3]) {
    assert.equal(
      byNumber[number].instruction,
      buildInstruction('example-org', 'tool', number, ORIGIN),
    )
    assert.ok(!byNumber[number].instruction.includes('alice'))
  }
})

test('the page: a taken card says who, since when, dims, has a secondary button, and free ones come first', async () => {
  const { db } = await claimedPair()
  db.raw.exec(`UPDATE tasks SET claim_read_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
    claim_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-2 days'),
    label_verified_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
    marked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`)
  const html = await (await request(db, '/')).text()
  assert.equal(html.split('<li class="task">').length - 1, 1)
  assert.equal(html.split('<li class="task claimed">').length - 1, 2)
  assert.ok(html.indexOf('<li class="task">') < html.indexOf('<li class="task claimed">'))
  assert.match(
    html,
    /Taken by\s*<a href="https:\/\/github\.com\/alice"[^>]*rel="noopener noreferrer nofollow ugc"[^>]*>@alice/,
  )
  assert.match(html, /· 2 days ago/)
  assert.match(
    html,
    /<a href="https:\/\/github\.com\/example-org\/tool\/pull\/41"[^>]*>Pull request/,
  )
  assert.ok(html.includes('alice is already on this. Take it only if you coordinate with them.'))
  assert.equal(html.split('class="secondary"').length - 1, 2)
  assert.equal(html.split('class="primary"').length - 1, 1)
  // The button still carries its address: copying works for a taken task too.
  assert.equal(html.split('data-url="https://github.com/example-org/tool/issues/').length - 1, 3)
})

test('the page escapes the login as text and never copies an address from the answer', async () => {
  const { db } = await listed(1)
  db.raw.exec(`UPDATE tasks SET claim_by = '<b>x</b>"', claim_kind = 'comment',
    claim_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), claim_read_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
    label_verified_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), marked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`)
  const html = await (await request(db, '/')).text()
  assert.ok(!html.includes('<b>x</b>'))
  assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;&quot;'))
})

test('an expired or unconfirmed claim shows a normal, free card', async () => {
  const { db } = await listed(1)
  db.raw.exec(`UPDATE tasks SET claim_by = 'alice', claim_kind = 'comment',
    claim_at = strftime('%Y-%m-%dT%H:%M:%SZ','now','-8 days'),
    claim_read_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
    label_verified_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), marked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`)
  const html = await (await request(db, '/')).text()
  assert.ok(!html.includes('claimed'))
  assert.ok(!html.includes('already on this'))
  assert.equal(html.split('class="primary"').length - 1, 1)
})

// ---- The taker's graph.

class OneGraph implements GraphSource {
  users: string[][] = []
  async userGraphs(logins: string[]) {
    this.users.push(logins)
    return {
      levels: Object.fromEntries(logins.map((login) => [login, '0123401'.repeat(52)])),
      rateRemaining: 5000,
      rateResetAt: '2999-01-01T00:00:00Z',
    }
  }
  async repoGraph() {
    return null
  }
}

test('the taker gets a graph through the same machinery, and it goes when the claim does', async () => {
  const { db } = await listed(1)
  db.raw.exec(`UPDATE tasks SET claim_by = 'Alice', claim_kind = 'comment',
    claim_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), claim_read_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
    label_verified_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), marked_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`)
  const source = new OneGraph()
  await runGraphCollector(db, source, new Date())
  assert.ok(source.users.flat().includes('alice'))
  const html = await (await request(db, '/')).text()
  assert.ok(html.includes("Alice's activity"))
  assert.match(html, /src="\/graph\/alice\.svg"/)
  assert.equal((await request(db, '/graph/alice.svg')).status, 200)
  // The claim ends: the graph is no longer wanted and is deleted.
  db.raw.exec('UPDATE tasks SET claim_by = NULL, claim_kind = NULL, claim_at = NULL')
  await runGraphCollector(db, source, new Date())
  assert.equal((await request(db, '/graph/alice.svg')).status, 404)
})

test('a login that no listed task has taken gets no graph from the public route', async () => {
  const { db } = await listed(1)
  db.raw.exec(`INSERT INTO graphs (key, levels, fetched_at, checked_at)
    VALUES ('stranger', '0123401', strftime('%Y-%m-%dT%H:%M:%SZ','now'), 'x')`)
  assert.equal((await request(db, '/graph/stranger.svg')).status, 404)
})

// ---- GraphQL.

test('the claims query is built with variables only and the answer is size-bounded', async () => {
  const sent: { query: string; variables: Record<string, unknown> }[] = []
  const answer = (body: unknown) => async (_url: unknown, init: any) => {
    sent.push(JSON.parse(init.body))
    return new Response(JSON.stringify(body), { status: 200 })
  }
  const requests = [
    { id: 1, owner: 'example-org', name: 'tool', number: 5 },
    { id: 2, owner: 'example-org', name: 'x', number: 6 },
  ]
  const data = {
    rateLimit: { cost: 1, remaining: 4000, resetAt: '2026-12-10T13:00:00Z' },
    r0: { issue: claimNode() },
    r1: null,
  }
  const source = new GraphQLSource(
    'tkn',
    answer({ data, errors: [{ type: 'NOT_FOUND', path: ['r1'], message: 'gone' }] }) as any,
  )
  const result = await source.claims(requests)
  assert.deepEqual(
    result.results.map((r) => r.id),
    [1],
  )
  assert.equal(result.rateRemaining, 4000)
  const [{ query, variables }] = sent
  assert.deepEqual(variables, {
    o0: 'example-org',
    n0: 'tool',
    k0: 5,
    o1: 'example-org',
    n1: 'x',
    k1: 6,
  })
  assert.ok(!query.includes('example-org') && !query.includes('tool'))
  assert.match(query, /comments\(last: 10\)/)
  assert.match(query, /timelineItems\(last: 5, itemTypes: \[CROSS_REFERENCED_EVENT\]\)/)

  const huge = {
    data: { ...data, r0: { issue: claimNode([claimComment('a', 'x', 'y'.repeat(1_100_000))]) } },
  }
  await assert.rejects(new GraphQLSource('tkn', answer(huge) as any).claims(requests), /too large/)
  const limited = { errors: [{ type: 'RATE_LIMITED', message: 'slow' }] }
  await assert.rejects(
    new GraphQLSource('tkn', answer(limited) as any).claims(requests),
    SourceError,
  )
})
