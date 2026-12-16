// The slow, simple form of `resolve` (src/i18n/bilingual.ts) before it was made linear: the tests
// check that both give the same output. Do not use it anywhere else.

// Private-use characters: never in our texts, and not touched by HTML escaping.
const EN = '\uE000'
const JA = '\uE001'
const END = '\uE002'
const MARKS = /[\uE000-\uE002]/
const PAIR = /\uE000([^\uE001]*)\uE001([^\uE002]*)\uE002/g

/** The text of one language from a text that may hold pairs. */
function pick(text: string, lang: 'en' | 'ja'): string {
  return MARKS.test(text)
    ? text.replace(PAIR, (_, e: string, j: string) => (lang === 'en' ? e : j))
    : text
}

const ATTRIBUTE = /(\s)([^\s=/>"']+)="([^"]*)"/g

/** Inside a tag: English stays, and the Japanese goes to `data-ja-<name>` when it differs. */
function resolveTag(tag: string): string {
  if (!MARKS.test(tag)) return tag
  let marked = false
  const out = tag.replace(ATTRIBUTE, (all, space: string, name: string, value: string) => {
    if (!MARKS.test(value)) return all
    marked = true
    const english = pick(value, 'en')
    const japanese = pick(value, 'ja')
    return `${space}${name}="${english}"${space}data-ja-${name}="${japanese}"`
  })
  return marked ? out.replace(/^<([^\s>/]+)/, '<$1 data-i18n') : out
}

/**
 * The finished HTML: pairs in text become two spans, pairs in tags become attributes. Never throws and
 * always ends: a marker that is not part of a whole pair (text from outside that carries one) is
 * dropped as a plain character, and no marker is left in the result.
 */
export function referenceResolve(page: string): string {
  if (!MARKS.test(page)) return page
  let out = ''
  let at = 0
  while (at < page.length) {
    const tag = page.indexOf('<', at)
    const mark = page.indexOf(EN, at)
    if (mark === -1 && tag === -1) break
    if (tag !== -1 && (mark === -1 || tag < mark)) {
      const end = page.indexOf('>', tag)
      if (end === -1) break
      out += page.slice(at, tag) + resolveTag(page.slice(tag, end + 1))
      at = end + 1
      continue
    }
    const split = page.indexOf(JA, mark)
    const end = page.indexOf(END, mark)
    const nextEn = page.indexOf(EN, mark + 1)
    const whole = split !== -1 && end > split && (nextEn === -1 || nextEn > split)
    if (!whole) {
      out += page.slice(at, mark)
      at = mark + 1
      continue
    }
    out +=
      page.slice(at, mark) +
      `<span class="l-en">${page.slice(mark + 1, split)}</span><span class="l-ja" lang="ja">${page.slice(split + 1, end)}</span>`
    at = end + 1
  }
  return (out + page.slice(at)).replace(/[\uE000-\uE002]/g, '')
}
