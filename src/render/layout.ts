import { html, raw } from 'hono/html'
import type { HtmlEscapedString } from 'hono/utils/html'
import { pick, resolve } from '../i18n/bilingual.ts'
import { externalSymbol } from './external.ts'
import { langSwitch } from './lang-switch.ts'
import { symbols } from './icons.ts'
import { themeSwitch } from './theme-switch.ts'

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>

/**
 * What the `<head>` needs to know about a page. `title` and `description` are texts of the
 * dictionary (English and Japanese together): the page is served in English, and /lang.js puts the
 * Japanese title in when the reader's language is Japanese. `canonical` is the page's own address; a
 * page without one (the 404 page) gets no canonical link.
 */
export type PageHead = {
  title: string
  description: string
  origin: string
  canonical?: string
}

/**
 * `script` loads app.js, which only works on a page that has the task list. `icons` defines the star
 * and comment symbols the task list uses. The finished page is passed through `resolve`: every text
 * of the dictionary is in it in both languages (src/i18n/bilingual.ts).
 */
export async function layout(
  head: PageHead,
  body: Html,
  { script = true, icons = true } = {},
): Promise<HtmlEscapedString> {
  const canonical = head.canonical
    ? html`<link rel="canonical" href="${head.origin}${head.canonical}" />`
    : ''
  const page = html`<!doctype html>
    <html lang="en" data-color-mode="auto">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="dark light" />
        <title data-ja="${pick(head.title, 'ja')}">${pick(head.title, 'en')}</title>
        <meta name="description" content="${pick(head.description, 'en')}" />
        ${canonical}
        <link rel="stylesheet" href="/style.css" />
        <script src="/theme.js"></script>
        <script src="/lang.js"></script>
        ${script ? html`<script src="/app.js" defer></script>` : ''}
      </head>
      <body>
        <div class="switches">${langSwitch()} ${themeSwitch()}</div>
        ${externalSymbol} ${icons ? symbols : ''} ${body}
      </body>
    </html>`
  return raw(resolve(String(await page)))
}
