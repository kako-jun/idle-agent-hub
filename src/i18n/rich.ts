import { html, raw } from 'hono/html'
import type { HtmlEscapedString } from 'hono/utils/html'
import { hasPair, pick } from './bilingual.ts'
import type { Lang } from './lang.ts'

export type Rich = HtmlEscapedString | Promise<HtmlEscapedString>
export type Part = string | Rich

const PLACEHOLDER = /\{\{(\w+)\}\}/g

/** The names of the `{{placeholders}}` of a dictionary text, in order. */
export function placeholders(template: string): string[] {
  return [...template.matchAll(PLACEHOLDER)].map((match) => match[1]!)
}

// Only the three characters that can start markup: quotes stay as they are in element content.
const escapeText = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * A dictionary text with parts (links, code) put in place of its `{{name}}`s. The text pieces are
 * written by us and escaped as plain text; a part is either plain text (escaped) or HTML built by
 * the renderer. A name without a part throws, so a typo cannot ship.
 */
export function rich(template: string, parts: Record<string, Part> = {}): Rich {
  // A text in both languages: each language gets the parts as they read in that language, and the
  // two results are put together as one pair again (src/i18n/bilingual.ts).
  if (hasPair(template)) {
    const one = (lang: Lang) =>
      String(
        rich(
          pick(template, lang),
          Object.fromEntries(
            Object.entries(parts).map(([name, part]) => [
              name,
              typeof part === 'string' ? pick(part, lang) : raw(pick(String(part), lang)),
            ]),
          ),
        ),
      )
    return raw(`\uE000${one('en')}\uE001${one('ja')}\uE002`)
  }
  const pieces: Part[] = []
  let last = 0
  for (const match of template.matchAll(PLACEHOLDER)) {
    pieces.push(raw(escapeText(template.slice(last, match.index))))
    const part = parts[match[1]!]
    if (part === undefined) throw new Error(`No part for {{${match[1]}}} in: ${template}`)
    pieces.push(part)
    last = match.index + match[0].length
  }
  pieces.push(raw(escapeText(template.slice(last))))
  return html`${pieces}`
}
