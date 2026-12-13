/**
 * Triage Desk — GitHub GraphQL query texts. Cost estimates per query are in
 * the comments next to them.
 */

/*
 * GraphQL cost (GitHub's documented formula): add up the requests needed to
 * fill every connection at its first/last limit, where a nested connection
 * needs one request per parent node; divide by 100 (minimum 1 point).
 *
 * AttentionPR at 25 parent nodes (level 0): reviewRequests, reviews,
 * commits, commits.contexts (25 x 1), comments, reviewThreads, labels and
 * assignees need 25 requests each (200); thread comments need 25 x 10 = 250.
 * One pull search is therefore 1 + 450 = 451 requests, about 5 points.
 */

export const VIEWER_QUERY = `
query ViewerSources {
  viewer {
    login
    name
    avatarUrl
    organizations(first: 11) {
      pageInfo { hasNextPage }
      nodes { login name }
    }
  }
  rateLimit { cost remaining resetAt }
}
`

/*
 * The pull request fields every section classifier reads. Windows are kept
 * where classification needs them: the viewer's latest review is a separate
 * field, so a long review history cannot hide it. Review threads are the
 * dominant cost (threads x comments per PR), so only the 10 most recently
 * started threads and their 5 latest comments are read; replyTo/author/
 * createdAt/body stay because commentRepliesToViewer needs them. `body` is
 * the stored markdown; `bodyText` is rendered per request and was the largest
 * part of the server time on org:llvm (review threads with it timed out, with
 * `body` they took 4.6 s). The comment windows are variables so a lighter
 * pull level can shrink them. Older pages still raise the truncated-history
 * warning through pageInfo.
 */
const PULL_FRAGMENTS = `
fragment PullSearchResults on SearchResultItemConnection {
  issueCount
  pageInfo { hasNextPage endCursor }
  nodes { ...AttentionPR }
}

fragment AttentionPR on PullRequest {
  id
  number
  title
  url
  isDraft
  createdAt
  updatedAt
  repository { nameWithOwner viewerPermission }
  author { __typename login ... on User { name avatarUrl } }
  reviewDecision
  mergeable
  mergeStateStatus
  viewerLatestReview { state submittedAt commit { oid } }
  baseRefName
  headRefName
  headRefOid
  reviewRequests(first: 20) {
    totalCount
    nodes {
      requestedReviewer {
        __typename
        ... on User { login name }
        # Team.name is String! and User.name is String: the same response key
        # with different nullability is a GraphQL field conflict, so alias it.
        ... on Team { slug teamName: name }
      }
    }
  }
  reviews(last: 50) {
    totalCount
    pageInfo { hasPreviousPage }
    nodes { author { __typename login } state submittedAt commit { oid } }
  }
  commits(last: 1) {
    nodes {
      commit {
        oid
        committedDate
        statusCheckRollup {
          state
          contexts(first: 20) {
            totalCount
            pageInfo { hasNextPage }
            nodes {
              __typename
              ... on CheckRun { name status conclusion detailsUrl }
              ... on StatusContext { context state targetUrl }
            }
          }
        }
      }
    }
  }
  comments(last: $commentWindow) {
    totalCount
    pageInfo { hasPreviousPage }
    nodes { author { __typename login } createdAt body }
  }
  reviewThreads(last: $threadWindow) {
    pageInfo { hasPreviousPage }
    nodes {
      comments(last: $threadCommentWindow) {
        pageInfo { hasPreviousPage }
        nodes {
          author { __typename login }
          createdAt
          body
          replyTo { author { login } }
        }
      }
    }
  }
  labels(first: 10) { nodes { name color } }
  assignees(first: 5) { nodes { login } }
}
`

/*
 * Pull request discovery, one query per source: the viewer's teams in that
 * organization and three pull request searches (review requests incl. team
 * requests, PRs the viewer has reviewed, PRs the viewer authored). Cost:
 * teams 1 + 3 x 451, about 1354 requests = 14 points. `search` is non-null,
 * so a failing alias nulls the whole response; issue searches therefore run
 * as their own query and cannot take the pull requests down with them.
 */
export const PULL_SEARCH_QUERY = `
query PullSearch($login: String!, $viewerLogin: String!, $pullPageSize: Int!, $reviewRequestedQ: String!, $reviewedByQ: String!, $authoredQ: String!, $commentWindow: Int!, $threadWindow: Int!, $threadCommentWindow: Int!) {
  rateLimit { cost remaining resetAt }
  owner: repositoryOwner(login: $login) {
    __typename
    login
    ... on Organization {
      teams(first: 50, userLogins: [$viewerLogin]) { nodes { slug name } }
    }
  }
  reviewRequested: search(query: $reviewRequestedQ, type: ISSUE, first: $pullPageSize) {
    ...PullSearchResults
  }
  reviewedBy: search(query: $reviewedByQ, type: ISSUE, first: $pullPageSize) {
    ...PullSearchResults
  }
  authored: search(query: $authoredQ, type: ISSUE, first: $pullPageSize) {
    ...PullSearchResults
  }
}
${PULL_FRAGMENTS}`

/*
 * Issue searches, one query per source. Cost: assigned/new issues 101
 * requests each, mentions 201 (both fragments' connections), about 403
 * requests = 4 points. Only a mention reads comments: the latest five, with
 * their bodies, so a bot's comment that @-mentions the viewer still asks.
 */
export const ISSUE_SEARCH_QUERY = `
query IssueSearch($assignedQ: String!, $newIssuesQ: String!, $mentionsQ: String!) {
  rateLimit { cost remaining resetAt }
  assignedIssues: search(query: $assignedQ, type: ISSUE, first: 50) {
    issueCount
    pageInfo { hasNextPage }
    nodes { ...IssueNode }
  }
  newIssues: search(query: $newIssuesQ, type: ISSUE, first: 50) {
    issueCount
    pageInfo { hasNextPage }
    nodes { ...IssueNode }
  }
  mentions: search(query: $mentionsQ, type: ISSUE, first: 50) {
    issueCount
    pageInfo { hasNextPage }
    nodes { ...IssueNode ...MentionIssue ...MentionPull }
  }
}

fragment IssueNode on Issue {
  id
  number
  title
  url
  createdAt
  updatedAt
  repository { nameWithOwner isPrivate viewerPermission }
  author { __typename login ... on User { name } }
  labels(first: 10) { nodes { name color } }
  assignees(first: 5) { nodes { login } }
}

fragment MentionIssue on Issue {
  comments(last: 5) { totalCount nodes { author { __typename login } createdAt body } }
}

fragment MentionPull on PullRequest {
  id
  number
  title
  url
  createdAt
  updatedAt
  isDraft
  state
  repository { nameWithOwner isPrivate viewerPermission }
  author { __typename login }
  reviewDecision
  mergeable
  comments(last: 5) { totalCount nodes { author { __typename login } createdAt body } }
}
`

/**
 * One page of one pull request search alias: follow-up pages, and every page
 * of a source on a split pull level (about 5 points at 25 per page). On a
 * split level the first page of a source also reads the viewer's teams
 * (`withTeams`), as PullSearch does.
 */
export const PULL_SEARCH_PAGE_QUERY = `
query PullSearchPage($q: String!, $pageSize: Int!, $after: String, $commentWindow: Int!, $threadWindow: Int!, $threadCommentWindow: Int!, $login: String!, $viewerLogin: String!, $withTeams: Boolean!) {
  rateLimit { cost remaining resetAt }
  owner: repositoryOwner(login: $login) @include(if: $withTeams) {
    ... on Organization {
      teams(first: 50, userLogins: [$viewerLogin]) { nodes { slug name } }
    }
  }
  results: search(query: $q, type: ISSUE, first: $pageSize, after: $after) {
    ...PullSearchResults
  }
}
${PULL_FRAGMENTS}`

// The default-branch fields both branch scans read.
const BRANCH_REPO_FRAGMENT = `
fragment BranchRepo on Repository {
  nameWithOwner
  viewerPermission
  defaultBranchRef {
    name
    target {
      ... on Commit {
        oid
        committedDate
        author { user { login } }
        statusCheckRollup {
          state
          contexts(first: 20) {
            totalCount
            pageInfo { hasNextPage }
            nodes {
              __typename
              ... on CheckRun {
                name status conclusion detailsUrl
                checkSuite { workflowRun { event } }
              }
              ... on StatusContext { context state targetUrl }
            }
          }
        }
      }
    }
  }
}
`

/** The branch refs field of a branch scan; `filter` adds refs arguments. */
const branchRefsField = (filter = '') => `branchRefs: refs(refPrefix: "refs/heads/", ${filter}first: 100, orderBy: {field: TAG_COMMIT_DATE, direction: DESC}) {
      totalCount
      nodes {
        name
        target {
          __typename
          ... on Commit {
            oid
            committedDate
            author { user { login } }
            statusCheckRollup { state }
          }
        }
      }
    }`

/*
 * Branch CI only: repositories without pull requests. Per 100-repository page
 * the default-branch contexts need 100 requests and the branch refs 100, so a
 * page costs about 201 requests = 2 points. Branch refs are ordered by their
 * commit date (RefOrderField.TAG_COMMIT_DATE; GitHub documents it for tag
 * prefixes, so for branches it may be ignored). The window stays at 100 refs,
 * the size used before ordering was added, so an ignored order falls back to
 * the previous alphabetical coverage rather than a narrower one. A larger
 * `first` does not change the cost: it counts connections, not nodes.
 */
export const BRANCH_SCAN_QUERY = `
query BranchScan($login: String!, $pageSize: Int!, $after: String) {
  rateLimit { cost remaining resetAt }
  repositoryOwner(login: $login) {
    __typename
    login
    ... on User {
      repositories(first: $pageSize, after: $after, ownerAffiliations: [OWNER], orderBy: {field: PUSHED_AT, direction: DESC}) {
        ...BranchRepoConnection
      }
    }
    ... on Organization {
      repositories(first: $pageSize, after: $after, orderBy: {field: PUSHED_AT, direction: DESC}) {
        ...BranchRepoConnection
      }
    }
  }
}

fragment BranchRepoConnection on RepositoryConnection {
  totalCount
  pageInfo { hasNextPage endCursor }
  nodes {
    ...BranchRepo
    ${branchRefsField()}
  }
}
${BRANCH_REPO_FRAGMENT}`

/*
 * Branch CI of a large source. The organization-wide scan times out there
 * (org:llvm: 502 at 25 repositories; llvm/llvm-project has 1,367 branches,
 * and the per-branch statusCheckRollup is the cost), and the viewer's own
 * branches are only a few among them. So a large source reads only the
 * repositories of the viewer's pull requests found in it and those the viewer
 * committed to or opened pull requests in during the last year (one query per
 * build, about 1 point; GitHub counts a commit only once it is on the default
 * branch), and in each of them only the branches whose name contains the
 * viewer login, such as llvm's
 * `users/<login>/...` convention. Verified on llvm/llvm-project: `refs(query:)`
 * is a case-insensitive substring match on the branch name, and one
 * repository took about 1 s for 1 point.
 */
export const CONTRIBUTED_REPOS_QUERY = `
query ContributedRepos {
  rateLimit { cost remaining resetAt }
  viewer {
    contributionsCollection {
      commitContributionsByRepository(maxRepositories: 100) { repository { nameWithOwner } }
      pullRequestContributionsByRepository(maxRepositories: 100) { repository { nameWithOwner } }
    }
  }
}
`

export const BRANCH_SCAN_REPO_QUERY = `
query BranchScanRepo($owner: String!, $name: String!, $branchQuery: String!) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    ...BranchRepo
    ${branchRefsField('query: $branchQuery, ')}
  }
}
${BRANCH_REPO_FRAGMENT}`
