/**
 * Characterization tests for `buildSnapshot`: each case builds a snapshot from
 * the fake `gh` with the clock pinned and compares the whole result, with the
 * source keys of the `profiles` Map, against a file in `test/pinned/`.
 * They pin today's inbox output, not a specification: when a change is
 * intended, rewrite the files with `npm run test:update` and review the diff.
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { buildSnapshot, normalizeSettings, SECTION_IDS } from '../github.js'
import {
  aliasOf,
  connection,
  contributed,
  fakeCtx,
  gateway502,
  handle,
  issueData,
  ME,
  myBranch,
  newIssue,
  ok,
  pull,
  rateLimit,
  repoNode,
  repoPage,
  searchData,
  viewer,
} from './fixtures/fake-gh.js'
import { assertPinned } from './helpers/pinned.js'

// "Now" for every case. Fixture dates are fixed relative to it: the 7-day
// branch window starts 2026-01-01T12:00Z and the 30-day new-issue window
// 2025-12-09.
const NOW = '2026-01-08T12:00:00.000Z'

beforeEach(() => mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) }))
afterEach(() => mock.timers.reset())

const settings = (config = {}) => normalizeSettings({ cwd: '/work', ...config })

/** Every listed warning code is in the snapshot. */
function assertWarnings({ snapshot }, expected) {
  const codes = snapshot.warnings.map((warning) => warning.code)
  for (const code of expected) assert.ok(codes.includes(code), `${code} in ${codes.join(', ')}`)
}

async function build(answers, config = {}, profiles = new Map()) {
  const { ctx } = fakeCtx(answers)
  const snapshot = await buildSnapshot(ctx, settings(config), { profiles })
  return { snapshot, sourceKeys: Object.fromEntries(profiles) }
}

const comment = (login, at, body = 'Please check this') => ({ author: { login }, createdAt: at, body })

const branch = (name, login, committedDate, state = 'FAILURE') => ({
  name,
  target: { oid: 'commit-' + name, author: { user: { login } }, committedDate, statusCheckRollup: { state } },
})

const issueNode = (repo, number, extra = {}) => ({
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

/** One PR or issue in every section, from a personal source and an organization. */
function everySection() {
  const own = (number, extra = {}) => {
    const pr = pull({ number, headOid: 'head-' + number, headAt: '2026-01-06T09:00:00Z', repo: 'me/app', author: ME })
    pr.reviewDecision = 'APPROVED'
    pr.mergeStateStatus = 'CLEAN'
    pr.commits.nodes[0].commit.statusCheckRollup = { state: 'SUCCESS' }
    return Object.assign(pr, extra)
  }
  const review = pull({ number: 1, headOid: 'h1', headAt: '2026-01-06T09:00:00Z', requested: true })

  // Re-review: a new head after my review, approved by a bot and a person.
  const newHead = pull({ number: 2, headOid: 'b2', headAt: '2026-01-06T11:00:00Z', review: { at: '2026-01-06T10:30:00Z', oid: 'a2' } })
  newHead.reviewDecision = 'APPROVED'
  newHead.reviews.nodes.push(
    { author: { __typename: 'Bot', login: 'review-app' }, state: 'APPROVED', submittedAt: '2026-01-06T12:00:00Z', commit: { oid: 'b2' } },
    { author: { __typename: 'User', login: 'colleague' }, state: 'APPROVED', submittedAt: '2026-01-06T12:30:00Z', commit: { oid: 'b2' } },
  )
  // Re-review: requested again on the head I already reviewed.
  const reRequested = pull({ number: 3, headOid: 'e3', headAt: '2026-01-06T09:00:00Z', review: { at: '2026-01-06T10:30:00Z', oid: 'e3' }, requested: true })
  // Re-review: the author mentions me after my review.
  const authorReply = pull({ number: 4, headOid: 'h4', headAt: '2026-01-06T09:00:00Z', review: { at: '2026-01-06T10:00:00Z', oid: 'h4' } })
  authorReply.comments.nodes = [comment('author', '2026-01-06T11:00:00Z', 'Thanks @me, fixed in the latest push.')]

  // Feedback: a reviewer's inline reply I have not answered.
  const feedback = own(5)
  feedback.reviews.nodes = [{ author: { login: 'reviewer' }, state: 'APPROVED', submittedAt: '2026-01-06T09:30:00Z' }]
  feedback.reviewThreads.nodes = [{ comments: { nodes: [comment(ME, '2026-01-06T10:00:00Z'), comment('reviewer', '2026-01-06T11:00:00Z')] } }]
  const merge = own(6)
  const conflict = own(7, { mergeable: 'CONFLICTING' })
  const failing = own(8, { mergeStateStatus: 'UNSTABLE' })
  failing.commits.nodes[0].commit.statusCheckRollup = { state: 'FAILURE' }

  const team = pull({ number: 21, headOid: 'h21', headAt: '2026-01-06T09:00:00Z' })
  team.reviewRequests.nodes = [{ requestedReviewer: { __typename: 'Team', slug: 'platform', teamName: 'platform' } }]

  const personalIssues = issueData({
    assignedIssues: { pageInfo: { hasNextPage: false }, nodes: [issueNode('me/app', 30, { assignees: { nodes: [{ login: ME }] } })] },
    newIssues: { issueCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ ...newIssue('me/app', 32), createdAt: '2026-01-04T08:00:00Z' }] },
    mentions: { pageInfo: { hasNextPage: false }, nodes: [issueNode('me/app', 31, { author: { login: ME }, comments: { nodes: [comment('teammate', '2026-01-07T11:00:00Z')] } })] },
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

test('every section: review, rereview, feedback, merge, respond, ci and issues', async () => {
  const result = await build(everySection())
  assert.deepEqual(result.snapshot.sections.map((section) => section.id), SECTION_IDS)
  for (const section of result.snapshot.sections) assert.ok(section.items.length > 0, `${section.id} has an item`)
  assertPinned('every-section', result)
})

test('item IDs, branch IDs and source keys follow their rules', async () => {
  const { snapshot, sourceKeys } = await build(everySection(), { orgs: ['Acme'] })
  for (const item of snapshot.sections.flatMap((section) => section.items)) {
    if (item.kind === 'branch') assert.equal(item.id, `${item.source.login}@${item.repo}@${item.ref}`)
    else assert.equal(item.id, `${item.repo}#${item.number}`)
  }
  assert.deepEqual(Object.keys(sourceKeys), ['user:me', 'org:acme'], 'kind:login, lower case')
})

test('limit warnings: organizations, pull searches, repositories and history', async () => {
  const requested = (number) => pull({ number, headOid: 'r' + number, headAt: '2026-01-06T09:00:00Z', requested: true })
  const ownWithHistory = pull({ number: 60, headOid: 'h60', headAt: '2026-01-06T09:00:00Z', repo: 'me/app', author: ME })
  ownWithHistory.reviewThreads.pageInfo = { hasPreviousPage: true }
  let repoPages = 0
  const result = await build({
    // One organization more than MAX_ORGS.
    orgs: Array.from({ length: 11 }, (_, index) => 'org-' + index),
    search: (login) => ok(login === ME
      ? searchData({
        reviewRequested: { issueCount: 140, pageInfo: { hasNextPage: true, endCursor: 'rr-1' }, nodes: [requested(51)] },
        authored: connection([ownWithHistory]),
      })
      : searchData({ owner: 'Organization' })),
    page: (_login, vars) => {
      const next = Number(vars.after.split('-')[1]) + 1
      return ok({ results: { issueCount: 140, pageInfo: { hasNextPage: true, endCursor: 'rr-' + next }, nodes: [requested(50 + next)] }, rateLimit })
    },
    branches: (login) => {
      if (login !== ME) return ok(repoPage(login))
      repoPages += 1
      const data = repoPage(ME, [{ nameWithOwner: `me/repo-${repoPages}` }], { hasNextPage: true, endCursor: 'page-' + repoPages })
      data.repositoryOwner.repositories.totalCount = 1000
      return ok(data)
    },
  })
  assertWarnings(result, ['orgs-truncated', 'prs-truncated', 'repos-truncated', 'truncated-history'])
  assertPinned('limits', result)
})

test('a large source: lighter pull searches, hidden new issues and a narrowed branch scan', async () => {
  const result = await build({
    orgs: ['llvm'],
    search: (login) => (login === 'llvm' ? gateway502() : ok(searchData())),
    page: (_login, vars) => {
      const alias = aliasOf(vars.q)
      // The first lighter level still times out for review requests.
      if (alias === 'reviewRequested' && vars.pageSize === '10') return gateway502()
      const own = pull({ number: 311, headOid: 'l311', headAt: '2026-01-06T09:00:00Z', author: ME, repo: 'llvm/llvm-project' })
      own.commits.nodes[0].commit.statusCheckRollup = { state: 'FAILURE' }
      const prs = alias === 'reviewRequested'
        ? [pull({ number: 310, headOid: 'l310', headAt: '2026-01-06T09:00:00Z', requested: true, repo: 'llvm/llvm-project' })]
        : alias === 'authored' ? [own] : []
      return ok({ results: connection(prs), rateLimit })
    },
    issues: (login) => ok(issueData({
      newIssues: { issueCount: 3, pageInfo: { hasNextPage: false }, nodes: [newIssue(login === 'llvm' ? 'llvm/lld' : 'me/app', 503)] },
    })),
    contributions: () => contributed('llvm/llvm-project', 'llvm/circt'),
    repo: (vars) => ok({
      repository: repoNode({
        nameWithOwner: `${vars.owner}/${vars.name}`,
        branchRefs: { nodes: vars.name === 'llvm-project' ? [myBranch('users/me/fix-crash', 'FAILURE', '2026-01-07T09:00:00Z')] : [] },
      }),
      rateLimit,
    }),
  })
  assertWarnings(result, ['source-degraded', 'new-issues-skipped', 'branch-scan-narrowed'])
  assert.deepEqual(result.sourceKeys['org:llvm'], { level: 2, large: true })
  assertPinned('large-source', result)
})

test('degradation warnings: failed searches, partial GraphQL errors and empty sources', async () => {
  const failingData = handle(1, JSON.stringify({ data: null, errors: [{ message: 'Something went wrong while executing your query.' }] }))
  const viewerData = viewer()
  const partial = (data, message) => handle(0, JSON.stringify({ data, errors: [{ type: 'FORBIDDEN', message }] }))
  const assigned = (login) => issueNode(`${login}/app`, 230, { assignees: { nodes: [{ login: ME }] } })
  const result = await build({
    viewer: () => partial({ ...viewerData, viewer: { ...viewerData.viewer, organizations: { nodes: [{ login: 'acme' }, { login: 'globex' }, { login: 'initech' }] } } }, 'Organization memberships are hidden'),
    search: (login) => {
      if (login === 'acme') return handle(1, '', 'gh: Could not resolve to an Organization')
      if (login === 'globex') return partial(searchData({ owner: 'Organization', prs: [pull({ number: 81, headOid: 'p81', headAt: '2026-01-06T09:00:00Z', repo: 'globex/app', requested: true })] }), 'Resource not accessible by integration')
      if (login === 'initech') return ok(searchData({ owner: 'Organization' }))
      return ok(searchData({ prs: [pull({ number: 7, headOid: 'h7', headAt: '2026-01-06T09:00:00Z', requested: true })] }))
    },
    issues: (login) => (login === ME ? failingData : ok(issueData({ assignedIssues: { pageInfo: { hasNextPage: false }, nodes: [assigned(login)] } }))),
    branches: (login) => (login === 'initech' ? partial({ repositoryOwner: null, rateLimit }, 'Could not resolve to a RepositoryOwner') : ok(repoPage(login))),
  })
  assertWarnings(result, ['graphql-viewer', 'source-unavailable', 'search-unavailable', 'graphql-search', 'graphql-source', 'source-empty'])
  assert.equal(result.snapshot.status, 'partial')
  assertPinned('degraded', result)
})

test('the quota floor stops the scan with scan-budget and keeps what was read', async () => {
  const result = await build({
    orgs: ['acme', 'globex'],
    search: (login) => {
      const data = searchData({ prs: [pull({ number: 211, headOid: 'q', headAt: '2026-01-06T09:00:00Z', requested: true })] })
      if (login === ME) data.rateLimit = { cost: 20, remaining: 90, resetAt: rateLimit.resetAt }
      return ok(data)
    },
  })
  assert.ok(result.snapshot.warnings.some((warning) => warning.code === 'scan-budget'))
  assertPinned('scan-budget', result)
})
