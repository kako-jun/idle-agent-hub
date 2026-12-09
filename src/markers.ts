import { LABEL, MAX_TASKS_PER_REPO } from './config.ts'
import type { BadgeTaskRow, BlockEntry, MarkerBasis, RepoRow, TaskRow } from './db.ts'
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
 * The parts of a README that are displayed: without code blocks, comments and code spans. A badge
 * shown as an example, or commented out, is not a badge.
 */
function displayedText(markdown: string): string {
  const kept: string[] = []
  let fence: string | null = null
  let indented = false
  let blank = true
  for (const line of markdown.replace(/^﻿/, '').split(/\r?\n/)) {
    const mark = /^[ \t>]*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark?.startsWith(fence)) fence = null
      continue
    }
    if (mark) {
      fence = mark
      continue
    }
    indented = /^(?: {4}|\t)/.test(line) && (blank || indented)
    blank = line.trim() === ''
    if (!indented) kept.push(line)
  }
  return kept
    .join('\n')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<(pre|code)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/(`+)(?:(?!\1)[^\n])+\1/g, ' ')
}

/** What must come right before the address for it to be used as an image. */
const IMAGE_BEFORE = new RegExp(
  [
    String.raw`!\[[^\]\n]*\]\([ \t]*<?`, // ![alt](
    String.raw`\ssrc(?:set)?[ \t]*=[ \t]*["']?`, // <img src=
    String.raw`\.\.[ \t]+(?:\|[^|\n]*\|[ \t]+)?image::[ \t]+`, // reStructuredText
    String.raw`(?:^|\n)[ \t]{0,3}\[[^\]\n]+\]:[ \t]*<?`, // [name]: (a reference definition)
  ]
    .map((form) => `(?:${form})$`)
    .join('|'),
  'i',
)

/**
 * The first of BADGES (on our own host) shown as an image. Requiring image syntax right before the
 * address also keeps out other hosts and our address inside another URL.
 */
export function findBadge(markdown: string, siteOrigin: string): Badge | null {
  const host = escapeRegExp(new URL(siteOrigin).host)
  const paths = BADGES.map(({ path }) => escapeRegExp(path)).join('|')
  const address = new RegExp(`(?:(?:https?:)?//)?${host}(${paths})(?=$|[\\s"'()<>\\]?#])`, 'gi')
  // Cheap way out for the usual README, which does not mention us at all.
  if (!address.test(markdown)) return null
  address.lastIndex = 0
  const text = displayedText(markdown)
  for (const match of text.matchAll(address)) {
    if (!IMAGE_BEFORE.test(text.slice(Math.max(0, match.index - 300), match.index))) continue
    const found = match[1]?.toLowerCase()
    return BADGES.find(({ path }) => path === found)?.badge ?? null
  }
  return null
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
  | { accept: { task: TaskRow; repo: RepoRow } }
  // labelOnly: only the label listing is refused; the issue may still be listed by a badge.
  | { reject: string; issueId?: number; labelOnly?: true }

export type BadgeEvaluation =
  { accept: BadgeTaskRow } | { reject: string; issueId?: number; remove?: true }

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

export type Repository = RepoRow & {
  isPrivate: boolean
  isArchived: boolean
  isDisabled: boolean
  isFork: boolean
}

// Anything else only means that no activity graph is shown.
const ownerType = (value: unknown) => (value === 'User' || value === 'Organization' ? value : null)

/** Validate a repository object from GitHub. */
export function evaluateRepository(value: unknown): Repository | null {
  if (!isObject(value) || !isObject(value.owner)) return null
  const owner = value.owner.login
  const { name, databaseId, stargazerCount: stars, primaryLanguage: language } = value
  const { isPrivate, isArchived, isDisabled, isFork } = value
  if (
    !isOwner(owner) ||
    !isRepoName(name) ||
    !isPositiveInt(databaseId) ||
    typeof stars !== 'number' ||
    !Number.isSafeInteger(stars) ||
    !(language === null || (isObject(language) && typeof language.name === 'string')) ||
    typeof isPrivate !== 'boolean' ||
    typeof isArchived !== 'boolean' ||
    typeof isDisabled !== 'boolean' ||
    typeof isFork !== 'boolean'
  ) {
    return null
  }
  return {
    id: databaseId,
    owner,
    name,
    stars,
    primary_language: language ? sanitizeText(language.name as string, 40) || null : null,
    owner_type: ownerType(value.owner.__typename),
    isPrivate,
    isArchived,
    isDisabled,
    isFork,
  }
}

type Issue = {
  task: BadgeTaskRow
  authorLogin: string | null
  authorType: string | null
  authorAssociation: string
  labelNames: string[]
}

/**
 * Validate an issue and apply the gates that hold however it is listed. Nothing about its shape is
 * trusted. A rejection with an issueId means that a stored task must be deleted.
 */
function readIssue(
  node: unknown,
  repository: Repository | null,
  blocklist: BlockEntry[],
): { issue: Issue } | { reject: string; issueId?: number } {
  if (!isObject(node) || node.__typename !== 'Issue') return { reject: 'not_issue' }
  const issueId = node.databaseId
  if (!isPositiveInt(issueId)) return { reject: 'malformed' }
  const reject = (reason: string) => ({ reject: reason, issueId })

  const { author, comments, labels, number } = node
  if (
    !repository ||
    !(author === null || (isObject(author) && typeof author.login === 'string')) ||
    !isObject(comments) ||
    !isObject(labels) ||
    !Array.isArray(labels.nodes)
  ) {
    return reject('malformed')
  }

  const commentCount = comments.totalCount
  const createdAt = timestamp(node.createdAt)
  const updatedAt = timestamp(node.updatedAt)
  const labelNames = labels.nodes.map((label) => (isObject(label) ? label.name : null))
  if (
    !isPositiveInt(number) ||
    typeof commentCount !== 'number' ||
    !Number.isSafeInteger(commentCount) ||
    typeof node.title !== 'string' ||
    typeof node.body !== 'string' ||
    typeof node.state !== 'string' ||
    typeof node.locked !== 'boolean' ||
    typeof node.authorAssociation !== 'string' ||
    !createdAt ||
    !updatedAt ||
    !labelNames.every((label) => typeof label === 'string')
  ) {
    return reject('malformed')
  }

  if (node.state !== 'OPEN') return reject('closed')
  if (node.locked) return reject('locked')
  if (repository.isPrivate) return reject('private')
  if (repository.isArchived) return reject('archived')
  if (repository.isDisabled) return reject('disabled')
  if (hasOptOut(node.body)) return reject('issue_opt_out')
  if (isBlocked(blocklist, repository.owner, repository.name, number)) return reject('blocked')

  const otherLabels = labelNames
    .filter((label) => !isLabel(label))
    .map((label) => sanitizeText(label as string, 50))
    .filter((label) => label !== '')
    .slice(0, 8)

  return {
    issue: {
      task: {
        id: issueId,
        repo_id: repository.id,
        number,
        title: sanitizeText(node.title, 300) || '(no title)',
        labels_json: JSON.stringify(otherLabels),
        comment_count: commentCount,
        issue_created_at: createdAt,
        issue_updated_at: updatedAt,
      },
      authorLogin: author ? (author.login as string) : null,
      authorType: author && typeof author.__typename === 'string' ? author.__typename : null,
      authorAssociation: node.authorAssociation,
      labelNames: labelNames as string[],
    },
  }
}

export function repoRow(repository: Repository): RepoRow {
  const { id, owner, name, stars, primary_language, owner_type } = repository
  return { id, owner, name, stars, primary_language, owner_type }
}

/**
 * Should the label list this search node? `sweepAccepted` (repository id to task ids accepted in
 * this sweep) is updated on acceptance.
 */
export function evaluateIssue(
  node: unknown,
  blocklist: BlockEntry[],
  sweepAccepted: Map<number, Set<number>>,
): Evaluation {
  const repository = isObject(node) ? evaluateRepository(node.repository) : null
  const read = readIssue(node, repository, blocklist)
  if ('reject' in read) return read
  const { task, authorLogin, authorAssociation, labelNames } = read.issue
  const issueId = task.id
  const labelOnly = (reason: string): Evaluation => ({ reject: reason, issueId, labelOnly: true })

  const { timelineItems } = node as Record<string, unknown>
  if (!isObject(timelineItems) || !Array.isArray(timelineItems.nodes)) {
    return { reject: 'malformed', issueId }
  }
  if (!labelNames.some(isLabel)) return labelOnly('label_missing')
  const authority = decideAuthority(
    findMarkerEvent(timelineItems.nodes),
    authorLogin,
    authorAssociation,
  )
  if ('reject' in authority) return labelOnly(authority.reject)
  const markedAt = timestamp(authority.markedAt)
  if (!markedAt) return { reject: 'malformed', issueId }

  const accepted = sweepAccepted.get(task.repo_id) ?? new Set<number>()
  if (!accepted.has(issueId) && accepted.size >= MAX_TASKS_PER_REPO) return labelOnly('repo_cap')
  accepted.add(issueId)
  sweepAccepted.set(task.repo_id, accepted)

  return {
    accept: {
      repo: repoRow(repository!),
      task: {
        ...task,
        marker_actor: sanitizeText(authority.actor, 50),
        marker_basis: authority.accept,
        marked_at: markedAt,
      },
    },
  }
}

/**
 * Should the README badge of `repository` list this open issue? (docs/design.md 4.3) `remove`
 * means that the task must go however it was listed.
 */
export function evaluateBadgeIssue(
  node: unknown,
  repository: Repository,
  blocklist: BlockEntry[],
): BadgeEvaluation {
  const read = readIssue(node, repository, blocklist)
  if ('reject' in read) {
    return read.issueId === undefined ? read : { ...read, remove: true }
  }
  const { task, authorType, authorAssociation } = read.issue
  const reject = (reason: string): BadgeEvaluation => ({ reject: reason, issueId: task.id })
  // A fork's README was copied from its parent: its badge is not the fork owner's wish.
  if (repository.isFork) return reject('fork')
  const { assignees } = node as Record<string, unknown>
  if (!isObject(assignees) || assignees.totalCount !== 0) return reject('assigned')
  if (authorType !== 'User') return reject('bot_author')
  if (!MAINTAINER_ASSOCIATIONS.has(authorAssociation)) return reject('outside_author')
  return { accept: task }
}
