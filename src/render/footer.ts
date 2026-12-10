import { html, raw } from 'hono/html'
import { dict, type Lang } from '../i18n/index.ts'
import { pagePaths } from '../i18n/lang.ts'
import { newTab } from './external.ts'
import type { Html } from './layout.ts'

export const REPOSITORY = 'https://github.com/kako-jun/idle-agent-hub'

/** Octicons mark-github-16 (https://github.com/primer/octicons, MIT; see THIRD_PARTY_NOTICES.md).
 * It marks only the link to the repository on GitHub, nothing else on the site. */
const MARK = raw(
  '<svg class="footer-mark" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>',
)

/** The one footer of every page, laid out like GitHub's. The repository link doubles as the
 * source link. `current` marks the page's own link. The language links are the way to switch
 * without JavaScript: English goes through `?lang=en`, which saves the choice (a Japanese browser
 * would otherwise be sent straight back); Japanese is the plain `/ja/` address. `paths` are this
 * page's address in each language. */
export function siteFooter(lang: Lang, paths: Record<Lang, string>, current?: 'terms'): Html {
  const t = dict(lang).footer
  const tab = newTab(lang)
  const here = (code: Lang) => (code === lang ? html`aria-current="true"` : '')
  const termsLink =
    current === 'terms'
      ? html`<a href="${termsPath(lang)}" aria-current="page">${t.terms}</a>`
      : html`<a href="${termsPath(lang)}">${t.terms}</a>`
  return html`<footer>
    <div class="footer-row">
      <a class="footer-repo" href="${REPOSITORY}" target="_blank" rel="noopener noreferrer"
        >${MARK}<span>kako-jun/idle-agent-hub</span>${tab}</a
      >
      <nav class="footer-links" aria-label="${t.nav}">
        ${termsLink}
        <a href="${REPOSITORY}/issues" target="_blank" rel="noopener noreferrer"
          >${t.removal}${tab}</a
        >
        <a href="/api/tasks.json">${t.api}</a>
      </nav>
    </div>
    <nav class="footer-lang" aria-label="${t.languages}">
      <a lang="en" href="${paths.en}?lang=en" ${here('en')}>English</a>
      <a lang="ja" href="${paths.en}?lang=ja" ${here('ja')}>日本語</a>
    </nav>
    <p class="footer-note">${t.note}</p>
  </footer>`
}

const termsPath = (lang: Lang) => pagePaths('/terms')[lang]
