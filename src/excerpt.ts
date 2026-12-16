/** Characters of the stored excerpt, before the ellipsis. */
export const EXCERPT_LENGTH = 200
// Only the start of the body is looked at, so a very long body costs no more than a short one.
const HEAD_LENGTH = 600
// A cut at a space is preferred when it keeps at least this much of the excerpt.
const MIN_WORD_CUT = 120

const IMAGE = /!\[[^\]\n]*\]\(\S*/g
const LINK = /\[([^\]\n]*)\]\(\S*/g
// A tag (or an autolink) cannot contain "<" or ">", so the pattern is linear; "a < b" is not one.
// A comment may contain ">"; an unclosed one swallows the rest (of the 600 code points kept).
const COMMENT = /<!--[^]*?(?:-->|$)/g
const TAG = /<\/?[a-z!][^<>]*>/gi
// What is left of Markdown in text that is not plain: emphasis, code, headings, reference
// definitions ("[1]:") and e-mail addresses. Light on purpose; plain text has little of it.
const MARKUP = /\*\*|__|~~|`+/g
const REFERENCE = /\[[^\]\n]*\]:/g
const HEADING = /(?<=^|\s)#{1,6}(?=\s)/g
const EMAIL = /[^\s@]+@[^\s@]+/g
const URL_LIKE = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S*/gi

/** The first `count` code points, without ever copying the whole of a long text. */
function head(value: string, count: number): string {
  let end = 0
  let seen = 0
  for (const character of value) {
    if (seen === count) break
    end += character.length
    seen += 1
  }
  return value.slice(0, end)
}

// The same set as sanitizeText (src/text.ts), except the line break, which the excerpt keeps.
const INVISIBLE = /(?![\uFE0E\uFE0F\n])[\p{Cc}\p{Cf}\p{Co}\p{Default_Ignorable_Code_Point}]/gu
/** Lines kept in the excerpt. */
export const EXCERPT_LINES = 4

/**
 * A short, display-only text from the text of an issue (plain text or Markdown), or null when nothing is left.
 * Invisible and direction-changing characters, addresses, tags and Markdown image and link
 * leftovers are removed. Line breaks are kept as "\n" (blank lines dropped, spaces squeezed, at most
 * EXCERPT_LINES lines). The result is data to show: it is never put into an instruction, and
 * never made a link.
 */
export function makeExcerpt(text: string): string | null {
  // Invisible characters go first, so that they cannot hide an address from the patterns below.
  const cleaned = head(text, HEAD_LENGTH)
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\v\f]/g, ' ')
    .replace(INVISIBLE, '')
    .replace(COMMENT, ' ')
    .replace(IMAGE, ' ')
    .replace(LINK, '$1')
    .replace(TAG, ' ')
    .replace(URL_LIKE, ' ')
    .replace(EMAIL, ' ')
    .replace(REFERENCE, ' ')
    .replace(HEADING, ' ')
    .replace(MARKUP, '')
  const lines = cleaned
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '')
  if (lines.length === 0) return null
  const dropped = lines.length > EXCERPT_LINES
  const clean = lines.slice(0, EXCERPT_LINES).join('\n')
  const characters = Array.from(clean)
  if (characters.length <= EXCERPT_LENGTH) return dropped ? `${clean}…` : clean
  let end = EXCERPT_LENGTH
  // Cut at a space or a line break when the text continues in the middle of a word.
  if (characters[end] !== ' ' && characters[end] !== '\n') {
    const space = Math.max(characters.lastIndexOf(' ', end), characters.lastIndexOf('\n', end))
    if (space >= MIN_WORD_CUT) end = space
  }
  return `${characters.slice(0, end).join('').trimEnd()}…`
}
