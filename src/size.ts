export type SizeEstimate = 'small' | 'medium' | 'large'

/** Label names, compared without case and with dashes, underscores and spaces alike. */
const SMALL_LABELS = new Set([
  'good first issue',
  'good first bug',
  'first timers only',
  'easy',
  'trivial',
  'typo',
  'beginner',
  'beginner friendly',
  'starter',
  'low hanging fruit',
])
const LARGE_LABELS = new Set(['epic', 'large', 'major', 'breaking', 'breaking change', 'big', 'xl'])

export const SHORT_TEXT = 400
export const LONG_TEXT = 2000
export const MANY_ITEMS = 8
export const FEW_ITEMS = 2
// Beyond this the text is long anyway (LONG_TEXT), so items are only counted in the start.
const COUNTED_SOURCE = 5000

const ITEM = /^[ \t>]*(?:[-*+]|\d{1,3}[.)])[ \t]+\S/gm

const normalise = (label: string) =>
  label
    .toLowerCase()
    .replace(/[-_\s]+/g, ' ')
    .trim()

/** Lines of the Markdown that start a list item or a checklist item (at most MANY_ITEMS counted). */
export function countItems(markdown: string): number {
  let count = 0
  for (const _ of markdown.slice(0, COUNTED_SOURCE).matchAll(ITEM)) {
    count += 1
    if (count >= MANY_ITEMS) break
  }
  return count
}

/**
 * A rough guess of how big a task is, from its labels and the text of its issue (docs/design.md
 * 6.8). Labels decide first (a task that has both kinds is judged by its text); then the length of
 * the text (UTF-16 length) and the number of list items in the Markdown. null: there is no text to judge.
 * It says nothing about tokens.
 */
export function estimateSize(
  labels: readonly string[],
  bodyText: string,
  markdown: string,
): SizeEstimate | null {
  const names = labels.map(normalise)
  const small = names.some((name) => SMALL_LABELS.has(name))
  const large = names.some((name) => LARGE_LABELS.has(name))
  if (small !== large) return small ? 'small' : 'large'
  // The test stops at the first visible character: a long text is not copied or scanned.
  if (!/\S/.test(bodyText)) return null
  const length = bodyText.length
  const items = countItems(markdown)
  if (length > LONG_TEXT || items >= MANY_ITEMS) return 'large'
  if (length < SHORT_TEXT && items <= FEW_ITEMS) return 'small'
  return 'medium'
}
