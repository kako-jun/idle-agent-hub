import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GraphQLSource } from '../src/github/graphql.ts'
import { SourceError } from '../src/github/source.ts'

const TOKEN = 'test-token-not-a-real-secret'

type Call = { url: string; init: RequestInit; self: unknown }

function fake(respond: () => Response | Promise<Response>) {
  const calls: Call[] = []
  const impl = async function (this: unknown, url: unknown, init?: RequestInit) {
    calls.push({ url: String(url), init: init!, self: this })
    return respond()
  } as typeof fetch
  return { calls, source: new GraphQLSource(TOKEN, impl) }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers })

const SEARCH = {
  data: {
    rateLimit: { cost: 1, remaining: 4999, resetAt: '2026-12-09T11:00:00Z' },
    search: { issueCount: 1, pageInfo: { hasNextPage: false, endCursor: 'abc' }, nodes: [{}] },
  },
}

const REPOS = [
  { id: 11, owner: 'example-org', name: 'secret-name-one' },
  { id: 12, owner: 'example-user', name: 'secret-name-two' },
]

async function failure(promise: Promise<unknown>): Promise<SourceError> {
  try {
    await promise
  } catch (error) {
    assert.ok(error instanceof SourceError, String(error))
    assert.ok(!`${error.message} ${error.stack} ${JSON.stringify(error)}`.includes(TOKEN))
    return error
  }
  assert.fail('expected a SourceError')
}

test('search request: endpoint, headers, variables; fetch has no foreign this', async () => {
  const { source, calls } = fake(() => json(SEARCH))
  const page = await source.searchPage('cursor-1')
  assert.deepEqual(page, {
    issueCount: 1,
    hasNextPage: false,
    endCursor: 'abc',
    nodes: [{}],
    rateRemaining: 4999,
    rateResetAt: '2026-12-09T11:00:00Z',
  })
  const [call] = calls
  assert.equal(call!.url, 'https://api.github.com/graphql')
  assert.equal(call!.init.method, 'POST')
  assert.equal(call!.self, undefined)
  const headers = new Headers(call!.init.headers)
  assert.equal(headers.get('Authorization'), `Bearer ${TOKEN}`)
  assert.equal(headers.get('User-Agent'), 'idle-agent-hub')
  assert.equal(headers.get('Content-Type'), 'application/json')
  const body = JSON.parse(String(call!.init.body))
  assert.deepEqual(body.variables, {
    q: 'is:issue is:open is:public archived:false label:"idle-agent-welcome" sort:created-asc',
    first: 25,
    after: 'cursor-1',
  })
})

test('README query: owner and name are variables, never query text; nine paths', async () => {
  const { source, calls } = fake(() => json({ data: {} }))
  await source.readmes(REPOS)
  const body = JSON.parse(String(calls[0]!.init.body))
  assert.deepEqual(body.variables, {
    o0: 'example-org',
    n0: 'secret-name-one',
    o1: 'example-user',
    n1: 'secret-name-two',
  })
  assert.ok(!/example-|secret-name/.test(body.query))
  const paths = [...body.query.matchAll(/p\d: object\(expression: "HEAD:([^"]+)"\)/g)]
  assert.deepEqual(
    paths.slice(0, 9).map((m) => m[1]),
    [
      'README.md',
      'README',
      'readme.md',
      'Readme.md',
      'README.markdown',
      'README.rst',
      'README.txt',
      '.github/README.md',
      'docs/README.md',
    ],
  )
})

const blob = (patch: Record<string, unknown> = {}) => ({
  byteSize: 10,
  isTruncated: false,
  isBinary: false,
  text: 'hello',
  ...patch,
})

test('README mapping: found, missing, too_large, gone', async () => {
  const one = async (repository: unknown) => {
    const { source } = fake(() => json({ data: { r0: repository } }))
    return source.readmes([REPOS[0]!])
  }
  const result = (kind: string) => [{ repoId: 11, kind }]
  assert.deepEqual(await one({ databaseId: 11, p0: blob(), p8: blob({ text: 'docs' }), p1: {} }), [
    {
      repoId: 11,
      kind: 'found',
      files: [
        { path: 'README.md', text: 'hello' },
        { path: 'docs/README.md', text: 'docs' },
      ],
    },
  ])
  assert.deepEqual(await one({ databaseId: 11, p0: null, p1: {} }), result('missing'))
  for (const patch of [
    { isTruncated: true },
    { isBinary: true, text: null },
    { byteSize: 131073 },
  ]) {
    // One unreadable candidate is enough, even next to a readable one.
    const found = { databaseId: 11, p0: blob(), p2: blob(patch) }
    assert.deepEqual(await one(found), result('too_large'), JSON.stringify(patch))
  }
  assert.equal((await one({ databaseId: 11, p0: blob({ byteSize: 131072 }) }))[0]!.kind, 'found')
  assert.deepEqual(await one({ databaseId: 999, p0: blob() }), result('gone'))
})

test('README: NOT_FOUND means gone; a null alias without it is left untouched', async () => {
  const { source } = fake(() =>
    json({
      data: { r0: null, r1: null },
      errors: [{ type: 'NOT_FOUND', path: ['r0'], message: 'x' }],
    }),
  )
  assert.deepEqual(await source.readmes(REPOS), [{ repoId: 11, kind: 'gone' }])
})

test('README: another error under one repository fails that repository only', async () => {
  const other = { databaseId: 12, p0: blob() }
  for (const [r0, path] of [
    [null, ['r0']],
    [{ databaseId: 11, p0: null }, ['r0', 'p0']],
  ] as const) {
    let request = 0
    const { source } = fake(() =>
      // The second request asks only about the repository that answered.
      request++ === 0
        ? json({ data: { r0, r1: other }, errors: [{ type: 'FORBIDDEN', path, message: 'no' }] })
        : json({ data: { r0: other } }),
    )
    assert.deepEqual(await source.readmes(REPOS), [
      { repoId: 11, kind: 'error' },
      { repoId: 12, kind: 'found', files: [{ path: 'README.md', text: 'hello' }] },
    ])
  }
})

test('README: the text is requested only for files small enough, after their sizes', async () => {
  const size = (byteSize: number) => ({ byteSize, isTruncated: false, isBinary: false })
  const answers = [
    {
      r0: { databaseId: 11, p0: size(100_000), p5: size(40_000) },
      r1: { databaseId: 12, p8: size(10) },
    },
    { r0: { databaseId: 12, p8: blob({ text: 'small' }) } },
  ]
  let request = 0
  const { source, calls } = fake(() => json({ data: answers[request++] }))
  assert.deepEqual(await source.readmes(REPOS), [
    // Together the files are over the limit.
    { repoId: 11, kind: 'too_large' },
    { repoId: 12, kind: 'found', files: [{ path: 'docs/README.md', text: 'small' }] },
  ])
  const [first, second] = calls.map((call) => JSON.parse(String(call.init.body)))
  assert.doesNotMatch(first.query, /\btext\b/)
  assert.deepEqual(second.variables, { o0: 'example-user', n0: 'secret-name-two' })
  assert.deepEqual(
    [...second.query.matchAll(/HEAD:([^"]+)/g)].map((m) => m[1]),
    ['docs/README.md'],
  )
})

test('README: an error not tied to a repository, or a rate limit, discards everything', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-09T10:00:00Z') })
  const answer = (errors: unknown[]) =>
    failure(fake(() => json({ data: { r0: null }, errors })).source.readmes(REPOS))
  assert.equal((await answer([{ message: 'timeout' }])).retryAfter, undefined)
  assert.equal((await answer([{ path: ['r7'], message: 'x' }])).retryAfter, undefined)
  const limited = await answer([
    { type: 'FORBIDDEN', path: ['r0'], message: 'no' },
    { type: 'RATE_LIMITED', path: ['r1'], message: 'slow' },
  ])
  assert.equal(limited.retryAfter, '2026-12-09T10:15:00Z')
})

test('non-2xx, errors, bad JSON and bad shapes throw SourceError', async () => {
  const responses: [string, () => Response][] = [
    ['500', () => json({}, 500)],
    ['401', () => json({}, 401)],
    ['errors with partial data', () => json({ ...SEARCH, errors: [{ message: 'timeout' }] })],
    [
      'NOT_FOUND on search',
      () => json({ ...SEARCH, errors: [{ type: 'NOT_FOUND', path: ['s'] }] }),
    ],
    ['bad JSON', () => new Response('<html>', { status: 200 })],
    ['no data', () => json({})],
    ['null body', () => json(null)],
    ['bad shape', () => json({ data: { search: { nodes: 'x' } } })],
  ]
  for (const [label, respond] of responses) {
    const error = await failure(fake(respond).source.searchPage(null))
    assert.equal(error.retryAfter, undefined, label)
  }
})

test('an error under one search result drops that result only', async () => {
  const search = { ...SEARCH.data.search, nodes: [{ a: 1 }, { b: 2 }, null] }
  const answer = (errors: unknown[]) =>
    fake(() => json({ data: { ...SEARCH.data, search: structuredClone(search) }, errors })).source
  const errors = [
    { type: 'FORBIDDEN', path: ['search', 'nodes', 1, 'repository'] },
    { type: 'FORBIDDEN', path: ['search', 'nodes', 2] },
  ]
  assert.deepEqual((await answer(errors).searchPage(null)).nodes, [{ a: 1 }, null, null])
  assert.deepEqual((await answer(errors).repoSearchPage('x.example', null)).nodes, [
    { a: 1 },
    null,
    null,
  ])
  for (const other of [{ path: ['search'] }, { message: 'timeout' }]) {
    await failure(answer([...errors, other]).searchPage(null))
  }
  const limited = { type: 'RATE_LIMITED', path: ['search', 'nodes', 0] }
  assert.ok((await failure(answer([limited]).searchPage(null))).retryAfter)
  for (const type of ['RESOURCE_LIMITS_EXCEEDED', 'MAX_NODE_LIMIT_EXCEEDED', 'TIMEOUT']) {
    await failure(answer([{ type, path: ['search', 'nodes', 0] }]).searchPage(null))
  }
  const all = [0, 1, 2].map((i) => ({ type: 'FORBIDDEN', path: ['search', 'nodes', i] }))
  await failure(answer(all).searchPage(null))
  const alone = { ...SEARCH.data.search, nodes: [null] }
  const single = fake(() => json({ data: { ...SEARCH.data, search: alone }, errors: [all[0]] }))
  assert.equal((await single.source.searchPage(null, 1)).skipped, 1)
})

test('403 uses x-ratelimit-reset, 429 uses retry-after, else 15 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-09T10:00:00Z') })
  const retry = async (status: number, headers: Record<string, string>) =>
    (await failure(fake(() => json({}, status, headers)).source.searchPage(null))).retryAfter

  const reset = String(Date.parse('2026-12-09T10:30:00Z') / 1000)
  assert.equal(await retry(403, { 'x-ratelimit-reset': reset }), '2026-12-09T10:30:00Z')
  assert.equal(await retry(429, { 'retry-after': '90' }), '2026-12-09T10:01:30Z')
  assert.equal(
    await retry(429, { 'retry-after': '60', 'x-ratelimit-reset': reset }),
    '2026-12-09T10:01:00Z',
  )
  assert.equal(await retry(403, {}), '2026-12-09T10:15:00Z')
  const limited = fake(() => json({ errors: [{ type: 'RATE_LIMITED', message: 'slow' }] }))
  assert.equal((await failure(limited.source.searchPage(null))).retryAfter, '2026-12-09T10:15:00Z')
})

test('error messages never contain the token', async () => {
  const echo = fake(() => json({ errors: [{ message: `bad credential ${TOKEN} ${TOKEN}` }] }))
  await failure(echo.source.searchPage(null))
  const long = fake(() => json({ errors: [{ message: 'x'.repeat(480) + TOKEN }] }))
  const error = await failure(long.source.searchPage(null))
  assert.ok(!error.message.includes(TOKEN.slice(0, 8)))
  const thrown = fake(() => {
    throw new TypeError(`invalid header Bearer ${TOKEN}`)
  })
  await failure(thrown.source.searchPage(null))
  await failure(thrown.source.readmes(REPOS))
})

test('an empty token throws without calling fetch', async () => {
  let called = 0
  const source = new GraphQLSource('', (async () => {
    called++
    return json(SEARCH)
  }) as typeof fetch)
  await assert.rejects(source.searchPage(null), /GITHUB_TOKEN not set/)
  await assert.rejects(source.readmes(REPOS), /GITHUB_TOKEN not set/)
  assert.equal(called, 0)
})

test('repository search: the host is a quoted phrase in READMEs, forks left out', async () => {
  const search = { pageInfo: { hasNextPage: true, endCursor: 'c2' }, nodes: [{}] }
  const { source, calls } = fake(() => json({ data: { ...SEARCH.data, search } }))
  assert.deepEqual(await source.repoSearchPage('idle-agent-hub.llll-ll.com', 'c1'), {
    hasNextPage: true,
    endCursor: 'c2',
    nodes: [{}],
    rateRemaining: 4999,
    rateResetAt: '2026-12-09T11:00:00Z',
  })
  const body = JSON.parse(String(calls[0]!.init.body))
  assert.deepEqual(body.variables, {
    q: '"idle-agent-hub.llll-ll.com" in:readme is:public archived:false sort:updated-desc',
    first: 50,
    after: 'c1',
  })
  assert.match(body.query, /type: REPOSITORY/)
  assert.doesNotMatch(body.variables.q, /fork:/)
  await failure(fake(() => json({}, 500)).source.repoSearchPage('x.test', null))
})

test('open issues: unassigned open ones only, owner and name as variables', async () => {
  const meta = { databaseId: 11, name: 'secret-name-one' }
  const { source, calls } = fake(() =>
    json({
      data: { r0: { ...meta, issues: { nodes: [{ number: 1 }] } }, r1: null },
      errors: [{ type: 'NOT_FOUND', path: ['r1'], message: 'x' }],
    }),
  )
  assert.deepEqual(await source.openIssues(REPOS), [
    { repoId: 11, kind: 'found', repository: meta, issues: [{ number: 1 }] },
    { repoId: 12, kind: 'gone' },
  ])
  const { query, variables } = JSON.parse(String(calls[0]!.init.body))
  assert.ok(!query.includes('secret-name'))
  assert.equal(variables.n1, 'secret-name-two')
  assert.match(query, /issues\(first: 30, states: OPEN, filterBy: \{ assignee: null \}/)
  assert.match(query, /orderBy: \{ field: CREATED_AT, direction: DESC \}/)
})

test('open issues: an error under one alias fails that repository only', async () => {
  const { source } = fake(() =>
    json({
      data: { r0: { databaseId: 11, issues: null }, r1: { databaseId: 12 } },
      errors: [{ type: 'FORBIDDEN', path: ['r0', 'issues'], message: 'no' }],
    }),
  )
  assert.deepEqual(await source.openIssues(REPOS), [
    { repoId: 11, kind: 'error' },
    // Data without the issue list is not an empty list.
    { repoId: 12, kind: 'error' },
  ])
})

const rendered = (path: string, body: string) =>
  `<div id="readme" class="md" data-path="${path}"><article>${body}</article></div>`

test('rendered README: the HTML media type, the path it names, 404', async () => {
  const { source, calls } = fake(() => new Response(rendered('.github/README.md', '<p>x</p>')))
  assert.deepEqual(await source.renderedReadme('example-org', 'tool'), {
    kind: 'found',
    path: '.github/README.md',
    html: rendered('.github/README.md', '<p>x</p>'),
  })
  assert.equal(calls[0]!.url, 'https://api.github.com/repos/example-org/tool/readme')
  assert.equal(new Headers(calls[0]!.init.headers).get('Accept'), 'application/vnd.github.html')
  const none = fake(() => json({}, 404)).source
  assert.deepEqual(await none.renderedReadme('example-org', 'tool'), { kind: 'missing' })
})

test('rendered README: too long, unexpected or failing answers give no badge', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-09T10:00:00Z') })
  const ask = (respond: () => Response) =>
    fake(respond).source.renderedReadme('example-org', 'tool')
  const long = rendered('README.md', 'x'.repeat(524_288))
  assert.deepEqual(await ask(() => new Response(long)), { kind: 'too_large' })
  assert.equal((await failure(ask(() => new Response('<html>')))).retryAfter, undefined)
  assert.equal((await failure(ask(() => json({}, 502)))).retryAfter, undefined)
  assert.equal((await failure(ask(() => json({}, 403)))).retryAfter, undefined)
  const limited = await failure(ask(() => json({}, 429, { 'retry-after': '60' })))
  assert.equal(limited.retryAfter, '2026-12-09T10:01:00Z')
})
