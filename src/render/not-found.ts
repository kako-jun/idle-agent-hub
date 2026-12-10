import { html } from 'hono/html'
import { dict, type Lang } from '../i18n/index.ts'
import { pagePaths } from '../i18n/lang.ts'
import { siteFooter } from './footer.ts'
import { layout, type Html } from './layout.ts'

/** The 404 page. It has no twin: its language switch and footer links lead to the top pages. */
export function notFoundPage(origin: string, lang: Lang = 'en'): Html {
  const t = dict(lang)
  const home = pagePaths('/')
  return layout(
    {
      lang,
      title: t.head.notFoundTitle,
      description: t.notFound.text,
      origin,
    },
    html`<main>
        <h1>${t.notFound.heading}</h1>
        <p>${t.notFound.text}</p>
        <p><a href="${home[lang]}">${t.notFound.back}</a></p>
      </main>
      ${siteFooter(lang, home)}`,
    { script: false, icons: false },
  )
}
