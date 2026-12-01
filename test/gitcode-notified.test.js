/**
 * Review requests no `/user/pulls` scope lists: a request to test names the
 * viewer only in `testers`, and no scope returns it (issue 84,
 * `test/fixtures/gitcode/user-pulls-roles-*`). GitCode sends a
 * `type=pull_request` notification when a pull request names the viewer in a
 * role (`notifications-pull-request`), so the adapter reads the detail of
 * each notified pull request no list holds. Read through the fake GitCode
 * API and classified by the shared classifier.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify } from '../classify.js'
import { createGitcodeAccount, createGitcodeAdapter } from '../forges/gitcode/index.js'
import { MAX_NOTIFIED, MAX_PULLS } from '../forges/gitcode/scan.js'
import { normalizeSettings } from '../settings.js'
import { FAKE_CREDENTIAL, FAKE_TOKEN, fakeGitcode, lookedUp, notificationOf, pushLog, recorded, reviewRequests, syntheticRow, withViewer } from './fixtures/fake-gitcode.js'
import { manualClock } from './fixtures/fake-forge.js'
import { fixedClock } from './helpers/forge-contract.js'

const NOW = Date.parse('2026-12-01T00:00:00.000Z')
const NOTIFIED = '/notifications?type=pull_request&state=all&since=2026-11-01T08%3A00%3A00%2B08%3A00&per_page=50&page=1'

/** The adapter over the fake; `switchTo(credential)` makes the account's next lookup find another credential. */
/** Another account's token and credential. Not a real token. */
const OTHER_TOKEN = 'other-gitcode-token-0000'
const OTHER_ACCOUNT = Object.freeze({ ...FAKE_CREDENTIAL, token: OTHER_TOKEN, fingerprint: 'fp-other' })

async function setup({ config = {}, clock = fixedClock(NOW), ...fake } = {}) {
  let credential = FAKE_CREDENTIAL
  const api = fakeGitcode(fake)
  const account = createGitcodeAccount({ lookup: async () => lookedUp(credential), clock })
  await account.refresh()
  // The fake takes the other account's token (`OTHER_ACCOUNT`) as its own.
  const transport = { get: (url, options) => api.transport.get(url, { ...options, token: options.token === OTHER_TOKEN ? FAKE_TOKEN : options.token }) }
  const adapter = createGitcodeAdapter({ settings: normalizeSettings({ forges: { gitcode: config } }), transport, clock, account })
  const switchTo = async (next) => {
    credential = next
    await account.refresh()
  }
  return { api, adapter, clock, switchTo }
}

const classified = (result) => classify(result.facts, { me: result.me, includeBotReviews: false, requireGreenChecks: true }, NOW)
const reasons = (rows) => rows.map((row) => `${row.id} ${row.reasonDetail}`)
const reads = (api, path) => api.seen.filter((entry) => entry === path).length
/** The detail reads of pull requests sent so far. */
const detailReads = (api) => api.seen.filter((entry) => /^\/repos\/[^?]+\/pulls\/\d+$/.test(entry))

/**
 * A pull request in `repo` numbered `number` whose detail names the viewer
 * as a tester (`accept`), or nowhere with `tester: false`, and its
 * notification at `createdAt`.
 */
function testRequest(repo, number, { accept = false, tester = true, createdAt } = {}) {
  const detail = { ...syntheticRow(repo, number), assignees: [] }
  return {
    detail: tester ? withViewer(detail, 'testers', accept) : detail,
    notice: notificationOf(`https://gitcode.com/${repo}/pull/${number}`, createdAt === undefined ? {} : { createdAt }),
  }
}

/** The fake's requests: no scope lists anything, `pulls` (`testRequest`s and the like) are notified. */
function notifiedOnly(pulls) {
  return {
    rows: {},
    details: Object.fromEntries(pulls.map(({ detail }) => [`${detail.base.repo.full_path}#${detail.number}`, detail])),
    notified: pulls.map(({ notice }) => notice),
  }
}

test('a request to test, which no scope lists, is found through its pull request notification and awaits review', async () => {
  const { api, adapter } = await setup({ requests: notifiedOnly([testRequest('cann/ops-nn', 501)]) })
  const result = await adapter.fetch()
  assert.deepEqual(api.errors, [])
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(reasons(classified(result).review), ['gitcode:pr:cann/ops-nn#501 direct test request'])
  assert.ok(api.seen.includes(NOTIFIED), 'every pull request notification of the window, read or not')
  assert.equal(reads(api, '/repos/cann/ops-nn/pulls/501'), 1)
})

test('a notified pull request a scope lists, or the viewer\'s own, is read once, as listed', async () => {
  const requests = reviewRequests()
  requests.notified = [1968, 1881].map((number) => notificationOf(`https://gitcode.com/openHiTLS/openhitls/pull/${number}`))
  const { api, adapter } = await setup({ requests })
  const result = await adapter.fetch()
  assert.deepEqual(api.errors, [])
  assert.equal(reads(api, '/repos/openHiTLS/openhitls/pulls/1968'), 1)
  assert.equal(reads(api, '/repos/openHiTLS/openhitls/pulls/1881'), 1)
  assert.deepEqual(reasons(classified(result).review).sort(), [
    'gitcode:pr:atomgit-cli/cli#646 direct approval request',
    'gitcode:pr:openHiTLS/openhitls#1968 direct approval request',
  ])
})

test('a notified pull request that asks nothing of the viewer is read once, and again only after a newer notification', async () => {
  const news = testRequest('cann/ops-nn', 601, { tester: false })
  // Merged, still naming the viewer as a tester who accepted: closed, so no request.
  const merged = { detail: withViewer(recorded('pull-detail-merged').body, 'testers', true), notice: notificationOf(`https://gitcode.com/atomgit-cli/cli/pull/${recorded('pull-detail-merged').body.number}`) }
  const requests = notifiedOnly([news, merged])
  const { api, adapter } = await setup({ requests })
  const first = await adapter.fetch()
  assert.deepEqual(classified(first).review, [])
  assert.deepEqual(first.facts.sources.flatMap((source) => source.pulls), [], 'no fact: neither asks anything of the viewer')
  assert.equal(detailReads(api).length, 2)
  await adapter.fetch()
  assert.equal(detailReads(api).length, 2, 'the answer is kept while no newer notification came')
  // The viewer is named a tester since, and notified again.
  requests.details['cann/ops-nn#601'] = withViewer(news.detail, 'testers', false)
  requests.notified.unshift(notificationOf('https://gitcode.com/cann/ops-nn/pull/601', { createdAt: '2026-11-30T11:00:00+08:00' }))
  const third = await adapter.fetch()
  assert.equal(detailReads(api).length, 3)
  assert.deepEqual(reasons(classified(third).review), ['gitcode:pr:cann/ops-nn#601 direct test request'])
})

test('a pending test request is read again on every refresh, so its acceptance closes it', async () => {
  const pull = testRequest('cann/ops-nn', 502)
  const requests = notifiedOnly([pull])
  const { api, adapter } = await setup({ requests })
  assert.equal(classified(await adapter.fetch()).review.length, 1)
  requests.details['cann/ops-nn#502'] = withViewer({ ...syntheticRow('cann/ops-nn', 502), assignees: [] }, 'testers', true)
  requests.logs = { 'cann/ops-nn#502': recorded('pull-operate-logs-test-gate').body }
  const after = await adapter.fetch()
  assert.equal(reads(api, '/repos/cann/ops-nn/pulls/502'), 2)
  assert.deepEqual(classified(after).review, [])
})

test('a test request I accepted asks for a re-review after a push, from the log\'s "Test Gate : pass"', async () => {
  const sha = 'c0ffee00d15ea5e0000000000000000000000002'
  const pull = testRequest('cann/ops-nn', 503, { accept: true })
  pull.detail.head = { ...pull.detail.head, sha }
  const [acceptance] = recorded('pull-operate-logs-test-gate').body
  const requests = notifiedOnly([pull])
  requests.logs = { 'cann/ops-nn#503': [pushLog('2026-11-29T12:00:00+08:00', sha), { ...acceptance, created_at: '2026-11-28T12:00:00+08:00' }] }
  const { api, adapter } = await setup({ requests })
  const result = await adapter.fetch()
  assert.deepEqual(api.errors, [])
  const sections = classified(result)
  assert.deepEqual(sections.review, [])
  assert.deepEqual(sections.rereview.map((row) => `${row.id} ${row.reason}`), ['gitcode:pr:cann/ops-nn#503 changes-after-my-review'])
})

test('notified pull requests outside the organization filter are not read', async () => {
  const { api, adapter } = await setup({ requests: notifiedOnly([testRequest('busy-org/repo', 1), testRequest('cann/ops-nn', 504)]), config: { orgs: ['cann'] } })
  const result = await adapter.fetch()
  assert.deepEqual(reasons(classified(result).review), ['gitcode:pr:cann/ops-nn#504 direct test request'])
  assert.equal(reads(api, '/repos/busy-org/repo/pulls/1'), 0)
})

test(`at most ${MAX_NOTIFIED} notified pull requests are read at once, newest notification first; the rest on the next refresh`, async () => {
  const total = MAX_NOTIFIED + 5
  const pulls = Array.from({ length: total }, (_, index) => testRequest('cann/ops-nn', 700 + index,
    { tester: false, createdAt: `2026-11-${String(29 - Math.floor(index / 4)).padStart(2, '0')}T${String(10 + (index % 4)).padStart(2, '0')}:00:00+08:00` }))
  const { api, adapter } = await setup({ requests: notifiedOnly(pulls) })
  const first = await adapter.fetch()
  assert.equal(detailReads(api).length, MAX_NOTIFIED)
  assert.ok(!detailReads(api).includes(`/repos/cann/ops-nn/pulls/${700 + total - 1}`), 'the oldest notification waits')
  // Not a cut list: the rest are checked on the next refresh.
  assert.deepEqual(first.warnings.map((warning) => [warning.code, warning.kind, warning.params]),
    [['notified-deferred', 'limit', { read: MAX_NOTIFIED, total }]])
  const second = await adapter.fetch()
  assert.equal(detailReads(api).length, total, 'only the five left are read')
  assert.deepEqual(second.warnings, [])
})

test('a token that may not read notifications hides test requests with a warning and keeps the rest', async () => {
  const requests = reviewRequests()
  const { adapter } = await setup({
    requests,
    override: (path, query) => (path === '/notifications' && query.get('type') === 'pull_request' ? { status: 403, headers: {}, body: recorded('error-forbidden').body } : undefined),
  })
  const result = await adapter.fetch()
  assert.deepEqual(result.warnings.map((warning) => warning.code), ['notified-unavailable'])
  assert.equal(classified(result).review.length, 2)
})

test('test requests found before are read again outside the cap, so newer notifications never crowd out older requests', async () => {
  const total = MAX_NOTIFIED + 3
  const pulls = Array.from({ length: total }, (_, index) => testRequest('cann/ops-nn', 800 + index,
    { createdAt: `2026-11-${String(29 - Math.floor(index / 4)).padStart(2, '0')}T${String(10 + (index % 4)).padStart(2, '0')}:00:00+08:00` }))
  const { adapter } = await setup({ requests: notifiedOnly(pulls) })
  assert.equal(classified(await adapter.fetch()).review.length, MAX_NOTIFIED)
  const second = await adapter.fetch()
  assert.equal(classified(second).review.length, total, 'the three left are found, and the twenty known stay')
  assert.deepEqual(second.warnings, [])
})

test('a notification older than the window is ignored even when GitCode sends it', async () => {
  const old = testRequest('cann/ops-nn', 901, { createdAt: '2026-10-01T10:00:00+08:00' })
  const { api, adapter } = await setup({
    requests: notifiedOnly([old]),
    // GitCode leaving out `since`: the adapter keeps its own window.
    override: (path, query) => (path === '/notifications' && query.get('type') === 'pull_request'
      ? { status: 200, headers: { total_count: '1', total_page: '1' }, body: { total: 1, list: [old.notice] } }
      : undefined),
  })
  const result = await adapter.fetch()
  assert.deepEqual(classified(result).review, [])
  assert.equal(reads(api, '/repos/cann/ops-nn/pulls/901'), 0)
})

test('a notified pull request whose detail has no link is skipped; the rest of GitCode stays', async () => {
  const requests = notifiedOnly([testRequest('cann/ops-nn', 902), testRequest('cann/ops-nn', 903)])
  delete requests.details['cann/ops-nn#902'].html_url
  delete requests.details['cann/ops-nn#902'].base.repo.full_path
  const { adapter } = await setup({ requests })
  const result = await adapter.fetch()
  assert.deepEqual(reasons(classified(result).review), ['gitcode:pr:cann/ops-nn#903 direct test request'])
})

test('a notification without a time is read once, like any other, when its pull request asks nothing', async () => {
  const timeless = testRequest('cann/ops-nn', 904, { tester: false })
  delete timeless.notice.created_at
  const { api, adapter } = await setup({
    requests: notifiedOnly([timeless]),
    override: (path, query) => (path === '/notifications' && query.get('type') === 'pull_request'
      ? { status: 200, headers: { total_count: '1', total_page: '1' }, body: { total: 1, list: [timeless.notice] } }
      : undefined),
  })
  await adapter.fetch()
  await adapter.fetch()
  assert.equal(reads(api, '/repos/cann/ops-nn/pulls/904'), 1)
})

test(`at most ${MAX_PULLS} test requests found before are read again, newest notification first, like listed review requests`, async () => {
  const total = MAX_PULLS + 5
  const pulls = Array.from({ length: total }, (_, index) => testRequest('cann/ops-nn', 1000 + index,
    { createdAt: new Date(Date.parse('2026-11-29T10:00:00+08:00') - index * 3_600_000).toISOString() }))
  // A minute between refreshes keeps the first log read of each pending request inside the per-minute budget.
  const { api, adapter, clock } = await setup({ requests: notifiedOnly(pulls), clock: manualClock(NOW) })
  for (let refresh = 0; refresh < 3; refresh += 1) {
    await adapter.fetch()
    clock.advance(60_000)
  }
  const before = detailReads(api).length
  const result = await adapter.fetch()
  assert.equal(detailReads(api).length - before, MAX_PULLS)
  assert.equal(classified(result).review.length, MAX_PULLS)
  assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.params]), [['prs-truncated', { list: 'notified', read: MAX_PULLS, total }]])
})


test('another account checks the notified pull requests the last account found naming it nowhere', async () => {
  const requests = notifiedOnly([testRequest('cann/ops-nn', 601, { tester: false })])
  const { adapter, switchTo } = await setup({ requests })
  assert.deepEqual(classified(await adapter.fetch()).review, [], 'the first account is in no role')
  await switchTo(OTHER_ACCOUNT)
  // The other account is the pull request's tester.
  requests.details['cann/ops-nn#601'] = withViewer(requests.details['cann/ops-nn#601'], 'testers', false)
  assert.deepEqual(classified(await adapter.fetch()).review.map((row) => row.id), ['gitcode:pr:cann/ops-nn#601'])
})

test('a 429 holds back the account it answered, not the next one', async () => {
  let limited = true
  const { adapter, switchTo } = await setup({
    requests: notifiedOnly([]),
    override: (path) => (limited && path === '/user' ? { status: 429, headers: { 'retry-after': '600' }, body: { error_message: 'Limited' } } : undefined),
  })
  await assert.rejects(adapter.fetch(), (error) => error.code === 'rate-limit')
  limited = false
  await assert.rejects(adapter.fetch(), (error) => error.code === 'rate-limit', 'the same account waits')
  await switchTo(OTHER_ACCOUNT)
  await adapter.fetch()
})

test('the same token found in another place keeps its 429 wait: GitCode counts requests per user', async () => {
  const { api, adapter, switchTo } = await setup({
    requests: notifiedOnly([]),
    override: (path) => (path === '/user' ? { status: 429, headers: { 'retry-after': '600' }, body: { error_message: 'Limited' } } : undefined),
  })
  await assert.rejects(adapter.fetch(), (error) => error.code === 'rate-limit')
  await switchTo({ ...FAKE_CREDENTIAL, source: { file: 'gc' }, fingerprint: 'fp-moved' })
  const sent = api.seen.length
  await assert.rejects(adapter.fetch(), (error) => error.code === 'rate-limit' && error.retryAt === '2026-12-01T00:10:00.000Z')
  assert.equal(api.seen.length, sent, 'no request is sent')
})

test('an account switched away from and back to keeps its 429 wait', async () => {
  let limited = true
  const { api, adapter, switchTo } = await setup({
    requests: notifiedOnly([]),
    override: (path) => (limited && path === '/user' ? { status: 429, headers: { 'retry-after': '600' }, body: { error_message: 'Limited' } } : undefined),
  })
  await assert.rejects(adapter.fetch(), (error) => error.code === 'rate-limit')
  limited = false
  await switchTo(OTHER_ACCOUNT)
  await adapter.fetch()
  await switchTo(FAKE_CREDENTIAL)
  const sent = api.seen.length
  await assert.rejects(adapter.fetch(), (error) => error.code === 'rate-limit' && error.retryAt === '2026-12-01T00:10:00.000Z')
  assert.equal(api.seen.length, sent, 'nothing was sent for the account GitCode limited')
})

test('a read that another account\'s lookup overtakes reports the budget it spent, not the new account\'s', async () => {
  let overtake = null
  const { adapter, switchTo } = await setup({
    requests: notifiedOnly([]),
    delay: async (path) => {
      if (path === '/user' && overtake !== null) await overtake()
    },
  })
  overtake = async () => {
    overtake = null
    await switchTo(OTHER_ACCOUNT)
  }
  const { meta } = await adapter.fetch()
  assert.equal(meta.rateLimit.remaining, 2000 - meta.rateLimit.cost)
})
