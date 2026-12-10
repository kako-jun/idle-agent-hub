import { html } from 'hono/html'
import type { HtmlEscapedString } from 'hono/utils/html'
import { dict, type Lang } from '../i18n/index.ts'
import { LANGS, pagePaths } from '../i18n/lang.ts'
import { externalSymbol } from './external.ts'
import { langSwitch } from './lang-switch.ts'
import { symbols } from './icons.ts'
import { themeSwitch } from './theme-switch.ts'

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>

/**
 * What the `<head>` and the language switch need to know about a page. `paths` are the page's address
 * in each language; a page without twins (the 404 page) leaves them out, gets no canonical link or
 * alternates, and its language switch leads to the top pages.
 */
export type PageHead = {
  lang: Lang
  title: string
  description: string
  origin: string
  paths?: Record<Lang, string>
}

/** `script` loads app.js, which only works on a page that has the task list. `icons` defines the star and comment symbols the task list uses. */
export function layout(head: PageHead, body: Html, { script = true, icons = true } = {}): Html {
  const { lang, paths } = head
  const t = dict(lang)
  const other = LANGS.find((candidate) => candidate !== lang)!
  const alternates = paths
    ? html`<link rel="canonical" href="${head.origin}${paths[lang]}" />
        ${LANGS.map(
          (code) =>
            html`<link rel="alternate" hreflang="${code}" href="${head.origin}${paths[code]}" />`,
        )}
        <link rel="alternate" hreflang="x-default" href="${head.origin}${paths.en}" />`
    : ''
  return html`<!doctype html>
    <html lang="${t.htmlLang}" data-color-mode="auto">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="dark light" />
        <title>${head.title}</title>
        <meta name="description" content="${head.description}" />
        ${alternates}
        <meta property="og:locale" content="${t.ogLocale}" />
        <meta property="og:locale:alternate" content="${dict(other).ogLocale}" />
        <link rel="stylesheet" href="/style.css" />
        <script src="/theme.js"></script>
        <script src="/lang.js" defer></script>
        ${script ? html`<script src="/app.js" defer></script>` : ''}
      </head>
      <body>
        <div class="switches">
          ${langSwitch(lang, paths ?? pagePaths('/'))} ${themeSwitch(lang)}
        </div>
        ${externalSymbol} ${icons ? symbols : ''} ${body}
      </body>
    </html>`
}
