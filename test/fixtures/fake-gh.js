/**
 * A fake `gh` for snapshot tests: `fakeCtx` answers GraphQL queries by
 * operation name (ViewerSources, PullSearch, IssueSearch, PullSearchPage,
 * BranchScan, ContributedRepos, BranchScanRepo) with canned payloads, after
 * checking each query the way GitHub validates it. The payload builders below
 * use fixed dates unless a caller passes its own.
 *
 * Shared by `dev/smoke-snapshot.mjs` and the `node:test` suite under `test/`.
 */
import assert from 'node:assert/strict'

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
 * Each answer belongs to one operation: `viewer` (ViewerSources), `search`
 * (PullSearch), `issues` (IssueSearch), `page` (PullSearchPage) and
 * `branches` (BranchScan), called with (login, vars, spec), and
 * `contributions` (ContributedRepos) and `repo` (BranchScanRepo), called with
 * (vars, spec). A function answer returns a handle; any other value is the
 * response data. A missing answer returns empty results. Shortcuts: `orgs`
 * for the viewer's memberships, `prs(login)` for routed search PRs.
 *
 * `runGh` turns a throwing spawn into an "unavailable" GhError, which the
 * snapshot reports as a degraded source. So every error thrown here (a
 * rejected query or a throwing answer) is also kept in `errors`; a test that
 * expects none asserts the list is empty.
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
      return reply(answers.search, () => searchData({ prs: prs(), owner: login === ME ? 'User' : 'Organization' }), login, vars, spec)
    }
    if (operation === 'IssueSearch') {
      calls.push('issues:' + login)
      return reply(answers.issues, () => issueData(), login, vars, spec)
    }
    if (operation === 'PullSearchPage') {
      calls.push('page:' + login)
      return reply(answers.page, () => ({ results: connection([]), rateLimit }), login, vars, spec)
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

/** An issue or PR comment. */
export const comment = (login, createdAt, body = 'Please check this') => ({ author: { login }, createdAt, body })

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
