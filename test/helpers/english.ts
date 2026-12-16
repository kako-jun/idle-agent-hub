// The pages hold both languages (src/i18n/bilingual.ts): English text in `<span class="l-en">` and
// Japanese in `<span class="l-ja">`, and the Japanese of an attribute in `data-ja-<name>`. These two
// functions give the page as one language reads it, so a test can check the words of one language.

/** The index just after the `</span>` that closes the span opened at `open` (balanced). */
function afterSpan(page: string, open: number): number {
  let depth = 0
  const tags = /<(\/?)span\b[^>]*>/g
  tags.lastIndex = open
  for (let match = tags.exec(page); match; match = tags.exec(page)) {
    depth += match[1] ? -1 : 1
    if (depth === 0) return match.index + match[0].length
  }
  throw new Error('unbalanced span')
}

function keep(page: string, drop: string, unwrap: string): string {
  let out = ''
  let at = 0
  const spans = new RegExp(`<span class="(?:${drop}|${unwrap})"[^>]*>`, 'g')
  for (let match = spans.exec(page); match; match = spans.exec(page)) {
    if (match.index < at) continue
    out += page.slice(at, match.index)
    const end = afterSpan(page, match.index)
    if (match[0].includes(`"${unwrap}"`))
      out += page.slice(match.index + match[0].length, end - '</span>'.length)
    at = end
    spans.lastIndex = end
  }
  return out + page.slice(at)
}

/** The page as an English reader sees it: Japanese spans and `data-ja-*` attributes are gone. */
export function english(page: string): string {
  return keep(page, 'l-ja', 'l-en')
    .replace(/ data-i18n(?=[\s>])/g, '')
    .replace(/\s+data-ja-[\w-]+="[^"]*"/g, '')
    .replace(/(<title)\s+data-ja="[^"]*"/, '$1')
}

/** The page as a Japanese reader sees it. */
export function japanese(page: string): string {
  let out = keep(page, 'l-en', 'l-ja').replace(/ data-i18n(?=[\s>])/g, '')
  const attribute = /(<[^<>]*?)\s+([\w-]+)="[^"]*"\s+data-ja-\2="([^"]*)"/
  while (attribute.test(out)) out = out.replace(attribute, '$1 $2="$3"')
  return out.replace(/(<title)\s+data-ja="([^"]*)">[^<]*/, '$1>$2')
}
