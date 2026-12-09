import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BlockEntry } from '../src/db.ts'
import {
  decideAuthority,
  evaluateIssue,
  findMarkerEvent,
  findBadge,
  hasOptOut,
  mentionsSite,
} from '../src/markers.ts'
import { isOwner, isPositiveInt, isRepoName, sanitizeText } from '../src/text.ts'
import { issue, labeled, ORIGIN, unlabeled, type IssueSpec } from './helpers/data.ts'

const evaluate = (spec: Omit<IssueSpec, 'id'> = {}, blocklist: BlockEntry[] = []) =>
  evaluateIssue(issue({ id: 5, ...spec }), blocklist, new Map())

const reason = (result: ReturnType<typeof evaluate>) =>
  'reject' in result ? result.reject : 'accepted'

function authority(events: unknown[], association = 'NONE', author: string | null = 'reporter') {
  const result = decideAuthority(findMarkerEvent(events), author, association)
  return 'accept' in result ? result.accept : result.reject
}

test('4.2: no label event', () => {
  assert.equal(authority([]), 'no_label_event')
  assert.equal(authority([labeled('m', 'User', 'bug')]), 'no_label_event')
  assert.equal(authority([labeled('m'), unlabeled()]), 'no_label_event')
})

test('4.2: ghost actor and non-User actors', () => {
  assert.equal(authority([labeled(null)]), 'unknown_actor')
  for (const type of ['Bot', 'Mannequin', 'App', 'Organization']) {
    assert.equal(authority([labeled('x', type)], 'OWNER'), 'bot_actor', type)
  }
})

test('4.2: labelled by someone other than the author', () => {
  assert.equal(authority([labeled('maintainer-a')]), 'labeled_by_other')
})

test('4.2: self-labelled counts only for OWNER, MEMBER, COLLABORATOR', () => {
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    assert.equal(
      authority([labeled('reporter')], association),
      'labeled_by_maintainer_author',
      association,
    )
  }
  for (const association of ['CONTRIBUTOR', 'NONE', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', '']) {
    assert.equal(
      authority([labeled('reporter')], association),
      'self_labeled_non_maintainer',
      association,
    )
  }
  // Login case must not turn a self-label into "someone else".
  assert.equal(authority([labeled('Reporter')]), 'self_labeled_non_maintainer')
})

test('the latest standing label event decides', () => {
  const readded = [labeled('drive-by'), unlabeled(), labeled('maintainer-a')]
  assert.equal(findMarkerEvent(readded)?.actor?.login, 'maintainer-a')
  // A later self-label by an outsider must not inherit the earlier maintainer label.
  assert.equal(
    authority([labeled('maintainer-a'), unlabeled(), labeled('reporter')]),
    'self_labeled_non_maintainer',
  )
  // Removing another label does not cancel ours.
  assert.equal(authority([labeled('maintainer-a'), unlabeled('bug')]), 'labeled_by_other')
})

test('the label name is compared without case', () => {
  assert.equal(authority([labeled('m', 'User', 'Idle-Agent-Welcome')]), 'labeled_by_other')
  assert.equal(authority([labeled('m'), unlabeled('IDLE-AGENT-WELCOME')]), 'no_label_event')
  const result = evaluate({
    patch: { labels: { nodes: [{ name: 'IDLE-agent-welcome' }, { name: 'docs' }] } },
  })
  assert.ok('accept' in result)
  assert.equal(result.accept.task.labels_json, '["docs"]')
})

test('opt-out: positives', () => {
  for (const text of [
    'idle-agent-hub: no',
    'IDLE-AGENT-HUB:no',
    '- idle-agent-hub: no',
    '> idle-agent-hub: no',
    '* idle-agent-hub : no',
    '<!-- idle-agent-hub: no -->',
    '<!--idle-agent-hub:no-->',
    '# Title\r\n\r\nidle-agent-hub: no\r\n',
    '```\nidle-agent-hub: no\n```',
  ]) {
    assert.ok(hasOptOut(text), JSON.stringify(text))
  }
})

test('opt-out: a byte order mark before the first line does not defeat it', () => {
  assert.ok(hasOptOut('\uFEFFidle-agent-hub: no\n'))
})

test('opt-out: negatives', () => {
  for (const text of [
    'idle-agent-hub: nothing',
    'idle-agent-hub: now',
    'idle-agent-hub: no2',
    'idle-agent-hub: yes',
    'Write idle-agent-hub: no to opt out.',
    '| marker | `idle-agent-hub: no` |',
    '',
  ]) {
    assert.ok(!hasOptOut(text), JSON.stringify(text))
  }
})

/** An image as GitHub renders it: shown through its proxy, the real address kept aside. */
const shown = (url: string) =>
  `<img src="https://camo.githubusercontent.com/ab/cd" alt="w" data-canonical-src="${url}" style="max-width: 100%;">`

test('badge detection follows SITE_ORIGIN host', () => {
  assert.ok(findBadge(shown(`${ORIGIN}/badge.svg`), ORIGIN))
  assert.ok(findBadge(shown('http://Idle-Agent-Hub.llll-ll.com/Badge.svg'), ORIGIN))
  assert.ok(findBadge(`<img src="${ORIGIN}/badge.svg">`, ORIGIN))
  assert.ok(!findBadge(shown('https://example.com/badge.svg'), ORIGIN))
  assert.ok(!findBadge(shown(`${ORIGIN}/other.svg`), ORIGIN))
  // A relative address is a file in the repository, not our image.
  assert.ok(!findBadge('<img src="idle-agent-hub.llll-ll.com/badge.svg">', ORIGIN))
  assert.ok(findBadge(shown('http://localhost:8787/badge.svg'), 'http://localhost:8787'))
})

test('badge detection accepts exactly the five badge images', () => {
  const paths = ['badge.svg', ...['mint', 'silver', 'navy', 'orange'].map((m) => `badge/${m}.webp`)]
  for (const [i, path] of paths.entries()) {
    const badge = ['text', 'mint', 'silver', 'navy', 'orange'][i]
    const url = `${ORIGIN}/${path}`
    for (const html of [
      shown(url),
      shown(`${url}?v=2&amp;x=1#f`),
      `<p><a href="${ORIGIN}/" rel="nofollow">${shown(url)}</a></p>`,
    ]) {
      assert.equal(findBadge(html, ORIGIN), badge, html)
    }
  }
  const host = 'idle-agent-hub.llll-ll.com'
  for (const url of [
    'https://example.com/badge/mint.webp',
    `https://evil-${host}/badge/mint.webp`,
    `https://sub.${host}/badge.svg`,
    `https://${host}.example.com/badge.svg`,
    `https://example.com/${host}/badge.svg`,
    `https://example.com/?u=https://${host}/badge.svg`,
    `https://user@${host}/badge.svg`,
    `${ORIGIN}/badge/pink.webp`,
    `${ORIGIN}/badge/mint.png`,
    `${ORIGIN}/badge/mint.webp.exe`,
    `${ORIGIN}/badge.svg/x`,
    `${ORIGIN}/badge/../badge/mint.webp`,
    `${ORIGIN}/x/badge.svg`,
    `${ORIGIN}/badge/mint`,
    `${ORIGIN}/style.css`,
    `${ORIGIN}/`,
  ]) {
    assert.equal(findBadge(shown(url), ORIGIN), null, url)
  }
})

test('badge detection: only an <img> element counts, the first one wins', () => {
  const url = `${ORIGIN}/badge/mint.webp`
  // The shapes of GitHub's rendering for a badge that is not displayed.
  for (const html of [
    `<pre><code>![w](${url})\n</code></pre>`,
    `<pre><code>&lt;img src="${url}"&gt;\n</code></pre>`,
    `<p><code>multi ![w](${url}) line</code></p>`,
    `<p>!<a href="${url}" rel="nofollow">escaped</a></p>`,
    `<p><a href="${url}" rel="nofollow">${url}</a></p>`,
    `<img alt="&gt; src=&quot;${url}&quot;" src="https://camo.githubusercontent.com/x" data-canonical-src="https://example.com/b.png">`,
    `<img title="data-canonical-src=${url}" src="">`,
    `<picture><source srcset="https://camo.githubusercontent.com/x" data-canonical-src="${url}"></picture>`,
    // data-canonical-src says what is shown, whatever src is.
    `<img src="${url}" data-canonical-src="https://example.com/a.png">`,
  ]) {
    assert.equal(findBadge(html, ORIGIN), null, html)
  }
  assert.equal(findBadge(shown(`${ORIGIN}/badge/navy.webp`) + shown(url), ORIGIN), 'navy')
})

test('hostile input costs next to nothing', () => {
  const size = 500_000
  const fill = (unit: string) => unit.repeat(Math.ceil(size / unit.length))
  const inputs = [
    fill('`'),
    `<pre ${fill('a')}`,
    fill('<pre '),
    fill('<img '),
    `<img ${fill('a="')}`,
    `<img ${fill(' ')}>`,
    `<img ${fill(' a')}>`,
    fill('<!--'),
    fill('![]('),
    fill('\n'),
    fill('- '),
    `idle-agent-hub\n${fill('<!-- ')}`,
    `<!--${fill('\n')}idle-agent-hub`,
    `${fill('<!--\n')}idle-agent-hub`,
    `idle-agent-hub${fill(' ')}:`,
  ]
  for (const input of inputs) {
    const start = performance.now()
    findBadge(input, ORIGIN)
    hasOptOut(input)
    mentionsSite(input, ORIGIN)
    sanitizeText(input, 300)
    const took = performance.now() - start
    assert.ok(took < 500, `${JSON.stringify(input.slice(0, 40))}: ${took} ms`)
  }
})

test('a refused label says so, so that a badge listing survives; issue gates do not', () => {
  assert.deepEqual(evaluate({ patch: { labels: { nodes: [] } } }), {
    reject: 'label_missing',
    issueId: 5,
    labelOnly: true,
  })
  // An opt-out wins over the missing label: the task goes however it was listed.
  assert.deepEqual(evaluate({ patch: { labels: { nodes: [] }, body: 'idle-agent-hub: no' } }), {
    reject: 'issue_opt_out',
    issueId: 5,
  })
})

test('owner, name and number validation', () => {
  for (const owner of ['a', 'Example-Org', 'a'.repeat(39)]) assert.ok(isOwner(owner), owner)
  for (const owner of ['', '-a', 'a_b', 'a/b', 'a.b', 'a'.repeat(40), 'a\n', 'a b', 5, null]) {
    assert.ok(!isOwner(owner), String(owner))
  }
  for (const name of ['a', '.github', 'a_b.c-d', 'a'.repeat(100)]) assert.ok(isRepoName(name), name)
  for (const name of ['', '.', '..', 'a/b', 'a#1', 'a?x', 'a\n', 'a'.repeat(101), null]) {
    assert.ok(!isRepoName(name), String(name))
  }
  assert.ok(isPositiveInt(1))
  for (const n of [0, -1, 1.5, NaN, Infinity, 2 ** 53, '1']) assert.ok(!isPositiveInt(n), `${n}`)
})

test('sanitizeText removes control, bidi and zero-width characters', () => {
  const hidden = [
    0x00, 0x07, 0x1b, 0x1f, 0x7f, 0x85, 0x9f, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a,
    0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff,
  ]
  for (const code of hidden) {
    assert.equal(sanitizeText(`a${String.fromCharCode(code)}b`, 10), 'ab', code.toString(16))
  }
  assert.equal(sanitizeText('  a\n\tb\r\n   c  ', 50), 'a b c')
})

test('sanitizeText removes every format character and the tag block', () => {
  for (const code of [
    0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x180e, 0x2060, 0x2064, 0x3164, 0xfe00, 0xffa0, 0xe0000,
    0xe0001, 0xe0041, 0xe007f, 0xe0100, 0xe01ef,
  ]) {
    assert.equal(sanitizeText(`a${String.fromCodePoint(code)}b`, 10), 'ab', code.toString(16))
  }
  for (const title of [
    'Fix the README (日本語・中文・한국어)',
    'ドキュメントの「誤字」を直す。ﾊﾝｶｸ ㋿',
    '修复 繁體中文 說明；한글 자모 가 ㄱㄴㄷ',
    'Text and emoji presentation: ☂\uFE0E ☂\uFE0F',
    'إصلاح الخطأ ١٢٣ في الملف',
    'हिन्दी अनुवाद जोड़ें',
    'Café naïve: Ångström “quotes” … – — €',
    'Add ✔️ and 👍🏽 and 🇯🇵 support',
    'e\u0301 combining marks and 　 ideographic space',
  ]) {
    assert.equal(sanitizeText(title, 100), title.replace(/\s+/g, ' '), title)
  }
})

test('sanitizeText truncates without splitting a character', () => {
  assert.equal(sanitizeText('abcdef', 3), 'abc')
  assert.equal(sanitizeText('ab😀cd', 3), 'ab😀')
})

test('stored display fields are sanitised, truncated and limited', () => {
  const labels = ['idle-agent-welcome', '‮', 'x'.repeat(60), ...'abcdefghij']
  const result = evaluate({
    patch: { title: 'T'.repeat(400), labels: { nodes: labels.map((name) => ({ name })) } },
    repo: { primaryLanguage: { name: 'L'.repeat(50) } },
  })
  assert.ok('accept' in result)
  const stored = JSON.parse(result.accept.task.labels_json) as string[]
  assert.equal(result.accept.task.title.length, 300)
  assert.equal(stored.length, 8)
  assert.equal(stored[0], 'x'.repeat(50))
  assert.equal(result.accept.repo.primary_language?.length, 40)
})

test('every gate rejects with the issue id, so that a stored task is deleted', () => {
  const cases: [Omit<IssueSpec, 'id'>, string][] = [
    [{ patch: { state: 'CLOSED' } }, 'closed'],
    [{ patch: { locked: true } }, 'locked'],
    [{ repo: { isPrivate: true } }, 'private'],
    [{ repo: { isArchived: true } }, 'archived'],
    [{ repo: { isDisabled: true } }, 'disabled'],
    [{ patch: { body: 'x\n<!-- idle-agent-hub: no -->' } }, 'issue_opt_out'],
  ]
  for (const [spec, expected] of cases) {
    assert.deepEqual(evaluate(spec), { reject: expected, issueId: 5 })
  }
})

test('blocklist rejects by owner, repo and issue', () => {
  const entries: BlockEntry[] = [
    { kind: 'owner', value: 'example-org' },
    { kind: 'repo', value: 'example-org/tool' },
    { kind: 'issue', value: 'example-org/tool#5' },
  ]
  for (const entry of entries) {
    assert.equal(reason(evaluate({ owner: 'Example-Org' }, [entry])), 'blocked', entry.kind)
  }
  assert.equal(reason(evaluate({}, [{ kind: 'issue', value: 'example-org/tool#6' }])), 'accepted')
})

test('hostile or malformed node values are rejected as malformed', () => {
  const cases: Omit<IssueSpec, 'id'>[] = [
    { owner: 'evil/../x' },
    { name: '..' },
    { name: 'a"><script>' },
    { number: -1 },
    { repoId: 1.5 },
    { patch: { title: null } },
    { patch: { body: 42 } },
    { patch: { labels: null } },
    { patch: { labels: { nodes: [null] } } },
    { patch: { timelineItems: {} } },
    { patch: { author: 'reporter' } },
    { patch: { createdAt: 'soon' } },
    { repo: { owner: null } },
    { repo: { isPrivate: 'false' } },
  ]
  for (const spec of cases) assert.equal(reason(evaluate(spec)), 'malformed', JSON.stringify(spec))
  for (const node of [null, 3, [], {}, { __typename: 'PullRequest', databaseId: 1 }]) {
    assert.ok('reject' in evaluateIssue(node, [], new Map()), JSON.stringify(node))
  }
})

test('repo cap: 20 per repository, an issue seen twice counts once', () => {
  const sweep = new Map<number, Set<number>>()
  const run = (id: number) => reason(evaluateIssue(issue({ id }), [], sweep))
  for (let id = 1; id <= 20; id++) assert.equal(run(id), 'accepted')
  assert.equal(run(21), 'repo_cap')
  assert.equal(run(20), 'accepted')
  assert.equal(reason(evaluateIssue(issue({ id: 22, repoId: 2 }), [], sweep)), 'accepted')
})
