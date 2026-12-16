import { raw } from 'hono/html'
import type { HtmlEscapedString } from 'hono/utils/html'
import { hasPair, pick } from './bilingual.ts'

/** The longest group (brackets and the particle after it included) kept whole; a longer one wraps as usual, so it cannot overflow a narrow screen. */
export const MAX_GROUP = 22

const escapeText = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * A text with each outermost full-width parenthesis group (nested brackets count as part of it, and
 * so does the one hiragana particle right after it) kept on one line, so a line never breaks inside
 * the brackets. An unclosed or stray bracket, a group longer than MAX_GROUP, and text without a
 * group come out as plain text.
 */
export function keepGroups(text: string): HtmlEscapedString {
  // A text in both languages (src/i18n/bilingual.ts): the groups are kept in the Japanese half.
  if (hasPair(text)) {
    const japanese = keepGroups(pick(text, 'ja'))
    return raw(`\uE000${escapeText(pick(text, 'en'))}\uE001${japanese}\uE002`)
  }
  let out = ''
  let plain = 0
  let i = 0
  while (i < text.length) {
    if (text[i] !== '（') {
      i++
      continue
    }
    let depth = 0
    let end = -1
    for (let j = i; j < text.length; j++) {
      if (text[j] === '（') depth++
      else if (text[j] === '）' && --depth === 0) {
        end = j + 1
        break
      }
    }
    if (end === -1) {
      i++
      continue
    }
    if (/[ぁ-ん]/.test(text[end] ?? '')) end++
    if (end - i > MAX_GROUP) {
      i++
      continue
    }
    out +=
      escapeText(text.slice(plain, i)) +
      `<span class="keep">${escapeText(text.slice(i, end))}</span>`
    plain = i = end
  }
  return raw(out + escapeText(text.slice(plain)))
}
