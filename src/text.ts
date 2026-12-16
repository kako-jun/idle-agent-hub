const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/

// C0/C1 controls (after whitespace has become spaces), every format character (bidi controls,
// zero-width characters, soft hyphen, ..) and every default-ignorable code point (fillers, variation
// selectors, the "tag" block, ..) except the two that choose between text and emoji presentation.
// Private-use characters too: src/i18n/bilingual.ts uses three of them as markers in the page.
const INVISIBLE = /(?![\uFE0E\uFE0F])[\p{Cc}\p{Cf}\p{Co}\p{Default_Ignorable_Code_Point}]/gu

/** Make untrusted text safe to show: one line, no invisible or direction-changing characters. */
export function sanitizeText(value: string, max: number): string {
  const clean = value
    .replace(/[\t\n\v\f\r]/g, ' ')
    .replace(INVISIBLE, '')
    .replace(/\s+/g, ' ')
    .trim()
  // Cut by code points so a surrogate pair is never split.
  return Array.from(clean).slice(0, max).join('').trimEnd()
}

export function isOwner(value: unknown): value is string {
  return typeof value === 'string' && OWNER_PATTERN.test(value)
}

export function isRepoName(value: unknown): value is string {
  return typeof value === 'string' && NAME_PATTERN.test(value) && value !== '.' && value !== '..'
}

export function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Build a GitHub issue URL from validated parts only; API-provided URLs are never copied. */
export function issueUrl(owner: string, name: string, number: number): string {
  if (!isOwner(owner) || !isRepoName(name) || !isPositiveInt(number)) {
    throw new Error('invalid issue reference')
  }
  return `https://github.com/${owner}/${name}/issues/${number}`
}

/** ISO 8601 UTC without milliseconds, the one timestamp format stored and compared. */
export function iso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export function isoBefore(now: Date, milliseconds: number): string {
  return iso(new Date(now.getTime() - milliseconds))
}
