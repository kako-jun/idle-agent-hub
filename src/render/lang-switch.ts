import { html, raw } from 'hono/html'
import { dict, type Lang } from '../i18n/index.ts'
import type { Html } from './layout.ts'
import { CHECK } from './theme-switch.ts'

/** Octicons globe-16 (https://github.com/primer/octicons, MIT; see THIRD_PARTY_NOTICES.md). */
const GLOBE =
  '<svg class="lang-globe" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM5.78 8.75a9.64 9.64 0 0 0 1.363 4.177c.255.426.542.832.857 1.215.245-.296.551-.705.857-1.215A9.64 9.64 0 0 0 10.22 8.75Zm4.44-1.5a9.64 9.64 0 0 0-1.363-4.177c-.307-.51-.612-.919-.857-1.215a9.927 9.927 0 0 0-.857 1.215A9.64 9.64 0 0 0 5.78 7.25Zm-5.944 1.5H1.543a6.507 6.507 0 0 0 4.666 5.5c-.123-.181-.24-.365-.352-.552-.715-1.192-1.437-2.874-1.581-4.948Zm-2.733-1.5h2.733c.144-2.074.866-3.756 1.58-4.948.12-.197.237-.381.353-.552a6.507 6.507 0 0 0-4.666 5.5Zm10.181 1.5c-.144 2.074-.866 3.756-1.58 4.948-.12.197-.237.381-.353.552a6.507 6.507 0 0 0 4.666-5.5Zm2.733-1.5a6.507 6.507 0 0 0-4.666-5.5c.123.181.24.365.353.552.714 1.192 1.436 2.874 1.58 4.948Z"/></svg>'

/**
 * The language switch, built like the appearance switch: a globe button opening three radio items
 * (browser language, English, Japanese). The labels of the two languages are written in their own
 * language and never translated; "Browser language" is in the language of the page. Both parts start
 * hidden and are shown by /lang.js; without JavaScript the footer links do the job. `paths` are the
 * addresses of this page in each language, which /lang.js goes to after the choice is saved.
 */
export function langSwitch(lang: Lang, paths: Record<Lang, string>): Html {
  const t = dict(lang).language
  const items = [
    ['auto', t.auto, lang],
    ['en', dict('en').language.en, 'en'],
    ['ja', dict('ja').language.ja, 'ja'],
  ] as const
  return html`<div class="lang-switch" id="lang-switch" data-en="${paths.en}" data-ja="${paths.ja}">
    <button
      type="button"
      id="lang-button"
      class="lang-button"
      aria-label="${t.label}"
      aria-haspopup="menu"
      aria-expanded="false"
      aria-controls="lang-menu"
      hidden
    >
      ${raw(GLOBE)}
    </button>
    <div id="lang-menu" class="lang-menu" role="menu" aria-label="${t.label}" hidden>
      ${items.map(
        ([choice, label, language]) =>
          html`<button
            type="button"
            role="menuitemradio"
            aria-checked="false"
            data-lang="${choice}"
          >
            ${raw(CHECK)}<span lang="${language}">${label}</span>
          </button>`,
      )}
    </div>
  </div>`
}
