import { html } from 'hono/html'
import { externalSymbol } from './external.ts'
import { themeSwitch } from './theme-switch.ts'
import { symbols } from './icons.ts'
import type { HtmlEscapedString } from 'hono/utils/html'

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>

/** `script` loads app.js, which only works on a page that has the task list. `icons` defines the star and comment symbols the task list uses. */
export function layout(title: string, body: Html, { script = true, icons = true } = {}): Html {
  return html`<!doctype html>
    <html lang="en" data-color-mode="auto">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="dark light" />
        <title>${title}</title>
        <link rel="stylesheet" href="/style.css" />
        <script src="/theme.js"></script>
        ${script ? html`<script src="/app.js" defer></script>` : ''}
      </head>
      <body>
        ${themeSwitch()} ${externalSymbol} ${icons ? symbols : ''} ${body}
      </body>
    </html>`
}
