import {
  BADGE_ISSUE_PAGE,
  CLAIM_COMMENTS,
  CLAIM_COMMENTS_MAX,
  CLAIM_REFERENCES,
  README_PATHS,
} from '../config.ts'

export const SEARCH_TASKS_QUERY = `query SearchTasks($q: String!, $first: Int!, $after: String) {
  rateLimit { cost remaining resetAt }
  search(query: $q, type: ISSUE, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on Issue {
        databaseId number title url state locked createdAt updatedAt body bodyText authorAssociation
        author { __typename login }
        comments { totalCount }
        labels(first: 20) { nodes { name } }
        timelineItems(last: 20, itemTypes: [LABELED_EVENT, UNLABELED_EVENT]) {
          nodes { __typename
            ... on LabeledEvent { createdAt actor { __typename login } label { name } }
            ... on UnlabeledEvent { createdAt label { name } } }
        }
        repository { databaseId name owner { __typename login } url isPrivate isArchived isFork isDisabled
                     stargazerCount primaryLanguage { name } }
      }
    }
  }
}`

const REPOSITORY_FIELDS = `databaseId name owner { __typename login } isPrivate isArchived isFork isDisabled
    stargazerCount primaryLanguage { name }`

export const BADGE_REPOS_QUERY = `query BadgeRepos($q: String!, $first: Int!, $after: String) {
  rateLimit { cost remaining resetAt }
  search(query: $q, type: REPOSITORY, first: $first, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on Repository { ${REPOSITORY_FIELDS} }
    }
  }
}`

/**
 * The repository search that finds candidates for the badge. The host is quoted: unquoted, GitHub
 * splits it into separate words.
 */
export function badgeSearchQuery(host: string): string {
  return `"${host}" in:readme is:public archived:false sort:updated-desc`
}

/**
 * One query for `count` repositories (aliases r0..). Owner and name are always variables
 * ($o0, $n0, ..) and never part of the query text.
 */
function aliasedQuery(operation: string, count: number, fields: (i: number) => string): string {
  const indexes = Array.from({ length: count }, (_, index) => index)
  const variables = indexes.map((i) => `$o${i}: String!, $n${i}: String!`).join(', ')
  const repositories = indexes
    .map((i) => `  r${i}: repository(owner: $o${i}, name: $n${i}) {\n${fields(i)}\n  }`)
    .join('\n')
  return `query ${operation}(${variables}) {\n${repositories}\n}`
}

const blobFields = (all: readonly string[], paths: readonly string[]) =>
  [
    '    databaseId',
    ...all.flatMap((path, i) =>
      paths.includes(path) ? [`    p${i}: object(expression: "HEAD:${path}") { ...B }`] : [],
    ),
  ].join('\n')

/** First step: which README files exist and how large they are, without their text. */
export function buildReadmeSizeQuery(count: number, all: readonly string[] = README_PATHS): string {
  return `${aliasedQuery('ReadmeSizes', count, () => blobFields(all, all))}
fragment B on Blob { byteSize isTruncated isBinary }`
}

/** Second step: the text of the files named for each repository. */
export function buildReadmeQuery(
  paths: (readonly string[])[],
  all: readonly string[] = README_PATHS,
): string {
  return `${aliasedQuery('Readmes', paths.length, (i) => blobFields(all, paths[i]!))}
fragment B on Blob { byteSize isTruncated isBinary text }`
}

export function buildOpenIssuesQuery(count: number): string {
  const fields = `    ...R
    issues(first: ${BADGE_ISSUE_PAGE}, states: OPEN, filterBy: { assignee: null },
        orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes {
        __typename databaseId number title state locked createdAt updatedAt body authorAssociation
        author { __typename login }
        assignees { totalCount }
        comments { totalCount }
        labels(first: 20) { nodes { name } }
      }
    }`
  return `${aliasedQuery('OpenIssues', count, () => fields)}
fragment R on Repository { ${REPOSITORY_FIELDS} }`
}

const CALENDAR = `__typename
    ... on User { contributionsCollection { contributionCalendar {
      weeks { contributionDays { weekday contributionLevel } } } } }`

/** Contribution calendars of `count` users (aliases r0..). Logins are always variables. */
export function buildUserGraphQuery(count: number): string {
  const indexes = Array.from({ length: count }, (_, index) => index)
  const variables = indexes.map((i) => `$o${i}: String!`).join(', ')
  const owners = indexes
    .map((i) => `  r${i}: repositoryOwner(login: $o${i}) {\n    ${CALENDAR}\n  }`)
    .join('\n')
  return `query UserGraphs(${variables}) {\n  rateLimit { cost remaining resetAt }\n${owners}\n}`
}

const PERSON = '__typename ... on User { login }'

/**
 * Comments and pull request references of `count` listed issues (aliases r0..), for the claim
 * check (docs/design.md 6.9). Owner, name and number are always variables. Only the newest few of
 * each are asked for, and nothing else about the issue.
 */
export function buildClaimsQuery(count: number): string {
  const indexes = Array.from({ length: count }, (_, index) => index)
  const variables = indexes.map((i) => `$o${i}: String!, $n${i}: String!, $k${i}: Int!`).join(', ')
  const issues = indexes
    .map(
      (i) => `  r${i}: repository(owner: $o${i}, name: $n${i}) {
    issue(number: $k${i}) {
      state
      author { ${PERSON} }
      comments(last: ${CLAIM_COMMENTS}) { pageInfo { hasPreviousPage startCursor } nodes { createdAt body author { ${PERSON} } } }
      timelineItems(last: ${CLAIM_REFERENCES}, itemTypes: [CROSS_REFERENCED_EVENT]) {
        nodes { __typename
          ... on CrossReferencedEvent { source { __typename
            ... on PullRequest { number state createdAt author { ${PERSON} }
                                 repository { name owner { login } } } } } }
      }
    }
  }`,
    )
    .join('\n')
  return `query Claims(${variables}) {\n  rateLimit { cost remaining resetAt }\n${issues}\n}`
}

/**
 * The older comments of `count` issues that have more than the first query's newest ones (aliases
 * r0..): the ones before the cursor `$c<i>` that the first answer gave, up to the total of
 * CLAIM_COMMENTS_MAX. Variables only, as above.
 */
export function buildClaimCommentsQuery(count: number): string {
  const indexes = Array.from({ length: count }, (_, index) => index)
  const variables = indexes
    .map((i) => `$o${i}: String!, $n${i}: String!, $k${i}: Int!, $c${i}: String!`)
    .join(', ')
  const issues = indexes
    .map(
      (i) => `  r${i}: repository(owner: $o${i}, name: $n${i}) {
    issue(number: $k${i}) {
      comments(last: ${CLAIM_COMMENTS_MAX - CLAIM_COMMENTS}, before: $c${i}) { nodes { createdAt body author { ${PERSON} } } }
    }
  }`,
    )
    .join('\n')
  return `query ClaimComments(${variables}) {\n  rateLimit { cost remaining resetAt }\n${issues}\n}`
}
