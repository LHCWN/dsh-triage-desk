/**
 * Triage Desk — GitHub data layer.
 *
 * Pure host-side logic: GraphQL query texts, the `gh` runner over
 * `ctx.subprocess`, and the normalization that turns raw GitHub payloads into
 * the snapshot contract the Client half and the `triage_desk` tool consume.
 * No `@deepseek-ai/*` imports: a linked local bundle cannot resolve them.
 */

import { homedir } from 'node:os'
import { classify, NEW_ISSUE_WINDOW_DAYS, SECTION_IDS } from './classify.js'

const GH_MAX_BYTES = 12 * 1024 * 1024
const GH_TIMEOUT_MS = 30_000
export const MAX_ORGS = 10
/** Poll interval bounds and default, in seconds; Settings advertises the same. */
export const REFRESH_SECONDS = { min: 15, max: 3600, default: 1200 }
// Pull requests are discovered by search. GitHub ends a GraphQL request after
// about 10 s of server time and answers HTTP 502/504 or an empty body; on
// org:llvm (12,000+ open PRs, bot comments with full diffs) the combined
// search of level 0 passes that limit. Each level is lighter than the last: a
// source steps down one level when a search still times out after its retry
// (or is too large) and keeps the level for the life of its snapshot store
// (`profiles`). Level 0 is one combined query of
// the three searches; levels 1 and 2 run each search as its own query, with
// smaller pages and, at level 2, smaller comment windows. `maxPages` bounds
// the pages read per search alias and source.
const PULL_LEVELS = [
  { combined: true, pageSize: 25, maxPages: 4, comments: 30, threads: 10, threadComments: 5 },
  { combined: false, pageSize: 10, maxPages: 5, comments: 30, threads: 10, threadComments: 5 },
  { combined: false, pageSize: 5, maxPages: 5, comments: 15, threads: 5, threadComments: 3 },
]
const MAX_PULL_PAGES = Math.max(...PULL_LEVELS.map((level) => level.maxPages))
// Branch CI reads repositories without pull requests: 100 per page (about 2
// points each), newest pushed first, at most 3 pages (300) per source.
const REPO_PAGE_SIZE = 100
const MAX_REPO_PAGES = 3
// A large source's branch CI reads at most this many repositories the viewer
// works in, one query each (see BRANCH_SCAN_REPO_QUERY).
const MAX_CONTRIBUTED_REPOS = 10
// Stop starting new queries when GitHub reports this little quota left (or a
// rate limit). There is no per-refresh point budget: a normal refresh costs
// roughly 20 points per source (see the query comments), so every source and
// search gets its turn instead of the first large source using the budget.
const MIN_RATE_REMAINING = 100
// A source with more new unassigned issues in that window is too busy for the
// list to be triage material (org:llvm: about 1,300), so it lists none and
// gets the narrow branch scan for that build.
const LARGE_NEW_ISSUES = 500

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

const VIEWER_QUERY = `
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
    nodes { author { login } createdAt body }
  }
  reviewThreads(last: $threadWindow) {
    pageInfo { hasPreviousPage }
    nodes {
      comments(last: $threadCommentWindow) {
        pageInfo { hasPreviousPage }
        nodes {
          author { login }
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
const PULL_SEARCH_QUERY = `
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
 * Issue searches, one query per source. Cost: assigned/new issues 151
 * requests each, mentions 201 (both fragments' connections), about 503
 * requests = 5 points.
 */
const ISSUE_SEARCH_QUERY = `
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
    nodes { ...IssueNode ...MentionPull }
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
  author { login ... on User { name } }
  labels(first: 10) { nodes { name color } }
  assignees(first: 5) { nodes { login } }
  comments(last: 5) { totalCount nodes { author { login } createdAt } }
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
  comments(last: 5) { totalCount nodes { author { login } createdAt } }
}
`

/**
 * One page of one pull request search alias: follow-up pages, and every page
 * of a source on a split pull level (about 5 points at 25 per page). On a
 * split level the first page of a source also reads the viewer's teams
 * (`withTeams`), as PullSearch does.
 */
const PULL_SEARCH_PAGE_QUERY = `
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
              ... on CheckRun { name status conclusion detailsUrl }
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
const BRANCH_SCAN_QUERY = `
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
const CONTRIBUTED_REPOS_QUERY = `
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

const BRANCH_SCAN_REPO_QUERY = `
query BranchScanRepo($owner: String!, $name: String!, $branchQuery: String!) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    ...BranchRepo
    ${branchRefsField('query: $branchQuery, ')}
  }
}
${BRANCH_REPO_FRAGMENT}`

/* -------------------------------------------------------------------------- */
/* gh runner                                                                  */
/* -------------------------------------------------------------------------- */

class GhError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'GhError'
    this.code = code
  }
}

const GH_ENV = {
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  GH_PAGER: 'cat',
  NO_COLOR: '1',
  CLICOLOR: '0',
}

const AUTHENTICATION = /gh auth login|authentication|bad credentials|HTTP 401/i
const RATE_LIMIT = /\b(?:rate limit|secondary rate limit|abuse detection)\b/i
const HTTP_STATUS = /\(HTTP (\d{3})\)/
// GitHub's answer when a GraphQL request runs past its server time limit, as
// gh reports it (measured): `gh: HTTP 502` or `gh: HTTP 504` for the HTML
// error page, `unexpected end of JSON input` for an empty body.
const GATEWAY_TIMEOUT = /\bHTTP 50[24]\b|unexpected end of JSON input/i
const isGraphqlRateLimit = (error) => Boolean(error &&
  (error.type === 'RATE_LIMITED' || RATE_LIMIT.test(String(error.message || ''))))

function firstLine(text) {
  const line = String(text || '')
    .split('\n')
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0)
  return line === undefined ? '' : line
}

function classifyGhFailure(result) {
  const message = firstLine(result.stderr) || firstLine(result.stdout) || `gh exited with code ${String(result.exitCode)}`
  if (AUTHENTICATION.test(message)) return new GhError('unauthenticated', message)
  const status = message.match(HTTP_STATUS)
  // GitHub also uses 403 for permission/SAML denials. Only an explicit
  // rate-limit message (or 429) means later sources must stop for quota.
  if (RATE_LIMIT.test(message) || (status !== null && status[1] === '429')) {
    return new GhError('rate-limit', message)
  }
  // Retried once like 'failed'; a pull search that still times out retries
  // lighter instead (PULL_LEVELS).
  if (GATEWAY_TIMEOUT.test(message)) return new GhError('gateway-timeout', message)
  // Other 5xx and everything else is transient/unknown; ghGraphql retries 'failed'.
  return new GhError('failed', message)
}

function runGh(ctx, settings, args, options = {}) {
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : settings.timeoutMs
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
  let handle
  try {
    handle = ctx.subprocess.spawn({
      argv: [settings.ghCommand, ...args],
      cwd: settings.cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: GH_MAX_BYTES },
        stderr: { maxBytes: 64 * 1024 },
      },
      graceMs: 2000,
      signal,
      env: GH_ENV,
    })
  } catch (error) {
    throw new GhError('unavailable', `gh could not start: ${error instanceof Error ? error.message : String(error)}`)
  }
  return handle.done.then(
    (outcome) => {
      const out = handle.collected.stdout.readFrom(0)
      const err = handle.collected.stderr.readFrom(0)
      if (timeout.aborted) throw new GhError('timeout', `gh ${args[0] || ''} timed out after ${timeoutMs}ms`)
      if (out.lossy) throw new GhError('too-large', `gh ${args[0] || ''} output was too large`)
      const result = { exitCode: outcome.exitCode, signal: outcome.signal, stdout: out.text, stderr: err.text }
      if (result.exitCode !== 0) {
        // `gh api graphql` exits 1 when the response contains GraphQL `errors`,
        // even if partial `data` is present. Let ghGraphql parse and report it.
        const trimmed = out.text.trim()
        if (trimmed.startsWith('{')) {
          try {
            const payload = JSON.parse(trimmed)
            if (payload && payload.data !== undefined && payload.data !== null) return result
          } catch {
            // fall through to the classified failure
          }
        }
        throw classifyGhFailure(result)
      }
      return result
    },
    (error) => {
      if (error && error.code === 'ENOENT') {
        throw new GhError('unavailable', 'gh was not found on this machine, or its working directory is missing')
      }
      throw new GhError('unavailable', `gh could not run: ${error instanceof Error ? error.message : String(error)}`)
    },
  )
}

async function ghGraphql(ctx, settings, query, variables, options = {}) {
  const args = ['api', 'graphql', '-f', `query=${query}`]
  for (const [key, value] of Object.entries(variables)) {
    // gh's -F parses typed scalars (booleans, numbers); -f keeps raw strings.
    const typed = typeof value === 'boolean' || typeof value === 'number'
    args.push(typed ? '-F' : '-f', `${key}=${value}`)
  }
  // One quiet retry for transient transport failures (TLS/proxy hiccups are
  // common on VPNs) and GitHub timeouts (one may be a blip; a pull search
  // that times out twice retries lighter, see PULL_LEVELS); authentication
  // and rate-limit failures are final. An oversized response would be just as
  // large again, and a cancelled caller wants no second attempt, so neither
  // is retried.
  const retryable = ['failed', 'timeout', 'gateway-timeout']
  let result
  for (let attempt = 0; ; attempt += 1) {
    try {
      result = await runGh(ctx, settings, args, options)
      break
    } catch (error) {
      const transient = error instanceof GhError && retryable.includes(error.code)
      const cancelled = options.signal !== undefined && options.signal !== null && options.signal.aborted === true
      if (attempt === 0 && transient && !cancelled) {
        await new Promise((resolve) => setTimeout(resolve, 600))
        continue
      }
      throw error
    }
  }
  let payload
  try {
    payload = JSON.parse(result.stdout)
  } catch {
    throw new GhError('failed', 'gh returned non-JSON output')
  }
  const errors = Array.isArray(payload.errors) ? payload.errors : []
  if (payload.data === undefined || payload.data === null) {
    const message = errors.length > 0 ? String(errors[0].message || 'GraphQL error') : 'GraphQL response had no data'
    if (errors.some(isGraphqlRateLimit)) throw new GhError('rate-limit', message)
    throw new GhError('failed', message)
  }
  return { data: payload.data, errors }
}

/* -------------------------------------------------------------------------- */
/* Snapshot builder                                                           */
/* -------------------------------------------------------------------------- */

/** `n` with its noun, for English warning messages. */
const counted = (n, one, many) => `${n} ${n === 1 ? one : many}`

/**
 * A coverage limit: the snapshot is complete within a stated bound (fewer pull
 * requests, a narrower branch scan, a hidden list), not missing data that
 * failed to load. Limits do not make the snapshot partial; the panel shows
 * them in their own notice, rendered from `code` and `params`. `source` is the
 * source login, or null for a limit of the whole refresh.
 */
function limitWarning(code, source, params, message) {
  return { code, kind: 'limit', source, params, message }
}

function iso(value) {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** `values` without later entries that equal an earlier one ignoring case, in order. */
function uniqueIgnoringCase(values) {
  const seen = new Set()
  return values.filter((value) => {
    const key = value.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function checksFromRollup(rollup) {
  if (rollup === null || rollup === undefined) {
    return { state: 'none', failing: [], pending: 0, total: 0, truncated: false }
  }
  const contexts = (rollup.contexts && rollup.contexts.nodes) || []
  const failing = []
  let pending = 0
  for (const context of contexts) {
    if (context === null || context === undefined) continue
    if (context.__typename === 'CheckRun') {
      const conclusion = context.conclusion
      if (['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'].includes(conclusion)) {
        failing.push({ name: context.name || 'check', url: context.detailsUrl || null })
      } else if (context.status !== 'COMPLETED') {
        pending += 1
      }
    } else if (context.__typename === 'StatusContext') {
      if (['FAILURE', 'ERROR'].includes(context.state)) {
        failing.push({ name: context.context || 'status', url: context.targetUrl || null })
      } else if (['PENDING', 'EXPECTED'].includes(context.state)) {
        pending += 1
      }
    }
  }
  let state = 'none'
  if (rollup.state === 'SUCCESS') state = 'success'
  else if (rollup.state === 'FAILURE' || rollup.state === 'ERROR') state = 'failure'
  else if (rollup.state === 'PENDING' || rollup.state === 'EXPECTED') state = 'pending'
  else if (failing.length > 0) state = 'failure'
  else if (pending > 0) state = 'pending'
  const contextsInfo = rollup.contexts || {}
  const truncated = Boolean(contextsInfo.pageInfo && contextsInfo.pageInfo.hasNextPage)
  return { state, failing, pending, total: (contextsInfo.totalCount || contexts.length), truncated }
}

function labelsOf(node) {
  const labels = node.labels && node.labels.nodes
  if (!Array.isArray(labels)) return []
  return labels.map((label) => ({ name: label.name, color: label.color })).filter((label) => Boolean(label.name))
}

function assigneesOf(node) {
  const assignees = node.assignees && node.assignees.nodes
  if (!Array.isArray(assignees)) return []
  return assignees.map((entry) => entry && entry.login).filter(Boolean)
}

function authorOf(actor) {
  if (actor === null || actor === undefined) return { login: 'ghost', name: null, isBot: false, avatarUrl: null }
  return {
    login: actor.login || 'ghost',
    name: actor.name || null,
    isBot: actor.__typename === 'Bot',
    avatarUrl: actor.avatarUrl || null,
  }
}

/* -------------------------------------------------------------------------- */
/* GitHub nodes to forge-neutral facts (shapes in classify.js)                */
/* -------------------------------------------------------------------------- */

// GitHub sends UTC ISO timestamps, so `iso` keeps them as they are.
const REVIEW_STATES = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes-requested',
  COMMENTED: 'commented',
  DISMISSED: 'dismissed',
  PENDING: 'pending',
}

const nodesOf = (connection) => ((connection && connection.nodes) || []).filter((node) => node !== null && node !== undefined)
/** True when a `last:` window left older items unread. */
const hasOlder = (connection) => Boolean(connection && connection.pageInfo && connection.pageInfo.hasPreviousPage)

/**
 * A review or comment author. Unlike a row author, a missing actor stays
 * missing, and the bot flag is unknown when the query did not ask for
 * `__typename`.
 */
function actorOf(actor) {
  if (actor === null || actor === undefined) return null
  return {
    login: actor.login || null,
    isBot: typeof actor.__typename === 'string' ? actor.__typename === 'Bot' : null,
  }
}

function commentOf(comment) {
  return {
    author: actorOf(comment.author),
    at: iso(comment.createdAt),
    body: typeof comment.body === 'string' ? comment.body : null,
    replyTo: (comment.replyTo && comment.replyTo.author && comment.replyTo.author.login) || null,
  }
}

function reviewOf(review, author = actorOf(review.author)) {
  return {
    author,
    state: REVIEW_STATES[review.state] || null,
    at: iso(review.submittedAt),
    commit: review.commit && typeof review.commit.oid === 'string' ? review.commit.oid : null,
  }
}

/** Yes for an administered or maintained repository, no for a lower permission, unknown without one. */
function maintainsOf(repository) {
  const permission = repository && repository.viewerPermission
  if (typeof permission !== 'string') return null
  return permission === 'ADMIN' || permission === 'MAINTAIN'
}

/**
 * GitHub's merge state as gates. `mergeable` is computed lazily: until it is
 * `MERGEABLE` or `CONFLICTING` the conflict gate is unknown. `BLOCKED` is a
 * repository rule (branch protection, rulesets); the review decision maps to
 * the approval and requested-changes gates. Only gates that keep a pull
 * request from Ready to merge are mapped: `BEHIND` and `UNSTABLE` do not
 * block it, checks are judged from `checks` under the green-checks setting,
 * and a draft is the `draft` fact.
 */
function mergeabilityOf(pr) {
  const blockers = []
  const unknown = []
  if (pr.mergeable === 'CONFLICTING') blockers.push('conflict')
  else if (pr.mergeable !== 'MERGEABLE') unknown.push('conflict')
  if (pr.mergeStateStatus === 'BLOCKED') blockers.push('policy')
  if (pr.reviewDecision === 'REVIEW_REQUIRED') blockers.push('approvals')
  if (pr.reviewDecision === 'CHANGES_REQUESTED') blockers.push('changes-requested')
  return { blockers, unknown }
}

/** Records the `last:` windows that left older reviews, comments or threads unread. */
function countTruncated(pr, truncated) {
  if (hasOlder(pr.reviews)) truncated.reviews += 1
  if (hasOlder(pr.comments)) truncated.comments += 1
  if (hasOlder(pr.reviewThreads)) truncated.threads += 1
  for (const thread of nodesOf(pr.reviewThreads)) {
    if (hasOlder(thread.comments)) truncated.threads += 1
  }
}

/**
 * GitHub's review requests. A team outside the membership the adapter read
 * is unknown, not "no": that read can miss teams (no read:org scope, more
 * than 50 teams, nested teams). When the `review-requested:` search matched
 * the pull request and no direct or known team request explains it, the
 * search says the viewer is in a requested team, so the first one still
 * requested is marked as the viewer's. The request list must still contain a
 * team, so a stale search index cannot resurrect a request already satisfied.
 */
function requestsOf(pr, found, teams, viewerLogin) {
  const requests = []
  for (const entry of nodesOf(pr.reviewRequests)) {
    const reviewer = entry.requestedReviewer
    if (reviewer && reviewer.__typename === 'User') {
      requests.push({ role: 'reviewer', reviewer: { type: 'user', login: reviewer.login }, state: 'pending' })
    } else if (reviewer && reviewer.__typename === 'Team') {
      const member = teams.includes(reviewer.slug) ? true : null
      requests.push({ role: 'reviewer', reviewer: { type: 'team', slug: reviewer.slug, name: reviewer.teamName || null, member }, state: 'pending' })
    }
  }
  const teamRequests = requests.map((request) => request.reviewer).filter((reviewer) => reviewer.type === 'team')
  const direct = requests.some((request) => request.reviewer.type === 'user' && request.reviewer.login === viewerLogin)
  if (found.has('reviewRequested') && !direct && teamRequests.length > 0 && !teamRequests.some((team) => team.member === true)) {
    teamRequests[0].member = true
  }
  return requests
}

/**
 * An `AttentionPR` node as a pull request fact. `found` holds the search
 * aliases that matched it; `teams` the viewer's team slugs in the source as
 * far as they could be read.
 */
function pullFact(pr, repoName, found, teams, viewerLogin) {
  const commitNode = pr.commits && pr.commits.nodes && pr.commits.nodes[0]
  const headCommit = commitNode && commitNode.commit
  const reviews = nodesOf(pr.reviews).map((review) => reviewOf(review))
  // The viewer's latest review is read outside the `last:` window, so the
  // window cannot hide it. First, so it wins a tie with its windowed copy.
  if (pr.viewerLatestReview && pr.viewerLatestReview.submittedAt) {
    reviews.unshift(reviewOf(pr.viewerLatestReview, { login: viewerLogin, isBot: false }))
  }
  const comments = nodesOf(pr.comments).map(commentOf)
  for (const thread of nodesOf(pr.reviewThreads)) {
    for (const comment of nodesOf(thread.comments)) comments.push(commentOf(comment))
  }
  return {
    id: `${repoName}#${pr.number}`,
    repo: repoName,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: authorOf(pr.author),
    createdAt: iso(pr.createdAt),
    updatedAt: iso(pr.updatedAt),
    draft: Boolean(pr.isDraft),
    headRef: pr.headRefName || null,
    headSha: pr.headRefOid || (headCommit && headCommit.oid) || null,
    headAt: headCommit ? iso(headCommit.committedDate) : null,
    approved: pr.reviewDecision === 'APPROVED',
    requests: requestsOf(pr, found, teams, viewerLogin),
    reviews,
    comments,
    mergeability: mergeabilityOf(pr),
    checks: checksFromRollup(headCommit ? headCommit.statusCheckRollup : null),
    labels: labelsOf(pr),
    assignees: assigneesOf(pr),
    display: {
      reviewDecision: pr.reviewDecision || null,
      mergeable: pr.mergeable || null,
      mergeStateStatus: pr.mergeStateStatus || null,
    },
  }
}

/**
 * The failing branches of a scanned repository: its default branch and the
 * listed ones. Only failing CI is triage material, and a repository page
 * lists up to 100 refs for each of 100 repositories, so the rest are skipped
 * here instead of being built and dropped.
 */
function branchFacts(source, repo) {
  const repoName = repo.nameWithOwner
  const viewerMaintains = maintainsOf(repo)
  const facts = []
  const add = (name, target, isDefault) => {
    // checksFromRollup maps both FAILURE and ERROR to `failure`. Listed refs
    // read only `statusCheckRollup { state }` (see branchRefsField), so their
    // checks carry no names or counts; the default branch reads its contexts.
    const checks = checksFromRollup(target.statusCheckRollup)
    if (checks.state !== 'failure') return
    facts.push({
      id: `${source.login}@${repoName}@${name}`,
      repo: repoName,
      ref: name,
      isDefault,
      commit: target.oid || null,
      committedAt: iso(target.committedDate),
      author: (target.author && target.author.user && target.author.user.login) || null,
      url: `https://github.com/${repoName}/tree/${name}`,
      checks,
      viewerMaintains,
    })
  }
  const defaultBranch = repo.defaultBranchRef
  if (defaultBranch && defaultBranch.target) add(defaultBranch.name, defaultBranch.target, true)
  for (const branch of nodesOf(repo.branchRefs)) {
    if (!branch.target) continue
    if (defaultBranch && branch.name === defaultBranch.name) continue
    add(branch.name, branch.target, false)
  }
  return facts
}

/** The fields an issue search node shares with a mention; null without a repository. */
function issueFields(node) {
  const repoName = node.repository && node.repository.nameWithOwner
  if (!repoName) return null
  return {
    id: `${repoName}#${node.number}`,
    repo: repoName,
    number: node.number,
    title: node.title,
    url: node.url,
    author: authorOf(node.author),
    createdAt: iso(node.createdAt),
    updatedAt: iso(node.updatedAt),
    labels: labelsOf(node),
    assignees: assigneesOf(node),
  }
}

function issueFact(node) {
  const fields = issueFields(node)
  return fields && { ...fields, viewerMaintains: maintainsOf(node.repository) }
}

function mentionFact(node) {
  const fields = issueFields(node)
  return fields && {
    ...fields,
    kind: typeof node.url === 'string' && node.url.includes('/pull/') ? 'pull' : 'issue',
    comments: nodesOf(node.comments).map(commentOf),
    display: { reviewDecision: node.reviewDecision || null, mergeable: node.mergeable || null },
  }
}

/** The `settings` block a snapshot reports: the saved settings it was built for. */
function snapshotSettings(settings) {
  return {
    orgs: settings.orgs,
    includePersonal: settings.includePersonal,
    sourcesAuto: settings.orgs.length === 0,
    refreshSeconds: settings.refreshSeconds,
    requireGreenChecks: settings.requireGreenChecks,
    includeBotReviews: settings.includeBotReviews,
  }
}

/**
 * Build the snapshot. Throws a GhError on environment failures; section-level
 * failures are collected as warnings so one bad query does not blank the page.
 * `profiles` maps a source key to what earlier builds learned about that
 * source (`level`: its pull level, `large`); the snapshot store keeps one Map
 * for its lifetime, so a GitHub settings change starts over. `signal` cancels the
 * build's gh calls.
 */
async function buildSnapshot(ctx, settings, { signal, profiles = new Map() } = {}) {
  const startedAt = Date.now()
  const warnings = []
  const truncated = { reviews: 0, comments: 0, threads: 0, search: 0 }
  const meta = { calls: [], rateLimit: null, durationMs: 0 }

  const viewerResult = await ghGraphql(ctx, settings, VIEWER_QUERY, {}, { signal })
  recordRateLimit(meta, viewerResult.data, 'ViewerSources')
  for (const error of viewerResult.errors) {
    warnings.push({ code: 'graphql-viewer', message: String((error && error.message) || 'GraphQL partial error') })
  }
  const viewerNode = viewerResult.data.viewer || {}
  const viewerLogin = viewerNode.login || ''
  if (viewerLogin === '') throw new GhError('unauthenticated', 'gh did not return a signed-in viewer')

  const memberOrgs = []
  const organizations = (viewerNode.organizations && viewerNode.organizations.nodes) || []
  for (const organization of organizations) {
    if (organization === null || organization === undefined || typeof organization.login !== 'string') continue
    memberOrgs.push(organization.login)
  }

  // Configured organizations win; auto-detection shares their quota bound.
  // Ask for one extra membership so truncation is explicit even at the limit.
  const selectedOrgs = settings.orgs.length > 0 ? settings.orgs : memberOrgs
  const uniqueOrgs = uniqueIgnoringCase(selectedOrgs)
  const orgLogins = uniqueOrgs.slice(0, MAX_ORGS)
  if (uniqueOrgs.length > MAX_ORGS ||
      (settings.orgs.length === 0 && viewerNode.organizations?.pageInfo?.hasNextPage)) {
    warnings.push(limitWarning('orgs-truncated', null, { max: MAX_ORGS },
      `Only the first ${MAX_ORGS} organizations are scanned; choose which ones in Settings.`))
  }
  const sources = []
  if (settings.includePersonal) {
    sources.push({ kind: 'user', login: viewerLogin, label: viewerLogin })
  }
  for (const login of orgLogins) {
    if (!sources.some((source) => source.kind === 'org' && source.login === login)) {
      sources.push({ kind: 'org', login, label: login })
    }
  }
  if (sources.length === 0) {
    throw new GhError('no-sources', 'no sources are enabled; add an organization or enable personal repositories')
  }

  const meLogins = new Set([viewerLogin, ...settings.meLogins].filter(Boolean))
  const today = new Date()
  const issueCutoff = new Date(today.getTime() - NEW_ISSUE_WINDOW_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10)

  const sourceSummaries = []
  const sourceFacts = []
  let firstScanError = null
  let quotaExhausted = viewerResult.errors.some(isGraphqlRateLimit)

  // Gate for every query after ViewerSources. Returns false once GitHub has
  // reported a rate limit or the remaining quota reached MIN_RATE_REMAINING,
  // and records the `scan-budget` warning the first time it says no.
  const canStartQuery = () => {
    let reason = null
    if (quotaExhausted) {
      reason = 'GitHub reported a rate limit; remaining pages, sources and searches were skipped.'
    } else if (meta.rateLimit !== null && meta.rateLimit.remaining <= MIN_RATE_REMAINING) {
      reason = `Scan stopped to protect API quota (${meta.rateLimit.remaining} points remaining); some sources, searches or repositories were not scanned.`
    }
    if (reason === null) return true
    if (!warnings.some((warning) => warning.code === 'scan-budget')) warnings.push({ code: 'scan-budget', message: reason })
    return false
  }

  const sourceName = (source) => `${source.kind}:${source.login}`
  const errorText = (error) => (error instanceof Error ? error.message : String(error))

  // One GraphQL request for a source. Partial errors become warnings; a
  // rate-limit error (partial or thrown) stops the remaining queries.
  const runQuery = async (state, text, variables, call, warningCode) => {
    try {
      const result = await ghGraphql(ctx, settings, text, variables, { signal })
      recordRateLimit(meta, result.data, `${call}:${sourceName(state.source)}`)
      if (result.errors.some(isGraphqlRateLimit)) quotaExhausted = true
      for (const error of result.errors) {
        warnings.push({
          code: warningCode,
          message: `${sourceName(state.source)}: ${String((error && error.message) || 'GraphQL partial error')}`,
        })
      }
      return result.data
    } catch (error) {
      if (error instanceof GhError && error.code === 'rate-limit') quotaExhausted = true
      throw error
    }
  }
  const sourceUnavailable = (state, what, error) => {
    warnings.push({ code: 'source-unavailable', message: `${sourceName(state.source)}: ${what} failed: ${errorText(error)}` })
  }

  // Pull requests are discovered per source by search, not by reading every
  // repository: GitHub's `review-requested:` also matches requests to teams
  // the viewer belongs to, `reviewed-by:` finds re-review candidates, and
  // `author:` covers merge/respond/CI. The searches use the signed-in viewer
  // only. Extra `meLogins` still classify ownership, requests and activity on
  // the PRs found, but are not searched themselves: every login would add
  // three more nested searches per source, and that quota is the reason this
  // layer moved to search.
  const PULL_SEARCHES = [
    { alias: 'reviewRequested', label: 'review requests', qualifier: `review-requested:${viewerLogin}` },
    { alias: 'reviewedBy', label: 'reviewed by you', qualifier: `reviewed-by:${viewerLogin}` },
    { alias: 'authored', label: 'authored by you', qualifier: `author:${viewerLogin}` },
  ]
  const prefixOf = (source) => (source.kind === 'org' ? `org:${source.login}` : `user:${source.login}`)
  const pullQuery = (source, search) =>
    `${prefixOf(source)} is:pr is:open archived:false ${search.qualifier} sort:updated-desc`

  const levelOf = (state) => PULL_LEVELS[state.profile.level]
  // Any query of the source succeeded, so its results are shown.
  const reached = (state) => state.scanned || state.issueData !== null
  // The most pull requests one search reads at a level, over all its pages.
  const pullBound = (level) => level.pageSize * level.maxPages
  // GitHub could not serve the request at this size: it timed out (after the
  // retry) or the response passed GH_MAX_BYTES. A smaller request may pass.
  const isOverload = (error) => error instanceof GhError && (error.code === 'gateway-timeout' || error.code === 'too-large')
  // An overloaded source stays large for the life of its profile.
  const markLarge = (state) => {
    state.profile.large = true
  }
  // A large source hides its new unassigned issues and gets the narrow branch
  // scan: overloaded once (sticky), or busy in this build's issue search.
  const isLarge = (state) => state.profile.large || state.busy
  const profileOf = (source) => {
    const key = sourceName(source).toLowerCase()
    if (!profiles.has(key)) profiles.set(key, { level: 0, large: false })
    return profiles.get(key)
  }
  const states = sources.map((source) => ({
    source,
    profile: profileOf(source),
    // A pull request search succeeded (the inbox guard below).
    scanned: false,
    // This build ran the source's pull searches (quota may stop it earlier).
    pullsTried: false,
    // More new unassigned issues in this build than LARGE_NEW_ISSUES.
    busy: false,
    teams: settings.teams,
    issueData: null,
    pulls: new Map(),
    pullPages: [],
    repos: [],
    seenRepos: new Set(),
    repoCursors: new Set(),
    repoAfter: null,
    repoTotal: 0,
    repoNext: true,
    repoMore: false,
    repoPages: 0,
  }))

  const pullsTruncated = (state, search, connection, read) => {
    const total = connection && typeof connection.issueCount === 'number' ? connection.issueCount : null
    const login = state.source.login
    warnings.push(limitWarning('prs-truncated', login, { list: search.alias, read, total },
      `${login}: ${search.label}, showing the ${read} most recently updated of ${total === null ? 'more' : total} open pull requests`))
  }

  // Adds one search page to the source and queues the next page while the
  // per-alias page bound allows; a repeated cursor ends the alias.
  const collectPulls = (state, search, connection, page) => {
    if (!connection) return
    const entry = state.pullPages.find((pending) => pending.search === search) || null
    const cursors = entry === null ? new Set() : entry.cursors
    let read = entry === null ? 0 : entry.read
    for (const pr of connection.nodes || []) {
      const repoName = pr && pr.repository && pr.repository.nameWithOwner
      if (typeof repoName !== 'string' || typeof pr.number !== 'number') continue
      read += 1
      const key = `${repoName}#${pr.number}`
      const known = state.pulls.get(key)
      if (known) known.found.add(search.alias)
      else state.pulls.set(key, { pr, repoName, found: new Set([search.alias]) })
    }
    const cursor = connection.pageInfo && connection.pageInfo.endCursor
    const more = Boolean(connection.pageInfo && connection.pageInfo.hasNextPage)
    const level = levelOf(state)
    const next = more && typeof cursor === 'string' && cursor !== '' && !cursors.has(cursor) &&
      page < level.maxPages && read < pullBound(level)
    if (more && !next) pullsTruncated(state, search, connection, read)
    if (next) cursors.add(cursor)
    const pending = { search, cursors, read, after: next ? cursor : null, page, connection }
    state.pullPages = state.pullPages.filter((other) => other.search !== search).concat([pending])
  }

  const windowsOf = (level) => ({
    commentWindow: level.comments,
    threadWindow: level.threads,
    threadCommentWindow: level.threadComments,
  })
  // An overload moves the source one pull level down, and a source that
  // needed a lighter level is large; false when the error is something else
  // or the source is already at the lightest level.
  const stepDown = (state, error) => {
    if (!isOverload(error) || state.profile.level === PULL_LEVELS.length - 1) return false
    state.profile.level += 1
    markLarge(state)
    return true
  }
  // One page of one search alias at the source's current level, stepping down
  // on overloads; `read` is what the alias already holds, so the page is cut
  // to the level's bound (null once it is reached). `withTeams` also reads
  // the viewer's teams in the source, once per source on a split level.
  const searchPage = async (state, search, after, read, withTeams = false) => {
    for (;;) {
      const level = levelOf(state)
      const pageSize = Math.min(level.pageSize, pullBound(level) - read)
      if (pageSize <= 0) return null
      try {
        const data = await runQuery(
          state,
          PULL_SEARCH_PAGE_QUERY,
          {
            q: pullQuery(state.source, search),
            pageSize,
            ...windowsOf(level),
            ...(after ? { after } : {}),
            login: state.source.login,
            viewerLogin,
            withTeams,
          },
          `search-page:${search.alias}`,
          'graphql-search',
        )
        if (withTeams) readTeams(state, data.owner)
        return data.results || null
      } catch (error) {
        if (!stepDown(state, error)) throw error
      }
    }
  }
  const readTeams = (state, owner) => {
    const orgTeams = owner && owner.teams && Array.isArray(owner.teams.nodes)
      ? owner.teams.nodes.map((team) => team && team.slug).filter(Boolean)
      : []
    if (orgTeams.length > 0) state.teams = orgTeams
  }
  const pullSearchFailed = (state, what, error) => {
    if (firstScanError === null) firstScanError = error
    sourceUnavailable(state, what, error)
  }

  // 1. Pull request discovery and issue searches for every source before any
  //    follow-up page, so a large source cannot use up the quota floor before
  //    the others are seen. A failed search loses only its own results: the
  //    other searches, issues and branch CI of the source still run.
  for (const state of states) {
    if (!canStartQuery()) break
    const { source } = state
    state.pullsTried = true
    const level = levelOf(state)
    if (level.combined) {
      const pullVariables = { login: source.login, viewerLogin, pullPageSize: level.pageSize, ...windowsOf(level) }
      for (const search of PULL_SEARCHES) pullVariables[`${search.alias}Q`] = pullQuery(source, search)
      try {
        const data = await runQuery(state, PULL_SEARCH_QUERY, pullVariables, 'pulls', 'graphql-search')
        state.scanned = true
        readTeams(state, data.owner)
        for (const search of PULL_SEARCHES) collectPulls(state, search, data[search.alias], 1)
      } catch (error) {
        if (!stepDown(state, error)) pullSearchFailed(state, 'pull request search', error)
      }
    }
    // Split levels read each search on its own; the first one that succeeds
    // also reads team membership. Re-read the level: an overload above may
    // have stepped the source down.
    if (!levelOf(state).combined) {
      for (const search of PULL_SEARCHES) {
        if (!canStartQuery()) break
        try {
          const results = await searchPage(state, search, null, 0, !state.scanned)
          state.scanned = true
          collectPulls(state, search, results, 1)
        } catch (error) {
          pullSearchFailed(state, `pull request search (${search.label})`, error)
        }
      }
    }

    if (!canStartQuery()) break
    const prefix = prefixOf(source)
    try {
      state.issueData = await runQuery(
        state,
        ISSUE_SEARCH_QUERY,
        {
          assignedQ: `${prefix} is:issue is:open assignee:${viewerLogin} sort:updated-desc`,
          newIssuesQ: `${prefix} is:issue is:open no:assignee created:>${issueCutoff} sort:created-desc`,
          mentionsQ: `${prefix} is:open mentions:${viewerLogin} sort:updated-desc`,
        },
        'issues',
        'graphql-search',
      )
      // A source this busy is large for this build only: the list would be
      // a firehose, not triage material.
      const newIssues = state.issueData && state.issueData.newIssues
      state.busy = Boolean(newIssues && typeof newIssues.issueCount === 'number' && newIssues.issueCount > LARGE_NEW_ISSUES)
    } catch (error) {
      warnings.push({ code: 'search-unavailable', message: `${source.login}: issue search failed: ${errorText(error)}` })
    }
  }

  // 2. Follow-up pull search pages, one round across all sources at a time.
  for (let page = 2; page <= MAX_PULL_PAGES; page += 1) {
    for (const state of states) {
      for (const pending of state.pullPages) {
        if (pending.after === null || pending.page !== page - 1) continue
        const after = pending.after
        pending.after = null
        if (!canStartQuery()) {
          pullsTruncated(state, pending.search, pending.connection, pending.read)
          continue
        }
        try {
          const results = await searchPage(state, pending.search, after, pending.read)
          if (results) collectPulls(state, pending.search, results, page)
          else pullsTruncated(state, pending.search, pending.connection, pending.read)
        } catch (error) {
          sourceUnavailable(state, `pull request search page (${pending.search.label})`, error)
          pullsTruncated(state, pending.search, pending.connection, pending.read)
        }
      }
    }
  }

  for (const state of states) {
    if (state.profile.level === 0 || !state.pullsTried) continue
    const level = levelOf(state)
    const login = state.source.login
    warnings.push(limitWarning('source-degraded', login, { max: pullBound(level) },
      `${login}: too large for GitHub to search in full; each pull request list shows the ${pullBound(level)} most recently updated`))
  }

  // The repositories the viewer contributed to in the last year, read once
  // per build and only when a large source needs them; a failure is kept too,
  // so a second large source does not repeat it. The repositories of the
  // viewer's own pull requests found in the source come first: they are where
  // the viewer is working now, contributed in GitHub's sense or not.
  let contributions = null
  const contributedReposOf = async (state) => {
    if (contributions === null) {
      try {
        const data = await runQuery(state, CONTRIBUTED_REPOS_QUERY, {}, 'contributions', 'graphql-source')
        const collection = (data.viewer && data.viewer.contributionsCollection) || {}
        const names = [
          ...(collection.commitContributionsByRepository || []),
          ...(collection.pullRequestContributionsByRepository || []),
        ].map((entry) => entry && entry.repository && entry.repository.nameWithOwner).filter((name) => typeof name === 'string')
        contributions = { names }
      } catch (error) {
        contributions = { error }
      }
    }
    const authored = [...state.pulls.values()]
      .filter((entry) => entry.found.has('authored'))
      .map((entry) => entry.repoName)
    const owner = state.source.login.toLowerCase()
    const names = uniqueIgnoringCase([...authored, ...(contributions.names || [])])
      .filter((name) => name.split('/')[0].toLowerCase() === owner)
    return { names, error: contributions.error || null }
  }
  // Adds a repository once. `replace`: a narrowed read (branches named for
  // the viewer) supersedes what an organization page read for it before the
  // scan was narrowed (its first 100 branches, which rarely include them).
  const addRepo = (state, repo, replace = false) => {
    if (!repo || typeof repo.nameWithOwner !== 'string') return
    if (state.seenRepos.has(repo.nameWithOwner)) {
      if (replace) state.repos = state.repos.map((known) => (known.nameWithOwner === repo.nameWithOwner ? repo : known))
      return
    }
    state.seenRepos.add(repo.nameWithOwner)
    state.repos.push(repo)
  }
  // Branch CI of a large source: see BRANCH_SCAN_REPO_QUERY.
  const narrowBranchScan = async (state) => {
    state.repoNext = false
    // Without contributions, the repositories of the viewer's own pull
    // requests are still scanned.
    const { names: contributed, error } = await contributedReposOf(state)
    if (error !== null) sourceUnavailable(state, 'branch scan (your contributed repositories)', error)
    const names = contributed.slice(0, MAX_CONTRIBUTED_REPOS)
    let scanned = 0
    for (const name of names) {
      if (!canStartQuery()) break
      const [owner, repoName] = name.split('/')
      try {
        const data = await runQuery(
          state,
          BRANCH_SCAN_REPO_QUERY,
          { owner, name: repoName, branchQuery: viewerLogin },
          'branches-repo',
          'graphql-source',
        )
        addRepo(state, data.repository, true)
        scanned += 1
      } catch (error) {
        sourceUnavailable(state, `branch scan (${name})`, error)
      }
    }
    const login = state.source.login
    const repos = scanned < contributed.length
      ? `${scanned} of the ${counted(contributed.length, 'repository', 'repositories')}`
      : `the ${counted(scanned, 'repository', 'repositories')}`
    warnings.push(limitWarning('branch-scan-narrowed', login, { login: viewerLogin, scanned, total: contributed.length },
      `${login}: branch CI checks only branches with "${viewerLogin}" in their name, in ${repos} you work in`))
  }

  // 3. Branch CI scan: repositories only, one page per source per round. A
  //    large source, or one whose scan GitHub times out, is scanned narrowly.
  for (let page = 0; page < MAX_REPO_PAGES; page += 1) {
    for (const state of states) {
      if (!reached(state) || !state.repoNext) continue
      if (!canStartQuery()) break
      if (isLarge(state)) {
        await narrowBranchScan(state)
        continue
      }
      try {
        const data = await runQuery(
          state,
          BRANCH_SCAN_QUERY,
          { login: state.source.login, pageSize: REPO_PAGE_SIZE, ...(state.repoAfter ? { after: state.repoAfter } : {}) },
          'branches',
          'graphql-source',
        )
        const owner = data.repositoryOwner
        if (!owner || !owner.repositories) {
          warnings.push({ code: 'source-empty', message: `${sourceName(state.source)}: no repositories were returned` })
          state.repoNext = false
          continue
        }
        const connection = owner.repositories
        state.repoPages += 1
        state.repoTotal = Math.max(state.repoTotal, connection.totalCount || 0)
        // Pushes can reorder the connection between pages; skip duplicates.
        for (const repo of connection.nodes || []) addRepo(state, repo)
        state.repoMore = Boolean(connection.pageInfo && connection.pageInfo.hasNextPage)
        const cursor = connection.pageInfo && connection.pageInfo.endCursor
        // A missing or repeated cursor ends this source's scan.
        state.repoNext = state.repoMore && typeof cursor === 'string' && cursor !== '' && !state.repoCursors.has(cursor)
        if (state.repoNext) {
          state.repoCursors.add(cursor)
          state.repoAfter = cursor
        }
      } catch (error) {
        if (isOverload(error)) {
          markLarge(state)
          await narrowBranchScan(state)
        } else {
          sourceUnavailable(state, 'branch scan', error)
          state.repoNext = false
        }
      }
    }
  }

  const scannedSources = states.filter((state) => state.scanned).length
  // A source counts as scanned once its pull request discovery succeeded;
  // branch CI alone is not an inbox. When no source could be scanned (quota
  // exhausted after the cheap viewer query, a network drop, a reload), an
  // empty "nothing needs you" snapshot would be a lie and would be cached over
  // the last good one. Throw instead, so the caller serves the previous
  // snapshot as stale, or reports the error.
  if (scannedSources === 0 && firstScanError !== null) {
    if (firstScanError instanceof GhError) throw firstScanError
    throw new GhError('failed', firstScanError instanceof Error ? firstScanError.message : String(firstScanError))
  }

  if (scannedSources === 0 && warnings.some((warning) => warning.code === 'scan-budget')) {
    throw new GhError('rate-limit', 'API quota is too low to scan any source; try again after the quota resets')
  }

  if (scannedSources === 0) {
    throw new GhError('source-unavailable', 'No source could be scanned; pull request search data was unavailable')
  }

  for (const state of states) {
    if (!reached(state)) continue
    const { source } = state
    // A large source's branch scan is narrowed (it never pages repositories
    // after it is large), so repository coverage does not apply to it.
    if (!isLarge(state) && state.repoPages > 0 && (state.repoTotal > state.repos.length || state.repoMore)) {
      warnings.push(limitWarning('repos-truncated', source.login, { scanned: state.repos.length, total: state.repoTotal },
        `${source.login}: branch CI checks the ${state.repos.length} most recently pushed of ${state.repoTotal} repositories`))
    }
    // `large`: read in the lighter mode (see isLarge); the panel names it.
    sourceSummaries.push({ kind: source.kind, login: source.login, label: source.label, repos: state.repos.length, large: isLarge(state) })
    // A large source lists no new unassigned issues. The warning says so only
    // when the list would have shown some: issues in repositories the viewer
    // maintains (the classifier lists no others: `viewerMaintains` in classify.js).
    const newIssues = state.issueData && state.issueData.newIssues
    if (isLarge(state) && newIssues) {
      const triageable = (newIssues.nodes || []).some((node) => node && node.repository &&
        (node.repository.viewerPermission === 'ADMIN' || node.repository.viewerPermission === 'MAINTAIN'))
      if (triageable) {
        const count = typeof newIssues.issueCount === 'number' ? newIssues.issueCount : newIssues.nodes.length
        warnings.push(limitWarning('new-issues-skipped', source.login, { count, days: NEW_ISSUE_WINDOW_DAYS },
          `${source.login}: ${count} new unassigned issues in the last ${NEW_ISSUE_WINDOW_DAYS} days are not listed, too many to triage here`))
      }
      state.issueData = { ...state.issueData, newIssues: null }
    }
    for (const { pr } of state.pulls.values()) countTruncated(pr, truncated)
    const search = state.issueData || {}
    if (['assignedIssues', 'newIssues', 'mentions'].some((alias) => search[alias] && search[alias].pageInfo && search[alias].pageInfo.hasNextPage)) {
      truncated.search += 1
    }
    sourceFacts.push({
      source,
      pulls: [...state.pulls.values()].map(({ pr, repoName, found }) => pullFact(pr, repoName, found, state.teams, viewerLogin)),
      branches: state.repos.flatMap((repo) => branchFacts(source, repo)),
      mentions: nodesOf(search.mentions).map(mentionFact).filter(Boolean),
      assignedIssues: nodesOf(search.assignedIssues).map(issueFact).filter(Boolean),
      newIssues: nodesOf(search.newIssues).map(issueFact).filter(Boolean),
    })
  }
  const sections = classify({ sources: sourceFacts }, {
    me: meLogins,
    includeBotReviews: settings.includeBotReviews,
    requireGreenChecks: settings.requireGreenChecks,
  }, Date.now())

  const truncatedTotal = truncated.reviews + truncated.comments + truncated.threads + truncated.search
  if (truncatedTotal > 0) {
    const parts = []
    if (truncated.reviews > 0) parts.push(`older reviews on ${counted(truncated.reviews, 'pull request', 'pull requests')}`)
    if (truncated.comments > 0) parts.push(`older comments on ${counted(truncated.comments, 'pull request', 'pull requests')}`)
    if (truncated.threads > 0) parts.push(`older review threads on ${counted(truncated.threads, 'pull request', 'pull requests')}`)
    if (truncated.search > 0) parts.push(`more search results in ${counted(truncated.search, 'source', 'sources')}`)
    warnings.push(limitWarning('truncated-history', null, {},
      `Not read: ${parts.join(', ')}. Your own latest review is always read.`))
  }

  const counts = {}
  let total = 0
  for (const id of Object.keys(sections)) {
    counts[id] = sections[id].length
    total += sections[id].length
  }
  counts.total = total
  meta.durationMs = Date.now() - startedAt
  // Coverage limits are informational: only data that failed to load makes
  // the snapshot partial.
  const status = warnings.some((warning) => warning.kind !== 'limit') ? 'partial' : 'ok'
  const orgLoginsScanned = sources.filter((source) => source.kind === 'org').map((source) => source.login)

  return {
    ok: true,
    status,
    generatedAt: new Date().toISOString(),
    sources: sourceSummaries,
    orgs: orgLoginsScanned,
    org: orgLoginsScanned.length > 0 ? orgLoginsScanned[0] : '',
    user: { login: viewerLogin, name: viewerNode.name || null, avatarUrl: viewerNode.avatarUrl || null },
    settings: snapshotSettings(settings),
    counts,
    sections: Object.keys(sections).map((id) => ({ id, items: sections[id] })),
    warnings,
    meta,
  }
}

function recordRateLimit(meta, data, call) {
  const rateLimit = data && data.rateLimit
  if (rateLimit === null || rateLimit === undefined) return
  meta.calls.push({ call, cost: rateLimit.cost, remaining: rateLimit.remaining })
  meta.rateLimit = {
    cost: (meta.rateLimit ? meta.rateLimit.cost : 0) + (Number(rateLimit.cost) || 0),
    remaining: Number(rateLimit.remaining) || 0,
    resetAt: rateLimit.resetAt || null,
  }
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function normalizeSettings(config) {
  const input = config !== null && typeof config === 'object' ? config : {}
  const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback)
  const strings = (value) =>
    Array.isArray(value) ? value.filter((entry) => typeof entry === 'string' && entry.length > 0) : []
  // Sources: an explicit organization list wins; otherwise up to MAX_ORGS
  // memberships are used.
  const configuredOrgs = Array.isArray(input.orgs)
    ? input.orgs.filter((entry) => typeof entry === 'string' && entry.trim().length > 0).map((entry) => entry.trim())
    : []
  const orgs = Array.from(new Set(configuredOrgs)).slice(0, MAX_ORGS)
  const refreshSeconds = clamp(positive(input.refreshSeconds, REFRESH_SECONDS.default), REFRESH_SECONDS.min, REFRESH_SECONDS.max)
  // A 20-minute default poll should really re-read GitHub; keep at least a
  // 5-minute cache floor so a short interval cannot burn the API quota.
  const ttlMs = clamp(positive(input.ttlMs, Math.max(refreshSeconds, 600) * 1000), 600_000, 3_600_000)
  return {
    orgs,
    includePersonal: input.includePersonal !== false,
    ghCommand: typeof input.ghCommand === 'string' && input.ghCommand.length > 0 ? input.ghCommand : 'gh',
    cwd: typeof input.cwd === 'string' && input.cwd.length > 0 ? input.cwd : homedir(),
    refreshSeconds,
    ttlMs,
    timeoutMs: positive(input.timeoutMs, GH_TIMEOUT_MS),
    requireGreenChecks: input.requireGreenChecks !== false,
    includeBotReviews: input.includeBotReviews === true,
    meLogins: strings(input.meLogins),
    teams: strings(input.teams),
  }
}

export { buildSnapshot, normalizeSettings, snapshotSettings, SECTION_IDS, GhError, NEW_ISSUE_WINDOW_DAYS }
