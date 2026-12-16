import { html } from 'hono/html'
import { bilingual } from '../i18n/bilingual.ts'
import { siteFooter } from './footer.ts'
import type { HtmlEscapedString } from 'hono/utils/html'
import { layout } from './layout.ts'

/** The 404 page. It has no canonical address. */
export function notFoundPage(origin: string): Promise<HtmlEscapedString> {
  const t = bilingual
  return layout(
    {
      title: t.head.notFoundTitle,
      description: t.notFound.text,
      origin,
    },
    html`<main>
        <h1>${t.notFound.heading}</h1>
        <p>${t.notFound.text}</p>
        <p><a href="/">${t.notFound.back}</a></p>
      </main>
      ${siteFooter()}`,
    { script: false, icons: false },
  )
}
