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
import { ACCEPTED, FAKE_CREDENTIAL, acceptedLog, acceptedRequest, commentOf, fakeGitcode, minePulls, pushLog, recorded, reviewThread, syntheticRow } from './fixtures/fake-gitcode.js'
import { manualClock } from './fixtures/fake-forge.js'
import { fakeCtx, pr } from './fixtures/fake-gh.js'
import { fixedClock } from './helpers/forge-contract.js'

const NOW = Date.parse('2026-04-10T12:00:00.000Z')
const ID = `gitcode:pr:${ACCEPTED}`
const LOGS = '/repos/openHiTLS/openhitls/pulls/1120/operate_logs'
const COMMENTS = '/repos/openHiTLS/openhitls/pulls/1120/comments'
/** A head commit pushed after the recorded log. */
const SHA = 'c0ffee00d15ea5e0000000000000000000000001'

/** One read of the fake GitCode (`fake`: `fakeGitcode` options; `signal` for the read), classified. */
async function setup({ signal, ...fake } = {}) {
  const clock = fixedClock(NOW)
  const api = fakeGitcode({ requests: acceptedRequest(), ...fake })
  const account = createGitcodeAccount({ lookup: async () => FAKE_CREDENTIAL, clock })
  await account.refresh()
  const adapter = createGitcodeAdapter({ settings: normalizeSettings({}), transport: api.transport, clock, account })
  const result = await adapter.fetch({ signal })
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
  const { classified } = await setup({
    requests: acceptedRequest({ logs: [pushLog('2026-04-10T09:30:00+08:00', SHA), ...acceptedLog()], headSha: SHA, detail: { updated_at: '2026-04-10T09:30:01+08:00' } }),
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

test('the author\'s reply in my review thread after my last action asks for a re-review: the author replied', async () => {
  const thread = reviewThread({ at: '2026-04-09T17:10:00+08:00', replyAt: '2026-04-10T10:00:00+08:00' })
  const { classified } = await setup({ requests: acceptedRequest({ comments: [thread] }) })
  assert.deepEqual(reasons(classified), { rereview: [`${ID} author-replied`] })
  const [row] = classified.rereview
  assert.equal(row.rereviewCause, 'author-reply')
  assert.equal(row.reasonDetail, 'author replied to you at 2026-04-10T02:00:00.000Z; your last action was 2026-04-09T09:10:00.000Z')
})

test('a reply answers me only from the author: in a thread I wrote in, at the top level, or with an @-mention; my later reply answers it', async () => {
  const at = '2026-04-09T17:10:00+08:00'
  const replyAt = '2026-04-10T10:00:00+08:00'
  const thread = reviewThread({ at, replyAt })
  const [authorReply] = thread.reply
  const myReply = (id, createdAt) => ({ ...authorReply, id, user: reviewThread().user, created_at: createdAt })
  const cases = [
    // The author's slash command in my thread asks a bot, not me.
    [[reviewThread({ at, replyAt, replyBody: '/retest' })], {}],
    // Someone else's reply in my thread is not the author's.
    [[{ ...thread, reply: [{ ...authorReply, user: { ...authorReply.user, login: 'user-cd', name: 'user-cd' } }] }], {}],
    // The author's top-level comment that names me is a reply to me.
    [[reviewThread({ at }), commentOf(1, 'user-cb', replyAt, 'done, @me please look again')], { rereview: [`${ID} author-replied`] }],
    // So is one that does not name me: authors answer a review with a new comment (issue 84).
    [[reviewThread({ at }), commentOf(1, 'user-cb', replyAt, 'done')], { rereview: [`${ID} author-replied`] }],
    // The author's top-level comment before my last action is not.
    [[commentOf(1, 'user-cb', at, 'done'), reviewThread({ at: '2026-04-10T11:00:00+08:00' })], {}],
    // Nor is someone else's top-level comment.
    [[reviewThread({ at }), commentOf(1, 'user-cd', replyAt, 'done')], {}],
    // In a thread someone else started, the author's reply after mine answers me.
    [[{ ...commentOf(1, 'user-cd', at, 'why?'), reply: [myReply(2, '2026-04-09T18:00:00+08:00'), authorReply] }], { rereview: [`${ID} author-replied`] }],
    // In my thread, the author answering another reviewer's reply answers them, not me.
    [[{ ...thread, reply: [{ ...authorReply, id: 3, user: { ...authorReply.user, login: 'user-cd', name: 'user-cd' }, created_at: '2026-04-09T18:00:00+08:00' }, authorReply] }], {}],
    // My reply after the author's answers it.
    [[{ ...thread, reply: [authorReply, myReply(2, '2026-04-10T11:00:00+08:00')] }], {}],
  ]
  for (const [comments, expected] of cases) {
    const { classified } = await setup({ requests: acceptedRequest({ comments }) })
    assert.deepEqual(reasons(classified), expected, JSON.stringify(comments.map((each) => [each.body, (each.reply || []).map((reply) => [reply.user.login, reply.body.slice(0, 20)])])))
  }
})

test('when the whole log has no acceptance of mine (a form not recognised), the acceptance counts as unknown: shown under review', async () => {
  const withoutMine = acceptedLog().filter((entry) => !(entry.user.login === 'me' && /Gate : pass/.test(entry.content)))
  const { api, classified } = await setup({ requests: acceptedRequest({ logs: withoutMine }) })
  assert.deepEqual(reasons(classified), { review: [`${ID} review-requested`] })
  // Without the acceptance, the log is read to its end (here one page), and no comments are needed.
  assert.equal(api.seen.filter((entry) => entry.startsWith(LOGS)).length, 1)
  assert.ok(!api.seen.some((entry) => entry.startsWith(COMMENTS)))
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
  assert.deepEqual(cut.result.warnings.map(({ code, kind, params }) => ({ code, kind, params })), [
    { code: 'rereview-log-truncated', kind: 'limit', params: { entries: 150, pulls: 1 } },
  ], 'the refresh says why the request is listed')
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
  const numbers = [1120, 1121, 1122, 1123, 1124, 1125]
  const requests = acceptedRequest({ numbers })
  for (const status of [403, 404]) {
    const name = status === 403 ? 'error-forbidden' : 'error-pull-not-found'
    const { api, result, classified } = await setup({
      requests,
      override: (pathname) => (pathname.endsWith('/operate_logs') ? { status, headers: {}, body: recorded(name).body } : undefined),
    })
    assert.ok(api.seen.filter((entry) => entry.includes('/operate_logs')).length <= CONCURRENCY, `${status}: no log read after the refusal`)
    assert.deepEqual(result.warnings.map((warning) => warning.code), ['rereview-unavailable'])
    assert.match(result.warnings[0].message, /^GitCode re-review is unavailable for openHiTLS\/openhitls: /)
    assert.deepEqual(classified.rereview, [])
    assert.deepEqual(classified.review.map((each) => each.number).sort(), numbers)
  }
})

test('an aborted read reads no history; its accepted requests are shown under review', async () => {
  const controller = new AbortController()
  const { api, classified } = await setup({ signal: controller.signal, override: (pathname) => { if (/\/pulls\/1120$/.test(pathname)) controller.abort() } })
  assert.ok(!api.seen.some((entry) => entry.startsWith(LOGS)))
  assert.deepEqual(reasons(classified), { review: [`${ID} review-requested`] })
})

test('history reads share the queue: at most CONCURRENCY requests in flight, three per accepted request', async () => {
  const requests = acceptedRequest({ numbers: Array.from({ length: 10 }, (_, index) => 1120 + index) })
  let tick = 0
  const { api } = await setup({ requests, delay: () => new Promise((resolve) => setImmediate(resolve, tick++)) })
  assert.ok(api.state.maxInFlight <= CONCURRENCY && api.state.maxInFlight > 1, `in flight: ${api.state.maxInFlight}`)
  assert.equal(api.seen.filter((entry) => /\/pulls\/\d+(?:\/|$|\?)/.test(entry)).length, 30)
})

test('in one snapshot, GitCode\'s re-review joins GitHub\'s, each row naming its forge', async () => {
  const clock = manualClock(NOW)
  // GitHub: my review was on an older head.
  const github = fakeCtx({ prs: () => [pr({ number: 8, headOid: 'h8', headAt: '2026-04-09T12:00:00Z', review: { at: '2026-04-09T10:00:00Z', oid: 'h7' } })] })
  const api = fakeGitcode({
    requests: acceptedRequest({
      logs: [pushLog('2026-04-10T09:30:00+08:00', SHA), ...acceptedLog()],
      comments: [reviewThread({ at: '2026-04-09T17:10:00+08:00', replyAt: '2026-04-10T10:00:00+08:00' })],
      headSha: SHA,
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
  assert.equal(snapshot.meta.forges.gitcode.rateLimit.cost, 10, '/user, six list pages, the detail, the log and the comments')
})

test('my slash command to a bot after a push is not a review of it; my /lgtm is', async () => {
  const logs = [pushLog('2026-04-10T09:30:00+08:00', SHA), ...acceptedLog()]
  const mine = (body) => commentOf(1, 'me', '2026-04-10T09:40:00+08:00', body)
  const compile = await setup({ requests: acceptedRequest({ logs, headSha: SHA, comments: [mine('/compile')] }) })
  assert.deepEqual(reasons(compile.classified), { rereview: [`${ID} changes-after-my-review`] })
  const lgtm = await setup({ requests: acceptedRequest({ logs, headSha: SHA, comments: [mine('/lgtm')] }) })
  assert.deepEqual(reasons(lgtm.classified), {})
})

test('a push GitCode logs only as a new virtual merge counts when the head moved and every virtual merge since the last push followed my review', async () => {
  const merge = (at) => ({ ...acceptedLog().find((entry) => /^update merge request/.test(entry.content)), id: Date.parse(at), created_at: at, updated_at: at })
  // The recorded log without the target-branch change (15:04, before my acceptance): the only virtual merge since the last push is later.
  const withoutChange = acceptedLog().filter((entry) => entry.created_at !== '2026-04-09T15:04:35+08:00')
  const moved = await setup({ requests: acceptedRequest({ logs: [merge('2026-04-10T09:30:00+08:00'), ...withoutChange], headSha: SHA }) })
  assert.deepEqual(reasons(moved.classified), { rereview: [`${ID} changes-after-my-review`] })
  assert.match(moved.classified.rereview[0].reasonDetail, /^new head c0ffee0 committed 2026-04-10T01:30:00\.000Z;/)
  // The head is the last logged push: a virtual merge alone (a /compile, a new target) is no new commit.
  const same = await setup({ requests: acceptedRequest({ logs: [merge('2026-04-10T09:30:00+08:00'), ...acceptedLog()] }) })
  assert.deepEqual(reasons(same.classified), {})
  // The head moved, and every virtual merge since the last push came before my acceptance: I accepted the moved head.
  const before = await setup({ requests: acceptedRequest({ headSha: SHA }) })
  assert.deepEqual(reasons(before.classified), {})
  // Virtual merges before and after my acceptance (the recorded target change, then a /compile): which one
  // was the push can't be told, so the acceptance counts as unknown rather than claiming new commits.
  const mixed = await setup({ requests: acceptedRequest({ logs: [merge('2026-04-10T09:30:00+08:00'), ...acceptedLog()], headSha: SHA }) })
  assert.deepEqual(reasons(mixed.classified), { review: [`${ID} review-requested`] })
})

test('a log one repository refuses hides re-review only there; other repositories keep theirs', async () => {
  const here = acceptedRequest({ logs: [pushLog('2026-04-10T09:30:00+08:00', SHA), ...acceptedLog()], headSha: SHA })
  const other = JSON.parse(JSON.stringify(here).replaceAll('openHiTLS/openhitls', 'cann/ops-nn'))
  const requests = {
    rows: { need_my_review: [...here.rows.need_my_review, ...other.rows.need_my_review] },
    details: { ...here.details, ...other.details },
    logs: { ...here.logs, ...other.logs },
    comments: {},
  }
  const { result, classified } = await setup({ requests, override: (pathname) => (pathname === LOGS ? { status: 403, headers: {}, body: recorded('error-forbidden').body } : undefined) })
  assert.deepEqual(reasons(classified), { review: [`${ID} review-requested`], rereview: ['gitcode:pr:cann/ops-nn#1120 changes-after-my-review'] })
  assert.deepEqual(result.warnings.map((warning) => warning.code), ['rereview-unavailable'])
  assert.match(result.warnings[0].message, /^GitCode re-review is unavailable for openHiTLS\/openhitls: .*listed under review/)
})

test('each repository whose log GitCode refuses is named in its own warning', async () => {
  const here = acceptedRequest()
  const other = JSON.parse(JSON.stringify(here).replaceAll('openHiTLS/openhitls', 'cann/ops-nn'))
  const requests = {
    rows: { need_my_review: [...here.rows.need_my_review, ...other.rows.need_my_review] },
    details: { ...here.details, ...other.details },
    logs: { ...here.logs, ...other.logs },
    comments: {},
  }
  const { result } = await setup({ requests, override: (pathname) => (pathname.endsWith('/operate_logs') ? { status: 403, headers: {}, body: recorded('error-forbidden').body } : undefined) })
  assert.deepEqual(result.warnings.map((warning) => [warning.code, /for (\S+):/.exec(warning.message)[1]]).sort(), [
    ['rereview-unavailable', 'cann/ops-nn'],
    ['rereview-unavailable', 'openHiTLS/openhitls'],
  ])
})

test('a token without the notes scope, as GitCode names it, is told once and reads no more logs or comments in any repository', async () => {
  const here = acceptedRequest({ numbers: [1120, 1121, 1122, 1123, 1124, 1125] })
  const other = JSON.parse(JSON.stringify(here).replaceAll('openHiTLS/openhitls', 'cann/ops-nn'))
  const requests = {
    rows: { need_my_review: [...here.rows.need_my_review, ...other.rows.need_my_review] },
    details: { ...here.details, ...other.details },
    logs: { ...here.logs, ...other.logs },
    comments: {},
  }
  for (const [path, name] of [['/operate_logs', 'error-scope-note-logs'], ['/comments', 'error-scope-note']]) {
    const { api, result, classified } = await setup({ requests, override: (pathname) => (pathname.endsWith(path) ? { status: 403, headers: {}, body: recorded(name).body } : undefined) })
    const notes = api.seen.filter((entry) => entry.includes('/operate_logs') || entry.includes('/comments'))
    assert.ok(notes.length <= 2 * CONCURRENCY, `${name}: only reads already in flight, ${notes.length} sent`)
    const refused = result.warnings.filter((warning) => /read_note/.test(warning.message))
    assert.equal(refused.length, 1, `${name}: one warning for the whole token, not one a repository`)
    assert.doesNotMatch(refused[0].message, / for (?:cann|openHiTLS)\//, name)
    assert.deepEqual(classified.rereview, [], name)
  }
})

test('my own pull requests are checked before any accepted request\'s history, so a busy read keeps them current', async () => {
  const accepted = acceptedRequest({ numbers: [1120, 1121, 1122, 1123, 1124, 1125] })
  const mine = minePulls([syntheticRow('cann/ops-nn', 7)])
  const requests = { ...accepted, ...mine, rows: { ...accepted.rows, ...mine.rows }, details: { ...accepted.details, ...mine.details } }
  const { api } = await setup({ requests })
  const firstHistory = api.seen.findIndex((entry) => entry.includes('/operate_logs'))
  const lastOwn = Math.max(...api.seen.map((entry, index) => (entry.includes('cann/ops-nn') ? index : -1)))
  assert.ok(firstHistory > lastOwn, `own reads end at ${lastOwn}, history starts at ${firstHistory}: ${api.seen.join(' ')}`)
})

test('only a review, approval or test gate passing is an acceptance; another gate of mine is not', async () => {
  const gate = { ...acceptedLog().find((entry) => entry.content === 'Approval Gate : pass'), id: 2, content: 'Merge Gate : pass', created_at: '2026-04-10T09:40:00+08:00' }
  const { classified } = await setup({ requests: acceptedRequest({ logs: [gate, pushLog('2026-04-10T09:30:00+08:00', SHA), ...acceptedLog()], headSha: SHA }) })
  assert.deepEqual(reasons(classified), { rereview: [`${ID} changes-after-my-review`] })
})

test('an approval I rejected is my review as requested changes (to be confirmed, #84)', async () => {
  const recordedDetail = acceptedRequest().details[ACCEPTED]
  const rejected = recordedDetail.approval_reviewers.map((person) => (person.login === 'me' ? { ...person, accept_status: 'rejected' } : person))
  const { classified } = await setup({
    requests: acceptedRequest({ logs: [pushLog('2026-04-10T09:30:00+08:00', SHA), ...acceptedLog()], headSha: SHA, detail: { approval_reviewers: rejected } }),
  })
  assert.deepEqual(reasons(classified), { rereview: [`${ID} changes-after-my-review`] })
  assert.equal(classified.rereview[0].myReview.state, 'CHANGES_REQUESTED')
})
