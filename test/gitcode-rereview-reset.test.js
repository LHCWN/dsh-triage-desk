/**
 * The GitCode adapter on review requests GitCode opened again: a push after
 * the viewer's acceptance resets it (issue 84, sandbox recordings), so the
 * request reads pending although the viewer reviewed it. Read through the
 * fake GitCode API and classified by the shared classifier, as GitHub's
 * rows are: a push after the viewer's review asks for a re-review.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify } from '../classify.js'
import { createGitcodeAccount, createGitcodeAdapter } from '../forges/gitcode/index.js'
import { normalizeSettings } from '../settings.js'
import { ACCEPTED, FAKE_CREDENTIAL, RESET, acceptedLog, acceptedRequest, commentOf, fakeGitcode, pushLog, recorded, requestsOf, resetRequest, syntheticRow } from './fixtures/fake-gitcode.js'
import { fixedClock } from './helpers/forge-contract.js'

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const ID = `gitcode:pr:${RESET}`
const PULL = '/repos/me/td-sandbox-a/pulls/6'
const LOGS = `${PULL}/operate_logs`
const COMMENTS = `${PULL}/comments`

/** An adapter over the fake GitCode serving `requests`; `read()` fetches once and classifies. */
async function setup(requests, fake = {}) {
  const clock = fixedClock(NOW)
  const api = fakeGitcode({ requests, ...fake })
  const account = createGitcodeAccount({ lookup: async () => FAKE_CREDENTIAL, clock })
  await account.refresh()
  const adapter = createGitcodeAdapter({ settings: normalizeSettings({}), transport: api.transport, clock, account })
  const read = async () => {
    const from = api.seen.length
    const result = await adapter.fetch()
    assert.deepEqual(api.errors, [], 'the fake GitCode accepted every request')
    const classified = classify(result.facts, { me: result.me, includeBotReviews: false, requireGreenChecks: true }, NOW)
    return { result, classified, seen: api.seen.slice(from).filter((entry) => entry.startsWith('/repos/')) }
  }
  return { api, read }
}

/** `{ section: [reason, …] }` for the non-empty sections. */
const reasons = (classified) => Object.fromEntries(Object.entries(classified).filter(([, rows]) => rows.length > 0)
  .map(([id, rows]) => [id, rows.map((row) => `${row.id} ${row.reason}`)]))

test('a push that reset my acceptance asks for a re-review of the new commits, not a first review', async () => {
  const { read } = await setup(resetRequest())
  const { classified, seen } = await read()
  assert.deepEqual(reasons(classified), { rereview: [`${ID} changes-after-my-review`] })
  const [row] = classified.rereview
  assert.equal(row.rereviewCause, 'new-head')
  // My last action is my comment (18:49:40 +08:00) after my acceptance; the author's top-level answer (19:15:49) is a reply.
  assert.equal(row.reasonDetail, 'new head d39eb78 committed 2026-12-01T11:16:20.000Z; author replied to you at 2026-12-01T11:15:49.000Z; your last action was 2026-12-01T10:49:40.000Z')
  assert.deepEqual(row.myReview, { state: 'APPROVED', submittedAt: '2026-12-01T10:49:40.000Z' })
  assert.deepEqual(seen, [PULL, `${LOGS}?per_page=50&page=1`, `${COMMENTS}?direction=desc&per_page=50&page=1`])
})

test('a pending request\'s log is read again only once its updated_at moved: a push or a comment', async () => {
  const requests = resetRequest()
  const { read } = await setup(requests)
  await read()
  const again = await read()
  assert.deepEqual(again.seen, [PULL], 'unchanged: the detail only')
  assert.deepEqual(reasons(again.classified), { rereview: [`${ID} changes-after-my-review`] })
  // My comment after the push moves updated_at: read again, and it answers the push, so the request awaits my acceptance.
  const mine = commentOf(205860000, 'me', '2026-12-01T19:30:00+08:00')
  requests.details[RESET] = { ...requests.details[RESET], updated_at: mine.created_at }
  requests.comments[RESET] = [...requests.comments[RESET], mine]
  const commented = await read()
  assert.deepEqual(commented.seen, [PULL, `${LOGS}?per_page=50&page=1`, `${COMMENTS}?direction=desc&per_page=50&page=1`])
  assert.deepEqual(reasons(commented.classified), { review: [`${ID} review-requested`] })
})

test('a request I never accepted reads its log to the end (at most three pages), no comments, and no log again until a push', async () => {
  const requests = requestsOf([syntheticRow('cann/ops-nn', 7)])
  // A busy log without an acceptance or a reset of mine: 120 entries, a push among them.
  const label = acceptedLog().find((entry) => entry.action === 'label')
  const churn = Array.from({ length: 120 }, (_, index) => ({ ...label, id: index }))
  requests.logs = { 'cann/ops-nn#7': [...churn.slice(0, 10), pushLog('2026-11-30T10:00:00+08:00', 'c0ffee00'), ...churn.slice(10)] }
  const { read } = await setup(requests)
  const first = await read()
  assert.deepEqual(reasons(first.classified), { review: ['gitcode:pr:cann/ops-nn#7 review-requested'] })
  assert.deepEqual(first.seen, ['/repos/cann/ops-nn/pulls/7', ...[1, 2, 3].map((page) => `/repos/cann/ops-nn/pulls/7/operate_logs?per_page=50&page=${page}`)])
  const second = await read()
  assert.deepEqual(second.seen, ['/repos/cann/ops-nn/pulls/7'])
  // A comment moves updated_at, but only a push can bring a reset with something new to look at.
  const key = 'cann/ops-nn#7'
  requests.details[key] = { ...requests.details[key], updated_at: '2026-12-01T12:00:00+08:00' }
  assert.deepEqual((await read()).seen, ['/repos/cann/ops-nn/pulls/7'])
  requests.details[key] = { ...requests.details[key], updated_at: '2026-12-01T13:00:00+08:00', head: { ...requests.details[key].head, sha: 'f'.repeat(40) } }
  assert.equal((await read()).seen.filter((entry) => entry.includes('/operate_logs?')).length, 3)
})

test('a reset with no push since my acceptance (a target-branch change) leaves the request awaiting my review, without reading comments', async () => {
  // openHiTLS/openhitls#1120 between the reset (15:04) and the second acceptance (17:01): both roles open again.
  const recordedDetail = acceptedRequest().details[ACCEPTED]
  const open = (people) => people.map((person) => (person.login === 'me' ? { ...person, accept: false, accept_status: person.accept_status && 'pending' } : person))
  const beforeSecond = acceptedLog().filter((entry) => entry.created_at <= '2026-04-09T15:04:35+08:00')
  const { read } = await setup(acceptedRequest({ logs: beforeSecond, detail: { assignees: open(recordedDetail.assignees), approval_reviewers: open(recordedDetail.approval_reviewers) } }))
  const { classified, seen } = await read()
  assert.deepEqual(reasons(classified), { review: [`gitcode:pr:${ACCEPTED} review-requested`] })
  assert.deepEqual(seen, ['/repos/openHiTLS/openhitls/pulls/1120', '/repos/openHiTLS/openhitls/pulls/1120/operate_logs?per_page=50&page=1'])
})

test('my acceptance after the reset closes the request: it is mine again, read as an accepted one', async () => {
  const accept = { ...recorded('pull-operate-logs-reset-push').body[2], id: 205870000, created_at: '2026-12-01T19:40:00+08:00', updated_at: '2026-12-01T19:40:00+08:00' }
  const detail = recorded('pull-detail-role-assignee-reset').body
  const { read } = await setup(resetRequest({
    logs: [accept, ...recorded('pull-operate-logs-reset-push').body],
    detail: { assignees: detail.assignees.map((person) => ({ ...person, accept: true })) },
  }))
  const { classified } = await read()
  assert.deepEqual(reasons(classified), {})
})

test('a reset behind a busy first page is found on the next pages, also when a page boundary splits it from its push; with my acceptance behind three pages, the request stays open', async () => {
  const [push, reset, accept] = recorded('pull-operate-logs-reset-push').body
  const label = acceptedLog().find((entry) => entry.action === 'label')
  const churn = (count) => Array.from({ length: count }, (_, index) => ({ ...label, id: index, created_at: '2026-12-01T20:00:00+08:00' }))
  // 60 newer entries (labels, gates): the push and its reset on page 2.
  const behind = await setup(resetRequest({ logs: [...churn(60), push, reset, accept] }))
  const found = await behind.read()
  assert.deepEqual(reasons(found.classified), { rereview: [`${ID} changes-after-my-review`] })
  assert.equal(found.seen.filter((entry) => entry.startsWith(LOGS)).length, 2)
  // 49 newer entries: the push ends page 1, its reset (a second older) opens page 2.
  const boundary = await setup(resetRequest({ logs: [...churn(49), push, reset, accept] }))
  const split = await boundary.read()
  assert.deepEqual(reasons(split.classified), { rereview: [`${ID} changes-after-my-review`] })
  // 150 newer entries: three pages without my acceptance, read once, then kept until a push.
  const far = await setup(resetRequest({ logs: [...churn(150), push, reset, accept] }))
  const cut = await far.read()
  assert.deepEqual(reasons(cut.classified), { review: [`${ID} review-requested`] })
  assert.equal(cut.seen.filter((entry) => entry.startsWith(LOGS)).length, 3)
  assert.deepEqual((await far.read()).seen, [PULL])
})

test('a reset on the first log page is followed to my acceptance; with my acceptance older than the pages read, the request stays open', async () => {
  const [push, reset, accept] = recorded('pull-operate-logs-reset-push').body
  const label = acceptedLog().find((entry) => entry.action === 'label')
  const churn = (count, at) => Array.from({ length: count }, (_, index) => ({ ...label, id: Date.parse(at) + index, created_at: at }))
  // The acceptance on page 2.
  const found = await setup(resetRequest({ logs: [...churn(20, '2026-12-01T20:00:00+08:00'), push, reset, ...churn(40, '2026-12-01T19:00:00+08:00'), accept] }))
  const near = await found.read()
  assert.deepEqual(reasons(near.classified), { rereview: [`${ID} changes-after-my-review`] })
  assert.equal(near.seen.filter((entry) => entry.startsWith(LOGS)).length, 2)
  // The acceptance behind three pages: a reset alone doesn't show I accepted, so no comments are read.
  const cut = await setup(resetRequest({ logs: [...churn(20, '2026-12-01T20:00:00+08:00'), push, reset, ...churn(150, '2026-12-01T19:00:00+08:00'), accept] }))
  const far = await cut.read()
  assert.deepEqual(reasons(far.classified), { review: [`${ID} review-requested`] })
  assert.deepEqual(far.seen.filter((entry) => !entry.startsWith(LOGS)), [PULL])
  assert.equal(far.seen.length, 4)
  assert.deepEqual(far.result.warnings, [])
})

test('when the log or the comments of a reset request can\'t be read, it awaits my review, and the next refresh reads them again', async () => {
  for (const path of [LOGS, COMMENTS]) {
    let fail = true
    const { read } = await setup(resetRequest(), { override: (pathname) => (fail && pathname === path ? { status: 502, headers: {}, body: null } : undefined) })
    const broken = await read()
    assert.deepEqual(reasons(broken.classified), { review: [`${ID} review-requested`] }, path)
    assert.deepEqual(broken.result.warnings.map((warning) => warning.code), ['request-failed'], path)
    fail = false
    const fixed = await read()
    assert.deepEqual(reasons(fixed.classified), { rereview: [`${ID} changes-after-my-review`] }, path)
  }
})

test('what a pending request\'s log said is forgotten once it is no longer listed', async () => {
  const requests = resetRequest()
  const { read } = await setup(requests)
  await read()
  const listed = requests.rows.need_my_approve
  requests.rows.need_my_approve = []
  await read()
  requests.rows.need_my_approve = listed
  const back = await read()
  assert.deepEqual(back.seen, [PULL, `${LOGS}?per_page=50&page=1`, `${COMMENTS}?direction=desc&per_page=50&page=1`])
})

test('a push I made myself does not turn a reset into a re-review', async () => {
  const [, reset, accept] = recorded('pull-operate-logs-reset-push').body
  const { read } = await setup(resetRequest({ logs: [pushLog('2026-12-01T19:16:20+08:00', 'd39eb780', 'me'), reset, accept] }))
  const { classified } = await read()
  assert.deepEqual(reasons(classified), { review: [`${ID} review-requested`] })
})

test('a reset counts only for as many open roles as it named: a role I never accepted keeps the request awaiting me', async () => {
  const [viewer] = recorded('pull-detail-role-assignee-reset').body.assignees
  const testers = [{ ...viewer, assignee: false }]
  // Also named as tester, never accepted; the push reset one list.
  const tester = await setup(resetRequest({ detail: { testers } }))
  assert.deepEqual(reasons((await tester.read()).classified), { review: [`${ID} review-requested`] })
  // Both roles accepted before the push, which reset both lists.
  const [push, reset, accept] = recorded('pull-operate-logs-reset-push').body
  const logs = [push, { ...reset, id: reset.id + 1, content: 'Reset testers: me' }, reset, { ...accept, id: accept.id + 1, content: 'Test Gate : pass' }, accept]
  const both = await setup(resetRequest({ logs, detail: { testers } }))
  assert.deepEqual(reasons((await both.read()).classified), { rereview: [`${ID} changes-after-my-review`] })
})

test('accepting one role again, which leaves updated_at alone, is noticed: the log is read again', async () => {
  const [viewer] = recorded('pull-detail-role-assignee-reset').body.assignees
  const [push, reset, accept] = recorded('pull-operate-logs-reset-push').body
  const logs = [push, { ...reset, id: reset.id + 1, content: 'Reset testers: me' }, reset, { ...accept, id: accept.id + 1, content: 'Test Gate : pass' }, accept]
  const requests = resetRequest({ logs, detail: { testers: [{ ...viewer, assignee: false }] } })
  const { read } = await setup(requests)
  assert.deepEqual(reasons((await read()).classified), { rereview: [`${ID} changes-after-my-review`] })
  // I accept as tester again: GitCode logs it, the assignee role stays open, and updated_at doesn't move.
  const again = { ...accept, id: accept.id + 2, content: 'Test Gate : pass', created_at: '2026-12-01T19:40:00+08:00' }
  requests.logs[RESET] = [again, ...logs]
  requests.details[RESET] = { ...requests.details[RESET], testers: [{ ...viewer, assignee: false, accept: true }] }
  const after = await read()
  assert.ok(after.seen.includes(`${LOGS}?per_page=50&page=1`))
  assert.deepEqual(reasons(after.classified), { review: [`${ID} review-requested`] })
})

test('a log GitCode refuses for a pending request warns of nothing and is not asked again until a push; an accepted request there is still warned about', async () => {
  const refuse = (pathname) => (pathname.endsWith('/operate_logs') ? { status: 403, headers: {}, body: recorded('error-forbidden').body } : undefined)
  const { read } = await setup(resetRequest(), { override: refuse })
  const first = await read()
  assert.deepEqual(reasons(first.classified), { review: [`${ID} review-requested`] })
  assert.deepEqual(first.result.warnings, [])
  assert.deepEqual((await read()).seen, [PULL])
  // A request I accepted in the same repository: re-review is off there, and the refresh says so.
  const pending = resetRequest()
  const link = 'https://gitcode.com/me/td-sandbox-a/merge_requests/7'
  const requests = {
    rows: { need_my_approve: [...pending.rows.need_my_approve, { ...pending.rows.need_my_approve[0], number: 7, html_url: link }] },
    details: {
      ...pending.details,
      'me/td-sandbox-a#7': { ...pending.details[RESET], number: 7, html_url: link, assignees: pending.details[RESET].assignees.map((person) => ({ ...person, accept: true })) },
    },
  }
  const mixed = await setup(requests, { override: refuse })
  const { result } = await mixed.read()
  assert.deepEqual(result.warnings.map((warning) => warning.code), ['rereview-unavailable'])
})

test('the author\'s top-level comment that @-mentions someone else answers them, not me', async () => {
  const comments = [...recorded('pull-comments-top-level-reply').body]
  comments[1] = { ...comments[1], body: '@user-cd fixed your nit' }
  const { read } = await setup(resetRequest({ comments }))
  const [row] = (await read()).classified.rereview
  assert.equal(row.reasonDetail, 'new head d39eb78 committed 2026-12-01T11:16:20.000Z; your last action was 2026-12-01T10:49:40.000Z')
  // An @ inside code addresses no one.
  comments[1] = { ...comments[1], body: 'fixed the `@Nullable` handling\n\n```java\n@Override\n```' }
  const code = await setup(resetRequest({ comments }))
  const [answered] = (await code.read()).classified.rereview
  assert.match(answered.reasonDetail, /; author replied to you at 2026-12-01T11:15:49\.000Z;/)
})
