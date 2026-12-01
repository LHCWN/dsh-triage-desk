/**
 * A fake `gh` for snapshot tests: `fakeCtx` answers GraphQL queries by
 * operation name (ViewerSources, PullSearch, IssueSearch, PullSearchPage,
 * BranchScan, ContributedRepos, BranchScanRepo) with canned payloads, after
 * checking each query the way GitHub validates it. The payload builders below
 * use fixed dates unless a caller passes its own. `githubSnapshot` builds a
 * snapshot through the GitHub adapter; `everySection()` is an answer set with
 * a row in every section.
 *
 * Shared by `dev/smoke-snapshot.mjs` and the `node:test` suite under `test/`.
 */
import assert from 'node:assert/strict'
import { systemClock } from '../../forges/contract.js'
import { isPullNode, nodesOf } from '../../forges/github/facts.js'
import { createGithubAdapter } from '../../forges/github/index.js'
import { composeSnapshot, readOutcome } from '../../snapshot.js'

export const ME = 'me'
export const rateLimit = { cost: 1, remaining: 4000, resetAt: '2026-01-01T11:00:00Z' }

export function handle(exitCode, stdout, stderr = '') {
  return {
    done: Promise.resolve({ exitCode, signal: null }),
    collected: {
      stdout: { readFrom: () => ({ text: stdout, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderr, lossy: false }) },
    },
    terminate() {},
  }
}

export const ok = (data) => handle(0, JSON.stringify({ data }))
export const rateLimited = () =>
  handle(1, JSON.stringify({ errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded for user ID 1.' }] }))

export function viewer(orgs = []) {
  return { viewer: { login: ME, name: 'Me', avatarUrl: null, organizations: { nodes: orgs.map((login) => ({ login })) } }, rateLimit }
}

export function pull({ number, headOid, headAt, review = null, requested = false, repo = 'acme/app', author = 'author' }) {
  const reviewNode =
    review === null
      ? null
      : {
          author: { __typename: 'User', login: ME },
          state: 'COMMENTED',
          submittedAt: review.at,
          commit: review.oid === null ? null : { oid: review.oid },
        }
  return {
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    isDraft: false,
    createdAt: '2026-01-01T08:00:00Z',
    updatedAt: '2026-01-01T12:00:00Z',
    repository: { nameWithOwner: repo, viewerPermission: 'WRITE' },
    author: { __typename: 'User', login: author },
    reviewDecision: null,
    mergeable: 'MERGEABLE',
    viewerLatestReview: reviewNode === null ? null : { state: reviewNode.state, submittedAt: reviewNode.submittedAt, commit: reviewNode.commit },
    headRefName: `feature-${number}`,
    headRefOid: headOid,
    reviewRequests: { nodes: requested ? [{ requestedReviewer: { __typename: 'User', login: ME } }] : [] },
    reviews: { pageInfo: { hasPreviousPage: false }, nodes: reviewNode === null ? [] : [reviewNode] },
    commits: { nodes: [{ commit: { oid: headOid, committedDate: headAt, statusCheckRollup: null } }] },
    comments: { pageInfo: { hasPreviousPage: false }, nodes: [] },
    reviewThreads: { pageInfo: { hasPreviousPage: false }, nodes: [] },
    labels: { nodes: [] },
    assignees: { nodes: [] },
  }
}

export const connection = (nodes, pageInfo = { hasNextPage: false, endCursor: null }) => ({ issueCount: nodes.length, pageInfo, nodes })

/**
 * One PullSearch payload. Without explicit aliases, PRs are routed the
 * way GitHub search would find them for the viewer: requested PRs in
 * `reviewRequested`, PRs with a viewer review in `reviewedBy`, own PRs in
 * `authored`. A PR can appear in more than one alias, as on GitHub.
 */
export function searchData({ prs = [], teams = [], owner = 'User', ...aliases } = {}) {
  const routed = { reviewRequested: [], reviewedBy: [], authored: [] }
  for (const pr of prs) {
    if (pr.reviewRequests.nodes.length > 0) routed.reviewRequested.push(pr)
    if (pr.viewerLatestReview) routed.reviewedBy.push(pr)
    if (pr.author && pr.author.login === ME) routed.authored.push(pr)
  }
  return {
    owner: owner === 'Organization' ? { __typename: owner, login: 'acme', teams: { nodes: teams.map((slug) => ({ slug })) } } : { __typename: owner, login: ME },
    reviewRequested: connection(routed.reviewRequested),
    reviewedBy: connection(routed.reviewedBy),
    authored: connection(routed.authored),
    rateLimit,
    ...aliases,
  }
}

/** One IssueSearch payload. */
export const issueData = (aliases = {}) => ({
  assignedIssues: { pageInfo: { hasNextPage: false }, nodes: [] },
  newIssues: { pageInfo: { hasNextPage: false }, nodes: [] },
  mentions: { pageInfo: { hasNextPage: false }, nodes: [] },
  rateLimit,
  ...aliases,
})

/** One BranchScan/BranchScanRepo repository node with empty branch data. */
export const repoNode = (repo) => ({ viewerPermission: 'WRITE', defaultBranchRef: null, branchRefs: { nodes: [] }, ...repo })

export function repoPage(login, repos = [{ nameWithOwner: `${login}/app` }], pageInfo = { hasNextPage: false, endCursor: null }) {
  return {
    repositoryOwner: {
      __typename: login === ME ? 'User' : 'Organization',
      login,
      repositories: {
        totalCount: repos.length,
        pageInfo,
        nodes: repos.map(repoNode),
      },
    },
    rateLimit,
  }
}

/**
 * Static GraphQL checks GitHub would otherwise reject at validation time:
 * every declared variable is used, every passed variable is declared, every
 * required variable is passed, and fragments are defined and used.
 */
function validateQuery(query, vars) {
  const header = /^\s*query\s+(\w+)\s*(?:\(([^)]*)\))?\s*\{/.exec(query)
  assert.ok(header, 'query has an operation header')
  const body = query.slice(header[0].length)
  const declared = new Map()
  for (const match of (header[2] || '').matchAll(/\$(\w+)\s*:\s*([\w[\]!]+)/g)) declared.set(match[1], match[2])
  for (const [name, type] of declared) {
    assert.ok(new RegExp('\\$' + name + '\\b').test(body), `${header[1]}: $${name} is declared but unused`)
    if (type.endsWith('!')) assert.ok(name in vars, `${header[1]}: required $${name} was not passed`)
  }
  for (const name of Object.keys(vars)) assert.ok(declared.has(name), `${header[1]}: ${name} is passed but not declared`)
  const defined = [...query.matchAll(/\bfragment\s+(\w+)\s+on\s+\w+/g)].map((match) => match[1])
  const spread = new Set([...query.matchAll(/\.\.\.(\w+)/g)].map((match) => match[1]).filter((name) => name !== 'on'))
  for (const name of defined) assert.ok(spread.has(name), `${header[1]}: fragment ${name} is unused`)
  for (const name of spread) assert.ok(defined.includes(name), `${header[1]}: fragment ${name} is not defined`)
  assert.equal(new Set(defined).size, defined.length, `${header[1]}: duplicate fragment definitions`)
  return header[1]
}

/**
 * The selection set of `field` at the top level of `text` (a field of the
 * selection, not of a nested one), braces matched; '' without one.
 */
function selectionOf(text, field) {
  const word = new RegExp(`^${field}(?!\\w)`)
  for (let index = 0, depth = 0; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1
    else if (text[index] === '}') depth -= 1
    else if (depth === 0 && !/[\w$]/.test(text[index - 1] || '') && word.test(text.slice(index))) {
      const open = text.indexOf('{', index)
      if (open < 0) return ''
      for (let close = open, inner = 0; close < text.length; close += 1) {
        if (text[close] === '{') inner += 1
        else if (text[close] === '}' && (inner -= 1) === 0) return text.slice(open + 1, close)
      }
      return ''
    }
  }
  return ''
}

const commentsOf = (node) => nodesOf(node.comments)
const authorsOf = (comments) => (node) => comments(node).map((comment) => comment.author).filter(Boolean)
const COMMENT_AUTHORS = { path: ['comments', 'nodes', 'author'], field: '__typename', nodes: authorsOf(commentsOf) }
const COMMENT_BODIES = { path: ['comments', 'nodes'], field: 'body', nodes: commentsOf }
const PULL = { fragment: 'fragment AttentionPR', matches: () => true }

/** The review and comment authors' types of a pull request, by their path in `AttentionPR`. */
const PULL_FIELDS = [
  { ...PULL, path: ['reviews', 'nodes', 'author'], field: '__typename', nodes: authorsOf((pr) => nodesOf(pr.reviews)) },
  { ...PULL, ...COMMENT_AUTHORS },
  { ...PULL, path: ['reviewThreads', 'nodes', 'comments', 'nodes', 'author'], field: '__typename', nodes: authorsOf((pr) => nodesOf(pr.reviewThreads).flatMap(commentsOf)) },
]

/** An issue's author type, a mention's comment authors' types and comment bodies, by its type's fragment. */
const ISSUE_FIELDS = [
  { fragment: 'fragment IssueNode', matches: (node) => !isPullNode(node), path: ['author'], field: '__typename', nodes: (node) => (node.author ? [node.author] : []) },
  ...[
    { fragment: 'fragment MentionIssue', matches: (node) => !isPullNode(node) },
    { fragment: 'fragment MentionPull', matches: isPullNode },
  ].flatMap((type) => [{ ...type, ...COMMENT_AUTHORS }, { ...type, ...COMMENT_BODIES }]),
]

/** Whether a selection set names `field` (outside its nested selections' names). */
const selects = (selection, field) => new RegExp(`(?:^|[^\\w$])${field}(?!\\w)`).test(selection)

/**
 * An answer as GitHub would send it for `query`: GitHub returns a field only
 * where the query selects it, so each of `fields` (`__typename` of an
 * author, `body` of a comment) is dropped unless its fragment's selection
 * asks for it. Non-JSON output passes through.
 */
function asSelected(query, reply, fields = PULL_FIELDS) {
  const text = query.replace(/#[^\n]*/g, '')
  const unselected = fields.filter(({ fragment, path, field }) => !selects(path.reduce(selectionOf, selectionOf(text, fragment)), field))
  if (unselected.length === 0) return reply
  let data
  try {
    data = JSON.parse(reply.collected.stdout.readFrom().text)
  } catch {
    return reply
  }
  for (const results of Object.values((data && data.data) || {})) {
    for (const item of nodesOf(results)) {
      for (const { matches, nodes, field } of unselected) if (matches(item)) for (const node of nodes(item)) delete node[field]
    }
  }
  return { ...reply, collected: { ...reply.collected, stdout: handle(0, JSON.stringify(data)).collected.stdout } }
}

/**
 * Each answer belongs to one operation: `viewer` (ViewerSources), `search`
 * (PullSearch), `issues` (IssueSearch), `page` (PullSearchPage) and
 * `branches` (BranchScan), called with (login, vars, spec), and
 * `contributions` (ContributedRepos) and `repo` (BranchScanRepo), called with
 * (vars, spec). A function answer returns a handle; any other value is the
 * response data. A missing answer returns empty results. Shortcuts: `orgs`
 * for the viewer's memberships, `prs(login)` for routed search PRs.
 *
 * `runGh` turns a throwing spawn into a ForgeError with code `unavailable`,
 * which the snapshot reports as a degraded source. So every error thrown here
 * (a rejected query or a throwing answer) is also kept in `errors`; a test
 * that expects none asserts the list is empty.
 */
export function fakeCtx(answers = {}) {
  const calls = []
  const errors = []
  const spawn = (spec) => {
    try {
      return answer(spec)
    } catch (error) {
      errors.push(error)
      throw error
    }
  }
  const answer = (spec) => {
    const vars = {}
    let query = ''
    for (let index = 0; index < spec.argv.length - 1; index += 1) {
      if (spec.argv[index] !== '-f' && spec.argv[index] !== '-F') continue
      const entry = spec.argv[index + 1]
      const split = entry.indexOf('=')
      const key = entry.slice(0, split)
      if (key === 'query') query = entry.slice(split + 1)
      else vars[key] = entry.slice(split + 1)
    }
    const operation = validateQuery(query, vars)
    const scoped = Object.values(vars).map((value) => /(?:org|user):(\S+)/.exec(value)).find(Boolean)
    const login = vars.login || (scoped ? scoped[1] : '')
    const reply = (answer, fallback, ...args) =>
      answer === undefined ? ok(fallback()) : typeof answer === 'function' ? answer(...args) : ok(answer)
    if (operation === 'ViewerSources') {
      calls.push('viewer')
      return reply(answers.viewer, () => viewer(answers.orgs || []))
    }
    if (operation === 'PullSearch') {
      calls.push('search:' + login)
      const prs = () => (answers.prs ? answers.prs(login) : [])
      return asSelected(query, reply(answers.search, () => searchData({ prs: prs(), owner: login === ME ? 'User' : 'Organization' }), login, vars, spec))
    }
    if (operation === 'IssueSearch') {
      calls.push('issues:' + login)
      return asSelected(query, reply(answers.issues, () => issueData(), login, vars, spec), ISSUE_FIELDS)
    }
    if (operation === 'PullSearchPage') {
      calls.push('page:' + login)
      return asSelected(query, reply(answers.page, () => ({ results: connection([]), rateLimit }), login, vars, spec))
    }
    if (operation === 'BranchScan') {
      calls.push('branches:' + login)
      return reply(answers.branches, () => repoPage(login), login, vars, spec)
    }
    if (operation === 'ContributedRepos') {
      calls.push('contributions')
      return reply(answers.contributions, () => ({ viewer: { contributionsCollection: {} }, rateLimit }), vars, spec)
    }
    if (operation === 'BranchScanRepo') {
      calls.push(`repo:${vars.owner}/${vars.name}`)
      return reply(answers.repo, () => ({ repository: null, rateLimit }), vars, spec)
    }
    return handle(1, '', 'unexpected command: ' + spec.argv.join(' '))
  }
  return {
    calls,
    errors,
    ctx: { subprocess: { spawn, resolveExecutable: async (command) => command } },
  }
}

/**
 * The snapshot of one read of the GitHub adapter reading `ctx`'s fake `gh`,
 * on the system clock (which a test may pin), composed by the shared layer.
 * A `ForgeError` from the read propagates. `profiles` is the adapter's
 * per-source memory.
 */
export async function githubSnapshot(ctx, settings, { profiles, signal } = {}) {
  const adapter = createGithubAdapter({ settings, transport: ctx.subprocess, clock: systemClock, profiles })
  const startedAt = systemClock.now()
  const result = await adapter.fetch({ signal })
  const now = systemClock.now()
  return composeSnapshot([{ adapter, outcome: readOutcome(result), result, at: now, error: null }], settings, { now, startedAt })
}

// GitHub ends a GraphQL request after about 10 s of server time and answers
// with these (measured on org:llvm): gh prints `gh: HTTP 502` / `gh: HTTP 504`
// for an HTML body, and `unexpected end of JSON input` for an empty one.
export const gateway502 = () => handle(1, '<html>502 Bad Gateway</html>', 'gh: HTTP 502')
export const gateway504 = () => handle(1, '<html>504 Gateway Time-out</html>', 'gh: HTTP 504')
export const gatewayEmpty = () => handle(1, '', 'unexpected end of JSON input')
/** The PullSearchPage alias a search string belongs to. */
export const aliasOf = (q) => (q.includes('review-requested:') ? 'reviewRequested' : q.includes('reviewed-by:') ? 'reviewedBy' : 'authored')

/** One new unassigned issue in a repository the viewer administers. */
export const newIssue = (repo, number) => ({
  number,
  title: `Issue ${number}`,
  url: `https://github.com/${repo}/issues/${number}`,
  createdAt: '2026-01-01T08:00:00Z',
  repository: { nameWithOwner: repo, viewerPermission: 'ADMIN' },
  author: { login: 'reporter' },
  assignees: { nodes: [] },
})

/** An IssueSearch answer whose new-issue count makes the source large. */
export const busyIssues = () => ok(issueData({ newIssues: { issueCount: 900, pageInfo: { hasNextPage: true }, nodes: [] } }))

/** A ContributedRepos answer: the first repository by commits, all by pull requests. */
export const contributed = (...repos) => ok({
  viewer: {
    contributionsCollection: {
      commitContributionsByRepository: repos.slice(0, 1).map((nameWithOwner) => ({ repository: { nameWithOwner } })),
      pullRequestContributionsByRepository: repos.map((nameWithOwner) => ({ repository: { nameWithOwner } })),
    },
  },
  rateLimit,
})

/** A branch whose head commit `login` authored, with its check state. */
export const branch = (name, login, committedDate, state = 'FAILURE', oid = 'commit-' + name) => ({
  name,
  target: { __typename: 'Commit', oid, committedDate, author: { user: { login } }, statusCheckRollup: { state } },
})

/** A branch the viewer pushed; `committedDate` defaults to the current clock. */
export const myBranch = (name, state = 'FAILURE', committedDate = new Date().toISOString()) =>
  branch(name, ME, committedDate, state, 'b-' + name)

/** A pull request or thread comment by a person, or by a bot with `typename` `Bot`. */
export const comment = (login, createdAt, body = 'Please check this', typename = 'User') => ({ author: { __typename: typename, login }, createdAt, body })
/** A pull request review node; `typename` is the author's type (`Bot` for a GitHub App). */
export const prReview = (login, state, submittedAt, oid, typename = 'User') => ({ author: { __typename: typename, login }, state, submittedAt, commit: { oid } })

/** An IssueSearch issue node in a repository the viewer can write to; `extra` overrides fields. */
export const issue = (repo, number, extra = {}) => ({
  number,
  title: `Issue ${number}`,
  url: `https://github.com/${repo}/issues/${number}`,
  createdAt: '2026-01-05T08:00:00Z',
  updatedAt: '2026-01-06T08:00:00Z',
  repository: { nameWithOwner: repo, viewerPermission: 'WRITE' },
  author: { login: 'teammate' },
  assignees: { nodes: [] },
  comments: { nodes: [] },
  ...extra,
})

/** One complete page of IssueSearch nodes. */
export const issuePage = (nodes) => ({ pageInfo: { hasNextPage: false }, nodes })

/** A pull request whose head commit is from 2026-01-06, two days before the tests' "now". */
export const pr = (fields) => pull({ headAt: '2026-01-06T09:00:00Z', ...fields })

/** One PR or issue in every section, from a personal source and an organization. */
export function everySection() {
  const own = (number, extra = {}) => {
    const node = pr({ number, headOid: 'head-' + number, repo: 'me/app', author: ME })
    node.reviewDecision = 'APPROVED'
    node.mergeStateStatus = 'CLEAN'
    node.commits.nodes[0].commit.statusCheckRollup = { state: 'SUCCESS' }
    return Object.assign(node, extra)
  }
  const review = pr({ number: 1, headOid: 'h1', requested: true })

  // Re-review: a new head after my review, approved by a bot and a person.
  const newHead = pr({ number: 2, headOid: 'b2', headAt: '2026-01-06T11:00:00Z', review: { at: '2026-01-06T10:30:00Z', oid: 'a2' } })
  newHead.reviewDecision = 'APPROVED'
  newHead.reviews.nodes.push(
    { author: { __typename: 'Bot', login: 'review-app' }, state: 'APPROVED', submittedAt: '2026-01-06T12:00:00Z', commit: { oid: 'b2' } },
    { author: { __typename: 'User', login: 'colleague' }, state: 'APPROVED', submittedAt: '2026-01-06T12:30:00Z', commit: { oid: 'b2' } },
  )
  // Re-review: requested again on the head I already reviewed.
  const reRequested = pr({ number: 3, headOid: 'e3', review: { at: '2026-01-06T10:30:00Z', oid: 'e3' }, requested: true })
  // Re-review: the author mentions me after my review.
  const authorReply = pr({ number: 4, headOid: 'h4', review: { at: '2026-01-06T10:00:00Z', oid: 'h4' } })
  authorReply.comments.nodes = [comment('author', '2026-01-06T11:00:00Z', 'Thanks @me, fixed in the latest push.')]

  // Feedback: a reviewer's inline reply I have not answered.
  const feedback = own(5)
  feedback.reviews.nodes = [{ author: { login: 'reviewer' }, state: 'APPROVED', submittedAt: '2026-01-06T09:30:00Z' }]
  feedback.reviewThreads.nodes = [{ comments: { nodes: [comment(ME, '2026-01-06T10:00:00Z'), comment('reviewer', '2026-01-06T11:00:00Z')] } }]
  const merge = own(6)
  const conflict = own(7, { mergeable: 'CONFLICTING' })
  const failing = own(8, { mergeStateStatus: 'UNSTABLE' })
  failing.commits.nodes[0].commit.statusCheckRollup = { state: 'FAILURE' }
  // A bot's comment or comment-only review is no feedback: a CI notice and a
  // review bot's summary on PR 6, a bot's thread comment after my reply on PR 8.
  merge.comments.nodes = [comment('ci-bot', '2026-01-06T12:00:00Z', 'Coverage report', 'Bot')]
  merge.reviews.nodes = [prReview('review-app', 'COMMENTED', '2026-01-06T12:30:00Z', 'head-6', 'Bot')]
  failing.reviewThreads.nodes = [{ comments: { nodes: [comment(ME, '2026-01-06T10:00:00Z'), comment('lint-bot', '2026-01-06T11:00:00Z', 'Style nit', 'Bot')] } }]

  const mentionedPull = (number, isDraft) => issue('me/app', number, {
    title: `PR ${number}`, url: `https://github.com/me/app/pull/${number}`, isDraft, state: 'OPEN', reviewDecision: 'REVIEW_REQUIRED', mergeable: 'MERGEABLE',
    comments: { nodes: [{ author: { login: 'teammate' }, createdAt: '2026-01-07T10:00:00Z' }] },
  })

  const team = pr({ number: 21, headOid: 'h21' })
  team.reviewRequests.nodes = [{ requestedReviewer: { __typename: 'Team', slug: 'platform', teamName: 'platform' } }]

  const personalIssues = issueData({
    assignedIssues: issuePage([issue('me/app', 30, { assignees: { nodes: [{ login: ME }] } })]),
    newIssues: { issueCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ ...newIssue('me/app', 32), createdAt: '2026-01-04T08:00:00Z' }] },
    mentions: issuePage([
      // A teammate's comment on my issue, then a bot's: the bot's is no activity.
      issue('me/app', 31, { author: { login: ME }, comments: { nodes: [comment('teammate', '2026-01-07T11:00:00Z'), comment('ci-bot', '2026-01-07T12:00:00Z', 'Labelled', 'Bot')] } }),
      // A teammate's draft and ready pull requests that mention me.
      mentionedPull(33, true),
      mentionedPull(34, false),
    ]),
  })

  return {
    orgs: ['acme'],
    search: (login) => (login === ME
      ? ok(searchData({ prs: [review, newHead, reRequested, authorReply, feedback, merge, conflict, failing] }))
      : ok(searchData({ owner: 'Organization', teams: ['platform'], reviewRequested: connection([team]) }))),
    issues: (login) => ok(login === ME ? personalIssues : issueData()),
    branches: (login) => ok(login === ME
      ? repoPage(ME, [{
        nameWithOwner: 'me/app',
        viewerPermission: 'ADMIN',
        defaultBranchRef: branch('main', 'teammate', '2025-11-01T00:00:00Z'),
        branchRefs: { nodes: [
          branch('six-days', ME, '2026-01-02T12:00:00Z'),
          branch('eight-days', ME, '2025-12-31T12:00:00Z'),
          branch('their-feature', 'teammate', '2026-01-07T12:00:00Z'),
          branch('green', ME, '2026-01-07T12:00:00Z', 'SUCCESS'),
        ] },
      }])
      : repoPage(login)),
  }
}
