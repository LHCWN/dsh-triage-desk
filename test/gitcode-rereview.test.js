/**
 * The GitCode adapter's re-review facts, read through the fake GitCode API
 * over the recorded fixtures and classified by the shared classifier. GitCode
 * has no reviews list (#70): for a review request the viewer accepted, the
 * push log (`operate_logs`) and the comments say what followed the
 * acceptance. The recorded case is openHiTLS/openhitls#1120 with its
 * reviewer (user-ca) as the viewer: accepted, reset by a target-branch
 * change, accepted again (`test/fixtures/gitcode/README.md`).
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify } from '../classify.js'
import { githubForge } from '../forges/github/index.js'
import { createGitcodeAccount, createGitcodeAdapter, gitcodeForge } from '../forges/gitcode/index.js'
import { createSnapshotStore } from '../host/snapshot.js'
import { CONCURRENCY } from '../forges/gitcode/scan.js'
import { normalizeSettings } from '../settings.js'
import { ACCEPTED, FAKE_CREDENTIAL, acceptedLog, acceptedRequest, fakeGitcode, pushLog, recorded, reviewThread } from './fixtures/fake-gitcode.js'
import { manualClock } from './fixtures/fake-forge.js'
import { fakeCtx, pr } from './fixtures/fake-gh.js'
import { fixedClock } from './helpers/forge-contract.js'

const NOW = Date.parse('2026-04-10T12:00:00.000Z')
const ID = `gitcode:pr:${ACCEPTED}`
const LOGS = '/repos/openHiTLS/openhitls/pulls/1120/operate_logs'
const COMMENTS = '/repos/openHiTLS/openhitls/pulls/1120/comments'

async function setup(fake = {}) {
  const clock = fixedClock(NOW)
  const api = fakeGitcode({ requests: acceptedRequest(), ...fake })
  const account = createGitcodeAccount({ lookup: async () => FAKE_CREDENTIAL, clock })
  await account.refresh()
  const adapter = createGitcodeAdapter({ settings: normalizeSettings({}), transport: api.transport, clock, account })
  const result = await adapter.fetch()
  assert.deepEqual(api.errors, [], 'the fake GitCode accepted every request')
  const classified = classify(result.facts, { me: result.me, includeBotReviews: false, requireGreenChecks: true }, NOW)
  return { api, result, classified }
}

/** `{ section: [reason, …] }` for the non-empty sections. */
const reasons = (classified) => Object.fromEntries(Object.entries(classified).filter(([, rows]) => rows.length > 0)
  .map(([id, rows]) => [id, rows.map((row) => `${row.id} ${row.reason}`)]))

test('a request I accepted again after its reset, with no push since, is in neither review section', async () => {
  const { api, classified } = await setup()
  assert.deepEqual(reasons(classified), {})
  assert.deepEqual(api.seen.filter((entry) => entry.includes('/pulls/1120')), [
    '/repos/openHiTLS/openhitls/pulls/1120',
    `${LOGS}?per_page=50&page=1`,
    `${COMMENTS}?direction=desc&per_page=50&page=1`,
  ])
})

test('a push after my acceptance asks for a re-review: new commits since my review', async () => {
  const sha = 'c0ffee00d15ea5e0000000000000000000000001'
  const { classified } = await setup({
    requests: acceptedRequest({
      logs: [pushLog('2026-04-10T09:30:00+08:00', sha), ...acceptedLog()],
      detail: { head: { ...acceptedRequest().details[ACCEPTED].head, sha }, updated_at: '2026-04-10T09:30:01+08:00' },
    }),
  })
  assert.deepEqual(reasons(classified), { rereview: [`${ID} changes-after-my-review`] })
  const [row] = classified.rereview
  assert.equal(row.rereviewCause, 'new-head')
  assert.equal(row.forge, undefined, 'the store, not the classifier, names the forge')
  // The viewer's last action is the second acceptance (17:01:49 +08:00); the push is 09:30 +08:00 the next day.
  assert.equal(row.reasonDetail, 'new head c0ffee0 committed 2026-04-10T01:30:00.000Z; your last action was 2026-04-09T09:01:49.000Z')
  assert.deepEqual(row.myReview, { state: 'APPROVED', submittedAt: '2026-04-09T09:01:49.000Z' })
})

test('a push I made myself is my own action, not new commits to review', async () => {
  const { classified } = await setup({ requests: acceptedRequest({ logs: [pushLog('2026-04-10T09:30:00+08:00', 'c0ffee00', 'me'), ...acceptedLog()] }) })
  assert.deepEqual(reasons(classified), {})
})

test('before I accepted again, the reset request is open, so it awaits my review without reading its history', async () => {
  // The state between the reset (15:04) and the second acceptance (17:01): both roles open again.
  const reset = acceptedRequest().details[ACCEPTED]
  const open = (people) => people.map((person) => (person.login === 'me' ? { ...person, accept: false, accept_status: person.accept_status && 'pending' } : person))
  const { api, classified } = await setup({
    requests: acceptedRequest({ detail: { assignees: open(reset.assignees), approval_reviewers: open(reset.approval_reviewers) } }),
  })
  assert.deepEqual(reasons(classified), { review: [`${ID} review-requested`] })
  assert.equal(classified.review[0].reasonDetail, 'assigned to you for review')
  assert.ok(!api.seen.some((entry) => entry.startsWith(LOGS) || entry.startsWith(COMMENTS)), 'an open request reads no history')
})

/** A top-level comment by `login` at `at`, in the recorded comment shape. */
function comment(login, at, body) {
  const { id, discussion_id: discussion, user, ...rest } = reviewThread()
  const top = Object.fromEntries(Object.entries(rest).filter(([key]) => !['reply', 'resolved', 'resolved_by', 'diff_position'].includes(key)))
  return { ...top, id: id + 1, discussion_id: discussion.replace(/^./, 'f'), comment_type: 'pr_comment', body, created_at: at, updated_at: at, user: { ...user, login, name: login, html_url: `https://gitcode.com/${login}` } }
}

test('the author\'s reply in my review thread after my last action asks for a re-review: the author replied', async () => {
  const thread = reviewThread({ at: '2026-04-09T17:10:00+08:00', replyAt: '2026-04-10T10:00:00+08:00' })
  const { classified } = await setup({ requests: acceptedRequest({ comments: [thread] }) })
  assert.deepEqual(reasons(classified), { rereview: [`${ID} author-replied`] })
  const [row] = classified.rereview
  assert.equal(row.rereviewCause, 'author-reply')
  assert.equal(row.reasonDetail, 'author replied to you at 2026-04-10T02:00:00.000Z; your last action was 2026-04-09T09:10:00.000Z')
})

test('a reply answers me only from the author, in a thread I wrote in, or with an @-mention; my later reply answers it', async () => {
  const at = '2026-04-09T17:10:00+08:00'
  const replyAt = '2026-04-10T10:00:00+08:00'
  const cases = [
    // The author's slash command in my thread asks a bot, not me.
    [[reviewThread({ at, replyAt, replyBody: '/retest' })], {}],
    // Someone else's reply in my thread is not the author's.
    [[{ ...reviewThread({ at, replyAt }), reply: reviewThread({ at, replyAt }).reply.map((reply) => ({ ...reply, user: { ...reply.user, login: 'user-cd', name: 'user-cd' } })) }], {}],
    // The author's top-level comment that names me is a reply to me.
    [[reviewThread({ at }), comment('user-cb', replyAt, 'done, @me please look again')], { rereview: [`${ID} author-replied`] }],
    // The author's top-level comment that does not name me is not.
    [[reviewThread({ at }), comment('user-cb', replyAt, 'done')], {}],
    // In a thread someone else started, the author's reply after mine answers me.
    [[{ ...comment('user-cd', at, 'why?'), reply: [
      { ...reviewThread({ at, replyAt }).reply[0], id: 1, user: reviewThread().user, created_at: '2026-04-09T18:00:00+08:00' },
      { ...reviewThread({ at, replyAt }).reply[0], id: 2 },
    ] }], { rereview: [`${ID} author-replied`] }],
    // My reply after the author's answers it.
    [[{ ...reviewThread({ at, replyAt }), reply: [...reviewThread({ at, replyAt }).reply, { ...reviewThread({ at, replyAt }).reply[0], id: 1, user: reviewThread().user, created_at: '2026-04-10T11:00:00+08:00' }] }], {}],
  ]
  for (const [comments, expected] of cases) {
    const { classified } = await setup({ requests: acceptedRequest({ comments }) })
    assert.deepEqual(reasons(classified), expected, JSON.stringify(comments.map((each) => [each.body, (each.reply || []).map((reply) => [reply.user.login, reply.body.slice(0, 20)])])))
  }
})

test('when the log has no acceptance of mine, the pull request\'s creation stands in: a push since shows the row', async () => {
  const withoutMine = acceptedLog().filter((entry) => !(entry.user.login === 'me' && /Gate : pass/.test(entry.content)))
  const { api, classified } = await setup({ requests: acceptedRequest({ logs: withoutMine }) })
  assert.deepEqual(reasons(classified), { rereview: [`${ID} changes-after-my-review`] })
  assert.match(classified.rereview[0].reasonDetail, /^new head 89ba809 committed 2026-04-09T04:47:56\.000Z; your last action was 2026-03-06T07:22:52\.000Z$/)
  // Without the acceptance, the log is read to its end (here one page).
  assert.equal(api.seen.filter((entry) => entry.startsWith(LOGS)).length, 1)
  // With no push in the log either, nothing is new.
  const quiet = await setup({ requests: acceptedRequest({ logs: withoutMine.filter((entry) => !/^added /.test(entry.content)) }) })
  assert.deepEqual(reasons(quiet.classified), {})
})

test('the log is read newest first until my newest acceptance, at most three pages of 50', async () => {
  const churn = (count, from) => Array.from({ length: count }, (_, index) => ({
    ...acceptedLog().find((entry) => entry.action === 'label'),
    id: 1_000 + from + index,
    created_at: `2026-04-10T0${Math.floor((from + index) / 60) % 10}:${String((from + index) % 60).padStart(2, '0')}:00+08:00`,
  })).reverse()
  // 70 newer entries: the acceptance is on page 2, so page 3 is not read.
  const found = await setup({ requests: acceptedRequest({ logs: [...churn(70, 0), ...acceptedLog()] }) })
  assert.deepEqual(found.api.seen.filter((entry) => entry.startsWith(LOGS)), [`${LOGS}?per_page=50&page=1`, `${LOGS}?per_page=50&page=2`])
  assert.deepEqual(reasons(found.classified), {})
  // 200 newer entries: three pages without my acceptance or a push can't say whether a push
  // followed my acceptance, so the request counts as open rather than being hidden.
  const cut = await setup({ requests: acceptedRequest({ logs: [...churn(200, 0), ...acceptedLog()] }) })
  assert.equal(cut.api.seen.filter((entry) => entry.startsWith(LOGS)).length, 3)
  assert.deepEqual(reasons(cut.classified), { review: [`${ID} review-requested`] })
  // A push among them is after my acceptance, which is older still: new commits.
  const pushed = await setup({ requests: acceptedRequest({ logs: [...churn(100, 0), pushLog('2026-04-10T00:00:00+08:00', 'c0ffee00'), ...churn(100, 100), ...acceptedLog()] }) })
  assert.deepEqual(reasons(pushed.classified), { rereview: [`${ID} changes-after-my-review`] })
})

test('when the log or the comments can\'t be read, the accepted request is shown under review, not lost, and the read is incomplete', async () => {
  for (const path of [LOGS, COMMENTS]) {
    const { result, classified } = await setup({ override: (pathname) => (pathname === path ? { status: 502, headers: {}, body: null } : undefined) })
    assert.deepEqual(reasons(classified), { review: [`${ID} review-requested`] }, path)
    assert.deepEqual(result.warnings.map((warning) => warning.code), ['request-failed'], path)
  }
})

test('a log GitCode refuses (403) or lacks (404) hides re-review with one warning and reads no further logs; the forge does not fail', async () => {
  // Six accepted requests: once one log read is refused, the requests not started yet read none.
  const base = acceptedRequest()
  const numbers = [1120, 1121, 1122, 1123, 1124, 1125]
  const requests = {
    ...base,
    rows: { need_my_review: numbers.map((number) => ({ ...base.rows.need_my_review[0], number, html_url: base.rows.need_my_review[0].html_url.replace('1120', String(number)) })) },
    details: Object.fromEntries(numbers.map((number) => [`openHiTLS/openhitls#${number}`, { ...base.details[ACCEPTED], number }])),
  }
  for (const status of [403, 404]) {
    const name = status === 403 ? 'error-forbidden' : 'error-pull-not-found'
    const { api, result, classified } = await setup({
      requests,
      override: (pathname) => (pathname.endsWith('/operate_logs') ? { status, headers: {}, body: recorded(name).body } : undefined),
    })
    assert.ok(api.seen.filter((entry) => entry.includes('/operate_logs')).length <= CONCURRENCY, `${status}: no log read after the refusal`)
    assert.deepEqual(result.warnings.map((warning) => warning.code), ['rereview-unavailable'])
    assert.match(result.warnings[0].message, /^GitCode re-review is hidden: /)
    assert.deepEqual(classified.rereview, [])
    assert.deepEqual(classified.review.map((each) => each.number).sort(), numbers)
  }
})

test('an aborted read reads no history; its accepted requests are shown under review', async () => {
  const controller = new AbortController()
  const clock = fixedClock(NOW)
  const api = fakeGitcode({ requests: acceptedRequest(), override: (pathname) => { if (/\/pulls\/1120$/.test(pathname)) controller.abort() } })
  const account = createGitcodeAccount({ lookup: async () => FAKE_CREDENTIAL, clock })
  await account.refresh()
  const adapter = createGitcodeAdapter({ settings: normalizeSettings({}), transport: api.transport, clock, account })
  const result = await adapter.fetch({ signal: controller.signal })
  assert.ok(!api.seen.some((entry) => entry.startsWith(LOGS)))
  const classified = classify(result.facts, { me: result.me, includeBotReviews: false, requireGreenChecks: true }, NOW)
  assert.deepEqual(reasons(classified), { review: [`${ID} review-requested`] })
})

test('history reads share the queue: at most CONCURRENCY requests in flight, three per accepted request', async () => {
  const base = acceptedRequest()
  const numbers = Array.from({ length: 10 }, (_, index) => 1120 + index)
  const requests = {
    rows: { need_my_review: numbers.map((number) => ({ ...base.rows.need_my_review[0], number, html_url: base.rows.need_my_review[0].html_url.replace('1120', String(number)) })) },
    details: Object.fromEntries(numbers.map((number) => [`openHiTLS/openhitls#${number}`, { ...base.details[ACCEPTED], number }])),
    logs: Object.fromEntries(numbers.map((number) => [`openHiTLS/openhitls#${number}`, acceptedLog()])),
    comments: {},
  }
  let tick = 0
  const { api } = await setup({ requests, delay: () => new Promise((resolve) => setImmediate(resolve, tick++)) })
  assert.ok(api.state.maxInFlight <= CONCURRENCY && api.state.maxInFlight > 1, `in flight: ${api.state.maxInFlight}`)
  assert.equal(api.seen.filter((entry) => /\/pulls\/\d+(?:\/|$|\?)/.test(entry)).length, 30)
})

test('in one snapshot, GitCode\'s re-review joins GitHub\'s, each row naming its forge', async () => {
  const clock = manualClock(NOW)
  // GitHub: my review was on an older head.
  const github = fakeCtx({ prs: () => [pr({ number: 8, headOid: 'h8', headAt: '2026-04-09T12:00:00Z', review: { at: '2026-04-09T10:00:00Z', oid: 'h7' } })] })
  const sha = 'c0ffee00d15ea5e0000000000000000000000001'
  const api = fakeGitcode({
    requests: acceptedRequest({
      logs: [pushLog('2026-04-10T09:30:00+08:00', sha), ...acceptedLog()],
      comments: [reviewThread({ at: '2026-04-09T17:10:00+08:00', replyAt: '2026-04-10T10:00:00+08:00' })],
      detail: { head: { ...acceptedRequest().details[ACCEPTED].head, sha } },
    }),
  })
  const account = createGitcodeAccount({ lookup: async () => FAKE_CREDENTIAL, clock })
  const settings = normalizeSettings({ cwd: '/work' })
  const store = createSnapshotStore({
    forges: [githubForge({ settings, transport: github.ctx.subprocess, clock }), gitcodeForge({ settings, transport: api.transport, clock, account })],
    settings,
    log: () => {},
    clock,
  })
  const snapshot = await store.cache.read(false)
  assert.equal(snapshot.status, 'ok')
  const rows = snapshot.sections.find((section) => section.id === 'rereview').items
  assert.deepEqual(rows.map((row) => [row.id, row.forge, row.rereviewCause]), [
    // Newest activity first: the GitCode author's reply (02:00Z) is after GitHub's last activity.
    [ID, 'gitcode', 'new-head'],
    ['acme/app#8', 'github', 'new-head'],
  ])
  assert.equal(snapshot.meta.forges.gitcode.outcome, 'complete')
  assert.equal(snapshot.meta.forges.gitcode.rateLimit.cost, 9, '/user, five list pages, the detail, the log and the comments')
})
