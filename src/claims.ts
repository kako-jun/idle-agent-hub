// Who has taken a task (docs/design.md 6.9). Pure functions: no database, no network.
import {
  CLAIM_MARKER,
  CLAIM_MAX_AGE_MS,
  CLAIM_REFERENCES,
  CLAIM_COMMENTS,
  CLAIM_VALID_MS,
} from './config.ts'
import { isOwner, isPositiveInt, isRepoName } from './text.ts'

export type ClaimKind = 'comment' | 'pr'

/** What is stored in the task row. */
export type Claim = { by: string; kind: ClaimKind; at: string; url: string | null; more: number }

// Only the start of a comment is looked at: the line is short, a comment may be 65 KB, and the work
// must stay small however many comments hostile text brings.
const LOOKED_AT = 1000
const LOOKED_LINES = 40
const FENCE = /^(?:`{3,}|~{3,})/

/**
 * Is there a line that is exactly the marker (without case, spaces and tabs around it allowed)?
 * A quoted line (`> ...`), a line with other text, and everything inside a code fence do not
 * count: they quote the marker, they do not say it. An unclosed fence hides the rest.
 */
export function hasClaimLine(body: string): boolean {
  const text = body.slice(0, LOOKED_AT)
  // Cheap way out for the usual comment, which does not say it at all.
  if (!text.toLowerCase().includes(CLAIM_MARKER)) return false
  let fence: string | null = null
  for (const raw of text.split(/\r\n|[\n\r]/, LOOKED_LINES)) {
    const line = raw.trim()
    const opening = FENCE.exec(line)?.[0]
    if (fence !== null) {
      // A fence is closed by a line of the same mark that is at least as long.
      if (opening && opening[0] === fence[0] && opening.length >= fence.length) fence = null
      continue
    }
    if (opening) {
      fence = opening
      continue
    }
    if (line.toLowerCase() === CLAIM_MARKER) return true
  }
  return false
}

type Candidate = { by: string; kind: ClaimKind; at: number; url: string | null }

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The login of a real person (not a bot, not a deleted account), or null. */
function person(author: unknown): string | null {
  if (!isObject(author) || author.__typename !== 'User') return null
  return isOwner(author.login) ? author.login : null
}

function time(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

/**
 * The claim on one issue, from its answer to the claims query (docs/design.md 6.9), or undefined if
 * the answer is not of the shape that we know (then nothing is changed). `null` is a free task.
 * `now` is the time of the reading. A comment claim older than a week, a closed or merged pull
 * request, the issue author's own claim, bots and anything else are not claims. The earliest valid
 * one is kept; the number of other people is counted.
 */
export function evaluateClaims(node: unknown, now: Date): Claim | null | undefined {
  if (!isObject(node) || !isObject(node.comments) || !isObject(node.timelineItems)) return undefined
  const comments = node.comments.nodes
  const references = node.timelineItems.nodes
  if (!Array.isArray(comments) || !Array.isArray(references)) return undefined
  // A closed issue is not a task any more; the other stages remove it.
  if (node.state !== 'OPEN') return null
  const author =
    isObject(node.author) && typeof node.author.login === 'string'
      ? node.author.login.toLowerCase()
      : null

  const found: Candidate[] = []
  for (const comment of comments.slice(-CLAIM_COMMENTS)) {
    if (!isObject(comment) || typeof comment.body !== 'string') continue
    const by = person(comment.author)
    const at = time(comment.createdAt)
    if (by === null || at === null || by.toLowerCase() === author) continue
    if (now.getTime() - at >= CLAIM_VALID_MS || !hasClaimLine(comment.body)) continue
    found.push({ by, kind: 'comment', at, url: null })
  }
  for (const reference of references.slice(-CLAIM_REFERENCES)) {
    const source = isObject(reference) ? reference.source : null
    if (!isObject(source) || source.__typename !== 'PullRequest' || source.state !== 'OPEN')
      continue
    const by = person(source.author)
    const at = time(source.createdAt)
    const repository = isObject(source.repository) ? source.repository : null
    const owner = isObject(repository?.owner) ? repository.owner.login : null
    // The address is built from validated parts, never copied from the answer.
    if (by === null || at === null || by.toLowerCase() === author) continue
    if (!isOwner(owner) || !isRepoName(repository?.name) || !isPositiveInt(source.number)) continue
    const url = `https://github.com/${owner}/${repository.name}/pull/${source.number}`
    found.push({ by, kind: 'pr', at, url })
  }
  if (found.length === 0) return null
  found.sort((a, b) => a.at - b.at)
  const first = found[0]!
  const others = new Set(found.map((candidate) => candidate.by.toLowerCase()))
  others.delete(first.by.toLowerCase())
  return {
    by: first.by,
    kind: first.kind,
    at: new Date(first.at).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    url: first.url,
    more: others.size,
  }
}

/** The columns of a task row that carry a claim. */
export type ClaimColumns = {
  claim_by: string | null
  claim_kind: ClaimKind | null
  claim_at: string | null
  claim_url: string | null
  claim_more: number
  claim_read_at: string | null
}

/**
 * The claim to show now, or null (the task counts as free). Decided at display time, so that an
 * expired claim stops counting without waiting for a collection: a comment holds for 7 days from
 * its time, a pull request while its stored state is current, and nothing that no answer has
 * confirmed for a day.
 */
export function activeClaim(task: ClaimColumns, now: Date): Claim | null {
  if (task.claim_by === null || task.claim_kind === null || task.claim_at === null) return null
  const read = task.claim_read_at === null ? null : Date.parse(task.claim_read_at)
  if (read === null || Number.isNaN(read) || now.getTime() - read >= CLAIM_MAX_AGE_MS) return null
  const at = Date.parse(task.claim_at)
  if (Number.isNaN(at)) return null
  if (task.claim_kind === 'comment' && now.getTime() - at >= CLAIM_VALID_MS) return null
  return {
    by: task.claim_by,
    kind: task.claim_kind,
    at: task.claim_at,
    url: task.claim_url,
    more: task.claim_more,
  }
}
