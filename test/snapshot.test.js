/**
 * Characterization tests for the snapshot of the GitHub adapter: each case
 * builds a snapshot from the fake `gh` with the clock pinned and compares the
 * whole result, with the source keys of the `profiles` Map, against a file in
 * `test/pinned/`.
 * They pin today's inbox output, not a specification: when a change is
 * intended, rewrite the files with `npm run test:update` and review the diff.
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { SECTION_IDS } from '../classify.js'
import { normalizeSettings } from '../settings.js'
import {
  aliasOf,
  comment,
  connection,
  contributed,
  everySection,
  fakeCtx,
  gateway502,
  githubSnapshot,
  handle,
  issue,
  issueData,
  issuePage,
  ME,
  myBranch,
  newIssue,
  ok,
  pr,
  prReview,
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
const realSetTimeout = globalThis.setTimeout

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  // `ghGraphql` waits 600 ms before retrying a failed call; skip the wait.
  mock.method(globalThis, 'setTimeout', (callback, _delay, ...args) => realSetTimeout(callback, 0, ...args))
})
afterEach(() => {
  mock.timers.reset()
  mock.restoreAll()
})

const settings = (config = {}) => normalizeSettings({ cwd: '/work', ...config })

/** Every listed warning code is in the snapshot. */
function assertWarnings({ snapshot }, expected) {
  const codes = snapshot.warnings.map((warning) => warning.code)
  for (const code of expected) assert.ok(codes.includes(code), `${code} in ${codes.join(', ')}`)
}

/** The snapshot and the profile source keys of one build; `meta.durationMs` varies per run and is dropped. */
async function build(answers, config = {}, profiles = new Map()) {
  const { ctx, errors } = fakeCtx(answers)
  const snapshot = await githubSnapshot(ctx, settings(config), { profiles })
  assert.deepEqual(errors, [], 'the fake gh accepted every query and answer')
  delete snapshot.meta.durationMs
  return { snapshot, sourceKeys: Object.fromEntries(profiles) }
}

test('every section: review, rereview, feedback, merge, respond, ci and issues', async () => {
  const result = await build(everySection())
  assert.deepEqual(result.snapshot.sections.map((section) => section.id), SECTION_IDS)
  for (const section of result.snapshot.sections) assert.ok(section.items.length > 0, `${section.id} has an item`)
  assertPinned('every-section', result)
})

test('a bot\'s comment, thread comment or comment-only review on my pull request is no feedback', async () => {
  // everySection: a CI notice and a review bot's summary on PR 6, a bot's thread comment after my reply on PR 8.
  const { snapshot } = await build(everySection())
  assert.deepEqual(snapshot.sections.find((section) => section.id === 'feedback').items.map((item) => item.number), [5])
})

test('a GitHub App\'s comment-only review on my pull request is no feedback, with either bot-reviews setting', async () => {
  const own = (number, comments) => {
    const node = pr({ number, headOid: 'head', repo: 'me/app', author: ME })
    node.comments.nodes = comments
    return node
  }
  const prs = [
    own(71, [comment(ME, '2026-01-06T10:00:00Z')]),
    own(72, [comment('teammate', '2026-01-06T11:00:00Z')]),
  ]
  for (const node of prs) node.reviews.nodes = [prReview('review-app', 'COMMENTED', '2026-01-06T12:00:00Z', 'head', 'Bot')]
  const feedback = async (config) => (await build({ prs: (login) => (login === ME ? prs : []) }, config)).snapshot.sections
    .find((section) => section.id === 'feedback').items
  const off = await feedback()
  assert.deepEqual(off.map((item) => item.number), [72])
  assert.equal(off[0].lastActivity.at, '2026-01-06T11:00:00Z', 'the bot\'s later review is not the last activity')
  // Counted as mine, the bot's review answers the teammate.
  assert.deepEqual(await feedback({ includeBotReviews: true }), [])
})

test('a GitHub App named in meLogins, with its [bot] suffix, replies as me', async () => {
  // everySection's PR 8: my thread comment at 10:00, then lint-bot's at 11:00.
  const { snapshot } = await build(everySection(), { meLogins: ['lint-bot[bot]'] })
  const failing = snapshot.sections.find((section) => section.id === 'ci').items.find((item) => item.number === 8)
  assert.deepEqual(failing.lastActivity, { kind: 'comment', author: null, at: '2026-01-06T11:00:00Z', mine: true })
})

test('a bot\'s comment after my reply to a mention leaves it answered; a GitHub App named in meLogins replies as me', async () => {
  const replied = (number, kind, ...comments) => issue('me/app', number, {
    url: `https://github.com/me/app/${kind}/${number}`,
    comments: { nodes: [comment(ME, '2026-01-07T10:00:00Z', 'Done'), ...comments] },
  })
  const mentions = [
    replied(41, 'issues', comment('ci-bot', '2026-01-07T11:00:00Z', 'Labelled', 'Bot')),
    replied(42, 'pull', comment('ci-bot', '2026-01-07T11:00:00Z', 'Preview deployed', 'Bot')),
    replied(43, 'issues', comment('teammate', '2026-01-07T11:00:00Z'), comment('ci-bot', '2026-01-07T12:00:00Z', 'Labelled', 'Bot')),
    issue('me/app', 44, { comments: { nodes: [comment('teammate', '2026-01-07T10:00:00Z'), comment('helper-bot', '2026-01-07T11:00:00Z', 'On it', 'Bot')] } }),
    // A bot's comment that @-mentions me asks me, on an issue and on a pull request.
    replied(45, 'issues', comment('backport-bot', '2026-01-07T11:00:00Z', `@${ME} the backport failed`, 'Bot')),
    replied(46, 'pull', comment('backport-bot', '2026-01-07T11:00:00Z', `@${ME} the backport failed`, 'Bot')),
  ]
  const answers = { issues: (login) => ok(issueData(login === ME ? { mentions: issuePage(mentions) } : {})) }
  const mentioned = async (config) => (await build(answers, config)).snapshot.sections.find((section) => section.id === 'respond').items
    .filter((item) => item.reason === 'mentioned')
  const rows = await mentioned()
  assert.deepEqual(rows.map((item) => item.number).sort(), [43, 44, 45, 46])
  assert.equal(rows.find((item) => item.number === 43).lastActivity.at, '2026-01-07T11:00:00Z', 'the bot\'s later comment is not the last activity')
  assert.deepEqual((await mentioned({ meLogins: ['helper-bot[bot]'] })).map((item) => item.number).sort(), [43, 45, 46])
})

test('a comment window of bots only says so in the history warning', async () => {
  const own = pr({ number: 61, headOid: 'h61', repo: 'me/app', author: ME })
  own.comments = { pageInfo: { hasPreviousPage: true }, nodes: [comment('ci-bot', '2026-01-06T12:00:00Z', 'Preview deployed', 'Bot')] }
  const { snapshot } = await build({ prs: (login) => (login === ME ? [own] : []) })
  const warning = snapshot.warnings.find((entry) => entry.code === 'truncated-history')
  assert.match(warning.message, /older comments on 1 pull request \(on 1, every comment read was from a bot\)/)
})

test('a mention whose comment window holds only bots, with older comments unread, says so in the history warning', async () => {
  const bots = Array.from({ length: 5 }, (_, index) => comment('ci-bot', `2026-01-07T1${index}:00:00Z`, 'Labelled', 'Bot'))
  const mentions = [
    issue('me/app', 51, { comments: { totalCount: 8, nodes: bots } }),
    // All read, or a person among them: nothing hidden by the bots.
    issue('me/app', 52, { comments: { totalCount: 5, nodes: bots } }),
    issue('me/app', 53, { comments: { totalCount: 8, nodes: [...bots.slice(1), comment('teammate', '2026-01-07T15:00:00Z')] } }),
  ]
  const { snapshot } = await build({ issues: (login) => ok(issueData(login === ME ? { mentions: issuePage(mentions) } : {})) })
  const warning = snapshot.warnings.find((entry) => entry.code === 'truncated-history')
  assert.equal(warning.message, 'Not read: older comments on 1 mention, where every comment read was from a bot, so your reply or a person\'s comment may be among them.')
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
  const requested = (number) => pr({ number, headOid: 'r' + number, requested: true })
  const ownWithHistory = pr({ number: 60, headOid: 'h60', repo: 'me/app', author: ME })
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
      const own = pr({ number: 311, headOid: 'l311', author: ME, repo: 'llvm/llvm-project' })
      own.commits.nodes[0].commit.statusCheckRollup = { state: 'FAILURE' }
      const prs = alias === 'reviewRequested'
        ? [pr({ number: 310, headOid: 'l310', requested: true, repo: 'llvm/llvm-project' })]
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
  const partial = (data, message) => handle(0, JSON.stringify({ data, errors: [{ type: 'FORBIDDEN', message }] }))
  const assigned = (login) => issue(`${login}/app`, 230, { assignees: { nodes: [{ login: ME }] } })
  const result = await build({
    viewer: () => partial(viewer(['acme', 'globex', 'initech']), 'Organization memberships are hidden'),
    search: (login) => {
      if (login === 'acme') return handle(1, '', 'gh: Could not resolve to an Organization')
      if (login === 'globex') return partial(searchData({ owner: 'Organization', prs: [pr({ number: 81, headOid: 'p81', repo: 'globex/app', requested: true })] }), 'Resource not accessible by integration')
      if (login === 'initech') return ok(searchData({ owner: 'Organization' }))
      return ok(searchData({ prs: [pr({ number: 7, headOid: 'h7', requested: true })] }))
    },
    issues: (login) => (login === ME ? failingData : ok(issueData({ assignedIssues: issuePage([assigned(login)]) }))),
    branches: (login) => (login === 'initech' ? partial({ repositoryOwner: null, rateLimit }, 'Could not resolve to a RepositoryOwner') : ok(repoPage(login))),
  })
  assertWarnings(result, ['graphql-viewer', 'source-unavailable', 'search-unavailable', 'graphql-search', 'graphql-source', 'source-empty'])
  // The params the panel renders each one from, the failure kept as `detail`.
  assert.deepEqual(result.snapshot.warnings.map(({ code, params }) => [code, { ...params, ...(params.detail ? { detail: params.detail.slice(0, 20) } : {}) }]), [
    ['graphql-viewer', { detail: 'Organization members' }],
    ['search-unavailable', { login: 'me', detail: '{"data":null,"errors' }],
    ['source-unavailable', { login: 'acme', step: 'pulls', detail: 'gh: Could not resolv' }],
    ['graphql-search', { login: 'globex', detail: 'Resource not accessi' }],
    ['graphql-source', { login: 'initech', detail: 'Could not resolve to' }],
    ['source-empty', { login: 'initech' }],
  ])
  assert.equal(result.snapshot.status, 'partial')
  assertPinned('degraded', result)
})

test('the quota floor stops the scan with scan-budget and keeps what was read', async () => {
  const result = await build({
    orgs: ['acme', 'globex'],
    search: (login) => {
      const data = searchData({ prs: [pr({ number: 211, headOid: 'q', requested: true })] })
      if (login === ME) data.rateLimit = { cost: 20, remaining: 90, resetAt: rateLimit.resetAt }
      return ok(data)
    },
  })
  assertWarnings(result, ['scan-budget'])
  assert.deepEqual(result.snapshot.warnings[0].params, { remaining: 90 })
  assertPinned('scan-budget', result)
})
