import { raw } from 'hono/html'
import type { HtmlEscapedString } from 'hono/utils/html'

const GROUP = /（[^）]*）[ぁ-ん]?/g

const escapeText = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * A text with each full-width parenthesis group (and the one particle right after it) kept on one
 * line, so a line never breaks inside the brackets. Text without such a group comes out unchanged.
 */
export function keepGroups(text: string): HtmlEscapedString {
  return raw(escapeText(text).replace(GROUP, (group) => `<span class="keep">${group}</span>`))
}
