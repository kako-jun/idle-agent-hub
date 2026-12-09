import { html, raw } from 'hono/html'

/**
 * Octicons star-16 and comment-16 (https://github.com/primer/octicons, MIT; see THIRD_PARTY_NOTICES.md),
 * defined once per page as symbols in `layout`; each use only points at one, so 200 tasks stay small.
 */
export const symbols = raw(
  '<svg width="0" height="0" class="visually-hidden" aria-hidden="true" focusable="false">' +
    '<symbol id="icon-star" viewBox="0 0 16 16"><path fill="currentColor" d="M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.75.75 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Zm0 2.445L6.615 5.5a.75.75 0 0 1-.564.41l-3.097.45 2.24 2.184a.75.75 0 0 1 .216.664l-.528 3.084 2.769-1.456a.75.75 0 0 1 .698 0l2.77 1.456-.53-3.084a.75.75 0 0 1 .216-.664l2.24-2.183-3.096-.45a.75.75 0 0 1-.564-.41L8 2.694Z"/></symbol>' +
    '<symbol id="icon-comment" viewBox="0 0 16 16"><path fill="currentColor" d="M1 2.75C1 1.784 1.784 1 2.75 1h10.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.573 2.573A1.458 1.458 0 0 1 4 13.543V12H2.75A1.75 1.75 0 0 1 1 10.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h4.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"/></symbol>' +
    '</svg>',
)

export function icon(name: 'star' | 'comment') {
  return html`<svg class="icon" aria-hidden="true"><use href="#icon-${name}" /></svg>`
}

/**
 * Languages with a colour in style.css; any other language gets the neutral dot.
 * The colours are the `color` values in github-linguist's lib/linguist/languages.yml
 * (https://github.com/github-linguist/linguist), taken on 2026-12-09. Keep style.css in step.
 */
export const LANGUAGE_CLASS: Record<string, string> = {
  TypeScript: 'lang-typescript',
  JavaScript: 'lang-javascript',
  Python: 'lang-python',
  Rust: 'lang-rust',
  Go: 'lang-go',
  Java: 'lang-java',
  C: 'lang-c',
  'C++': 'lang-cpp',
  'C#': 'lang-csharp',
  Ruby: 'lang-ruby',
  PHP: 'lang-php',
  Swift: 'lang-swift',
  Kotlin: 'lang-kotlin',
  Shell: 'lang-shell',
  HTML: 'lang-html',
  Svelte: 'lang-svelte',
  Dart: 'lang-dart',
  Vue: 'lang-vue',
  CSS: 'lang-css',
  Lua: 'lang-lua',
  Zig: 'lang-zig',
  Scala: 'lang-scala',
  Nix: 'lang-nix',
  Dockerfile: 'lang-dockerfile',
  'Jupyter Notebook': 'lang-jupyter',
}
