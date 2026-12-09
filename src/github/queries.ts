import { README_PATHS } from '../config.ts'

export const SEARCH_TASKS_QUERY = `query SearchTasks($q: String!, $first: Int!, $after: String) {
  rateLimit { cost remaining resetAt }
  search(query: $q, type: ISSUE, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on Issue {
        databaseId number title url state locked createdAt updatedAt body authorAssociation
        author { __typename login }
        comments { totalCount }
        labels(first: 20) { nodes { name } }
        timelineItems(last: 20, itemTypes: [LABELED_EVENT, UNLABELED_EVENT]) {
          nodes { __typename
            ... on LabeledEvent { createdAt actor { __typename login } label { name } }
            ... on UnlabeledEvent { createdAt label { name } } }
        }
        repository { databaseId name owner { login } url isPrivate isArchived isFork isDisabled
                     stargazerCount primaryLanguage { name } }
      }
    }
  }
}`

/**
 * One query for `count` repositories (aliases r0..). Owner and name are always variables
 * ($o0, $n0, ..) and never part of the query text.
 */
export function buildReadmeQuery(count: number): string {
  const indexes = Array.from({ length: count }, (_, index) => index)
  const variables = indexes.map((i) => `$o${i}: String!, $n${i}: String!`).join(', ')
  const blobs = README_PATHS.map(
    (path, i) => `    p${i}: object(expression: "HEAD:${path}") { ...B }`,
  ).join('\n')
  const repositories = indexes
    .map((i) => `  r${i}: repository(owner: $o${i}, name: $n${i}) {\n    databaseId\n${blobs}\n  }`)
    .join('\n')
  return `query Readmes(${variables}) {
${repositories}
}
fragment B on Blob { byteSize isTruncated isBinary text }`
}
