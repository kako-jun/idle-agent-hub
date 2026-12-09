import { LABEL, MAX_TASKS_PER_REPO } from './config.ts'
import type { BlockEntry, MarkerBasis, RepoRow, TaskRow } from './db.ts'
import { BADGES, type Badge } from './mascots.ts'
import { iso, isOwner, isPositiveInt, isRepoName, sanitizeText } from './text.ts'

const OPT_OUT = /^[ \t>*-]*(?:<!--\s*)?idle-agent-hub\s*:\s*no(?![a-z0-9])/im
const MAINTAINER_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

export function hasOptOut(markdown: string): boolean {
  // A byte order mark would otherwise hide a marker on the first line.
  return OPT_OUT.test(markdown.replace(/^\uFEFF/, ''))
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The first of BADGES (on our own host) that appears in the text. The URL must start where a URL can start (so that another
 * host, or our address inside another URL, does not count) and end where the path ends.
 */
export function findBadge(markdown: string, siteOrigin: string): Badge | null {
  const start = `(?<=^|[\\s"'(<\\[]|\\bsrc(?:set)?=)(?:(?:https?:)?//)?`
  const host = escapeRegExp(new URL(siteOrigin).host)
  const paths = BADGES.map(({ path }) => escapeRegExp(path)).join('|')
  const end = `(?=$|[\\s"'()<>\\]?#])`
  const match = new RegExp(`${start}${host}(${paths})${end}`, 'i').exec(markdown)
  const found = match?.[1]?.toLowerCase()
  return BADGES.find(({ path }) => path === found)?.badge ?? null
}

function isLabel(value: unknown): boolean {
  return typeof value === 'string' && value.toLowerCase() === LABEL
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type Actor = { __typename: string; login: string }
export type MarkerEvent = { createdAt: string; actor: Actor | null }

/**
 * The most recent LabeledEvent for our label that no later UnlabeledEvent cancels.
 * `events` are timeline nodes, oldest first.
 */
export function findMarkerEvent(events: unknown[]): MarkerEvent | null {
  let current: MarkerEvent | null = null
  for (const event of events) {
    if (!isObject(event) || !isObject(event.label) || !isLabel(event.label.name)) continue
    if (event.__typename === 'UnlabeledEvent') {
      current = null
    } else if (event.__typename === 'LabeledEvent' && typeof event.createdAt === 'string') {
      const actor = event.actor
      current = {
        createdAt: event.createdAt,
        actor:
          isObject(actor) && typeof actor.login === 'string' && typeof actor.__typename === 'string'
            ? { __typename: actor.__typename, login: actor.login }
            : null,
      }
    }
  }
  return current
}

export type Authority =
  | { accept: MarkerBasis; actor: string; markedAt: string }
  | { reject: 'no_label_event' | 'unknown_actor' | 'bot_actor' | 'self_labeled_non_maintainer' }

/** Did someone with triage access or more place the label? (docs/design.md 4.2) */
export function decideAuthority(
  event: MarkerEvent | null,
  authorLogin: string | null,
  authorAssociation: string,
): Authority {
  if (!event) return { reject: 'no_label_event' }
  const { actor, createdAt } = event
  if (!actor) return { reject: 'unknown_actor' }
  if (actor.__typename !== 'User') return { reject: 'bot_actor' }
  const found = { actor: actor.login, markedAt: createdAt }
  if (actor.login.toLowerCase() !== authorLogin?.toLowerCase()) {
    return { accept: 'labeled_by_other', ...found }
  }
  if (MAINTAINER_ASSOCIATIONS.has(authorAssociation)) {
    return { accept: 'labeled_by_maintainer_author', ...found }
  }
  return { reject: 'self_labeled_non_maintainer' }
}

export type Evaluation =
  { accept: { task: TaskRow; repo: RepoRow } } | { reject: string; issueId?: number }

function isBlocked(blocklist: BlockEntry[], owner: string, name: string, number: number): boolean {
  const values = {
    owner: owner.toLowerCase(),
    repo: `${owner}/${name}`.toLowerCase(),
    issue: `${owner}/${name}#${number}`.toLowerCase(),
  }
  return blocklist.some((entry) => values[entry.kind] === entry.value)
}

function timestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : iso(new Date(time))
}

/**
 * Validate one search node and apply every gate. Nothing about its shape is trusted.
 * `sweepAccepted` (repository id to task ids accepted in this sweep) is updated on acceptance.
 */
export function evaluateIssue(
  node: unknown,
  blocklist: BlockEntry[],
  sweepAccepted: Map<number, Set<number>>,
): Evaluation {
  if (!isObject(node) || node.__typename !== 'Issue') return { reject: 'not_issue' }
  const issueId = node.databaseId
  if (!isPositiveInt(issueId)) return { reject: 'malformed' }
  const reject = (reason: string): Evaluation => ({ reject: reason, issueId })

  const { repository, author, comments, labels, timelineItems } = node
  if (
    !isObject(repository) ||
    !isObject(repository.owner) ||
    !(author === null || (isObject(author) && typeof author.login === 'string')) ||
    !isObject(comments) ||
    !isObject(labels) ||
    !Array.isArray(labels.nodes) ||
    !isObject(timelineItems) ||
    !Array.isArray(timelineItems.nodes)
  ) {
    return reject('malformed')
  }

  const owner = repository.owner.login
  const name = repository.name
  const repoId = repository.databaseId
  const stars = repository.stargazerCount
  const language = repository.primaryLanguage
  const number = node.number
  const commentCount = comments.totalCount
  const createdAt = timestamp(node.createdAt)
  const updatedAt = timestamp(node.updatedAt)
  const labelNames = labels.nodes.map((label) => (isObject(label) ? label.name : null))
  if (
    !isOwner(owner) ||
    !isRepoName(name) ||
    !isPositiveInt(repoId) ||
    !isPositiveInt(number) ||
    typeof stars !== 'number' ||
    !Number.isSafeInteger(stars) ||
    typeof commentCount !== 'number' ||
    !Number.isSafeInteger(commentCount) ||
    !(language === null || (isObject(language) && typeof language.name === 'string')) ||
    typeof node.title !== 'string' ||
    typeof node.body !== 'string' ||
    typeof node.state !== 'string' ||
    typeof node.locked !== 'boolean' ||
    typeof node.authorAssociation !== 'string' ||
    typeof repository.isPrivate !== 'boolean' ||
    typeof repository.isArchived !== 'boolean' ||
    typeof repository.isDisabled !== 'boolean' ||
    !createdAt ||
    !updatedAt ||
    !labelNames.every((label) => typeof label === 'string')
  ) {
    return reject('malformed')
  }

  if (node.state !== 'OPEN') return reject('closed')
  if (node.locked) return reject('locked')
  if (!labelNames.some(isLabel)) return reject('label_missing')
  if (repository.isPrivate) return reject('private')
  if (repository.isArchived) return reject('archived')
  if (repository.isDisabled) return reject('disabled')
  if (hasOptOut(node.body)) return reject('issue_opt_out')
  if (isBlocked(blocklist, owner, name, number)) return reject('blocked')

  const authority = decideAuthority(
    findMarkerEvent(timelineItems.nodes),
    author ? (author.login as string) : null,
    node.authorAssociation,
  )
  if ('reject' in authority) return reject(authority.reject)
  const markedAt = timestamp(authority.markedAt)
  if (!markedAt) return reject('malformed')

  const accepted = sweepAccepted.get(repoId) ?? new Set<number>()
  if (!accepted.has(issueId) && accepted.size >= MAX_TASKS_PER_REPO) return reject('repo_cap')
  accepted.add(issueId)
  sweepAccepted.set(repoId, accepted)

  const otherLabels = (labelNames as string[])
    .filter((label) => !isLabel(label))
    .map((label) => sanitizeText(label, 50))
    .filter((label) => label !== '')
    .slice(0, 8)

  return {
    accept: {
      repo: {
        id: repoId,
        owner,
        name,
        stars,
        primary_language: language ? sanitizeText(language.name as string, 40) || null : null,
      },
      task: {
        id: issueId,
        repo_id: repoId,
        number,
        title: sanitizeText(node.title, 300) || '(no title)',
        labels_json: JSON.stringify(otherLabels),
        comment_count: commentCount,
        issue_created_at: createdAt,
        issue_updated_at: updatedAt,
        marker_actor: sanitizeText(authority.actor, 50),
        marker_basis: authority.accept,
        marked_at: markedAt,
      },
    },
  }
}
