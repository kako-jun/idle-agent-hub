import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runCollector } from '../src/collector.ts'
import { dict } from '../src/i18n/index.ts'
import { bilingual, hasPair, pair, pick, resolve } from '../src/i18n/bilingual.ts'
import { rich } from '../src/i18n/rich.ts'
import { english, japanese } from './helpers/english.ts'
import { en } from '../src/i18n/en.ts'
import { ja } from '../src/i18n/ja.ts'
import { keepGroups, MAX_GROUP } from '../src/i18n/keep-groups.ts'
import { placeholders } from '../src/i18n/rich.ts'
import { app } from '../src/index.ts'
import { publicTemplate } from '../src/instruction.ts'
import { sanitizeText } from '../src/text.ts'
import { FakeSource, found, issue, ORIGIN } from './helpers/data.ts'
import { createTestDb } from './helpers/sqlite-d1.ts'

const env = (db = createTestDb()) => ({ DB: db, SITE_ORIGIN: ORIGIN })
const get = async (path: string, headers: Record<string, string> = {}, e = env(), method = 'GET') =>
  app.request(path, { headers, method, redirect: 'manual' }, e)

// ---- the dictionary ----

/** Every difference in shape between two dictionaries: keys, kinds, list lengths, placeholders. */
function shapeDifferences(a: unknown, b: unknown, path = ''): string[] {
  if (typeof a === 'string' && typeof b === 'string') {
    const left = placeholders(a).sort().join()
    const right = placeholders(b).sort().join()
    return left === right ? [] : [`${path}: placeholders {${left}} and {${right}}`]
  }
  if (typeof a === 'function' && typeof b === 'function') {
    // Called with marker arguments: both give text, and the text uses every argument (a text that
    // ignores one is a text that lost a piece of information). Not needing the argument is on purpose
    // only where Japanese has no plural: the screen-reader word of the comment count.
    const markers = ['M0x', 'M1x']
    const out: string[] = []
    for (const [name, fn] of [
      ['en', a],
      ['ja', b],
    ] as const) {
      const text = (fn as (...values: unknown[]) => unknown)(...markers.slice(0, fn.length))
      if (typeof text !== 'string') {
        out.push(`${path} (${name}): does not give text`)
        continue
      }
      if (path.endsWith('.commentsSr')) continue
      // (the second argument of the list heading only chooses between two texts)
      const used = path.endsWith('.list.heading') ? 1 : fn.length
      for (const marker of markers.slice(0, used)) {
        if (!text.includes(marker))
          out.push(`${path} (${name}): does not use its argument ${marker}`)
      }
    }
    if (a.length !== b.length && !path.endsWith('.commentsSr'))
      out.push(`${path}: ${a.length} and ${b.length} arguments`)
    return out
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return [`${path}: ${a.length} items and ${b.length} items`]
    return a.flatMap((item, at) => shapeDifferences(item, b[at], `${path}[${at}]`))
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a)) {
    const left = Object.keys(a).sort()
    const right = Object.keys(b).sort()
    const out: string[] = []
    for (const key of left) if (!right.includes(key)) out.push(`${path}.${key}: missing in ja`)
    for (const key of right) if (!left.includes(key)) out.push(`${path}.${key}: extra in ja`)
    for (const key of left.filter((k) => right.includes(k))) {
      out.push(
        ...shapeDifferences(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
          `${path}.${key}`,
        ),
      )
    }
    return out
  }
  return [`${path}: different kinds (${typeof a} and ${typeof b})`]
}

test('the Japanese dictionary has the keys, list lengths and parts of the English one', () => {
  assert.deepEqual(shapeDifferences(en, ja), [])
  // The check itself sees the three kinds of mistake.
  const missing = { ...ja, hero: { ...ja.hero, tagline: undefined } }
  const shorter = { ...ja, who: { ...ja.who, owners: { ...ja.who.owners, items: [] } } }
  const extra = { ...ja, surplus: 'x' }
  assert.notDeepEqual(shapeDifferences(en, missing), [])
  assert.notDeepEqual(shapeDifferences(en, shorter), [])
  assert.notDeepEqual(shapeDifferences(en, extra), [])
})

test('Who is it for? has the same number of items in both columns, in both languages', () => {
  for (const lang of ['en', 'ja'] as const) {
    const who = dict(lang).who
    assert.equal(who.maintainers.items.length, 3, lang)
    assert.equal(who.owners.items.length, who.maintainers.items.length, lang)
  }
})

test('every Japanese text has Japanese in it, except the names that stay as they are', () => {
  const stays = new Set(['en', 'JSON API', 'MIT'])
  const walk = (value: unknown, path: string): string[] => {
    if (typeof value === 'string') {
      return value === '' || stays.has(value) || /[぀-ヿ一-鿿]/.test(value)
        ? []
        : [`${path}: ${value}`]
    }
    if (Array.isArray(value)) return value.flatMap((item, at) => walk(item, `${path}[${at}]`))
    if (value && typeof value === 'object') {
      return Object.entries(value).flatMap(([key, item]) => walk(item, `${path}.${key}`))
    }
    return []
  }
  // Language names, the site name and the English cards of the language switch are on purpose.
  const skip = new Set(['language'])
  const found = Object.entries(ja).flatMap(([key, value]) =>
    skip.has(key) ? [] : walk(value, key),
  )
  assert.deepEqual(
    found.filter((line) => !/homeTitle|\.api:|\.en:/.test(line)),
    [],
  )
})

// ---- both languages in one page ----

test('pair and pick: equal texts stay plain, a pair gives each language its half', () => {
  assert.equal(pair('Tasks', 'Tasks'), 'Tasks')
  assert.equal(pair('', ''), '')
  const both = pair('Hello', 'こんにちは')
  assert.ok(hasPair(both) && !hasPair('Hello'))
  assert.equal(pick(both, 'en'), 'Hello')
  assert.equal(pick(both, 'ja'), 'こんにちは')
  assert.equal(pick(`a ${both} b ${both}`, 'ja'), 'a こんにちは b こんにちは')
})

test('the dictionary of the page: texts, lists and functions are pairs; functions take pairs', () => {
  assert.equal(pick(bilingual.hero.tagline, 'en'), en.hero.tagline)
  assert.equal(pick(bilingual.hero.tagline, 'ja'), ja.hero.tagline)
  assert.equal(bilingual.who.maintainers.items.length, 3)
  assert.equal(pick(bilingual.list.heading(3, false), 'en'), 'Tasks (3)')
  assert.equal(pick(bilingual.list.heading(3, false), 'ja'), 'タスク（3件）')
  // An argument that is a pair is read in the language of the call (no pair inside a pair).
  const shown = bilingual.task.labelled(bilingual.ago.days(2))
  assert.equal(pick(shown, 'en'), 'labelled 2 days ago')
  assert.ok(pick(shown, 'ja').includes('2日前'))
  assert.ok(!/[\uE000-\uE002]/.test(pick(shown, 'en') + pick(shown, 'ja')))
})

test('rich: the parts are read in the language of each half', () => {
  const text = String(
    rich(bilingual.task.claimTaken, { who: '<b>x</b>', ago: bilingual.ago.days(1) }),
  )
  const page = resolve(text)
  assert.match(page, /<span class="l-en">Taken by &lt;b&gt;x&lt;\/b&gt; · 1 day ago<\/span>/)
  assert.match(page, /<span class="l-ja" lang="ja">[^<]*1日前[^<]*<\/span>/)
})

test('resolve: text becomes two spans, an attribute keeps English and carries the Japanese', () => {
  const page = resolve(
    `<h2>${pair('Hello', 'こんにちは')}</h2><img alt="${pair('A cat', '猫')}" src="/a.webp"><p>plain</p>`,
  )
  assert.equal(
    page,
    '<h2><span class="l-en">Hello</span><span class="l-ja" lang="ja">こんにちは</span></h2>' +
      '<img data-i18n alt="A cat" data-ja-alt="猫" src="/a.webp"><p>plain</p>',
  )
  assert.equal(resolve('<p>nothing</p>'), '<p>nothing</p>')
})

test('english() and japanese() give back the page as one language reads it', () => {
  const page = resolve(
    `<title data-ja="x">y</title><p aria-label="${pair('Go', '行く')}">${pair('Hello <b>', 'は<i>じ</i>め')}</p>`,
  )
  assert.equal(english(page), '<title>y</title><p aria-label="Go">Hello <b></p>')
  assert.equal(japanese(page), '<title>x</title><p aria-label="行く">は<i>じ</i>め</p>')
})

test('every page is the same HTML for every request, English at first: no Vary, no cookie', async () => {
  for (const path of ['/', '/terms']) {
    const plain = await get(path)
    for (const headers of [
      { 'Accept-Language': 'ja-JP,ja;q=0.9' },
      { Cookie: 'lang=ja' },
      { 'Accept-Language': 'en' },
    ] as Record<string, string>[]) {
      const response = await get(path, headers)
      assert.equal(response.status, 200, path)
      assert.equal(response.headers.get('Cache-Control'), 'public, max-age=60')
      assert.equal(response.headers.get('Vary'), null)
      assert.equal(response.headers.get('Set-Cookie'), null)
      assert.equal(await response.text(), await plain.clone().text(), path)
    }
    assert.match(await plain.text(), /<html lang="en" data-color-mode="auto">/)
  }
})

test('the head has no hreflang or og:locale: there is one address; the title has its Japanese', async () => {
  const home = await (await get('/')).text()
  const terms = await (await get('/terms')).text()
  for (const html of [home, terms]) {
    const head = html.slice(0, html.indexOf('</head>'))
    assert.ok(!/hreflang|og:locale/.test(head))
    assert.match(head, /<meta name="description" content="[^"]{20,}"/)
  }
  assert.ok(home.includes(`<link rel="canonical" href="${ORIGIN}/" />`))
  assert.ok(terms.includes(`<link rel="canonical" href="${ORIGIN}/terms" />`))
  assert.match(home, /<title data-ja="idle-agent-hub">idle-agent-hub<\/title>/)
  assert.match(
    terms,
    /<title data-ja="規約とプライバシー - idle-agent-hub">Terms &amp; privacy - idle-agent-hub<\/title>/,
  )
})

test('the old /ja/ pages are moved for good to the English addresses, with the query', async () => {
  for (const [from, to] of [
    ['/ja', '/'],
    ['/ja/', '/'],
    ['/ja/terms', '/terms'],
    ['/ja/terms/', '/terms'],
    ['/ja/?a=1', '/?a=1'],
    ['/ja/terms?lang=ja', '/terms?lang=ja'],
    ['/terms/', '/terms'],
    ['/terms/?x=1', '/terms?x=1'],
    ['/ja/nope', '/nope'],
  ] as const) {
    const response = await get(from)
    assert.equal(response.status, 301, from)
    assert.equal(response.headers.get('Location'), to, from)
  }
  assert.equal((await get('/jam')).status, 404)
  assert.equal((await get('/nope/')).status, 404)
})

test('the API, graphs, skill files and unknown paths are never redirected or translated', async () => {
  for (const path of [
    '/api/tasks.json',
    '/graph/nobody.svg',
    '/skill.txt',
    '/skill/SKILL.md',
    '/badge.svg',
    '/style.css',
    '/nope',
  ]) {
    const response = await get(path, { 'Accept-Language': 'ja' })
    assert.ok(response.status !== 301 && response.status !== 302, path)
    assert.equal(response.headers.get('Location'), null, path)
    assert.equal(response.headers.get('Set-Cookie'), null, path)
  }
  assert.equal((await get('/skill.txt')).status, 200)
  assert.equal((await get('/api/tasks.json')).status, 200)
  // A POST to a page is not a page view.
  assert.equal((await get('/', {}, env(), 'POST')).status, 404)
})

async function withTasks() {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 }), issue({ id: 2 })])
  source.readmeFor = () => found(`![w](${ORIGIN}/badge.svg)`)
  await runCollector(db, source, new Date(), { siteOrigin: ORIGIN })
  return env(db)
}

const unescape = (text: string) =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')

test('the top page read in Japanese: same structure, Japanese words, the prompts and the instruction stay English', async () => {
  const raw = await (await get('/', {}, await withTasks())).text()
  const [en, jp] = [english(raw), japanese(raw)]
  // The same headings, lists and cards, in the same number.
  for (const tag of [
    '<h2',
    '<h3',
    '<li class="task"',
    '<li class="flow"',
    '<details',
    '<pre',
    '<section',
  ]) {
    assert.equal(jp.split(tag).length, en.split(tag).length, tag)
  }
  for (const word of [
    'どんな人のためのもの？',
    'しくみ',
    'タスク（2件）',
    '1 頼む',
    '2 引き受ける',
    '3 マージする',
  ]) {
    assert.ok(jp.includes(word), word)
  }
  assert.ok(en.includes('<h2>Tasks (2)</h2>'))
  // No Japanese in the English reading of the page (but the language names and the terms summary).
  assert.ok(!/[ぁ-ん]/.test(en.replace(/日本語/g, '')))
  // The instruction and the prompt examples are the English ones, and a Japanese line says why.
  assert.equal(unescape(jp).split(publicTemplate(ORIGIN)).length - 1, 1)
  assert.ok(jp.includes('Please make my open issue &lt;issue URL&gt;'))
  assert.ok(jp.includes('Do not merge, approve, comment or push.'))
  assert.ok(jp.includes('Read https://idle-agent-hub.llll-ll.com/skill/SKILL.md'))
  assert.ok(unescape(jp).includes('gh label create idle-agent-welcome'))
  // The notes about the English prompts exist in the page and only a Japanese reader sees them.
  assert.equal(raw.split('class="english-note only-ja"').length - 1, 3 + 1 + 2)
  // GitHub's own text is not translated.
  assert.ok(jp.includes('Task 1') && jp.includes('example-org/tool #1'))
  // The words app.js shows are in the page, in the language of the reader.
  assert.match(jp, /data-copy-instruction="指示文をコピー"/)
  assert.match(en, /data-copy-instruction="Copy instruction"/)
  // "Browser language" is in the language of the page; the two languages are never translated.
  assert.match(jp, /<span>ブラウザの言語<\/span>/)
  assert.match(en, /<span>Browser language<\/span>/)
  for (const html of [en, jp]) {
    assert.match(html, /<span lang="en">English<\/span>/)
    assert.match(html, /<span lang="ja">日本語<\/span>/)
  }
})

test('the terms page: English text with the Japanese summary, or the whole Japanese text', async () => {
  const raw = await (await get('/terms')).text()
  const [en, jp] = [english(raw), japanese(raw)]
  assert.equal(en.split('<section').length, 8) // six sections and the Japanese summary
  assert.ok(en.includes('href="#ja"') && en.includes('id="ja"'))
  assert.match(jp, /参考訳です。英語版と食い違うときは、英語版が優先されます。/)
  assert.ok(raw.includes('class="muted only-ja"'))
  // The summary and its link are English-only (hidden by CSS for Japanese readers).
  assert.ok(raw.includes('<section id="ja" lang="ja" class="only-en">'))
  assert.ok(raw.includes('<a class="only-en" href="#ja">'))
  // Browser storage, not a cookie.
  assert.match(en, /It sets no cookies\./)
  assert.match(jp, /cookie は使いません。言語と外観の切り替えで/)
  assert.match(en, /local storage, under the keys <code>lang<\/code> and <code>color-mode<\/code>/)
})

test('the 404 page is in both languages and has no canonical link', async () => {
  const response = await get('/nope')
  assert.equal(response.status, 404)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  const raw = await response.text()
  assert.match(english(raw), /Page not found/)
  assert.match(japanese(raw), /ページが見つかりません/)
  assert.match(raw, /<html lang="en"/)
  assert.ok(!raw.includes('rel="canonical"'))
  assert.match(raw, /<a href="\/">/)
})

test('every page has the language switch, three radio items and no language links in the footer', async () => {
  for (const path of ['/', '/terms', '/nope']) {
    const html = await (await get(path)).text()
    assert.ok(html.includes('id="lang-switch"'), path)
    assert.match(html, /<button[^>]*id="lang-button"[^>]*aria-haspopup="menu"[^>]*hidden/, path)
    assert.match(html, /<div[^>]*id="lang-menu"[^>]*hidden>/, path)
    assert.deepEqual(
      [...html.matchAll(/data-lang="(\w+)"/g)].map((m) => m[1]),
      ['auto', 'en', 'ja'],
      path,
    )
    assert.ok(!html.includes('footer-lang'), path)
    assert.ok(!/\?lang=|href="\/ja/.test(html), path)
  }
})

test('Japanese task cards: times, sizes, claims and graphs are in Japanese', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.readmeFor = () => found(`![w](${ORIGIN}/badge.svg)`)
  await runCollector(db, source, new Date(), { siteOrigin: ORIGIN })
  const html = japanese(await (await get('/', {}, env(db))).text())
  assert.match(html, /\d+日前にラベルが付きました/)
  assert.match(html, /<button[^>]*data-url="[^"]*issues\/1"[^>]*>\s*指示文をコピー\s*<\/button>/)
  assert.ok(html.includes('課題を開く'))
  assert.ok(html.includes('（新しいタブで開きます）'))
  assert.ok(!html.includes('(opens in a new tab)'))
  assert.ok(html.includes('<span class="visually-hidden">スター </span>'))
})

test('the strict CSP, no inline script, and lang.js loaded in <head> before the first paint', async () => {
  const csp =
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; " +
    "form-action 'none'; frame-ancestors 'none'; object-src 'none'"
  for (const path of ['/', '/terms', '/nope']) {
    const response = await get(path)
    assert.equal(response.headers.get('Content-Security-Policy'), csp, path)
    const html = await response.text()
    assert.ok(!/<script(?![^>]*\ssrc=)/.test(html), path)
    assert.ok(!/<style|\sstyle=|<form|\son\w+="/.test(html), path)
    const head = html.slice(0, html.indexOf('</head>'))
    assert.ok(head.indexOf('<script src="/theme.js">') < head.indexOf('<script src="/lang.js">'))
    assert.ok(head.includes('<script src="/lang.js"></script>'), 'blocking: no defer or async')
  }
})

// ---- the scripts ----

type Listener = (event?: unknown) => unknown

/** A page-like world for lang.js: the elements it touches, a storage, and the browser's language. */
async function langWorld(options: {
  stored?: string | null
  languages?: string[]
  storageBroken?: boolean
}) {
  const { readFileSync } = await import('node:fs')
  const { runInNewContext } = await import('node:vm')
  const source = readFileSync(new URL('../public/lang.js', import.meta.url), 'utf8')
  const store = new Map<string, string>()
  if (options.stored) store.set('lang', options.stored)
  const listeners: Record<string, Listener[]> = {}
  const clicks: Record<string, Listener> = {}
  const attrs = new Map<string, string>([
    ['alt', 'A cat'],
    ['data-ja-alt', '猫'],
  ])
  const picture = {
    get attributes() {
      return [...attrs].map(([name, value]) => ({ name, value }))
    },
    getAttribute: (name: string) => attrs.get(name) ?? null,
    setAttribute: (name: string, value: string) => attrs.set(name, value),
  }
  const title = {
    textContent: 'Terms',
    attributes: [] as unknown[],
    getAttribute: () => '規約',
  }
  const items = ['auto', 'en', 'ja'].map((lang) => {
    const state = { checked: 'false' }
    return {
      dataset: { lang },
      state,
      setAttribute: (_: string, value: string) => (state.checked = value),
      getAttribute: () => state.checked,
      addEventListener: (type: string, listener: Listener) => {
        if (type === 'click') clicks[lang] = listener
      },
      focus() {},
    }
  })
  const button = {
    hidden: true,
    setAttribute() {},
    addEventListener() {},
    focus() {},
    contains: () => false,
  }
  const menu = {
    hidden: true,
    querySelectorAll: () => items,
    addEventListener() {},
    contains: () => false,
  }
  const html = { dataset: {} as Record<string, string>, lang: 'en' }
  const document = {
    readyState: 'loading',
    documentElement: html,
    getElementById: (id: string) => ({ 'lang-button': button, 'lang-menu': menu })[id] ?? null,
    querySelectorAll: (selector: string) => (selector === '[data-i18n]' ? [picture] : []),
    querySelector: (selector: string) => (selector === 'title[data-ja]' ? title : null),
    addEventListener: (type: string, listener: Listener) => (listeners[type] ??= []).push(listener),
  }
  const localStorage = {
    getItem: (key: string) => {
      if (options.storageBroken) throw new Error('blocked')
      return store.get(key) ?? null
    },
    setItem: (key: string, value: string) => {
      if (options.storageBroken) throw new Error('blocked')
      store.set(key, value)
    },
    removeItem: (key: string) => {
      if (options.storageBroken) throw new Error('blocked')
      store.delete(key)
    },
  }
  const navigator = { languages: options.languages ?? ['en-US'], language: 'en-US' }
  const window = { addEventListener() {} }
  runInNewContext(source, { document, localStorage, navigator, window })
  const loaded = () => {
    document.readyState = 'interactive'
    for (const listener of listeners.DOMContentLoaded ?? []) listener()
  }
  return { html, picture, title, items, clicks, store, loaded, menu, button }
}

test('lang.js: the saved choice first; without one only a Japanese first language gives Japanese', async () => {
  for (const [stored, languages, want] of [
    [null, ['ja-JP', 'en'], 'ja'],
    [null, ['ja'], 'ja'],
    [null, ['en-US', 'ja'], 'en'],
    [null, ['fr'], 'en'],
    [null, [], 'en'],
    ['en', ['ja-JP'], 'en'],
    ['ja', ['en-US'], 'ja'],
    ['bogus', ['ja'], 'ja'],
  ] as const) {
    const world = await langWorld({ stored, languages: [...languages] })
    // Set while <head> is read, before anything of the body exists.
    assert.equal(world.html.dataset.lang, want, `${stored} ${languages}`)
    assert.equal(world.html.lang, want)
  }
})

test('lang.js: attributes and the title carry the Japanese, and English comes back', async () => {
  const world = await langWorld({ languages: ['ja-JP'] })
  world.loaded()
  assert.equal(world.picture.getAttribute('alt'), '猫')
  assert.equal(world.title.textContent, '規約')
  // Choosing English saves it and puts the English back; no page load.
  world.clicks.en!()
  assert.equal(world.store.get('lang'), 'en')
  assert.equal(world.html.dataset.lang, 'en')
  assert.equal(world.picture.getAttribute('alt'), 'A cat')
  assert.equal(world.title.textContent, 'Terms')
  world.clicks.ja!()
  assert.equal(world.store.get('lang'), 'ja')
  assert.equal(world.picture.getAttribute('alt'), '猫')
  // "Browser language" removes the saved value and follows the browser again.
  world.clicks.auto!()
  assert.equal(world.store.has('lang'), false)
  assert.equal(world.html.dataset.lang, 'ja')
  assert.equal(world.items.find((i) => i.state.checked === 'true')?.dataset.lang, 'auto')
  assert.equal(world.menu.hidden, true)
})

test('lang.js: with storage blocked the choice lasts for the page; it does not throw', async () => {
  const world = await langWorld({ languages: ['en-US'], storageBroken: true })
  world.loaded()
  world.clicks.ja!()
  assert.equal(world.html.dataset.lang, 'ja')
  world.clicks.auto!()
  assert.equal(world.html.dataset.lang, 'en')
})

test('lang.js and theme.js can be loaded on one page (classic scripts share their top-level names)', async () => {
  const { readFileSync } = await import('node:fs')
  const { createContext, runInContext } = await import('node:vm')
  const read = (name: string) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8')
  const listeners: Record<string, unknown> = {}
  const context = createContext({
    document: {
      readyState: 'loading',
      documentElement: { dataset: {} },
      addEventListener: (type: string, listener: unknown) => (listeners[type] = listener),
      getElementById: () => null,
    },
    localStorage: { getItem: () => null },
    navigator: { languages: ['en'] },
    window: { addEventListener() {} },
    matchMedia: () => ({ matches: true, addEventListener() {} }),
  })
  runInContext(read('theme.js'), context)
  runInContext(read('lang.js'), context)
  assert.ok(listeners.DOMContentLoaded)
})

// ---- keepGroups: bracketed groups stay on one line ----

const keep = (text: string) => String(keepGroups(text))

test('keepGroups: a group and the particle after it are wrapped, other text is escaped', () => {
  assert.equal(keep('a（b）が c'), 'a<span class="keep">（b）が</span> c')
  assert.equal(keep('a（b）C'), 'a<span class="keep">（b）</span>C')
  assert.equal(keep('x<y>&（<z>）'), 'x&lt;y&gt;&amp;<span class="keep">（&lt;z&gt;）</span>')
})

test('keepGroups: text without a group, an empty text, and stray brackets stay plain', () => {
  assert.equal(keep(''), '')
  assert.equal(keep('abc'), 'abc')
  assert.equal(keep('a（b'), 'a（b')
  assert.equal(keep('a）b'), 'a）b')
})

test('keepGroups: nested brackets are one outer group', () => {
  assert.equal(keep('（a（b）c）が e'), '<span class="keep">（a（b）c）が</span> e')
  assert.equal(keep('（a（b）c'), '（a（b）c'.replace('（b）', '<span class="keep">（b）</span>'))
})

test('keepGroups: a group longer than MAX_GROUP is left to wrap normally', () => {
  const inner = 'あ'.repeat(MAX_GROUP - 2)
  assert.ok(keep(`（${inner}）`).includes('class="keep"'))
  assert.ok(!keep(`（${inner}あ）`).includes('class="keep"'))
})

test('home: the hero brackets are kept whole in the Japanese half, the English half has no such span', async () => {
  const raw = await (await get('/')).text()
  assert.match(japanese(raw), /<span class="keep">（プロジェクトを管理している人）が<\/span>/)
  assert.ok(!english(raw).includes('class="keep"'))
})

test('keepGroups: a text in both languages keeps the groups in the Japanese half only', () => {
  const text = String(keepGroups(pair('A <b> (c)', 'あ（い）が う')))
  assert.equal(
    resolve(text),
    '<span class="l-en">A &lt;b&gt; (c)</span><span class="l-ja" lang="ja">あ<span class="keep">（い）が</span> う</span>',
  )
})

// ---- text from outside never breaks the page or the redirect ----

const MARKERS = ''

test('resolve: markers that are not a whole pair are dropped, never thrown on, never looped on', () => {
  for (const text of [
    MARKERS,
    '',
    '',
    '',
    'a',
    'ab',
    'ab',
    'ab',
    '<p title="a"></p>',
    '<p ',
    '',
  ]) {
    const out = resolve(`<p>${text}</p>`)
    assert.ok(!/[-]/.test(out), JSON.stringify(text))
  }
  assert.equal(resolve('<p>xy</p>'), '<p>xy</p>')
})

test('a title, label, excerpt and quote with the marker characters: the page is 200 and stays whole', async () => {
  const db = createTestDb()
  const bad = (text: string) => `${MARKERS}${text}${MARKERS}`
  const source = new FakeSource([
    { ...issue({ id: 1 }), title: bad('Evil title') },
    issue({ id: 2 }),
  ])
  source.readmeFor = () => found(`![w](${ORIGIN}/badge.svg)`)
  await runCollector(db, source, new Date(), { siteOrigin: ORIGIN })
  const response = await get('/', {}, env(db))
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.ok(!/[-]/.test(html))
  assert.ok(html.includes('Evil title'))
  assert.equal(sanitizeText(bad('x'), 50), 'x')
  // Directly in the renderer (a stored value from before the fix): still no error, no marker.
  const { homePage } = await import('../src/render/home.ts')
  const tasks = (await import('../src/db.ts')).listVisibleTasks
  const list = await tasks(db, new Date())
  list[0]!.title = bad('Direct') + pair('A', 'B')
  list[0]!.excerpt = bad('excerpt')
  const page = await homePage({ tasks: list, lastRun: null, siteOrigin: ORIGIN, now: new Date() })
  assert.ok(!/[-]/.test(String(page)))
})

test('/ja/ redirects always lead to an absolute path on this site', async () => {
  for (const [from, to] of [
    ['/ja//evil.example', '/evil.example'],
    ['/ja///evil.example/x', '/evil.example/x'],
    ['/ja/\\evil.example', '/evil.example'],
    ['/ja/\\\\evil.example', '/evil.example'],
    ['/ja//\\/evil.example?x=1', '/evil.example?x=1'],
    ['/ja/%2f%2fevil.example', '/%2f%2fevil.example'],
    ['/ja/%5cevil.example', '/%5cevil.example'],
    ['/ja/%09//evil.example', '/%09//evil.example'],
    ['/ja//', '/'],
  ] as const) {
    const response = await get(from)
    assert.equal(response.status, 301, from)
    const location = response.headers.get('Location')!
    assert.equal(location, to, from)
    assert.match(location, /^\/(?![/\\])|^\/$/, from)
  }
})

test('resolve is linear and gives the output of the simple form for any mix of markers', async () => {
  const { referenceResolve } = await import('./helpers/resolve-reference.ts')
  const [E, J, D] = ['', '', '']
  const pieces = [E, J, D, '<', '>', 'a', ' ', '<p x="', '">', `${E}x${J}y${D}`, '</p>', '"']
  // Small mixes, exhaustively by seed: same output as the simple form.
  let seed = 12345
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648)
  for (let n = 0; n < 3000; n++) {
    const length = next() % 14
    let page = ''
    for (let i = 0; i < length; i++) page += pieces[next() % pieces.length]
    assert.equal(resolve(page), referenceResolve(page), JSON.stringify(page))
  }
  const ok = `<p title="${pair('A', 'B')}">${pair('x', 'y')} ${pair('<b>1</b>', '<i>2</i>')}</p>`
  assert.equal(resolve(ok), referenceResolve(ok))
  // Large inputs finish quickly (the simple form takes about a minute for 200000).
  const N = 200000
  for (const page of [
    E.repeat(N),
    J.repeat(N),
    D.repeat(N),
    (E + J).repeat(N / 2),
    (E + J + D).repeat(N / 3),
    E.repeat(N / 2) + J + D.repeat(N / 2),
    `${E}a${E}b`.repeat(N / 4) + J,
    '<'.repeat(N),
    `<p>${E.repeat(N)}`,
    `<p x="${E.repeat(N)}">`,
    '<p>'.repeat(N / 4) + E,
  ]) {
    const started = performance.now()
    const out = resolve(`<p>${page}</p>`)
    assert.ok(performance.now() - started < 1000, `${page.slice(0, 8)} took too long`)
    assert.ok(!/[-]/.test(out))
  }
  // Large and still the same output as the simple form, where that form is fast enough.
  for (const page of [
    (E + J + D).repeat(300),
    E.repeat(500) + J + D.repeat(500),
    (E + J).repeat(400),
  ]) {
    assert.equal(resolve(page), referenceResolve(page))
  }
})

test('every redirect from /ja/ starts with one slash and has no backslash, control character or space', async () => {
  for (const from of [
    '/ja//evil.example',
    '/ja/\\evil',
    '/ja/%09//evil.example',
    '/ja/%0a//evil.example',
    '/ja/%20//evil.example',
    '/ja/%5c%5cevil',
    '/ja/./\\//evil',
    '/ja/\t//evil',
  ]) {
    const response = await get(from)
    assert.equal(response.status, 301, from)
    const location = response.headers.get('Location')!
    assert.match(location, /^\/(?![/\\])/, from)
    assert.ok(!/[\\\u0000- \u007f]/.test(location), from)
  }
})
