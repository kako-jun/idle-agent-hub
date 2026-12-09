import { html, raw } from 'hono/html'

/** Defined once per page (see `layout`); each link only points at it, so 200 tasks stay small. */
export const externalSymbol = raw(
  '<svg width="0" height="0" class="visually-hidden" aria-hidden="true" focusable="false"><symbol id="icon-external" viewBox="0 0 16 16"><path d="M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></symbol></svg>',
)

const ICON = raw(
  '<svg class="external-icon" width="1em" height="1em" aria-hidden="true" focusable="false"><use href="#icon-external"/></svg>',
)

/** What every link that opens in a new tab ends with: a spoken hint, then the icon (sight only). */
export const newTabEn = html`<span class="visually-hidden"> (opens in a new tab)</span>${ICON}`
export const newTabJa = html`<span class="visually-hidden">（新しいタブで開きます）</span>${ICON}`
