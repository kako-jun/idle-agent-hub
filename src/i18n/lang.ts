// Which language a request gets (docs/design.md, Languages). English lives at `/`, Japanese at `/ja/`.

export type Lang = 'en' | 'ja'
export const LANGS: readonly Lang[] = ['en', 'ja']
export const LANG_COOKIE = 'lang'
export const LANG_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

/** The English pages that have a Japanese twin, and that answer a redirect for Japanese browsers. */
export const TWIN_PAGES = ['/', '/terms'] as const

const MAX_HEADER = 1000

/**
 * The language of ours (en, ja) that an Accept-Language header prefers: the highest q, the earlier
 * one of equal q. `*`, other languages, q=0 and unreadable entries are skipped. null when the
 * header is missing or names neither of ours.
 */
export function parseAcceptLanguage(header: string | null | undefined): Lang | null {
  if (!header || header.length > MAX_HEADER) return null
  let best: { lang: Lang; q: number } | null = null
  for (const entry of header.split(',')) {
    const [tag = '', ...params] = entry.split(';').map((part) => part.trim())
    if (!/^[a-z]{1,8}(-[a-z0-9]{1,8})*$/i.test(tag)) continue
    const primary = tag.split('-')[0]!.toLowerCase()
    if (primary !== 'en' && primary !== 'ja') continue
    let q = 1
    const given = params.find((param) => /^q\s*=/i.test(param))
    if (given !== undefined) {
      const value = given.replace(/^q\s*=\s*/i, '')
      if (!/^(0?\.\d{1,3}|0|0\.|1|1\.0{0,3})$/.test(value)) continue
      q = Number(value)
    }
    if (q <= 0) continue
    if (best === null || q > best.q) best = { lang: primary, q }
  }
  return best?.lang ?? null
}

/** The `lang` cookie (`en` or `ja`); any other value counts as no choice. */
export function parseLangCookie(header: string | null | undefined): Lang | null {
  if (!header) return null
  for (const pair of header.split(';')) {
    const at = pair.indexOf('=')
    if (at < 0 || pair.slice(0, at).trim() !== LANG_COOKIE) continue
    const value = pair.slice(at + 1).trim()
    return value === 'en' || value === 'ja' ? value : null
  }
  return null
}

/** An explicit choice (the cookie) always wins; then the browser's language; then English. */
export function chooseLang(cookie: string | null, acceptLanguage: string | null): Lang {
  return parseLangCookie(cookie) ?? parseAcceptLanguage(acceptLanguage) ?? 'en'
}

/** The language a path is written in: everything under `/ja/` is Japanese. */
export function langOfPath(path: string): Lang {
  return path === '/ja' || path.startsWith('/ja/') ? 'ja' : 'en'
}

/** The English path of a page and its Japanese twin: `/` and `/ja/`, `/terms` and `/ja/terms`. */
export function pagePaths(englishPath: string): Record<Lang, string> {
  return { en: englishPath, ja: englishPath === '/' ? '/ja/' : `/ja${englishPath}` }
}

export function setCookieHeader(lang: Lang, secure: boolean): string {
  return `${LANG_COOKIE}=${lang}; Path=/; Max-Age=${LANG_COOKIE_MAX_AGE}; SameSite=Lax${secure ? '; Secure' : ''}`
}
