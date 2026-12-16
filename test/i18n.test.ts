import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runCollector } from '../src/collector.ts'
import { dict } from '../src/i18n/index.ts'
import { en } from '../src/i18n/en.ts'
import { ja } from '../src/i18n/ja.ts'
import {
  chooseLang,
  langOfPath,
  pagePaths,
  parseAcceptLanguage,
  parseLangCookie,
} from '../src/i18n/lang.ts'
import { keepGroups, MAX_GROUP } from '../src/i18n/keep-groups.ts'
import { placeholders } from '../src/i18n/rich.ts'
import { app } from '../src/index.ts'
import { publicTemplate } from '../src/instruction.ts'
import { FakeSource, found, issue, ORIGIN } from './helpers/data.ts'
import { createTestDb } from './helpers/sqlite-d1.ts'

const env = (db = createTestDb()) => ({ DB: db, SITE_ORIGIN: ORIGIN })
const get = async (path: string, headers: Record<string, string> = {}, e = env(), method = 'GET') =>
  app.request(path, { headers, method, redirect: 'manual' }, e)
const JA = { 'Accept-Language': 'ja' }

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
  const skip = new Set(['htmlLang', 'ogLocale', 'language'])
  const found = Object.entries(ja).flatMap(([key, value]) =>
    skip.has(key) ? [] : walk(value, key),
  )
  assert.deepEqual(
    found.filter((line) => !/homeTitle|\.api:|\.en:/.test(line)),
    [],
  )
})

// ---- negotiating the language ----

test('Accept-Language: the highest q of ours wins, ja-JP counts, bad input is ignored', () => {
  const ja = 'ja'
  assert.equal(parseAcceptLanguage('ja'), ja)
  assert.equal(parseAcceptLanguage('ja-JP'), ja)
  assert.equal(parseAcceptLanguage('JA-jp,en;q=0.5'), ja)
  assert.equal(parseAcceptLanguage('ja,en-US;q=0.9,en;q=0.8'), ja)
  assert.equal(parseAcceptLanguage('en-US,en;q=0.9,ja;q=0.8'), 'en')
  assert.equal(parseAcceptLanguage('en;q=0.4, ja;q=0.6'), ja)
  assert.equal(parseAcceptLanguage('fr, ja;q=0.5'), ja)
  assert.equal(parseAcceptLanguage('ja;q=0, en'), 'en')
  assert.equal(parseAcceptLanguage('en;q=.4, ja;q=.6'), ja) // ".5" without the leading zero
  assert.equal(parseAcceptLanguage('ja;q=.0, en'), 'en')
  assert.equal(parseAcceptLanguage('ja; q=0.8, en; q=0.8'), ja) // equal q: the earlier one
  assert.equal(parseAcceptLanguage('en, ja'), 'en')
  assert.equal(parseAcceptLanguage('*'), null)
  assert.equal(parseAcceptLanguage('fr-CA, de;q=0.8'), null)
  assert.equal(parseAcceptLanguage(''), null)
  assert.equal(parseAcceptLanguage(null), null)
  assert.equal(parseAcceptLanguage(undefined), null)
  for (const bad of ['ja;q=abc', 'ja;q=2', 'ja;q=-1', ';;;', 'ja;q=', '<script>', 'ja;q=0.12345']) {
    assert.equal(parseAcceptLanguage(bad), null, bad)
  }
  assert.equal(parseAcceptLanguage('ja;q=abc, en'), 'en')
  assert.equal(parseAcceptLanguage(`ja,${'x'.repeat(2000)}`), null)
})

test('the lang cookie: only en and ja count, and it always beats the header', () => {
  assert.equal(parseLangCookie('lang=ja'), 'ja')
  assert.equal(parseLangCookie('a=b; lang=en; c=d'), 'en')
  assert.equal(parseLangCookie('lang=fr'), null)
  assert.equal(parseLangCookie('xlang=ja'), null)
  assert.equal(parseLangCookie(''), null)
  assert.equal(chooseLang('lang=en', 'ja'), 'en')
  assert.equal(chooseLang('lang=ja', 'en'), 'ja')
  assert.equal(chooseLang('lang=ja', null), 'ja')
  assert.equal(chooseLang('lang=bogus', 'ja'), 'ja')
  assert.equal(chooseLang(null, null), 'en')
})

test('paths: /ja/ is the Japanese twin of /, and so on', () => {
  assert.deepEqual(pagePaths('/'), { en: '/', ja: '/ja/' })
  assert.deepEqual(pagePaths('/terms'), { en: '/terms', ja: '/ja/terms' })
  assert.equal(langOfPath('/ja/'), 'ja')
  assert.equal(langOfPath('/ja/terms'), 'ja')
  assert.equal(langOfPath('/jam'), 'en')
  assert.equal(langOfPath('/terms'), 'en')
})

// ---- the redirect ----

test('a Japanese browser without a choice is sent from an English page to its twin', async () => {
  for (const [path, twin] of [
    ['/', '/ja/'],
    ['/terms', '/ja/terms'],
  ] as const) {
    const response = await get(path, JA)
    assert.equal(response.status, 302, path)
    assert.equal(response.headers.get('Location'), twin)
    assert.equal(response.headers.get('Vary'), 'Accept-Language, Cookie')
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    const head = await get(path, JA, env(), 'HEAD')
    assert.equal(head.status, 302, `HEAD ${path}`)
  }
  assert.equal((await get('/', { 'Accept-Language': 'ja-JP,ja;q=0.9,en;q=0.8' })).status, 302)
})

test('no header, an English browser or a crawler get English; the cookie always wins', async () => {
  for (const headers of [
    {},
    { 'Accept-Language': 'en-US,en;q=0.9,ja;q=0.8' },
    { 'Accept-Language': 'fr' },
    { 'Accept-Language': 'garbage;;;' },
    { 'User-Agent': 'Googlebot/2.1' },
    { 'Accept-Language': 'ja', Cookie: 'lang=en' },
    { 'Accept-Language': 'ja', Cookie: 'a=1; lang=en; b=2' },
  ] as Record<string, string>[]) {
    const response = await get('/', headers)
    assert.equal(response.status, 200, JSON.stringify(headers))
    assert.equal(response.headers.get('Vary'), 'Accept-Language, Cookie')
    assert.equal(response.headers.get('Cache-Control'), 'public, max-age=60')
    assert.match(await response.text(), /<html lang="en"/)
  }
  // The other way: a choice for Japanese needs no header.
  assert.equal((await get('/', { Cookie: 'lang=ja' })).status, 302)
  assert.equal((await get('/terms', { Cookie: 'lang=ja', 'Accept-Language': 'en' })).status, 302)
  // A cookie that says nothing we know does not hide the header.
  assert.equal((await get('/', { Cookie: 'lang=fr', 'Accept-Language': 'ja' })).status, 302)
})

test('/ja/ is never redirected, whatever the request says, and does not vary', async () => {
  for (const headers of [
    {},
    JA,
    { 'Accept-Language': 'en' },
    { Cookie: 'lang=en', 'Accept-Language': 'en' },
    { Cookie: 'lang=ja' },
  ] as Record<string, string>[]) {
    for (const path of ['/ja/', '/ja/terms']) {
      const response = await get(path, headers)
      assert.equal(response.status, 200, `${path} ${JSON.stringify(headers)}`)
      assert.equal(response.headers.get('Cache-Control'), 'public, max-age=60')
      assert.equal(response.headers.get('Vary'), null)
      assert.match(await response.text(), /<html lang="ja"/)
    }
  }
})

test('?lang= saves the choice and goes on to the page (the footer link without JavaScript)', async () => {
  const english = await get('/terms?lang=en', JA)
  assert.equal(english.status, 302)
  assert.equal(english.headers.get('Location'), '/terms')
  const cookie = english.headers.get('Set-Cookie')!
  assert.match(cookie, /^lang=en; Path=\/; Max-Age=31536000; SameSite=Lax$/)
  assert.equal(english.headers.get('Cache-Control'), 'no-store')
  // Following it with the cookie shows English although the browser prefers Japanese.
  assert.equal((await get('/terms', { ...JA, Cookie: 'lang=en' })).status, 200)
  const japanese = await get('/?lang=ja')
  assert.equal(japanese.headers.get('Location'), '/ja/')
  assert.match(japanese.headers.get('Set-Cookie')!, /^lang=ja;/)
  // Anything else is not a choice.
  assert.equal((await get('/?lang=fr')).status, 200)
  const secure = await app.request('https://idle-agent-hub.llll-ll.com/?lang=en', {}, env())
  assert.match(secure.headers.get('Set-Cookie')!, /; Secure$/)
})

test('the API, graphs, skill files and unknown paths are never redirected or translated', async () => {
  const headers = JA
  for (const path of [
    '/api/tasks.json',
    '/graph/nobody.svg',
    '/skill.txt',
    '/skill/SKILL.md',
    '/badge.svg',
    '/style.css',
    '/nope',
  ]) {
    const response = await get(path, headers)
    assert.ok(response.status !== 302, path)
    assert.equal(response.headers.get('Location'), null, path)
    assert.equal(response.headers.get('Set-Cookie'), null, path)
  }
  assert.equal((await get('/skill.txt', headers)).status, 200)
  assert.equal((await get('/api/tasks.json', headers)).status, 200)
  // A POST to a page is not a page view and is not redirected either.
  assert.equal((await get('/', headers, env(), 'POST')).status, 404)
})

// ---- the Japanese pages ----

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

test('the Japanese pages say so in lang, title, description, canonical, hreflang and og:locale', async () => {
  for (const [path, english, japanese] of [
    ['/ja/', '/', '/ja/'],
    ['/ja/terms', '/terms', '/ja/terms'],
    ['/', '/', '/ja/'],
    ['/terms', '/terms', '/ja/terms'],
  ] as const) {
    const lang = path.startsWith('/ja') ? 'ja' : 'en'
    const html = await (await get(path)).text()
    const head = html.slice(0, html.indexOf('</head>'))
    assert.match(html, new RegExp(`<html lang="${lang}" data-color-mode="auto">`), path)
    assert.match(head, /<title>[^<]+<\/title>/, path)
    assert.match(head, /<meta name="description" content="[^"]{20,}"/, path)
    assert.ok(
      head.includes(
        `<link rel="canonical" href="${ORIGIN}${lang === 'ja' ? japanese : english}" />`,
      ),
      path,
    )
    assert.ok(head.includes(`hreflang="en" href="${ORIGIN}${english}"`), path)
    assert.ok(head.includes(`hreflang="ja" href="${ORIGIN}${japanese}"`), path)
    assert.ok(head.includes(`hreflang="x-default" href="${ORIGIN}${english}"`), path)
    assert.ok(
      head.includes(`<meta property="og:locale" content="${lang === 'ja' ? 'ja_JP' : 'en_US'}" />`),
      path,
    )
    assert.ok(
      head.includes(
        `<meta property="og:locale:alternate" content="${lang === 'ja' ? 'en_US' : 'ja_JP'}" />`,
      ),
      path,
    )
  }
  const homeJa = await (await get('/ja/')).text()
  assert.match(homeJa, /<title>idle-agent-hub<\/title>/)
  assert.match(
    await (await get('/ja/terms')).text(),
    /<title>規約とプライバシー - idle-agent-hub<\/title>/,
  )
})

test('the Japanese top page: same structure, Japanese words, the prompts and the instruction stay English', async () => {
  const e = env()
  const [en, jp] = await Promise.all([
    get('/', {}, await withTasks()).then((r) => r.text()),
    get('/ja/', {}, await withTasks()).then((r) => r.text()),
  ])
  void e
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
  // The instruction and the prompt examples are the English ones, and a Japanese line says why.
  assert.equal(unescape(jp).split(publicTemplate(ORIGIN)).length - 1, 1)
  assert.ok(jp.includes('Please make my open issue &lt;issue URL&gt;'))
  assert.ok(jp.includes('Do not merge, approve, comment or push.'))
  assert.ok(jp.includes('Read https://idle-agent-hub.llll-ll.com/skill/SKILL.md'))
  assert.ok(unescape(jp).includes('gh label create idle-agent-welcome'))
  assert.equal(jp.split('class="english-note"').length - 1, 3 + 1 + 2)
  assert.equal(en.split('class="english-note"').length - 1, 0)
  // GitHub's own text is not translated.
  assert.ok(jp.includes('Task 1') && jp.includes('example-org/tool #1'))
  // The words app.js shows are in the page, in its language.
  assert.match(jp, /data-copy-instruction="指示文をコピー"/)
  assert.match(en, /data-copy-instruction="Copy instruction"/)
  // "Browser language" is in the language of the page; the two languages are never translated.
  assert.match(jp, /<span lang="ja">ブラウザの言語<\/span>/)
  assert.match(en, /<span lang="en">Browser language<\/span>/)
  for (const html of [en, jp]) {
    assert.match(html, /<span lang="en">English<\/span>/)
    assert.match(html, /<span lang="ja">日本語<\/span>/)
  }
})

test('the Japanese pages keep the strict CSP, the same scripts and no inline script', async () => {
  const csp =
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; " +
    "form-action 'none'; frame-ancestors 'none'; object-src 'none'"
  for (const path of ['/ja/', '/ja/terms', '/ja/nope']) {
    const response = await get(path, JA)
    assert.equal(response.headers.get('Content-Security-Policy'), csp, path)
    const html = await response.text()
    assert.ok(!/<script(?![^>]*\ssrc=)/.test(html), path)
    assert.ok(!/<style|\sstyle=|<form|\son\w+="/.test(html), path)
    const scripts = html.match(/<script[^>]*>/g)!
    assert.ok(
      scripts.includes('<script src="/theme.js">') &&
        scripts.includes('<script src="/lang.js" defer>'),
    )
  }
})

test('the Japanese terms page says it is a courtesy translation and the English text prevails', async () => {
  const html = await (await get('/ja/terms')).text()
  assert.match(html, /参考訳です。英語版と食い違うときは、英語版が優先されます。/)
  assert.ok(!html.includes('id="ja"'))
  const english = await (await get('/terms')).text()
  assert.equal(english.split('<section').length, 8) // six sections and the Japanese summary
  assert.equal(html.split('<section').length, 7)
  assert.ok(english.includes('href="#ja"'))
  // The cookie is told about, in both.
  assert.match(english, /Its only cookie is <code>lang<\/code>/)
  assert.match(html, /cookie は1つだけで/)
})

test('an unknown path under /ja/ gets a Japanese 404 page; elsewhere it stays English', async () => {
  const ja = await get('/ja/nope')
  assert.equal(ja.status, 404)
  assert.equal(ja.headers.get('Cache-Control'), 'no-store')
  const html = await ja.text()
  assert.match(html, /<html lang="ja"/)
  assert.match(html, /ページが見つかりません/)
  assert.match(html, /<a href="\/ja\/">/)
  assert.ok(!html.includes('rel="canonical"'))
  const english = await (await get('/nope', JA)).text()
  assert.match(english, /Page not found/)
  assert.match(english, /<a href="\/">/)
})

test('every page has the language switch and two footer links; a page links to its own twin', async () => {
  for (const [path, en, ja] of [
    ['/', '/', '/ja/'],
    ['/ja/', '/', '/ja/'],
    ['/terms', '/terms', '/ja/terms'],
    ['/ja/terms', '/terms', '/ja/terms'],
    ['/nope', '/', '/ja/'],
    ['/ja/nope', '/', '/ja/'],
  ] as const) {
    const html = await (await get(path)).text()
    assert.ok(html.includes(`id="lang-switch" data-en="${en}" data-ja="${ja}"`), path)
    assert.match(html, /<button[^>]*id="lang-button"[^>]*aria-haspopup="menu"[^>]*hidden/, path)
    assert.match(html, /<div id="lang-menu"[^>]*hidden>/, path)
    assert.deepEqual(
      [...html.matchAll(/data-lang="(\w+)"/g)].map((m) => m[1]),
      ['auto', 'en', 'ja'],
      path,
    )
    const footer = html.match(/<nav class="footer-lang"[\s\S]*?<\/nav>/)![0]
    assert.ok(footer.includes(`href="${en}?lang=en"`), path)
    assert.ok(footer.includes(`href="${en}?lang=ja"`), path)
    assert.ok(footer.includes('>English</a') && footer.includes('>日本語</a'), path)
  }
})

test('Japanese task cards: times, sizes, claims and graphs are in Japanese', async () => {
  const db = createTestDb()
  const source = new FakeSource([issue({ id: 1 })])
  source.readmeFor = () => found(`![w](${ORIGIN}/badge.svg)`)
  await runCollector(db, source, new Date(), { siteOrigin: ORIGIN })
  const html = await (await get('/ja/', {}, env(db))).text()
  assert.match(html, /\d+日前にラベルが付きました/)
  assert.match(html, /<button[^>]*data-url="[^"]*issues\/1"[^>]*>\s*指示文をコピー\s*<\/button>/)
  assert.ok(html.includes('課題を開く'))
  assert.ok(html.includes('（新しいタブで開きます）'))
  assert.ok(!html.includes('(opens in a new tab)'))
  assert.ok(html.includes('<span class="visually-hidden">スター </span>'))
})

// ---- the scripts ----

test('lang.js and theme.js can be loaded on one page (classic scripts share their top-level names)', async () => {
  const { readFileSync } = await import('node:fs')
  const { createContext, runInContext } = await import('node:vm')
  const read = (name: string) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8')
  const listeners: Record<string, unknown> = {}
  const context = createContext({
    document: {
      documentElement: { dataset: {} },
      cookie: '',
      addEventListener: (type: string, listener: unknown) => (listeners[type] = listener),
      getElementById: () => null,
    },
    localStorage: { getItem: () => null },
    matchMedia: () => ({ matches: true, addEventListener() {} }),
  })
  runInContext(read('theme.js'), context)
  runInContext(read('lang.js'), context)
  assert.ok(listeners.DOMContentLoaded)
})

test('lang.js saves the choice in the cookie and goes to the page of that language', async () => {
  const { readFileSync } = await import('node:fs')
  const { runInNewContext } = await import('node:vm')
  const source = readFileSync(new URL('../public/lang.js', import.meta.url), 'utf8')
  const run = (choice: string, cookie: string, pathname: string, protocol = 'https:') => {
    const clicks: Record<string, () => unknown> = {}
    const item = (lang: string) => ({
      dataset: { lang },
      setAttribute() {},
      getAttribute: () => 'false',
      addEventListener: (type: string, listener: () => unknown) => {
        if (type === 'click') clicks[lang] = listener
      },
      focus() {},
    })
    const items = ['auto', 'en', 'ja'].map(item)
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
    const root = { dataset: { en: '/terms', ja: '/ja/terms' } }
    const document = {
      cookie,
      getElementById: (id: string) =>
        ({ 'lang-switch': root, 'lang-button': button, 'lang-menu': menu })[id] ?? null,
      addEventListener() {},
    }
    const location = {
      pathname,
      protocol,
      target: '' as string,
      assign(url: string) {
        this.target = url
      },
    }
    runInNewContext(source, { document, location })
    clicks[choice]!()
    return { cookie: document.cookie, target: location.target }
  }
  const ja = run('ja', '', '/terms')
  assert.match(ja.cookie, /^lang=ja; Path=\/; Max-Age=31536000; SameSite=Lax; Secure$/)
  assert.equal(ja.target, '/ja/terms')
  assert.match(
    run('en', '', '/ja/terms', 'http:').cookie,
    /^lang=en; Path=\/; Max-Age=31536000; SameSite=Lax$/,
  )
  assert.equal(run('en', '', '/ja/terms').target, '/terms')
  // "Browser language" removes the cookie and asks the server again, even from the English address.
  const auto = run('auto', 'lang=en', '/terms')
  assert.match(auto.cookie, /^lang=; Path=\/; Max-Age=0/)
  assert.equal(auto.target, '/terms')
  // Choosing the language the page is already in only saves it.
  assert.equal(run('ja', '', '/ja/terms').target, '')
})

test('the one-slash variants of the language pages are redirected for good', async () => {
  for (const [from, to] of [
    ['/ja', '/ja/'],
    ['/terms/', '/terms'],
    ['/ja/terms/', '/ja/terms'],
  ] as const) {
    for (const headers of [{}, JA]) {
      const response = await get(from, headers)
      assert.equal(response.status, 301, from)
      assert.equal(response.headers.get('Location'), to, from)
    }
  }
  const query = await get('/terms/?lang=ja')
  assert.equal(query.headers.get('Location'), '/terms?lang=ja')
  assert.equal((await get('/ja?x=1')).headers.get('Location'), '/ja/?x=1')
  assert.equal((await get('/nope/')).status, 404)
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

test('home: /ja/ keeps the hero brackets whole, / has no such span', async () => {
  const ja = await (await get('/ja/')).text()
  assert.match(ja, /<span class="keep">（プロジェクトを管理している人）が<\/span>/)
  assert.ok(!(await (await get('/')).text()).includes('class="keep"'))
})
