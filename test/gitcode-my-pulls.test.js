/**
 * The GitCode adapter's sections for the viewer's own pull requests, read
 * through the fake GitCode API over the recorded fixtures and classified by
 * the shared classifier: ready to merge from the merge gates, conflicts, CI
 * from the head commit's pipeline runs, feedback from comments, and the
 * request plan that keeps a refresh inside its budget and deadline.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify } from '../classify.js'
import { createGitcodeAccount, createGitcodeAdapter } from '../forges/gitcode/index.js'
import { normalizeSettings } from '../settings.js'
import { READ_DEADLINE } from '../host/snapshot.js'
import { CONCURRENCY, MAX_PULLS } from '../forges/gitcode/scan.js'
import { FAKE_CREDENTIAL, FAKE_TOKEN, asViewer, commentOf as comment, commenter, fakeGitcode, lookedUp, minePulls, myPulls, recorded, replyOf, requestsOf, syntheticRow, threadOf } from './fixtures/fake-gitcode.js'
import { fixedClock } from './helpers/forge-contract.js'
import { mixedSnapshot } from './helpers/mixed-snapshot.js'
import { tick } from './helpers/ticks.js'

const NOW = Date.parse('2026-12-01T00:00:00.000Z')
const recordedAnswer = (name) => {
  const { status, headers, body } = recorded(name)
  return { status, headers, body }
}
const credential = FAKE_CREDENTIAL
const RULES = { includeBotReviews: false, requireGreenChecks: true }

async function setup({ fake = {}, config = {}, clock = fixedClock(NOW), shared = {} } = {}) {
  const api = fakeGitcode({ requests: myPulls(), ...fake })
  const account = createGitcodeAccount({ lookup: async () => lookedUp(credential), clock })
  await account.refresh()
  const settings = normalizeSettings({ ...shared, forges: { gitcode: config } })
  const adapter = createGitcodeAdapter({ settings, transport: api.transport, clock, account })
  return { api, adapter, account, clock, settings }
}

/** `{ section: [id reason, …] }` for the non-empty sections. */
function sections(result, rules = {}) {
  const classified = classify(result.facts, { me: result.me, people: result.people, ...RULES, ...rules }, NOW)
  return Object.fromEntries(Object.entries(classified).filter(([, items]) => items.length > 0)
    .map(([id, items]) => [id, items.map((item) => `${item.id.replace('gitcode:pr:', '')} ${item.reason}`)]))
}

test('my pull requests come from created_by_me; one whose every gate passes is ready to merge, and the stale-mergeable conflict needs action', async () => {
  const { adapter, api } = await setup()
  const result = await adapter.fetch()
  assert.deepEqual(api.errors, [])
  assert.ok(api.seen.includes('/user/pulls?state=open&sort=updated&direction=desc&scope=created_by_me&per_page=50&page=1'))
  assert.deepEqual(sections(result), {
    merge: ['atomgit-cli/cli#646 ready-to-merge'],
    // The list row says mergeable: true; only the detail read shows the conflict (#70).
    respond: ['openHiTLS/openhitls#1881 conflict'],
  })
})

/** `myPulls()` with #646's detail changed by `change(mergeable_state, detail)`. */
function withGates(change) {
  const requests = myPulls()
  const detail = requests.details['atomgit-cli/cli#646']
  change(detail.mergeable_state, detail)
  return requests
}
const ready = async (requests, rules) => sections(await (await setup({ fake: { requests } })).adapter.fetch(), rules).merge || []

test('ready to merge fails closed: an unknown gate that fails, a self-merge gate, a missing state or an unclear verdict keep a pull request out', async () => {
  assert.deepEqual(await ready(myPulls()), ['atomgit-cli/cli#646 ready-to-merge'], 'the viewer\'s own push permission (merged_by_user_passed) never blocks')
  const cases = {
    'a gate GitCode adds later fails': (state) => { state.new_rule_passed = false },
    'a known gate is missing': (state) => { delete state.resolve_discussion_passed },
    'a known gate is not a boolean': (state) => { state.conflict_passed = null },
    // status_without_user_auth leaves this gate out (pull-detail-merge-by-self), so the gate itself decides.
    'self-merge is disabled for the viewer': (state) => { state.merge_by_self_passed = false },
    'the pull request\'s own verdict says no': (state) => { state.status_without_user_auth = false },
    'the verdict is missing': (state) => { delete state.status_without_user_auth },
    'there is no merge state': (state, detail) => { delete detail.mergeable_state },
    'a viewer who may merge is told no': (state, detail) => { state.merged_by_user_passed = true; detail.can_merge_check = false },
    'a draft': (state, detail) => { detail.draft = true; state.work_in_progress_passed = false },
  }
  for (const [name, change] of Object.entries(cases)) assert.deepEqual(await ready(withGates(change)), [], name)
  // Where the viewer may merge, can_merge_check agrees with the verdict.
  assert.deepEqual(await ready(withGates((state, detail) => { state.merged_by_user_passed = true; detail.can_merge_check = true })), ['atomgit-cli/cli#646 ready-to-merge'])
})

test('each failing gate is named as the classifier\'s merge gate, and the rows carry the conflict and review pills', async () => {
  const result = await (await setup()).adapter.fetch()
  const pulls = result.facts.sources.flatMap((facts) => facts.pulls)
  const conflict = pulls.find((pull) => pull.number === 1881)
  // pull-detail-conflict: conflict, behind (fast-forward only), unresolved discussions, missing approvals.
  assert.deepEqual([...conflict.mergeability.blockers].sort(), ['approvals', 'behind', 'conflict', 'discussions'])
  assert.deepEqual(conflict.mergeability.unknown, [])
  assert.equal(conflict.approved, false)
  const open = pulls.find((pull) => pull.number === 646)
  assert.deepEqual(open.mergeability, { blockers: [], unknown: [] })
  assert.equal(open.approved, null, 'no approvals required: no verdict')
  // The pills read the neutral facts: no GitHub values imitated.
  for (const pull of pulls) assert.deepEqual(pull.display, {}, `${pull.id} display`)
})

test('the review verdict: approved once every approval gate passes where approvals are required', async () => {
  const approved = withGates((state) => { state.merge_request_switch = { ...state.merge_request_switch, approval_required_reviewers_count: 1 } })
  const pulls = (await (await setup({ fake: { requests: approved } })).adapter.fetch()).facts.sources.flatMap((facts) => facts.pulls)
  assert.equal(pulls.find((pull) => pull.number === 646).approved, true)
})

/** `myPulls()` with #646's pipeline runs replaced: `[status, head?, workflow?, run_number?]` each. */
function withRuns(...runs) {
  const requests = myPulls()
  const [recordedRun] = requests.runs['atomgit-cli/cli#646']
  requests.runs['atomgit-cli/cli#646'] = runs.map(([status, head = recordedRun.head_sha, workflow = recordedRun.workflow_id, number = 1], index) =>
    ({ ...recordedRun, workflow_run_id: `run${index}`, workflow_id: workflow, workflow_name: `wf-${workflow.slice(0, 4)}`, status, head_sha: head, run_number: number }))
  return requests
}

test('CI comes from the pipeline runs of the head commit; the green-checks setting changes ready to merge as it does on GitHub', async () => {
  const red = withRuns(['FAILED'])
  const { adapter, api } = await setup({ fake: { requests: red } })
  const result = await adapter.fetch()
  assert.ok(api.seen.includes('/v8/repos/atomgit-cli/cli/actions/runs?pull_request_id=646&per_page=50&page=1'))
  assert.deepEqual(sections(result), { respond: ['openHiTLS/openhitls#1881 conflict'], ci: ['atomgit-cli/cli#646 checks-failing'] })
  assert.deepEqual(sections(result, { requireGreenChecks: false }), {
    merge: ['atomgit-cli/cli#646 ready-to-merge'],
    respond: ['openHiTLS/openhitls#1881 conflict'],
    ci: ['atomgit-cli/cli#646 checks-failing'],
  })
  const checks = result.facts.sources.flatMap((facts) => facts.pulls).find((pull) => pull.number === 646).checks
  assert.deepEqual(checks.failing, [{ name: 'wf-4004', url: null }])

  const running = await (await setup({ fake: { requests: withRuns(['RUNNING']) } })).adapter.fetch()
  assert.deepEqual(sections(running).merge, undefined, 'a running pipeline is not green')
  assert.deepEqual(sections(running, { requireGreenChecks: false }).merge, ['atomgit-cli/cli#646 ready-to-merge'])
})

test('only the head commit counts, each workflow\'s latest run wins, no run is none, and an undocumented status is never green', async () => {
  const old = 'f'.repeat(40)
  assert.deepEqual(await ready(withRuns(['FAILED', old], ['COMPLETED'])), ['atomgit-cli/cli#646 ready-to-merge'], 'a failure on an older commit')
  assert.deepEqual(await ready(withRuns(['FAILED', undefined, undefined, 1], ['COMPLETED', undefined, undefined, 2])), ['atomgit-cli/cli#646 ready-to-merge'], 'a re-run that passed')
  assert.deepEqual(await ready(withRuns(['COMPLETED', undefined, 'a'.repeat(32)], ['FAILED', undefined, 'b'.repeat(32)])), [], 'one of two workflows failed')
  assert.deepEqual(await ready(withRuns(['COMPLETED', old])), ['atomgit-cli/cli#646 ready-to-merge'], 'no run on the head is none, which needs no green')
  const none = await (await setup({ fake: { requests: withRuns(['COMPLETED', old]) } })).adapter.fetch()
  assert.equal(none.facts.sources.flatMap((facts) => facts.pulls).find((pull) => pull.number === 646).checks.state, 'none')
  assert.deepEqual(await ready(withRuns(['QUEUED']), { requireGreenChecks: false }), [], 'an undocumented status is unknown')
  assert.deepEqual(await ready(withRuns(['IGNORED'], ['COMPLETED', undefined, 'c'.repeat(32)])), ['atomgit-cli/cli#646 ready-to-merge'], 'a skipped run does not count')
})

test('a pipeline the repository requires that has not passed blocks with either setting (ci_state_passed)', async () => {
  const requests = withGates((state) => { state.ci_state_passed = false })
  assert.deepEqual(await ready(requests, { requireGreenChecks: false }), [])
})

/** `myPulls()` with #646's comments (oldest first, as GitCode keeps them). */
function withComments(...comments) {
  const requests = myPulls()
  requests.comments['atomgit-cli/cli#646'] = comments
  return requests
}
const feedback = async (requests, rules, config) => sections(await (await setup({ fake: { requests }, config })).adapter.fetch(), rules).feedback || []

test('a person\'s comment after my last one is feedback; my reply answers it; slash commands to bots are not feedback', async () => {
  const asked = comment(1, 'user-a', '2026-11-30T10:00:00+08:00')
  assert.deepEqual(await feedback(withComments(asked)), ['atomgit-cli/cli#646 review-feedback'])
  assert.deepEqual(await feedback(withComments(asked, comment(2, 'me', '2026-11-30T11:00:00+08:00'))), [])
  assert.deepEqual(await feedback(withComments(comment(2, 'me', '2026-11-30T11:00:00+08:00'), comment(3, 'user-a', '2026-11-30T12:00:00+08:00', '/lgtm\n/approve'))), [],
    'an approval by command asks nothing of me')
})

test('a bot\'s comment is never feedback and never answers a person, with either bot-reviews setting', async () => {
  const mineFirst = [comment(1, 'me', '2026-11-30T10:00:00+08:00'), comment(2, 'ci-bot-a', '2026-11-30T11:00:00+08:00')]
  assert.deepEqual(await feedback(withComments(...mineFirst)), [])
  // A bot without bot in its login, told apart by its display name (#70).
  assert.deepEqual(await feedback(withComments(comment(1, 'me', '2026-11-30T10:00:00+08:00'), comment(2, 'user-bc', '2026-11-30T11:00:00+08:00', '<redacted>', 'user-bc（机器人）'))), [])
  // A CI notice after a person's comment does not answer it, with either setting.
  const noticeAfter = withComments(comment(1, 'user-a', '2026-11-30T10:00:00+08:00'), comment(2, 'robot-c', '2026-11-30T11:00:00+08:00'))
  assert.deepEqual(await feedback(noticeAfter), ['atomgit-cli/cli#646 review-feedback'])
  assert.deepEqual(await feedback(noticeAfter, { includeBotReviews: true }), ['atomgit-cli/cli#646 review-feedback'])
})

test('a login in forges.gitcode.humanLogins is a person though it reads as a bot, in any case', async () => {
  const requests = withComments(comment(1, 'me', '2026-11-30T10:00:00+08:00'), comment(2, 'cann_robot', '2026-11-30T11:00:00+08:00'))
  assert.deepEqual(await feedback(requests), [])
  assert.deepEqual(await feedback(requests, {}, { humanLogins: ['Cann_Robot'] }), ['atomgit-cli/cli#646 review-feedback'])
  assert.deepEqual(await feedback(requests, {}, { humanLogins: ['someone-else'] }), [])
})

test('a login is a bot\'s when bot or robot is a word of it, between separators; inside a word it is a person\'s', async () => {
  const after = (login) => feedback(withComments(comment(1, 'me', '2026-11-30T10:00:00+08:00'), comment(2, login, '2026-11-30T11:00:00+08:00')))
  for (const login of ['cann_robot', 'ci.bot']) assert.deepEqual(await after(login), [], login)
  for (const login of ['talbot', 'bottle']) assert.deepEqual(await after(login), ['atomgit-cli/cli#646 review-feedback'], login)
})

test('a person\'s comment in the same second as my reply is answered, as the classifier counts a tie', async () => {
  assert.deepEqual(await feedback(withComments(comment(1, 'user-a', '2026-11-30T10:00:00+08:00'), comment(2, 'me', '2026-11-30T10:00:00+08:00'))), [])
  assert.deepEqual(await feedback(withComments(comment(1, 'me', '2026-11-30T10:00:00+08:00'), comment(2, 'user-a', '2026-11-30T10:00:00+08:00'))), [])
})

test('my own slash command does not answer feedback, and a comment that only starts with a path is not a command', async () => {
  assert.deepEqual(await feedback(withComments(comment(1, 'user-a', '2026-11-30T10:00:00+08:00'), comment(2, 'me', '2026-11-30T10:05:00+08:00', '/retest'))),
    ['atomgit-cli/cli#646 review-feedback'])
  assert.deepEqual(await feedback(withComments(comment(1, 'me', '2026-11-30T10:00:00+08:00'), comment(2, 'user-a', '2026-11-30T11:00:00+08:00', '/tmp fills up when this test runs'))),
    ['atomgit-cli/cli#646 review-feedback'])
})

test('past 150 threads, the refresh says older threads were not read, even with a person\'s comment among those read', async () => {
  const notices = Array.from({ length: 160 }, (_, index) => comment(500 + index, 'ci-bot-a', '2026-11-30T12:00:00+08:00'))
  const { adapter } = await setup({ fake: { requests: withComments(comment(1, 'user-a', '2026-11-30T10:00:00+08:00'), ...notices) } })
  const result = await adapter.fetch()
  assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.kind]), [['truncated-history', 'limit']])
  assert.match(result.warnings[0].message, /^GitCode: .* 150 most recently started comment threads/)
  // An unread older thread may hold a newer reply than my comment.
  const mineAmong = await (await setup({ fake: { requests: withComments(...notices, comment(2, 'me', '2026-11-30T13:00:00+08:00')) } })).adapter.fetch()
  assert.deepEqual(mineAmong.warnings.map((warning) => warning.code), ['truncated-history'])
  // The cut read is cached like any other, and the next refresh still says it was cut.
  const again = await adapter.fetch()
  assert.deepEqual(again.warnings.map((warning) => warning.code), ['truncated-history'])
})

test('a comment time without a zone is GitCode\'s +08:00 and is ordered correctly against my reply', async () => {
  // 20:00 at +08:00 is 12:00 UTC: after my 11:30 UTC reply, before my 12:30 UTC one.
  const after = withComments(comment(1, 'me', '2026-11-30T11:30:00Z'), comment(2, 'user-a', '2026-11-30T20:00:00'))
  const result = await (await setup({ fake: { requests: after } })).adapter.fetch()
  const pull = result.facts.sources.flatMap((facts) => facts.pulls).find((each) => each.number === 646)
  assert.deepEqual(pull.comments.map((each) => each.at), ['2026-11-30T12:00:00.000Z'])
  assert.deepEqual(sections(result).feedback, ['atomgit-cli/cli#646 review-feedback'])
  const before = withComments(comment(1, 'user-a', '2026-11-30 20:00:00'), comment(2, 'me', '2026-11-30T12:30:00Z'))
  assert.deepEqual(await feedback(before), [])
})

test('comments are read newest first with their threads to the end of the list, at most three pages of 50', async () => {
  const older = Array.from({ length: 30 }, (_, index) => comment(100 + index, index % 2 ? 'user-a' : 'robot-c', `2026-11-2${index % 9}T10:00:00+08:00`))
  const recent = [comment(200, 'me', '2026-11-30T09:00:00+08:00'), ...Array.from({ length: 25 }, (_, index) => comment(300 + index, 'ci-bot-a', '2026-11-30T10:00:00+08:00'))]
  const { adapter, api } = await setup({ fake: { requests: withComments(...older, ...recent) } })
  const result = await adapter.fetch()
  const reads = api.seen.filter((entry) => entry.includes('/646/comments'))
  // My comment is on the first page, but an older thread may hold a newer reply.
  assert.deepEqual(reads, [
    '/repos/atomgit-cli/cli/pulls/646/comments?direction=desc&per_page=50&page=1',
    '/repos/atomgit-cli/cli/pulls/646/comments?direction=desc&per_page=50&page=2',
  ])
  assert.deepEqual(sections(result).feedback, undefined)
  const many = await setup({ fake: { requests: withComments(...Array.from({ length: 200 }, (_, index) => comment(1000 + index, 'user-a', '2026-11-30T10:00:00+08:00'))) } })
  await many.adapter.fetch()
  assert.equal(many.api.seen.filter((entry) => entry.includes('/646/comments')).length, 3)
})

test('a person\'s reply in an older thread is feedback, read past my newer top-level comment; my own reply in a thread answers', async () => {
  const opened = comment(1, 'user-a', '2026-11-30T10:00:00+08:00')
  // The thread opens before my comment, so newest first it comes after it; its reply is newer than both.
  assert.deepEqual(await feedback(withComments(threadOf(opened, replyOf(11, 'user-b', '2026-11-30T13:00:00+08:00')), comment(2, 'me', '2026-11-30T12:00:00+08:00'))),
    ['atomgit-cli/cli#646 review-feedback'])
  assert.deepEqual(await feedback(withComments(threadOf(opened, replyOf(11, 'me', '2026-11-30T13:00:00+08:00')), comment(2, 'user-b', '2026-11-30T12:00:00+08:00'))), [],
    'my reply in a thread is newer than the newer top-level comment')
  const pull = (await (await setup({ fake: { requests: withComments(threadOf(opened, replyOf(11, 'user-b', '2026-11-30T13:00:00+08:00'))) } })).adapter.fetch())
    .facts.sources.flatMap((facts) => facts.pulls).find((each) => each.number === 646)
  assert.deepEqual(pull.comments.map((each) => [each.author.login, each.at]), [['user-b', '2026-11-30T05:00:00.000Z']])
})

test('a bot\'s reply, a slash command and GitCode\'s note of my push in a thread are neither feedback nor my answer', async () => {
  const mine = comment(1, 'me', '2026-11-30T10:00:00+08:00')
  assert.deepEqual(await feedback(withComments(threadOf(mine, replyOf(11, 'ci-bot-a', '2026-11-30T13:00:00+08:00')))), [])
  assert.deepEqual(await feedback(withComments(threadOf(mine, replyOf(11, 'user-a', '2026-11-30T13:00:00+08:00', '/lgtm')))), [])
  // A push to a commented line is noted in its thread in the pusher's name (`pull-comments-reply`): a push, not a reply.
  const note = 'changed this line on [5c663810](https://gitcode.com/atomgit-cli/cli/commits/detail/5c6638108ded7d2946f67b073fecfd4609c26a48?ref=fix&prId=646) view [diff detail](https://gitcode.com/atomgit-cli/cli/merge_requests/646/diffs)'
  assert.deepEqual(await feedback(withComments(threadOf(comment(1, 'user-a', '2026-11-30T10:00:00+08:00'), replyOf(11, 'me', '2026-11-30T13:00:00+08:00', note)))),
    ['atomgit-cli/cli#646 review-feedback'])
})

test('on the recorded threads, my replies inside the reviewer\'s threads answer the reviewer\'s newer top-level comments', async () => {
  // pull-comments-thread-reply, newest first, with its author (user-db) as me: the newest comment is my reply in the oldest thread read.
  const recordedRows = asViewer(recorded('pull-comments-thread-reply').body, 'user-db')
  assert.deepEqual(await feedback(withComments(...[...recordedRows].reverse())), [])
  // Without my replies other than GitCode's push note, the reviewer's comments ask for an answer.
  const unanswered = recordedRows.map((row) => ({ ...row, reply: (row.reply || []).filter((reply) => /^changed this line/.test(reply.body)) }))
  assert.deepEqual(await feedback(withComments(...unanswered.reverse())), ['atomgit-cli/cli#646 review-feedback'])
})

test('a reply in a thread moves the pull request\'s updated_at but not notes, so the next refresh reads the comments again', async () => {
  const requests = withComments(threadOf(comment(1, 'user-a', '2026-11-30T10:00:00+08:00')), comment(2, 'me', '2026-11-30T11:00:00+08:00'))
  const { adapter } = await setup({ fake: { requests } })
  assert.deepEqual(sections(await adapter.fetch()).feedback, undefined)
  // `repo-pulls-reply-updated`: the row's updated_at is the reply's time, its notes unchanged.
  requests.comments['atomgit-cli/cli#646'][0].reply.push(replyOf(11, 'user-a', '2026-11-30T12:00:00+08:00'))
  assert.deepEqual(sections(await adapter.fetch()).feedback, undefined, 'unchanged updated_at and notes: the cached comments')
  requests.rows.created_by_me.find((each) => each.number === 646).updated_at = '2026-11-30T12:00:00+08:00'
  assert.deepEqual(sections(await adapter.fetch()).feedback, ['atomgit-cli/cli#646 review-feedback'])
})

test('a second refresh with unchanged pull requests reads no comments; a new comment (notes) or a newer updated_at reads them again', async () => {
  const requests = withComments(comment(1, 'user-a', '2026-11-30T10:00:00+08:00'))
  const { adapter, api } = await setup({ fake: { requests } })
  const commentReads = () => api.seen.filter((entry) => entry.includes('/comments')).length
  await adapter.fetch()
  assert.equal(commentReads(), 2, 'one page for each of my two pull requests')
  const second = await adapter.fetch()
  assert.equal(commentReads(), 2, 'no comment read for unchanged pull requests')
  assert.deepEqual(sections(second).feedback, ['atomgit-cli/cli#646 review-feedback'], 'the cached comments still classify')

  const row = requests.rows.created_by_me.find((each) => each.number === 646)
  row.notes += 1
  requests.comments['atomgit-cli/cli#646'].push(comment(2, 'me', '2026-11-30T11:00:00+08:00'))
  const third = await adapter.fetch()
  assert.equal(commentReads(), 3, 'only the pull request whose comment count changed')
  assert.deepEqual(sections(third).feedback, undefined)
  row.updated_at = '2026-11-30T12:00:00+08:00'
  await adapter.fetch()
  assert.equal(commentReads(), 4)
})

test('with updated_at unchanged, CI turning red or green and a conflict appearing show on the next refresh', async () => {
  const requests = myPulls()
  const { adapter } = await setup({ fake: { requests } })
  assert.deepEqual((await adapter.fetch(), sections(await adapter.fetch())).merge, ['atomgit-cli/cli#646 ready-to-merge'])
  const [run] = requests.runs['atomgit-cli/cli#646']
  run.status = 'FAILED'
  assert.deepEqual(sections(await adapter.fetch()), { respond: ['openHiTLS/openhitls#1881 conflict'], ci: ['atomgit-cli/cli#646 checks-failing'] })
  run.status = 'COMPLETED'
  assert.deepEqual(sections(await adapter.fetch()).merge, ['atomgit-cli/cli#646 ready-to-merge'])
  const state = requests.details['atomgit-cli/cli#646'].mergeable_state
  Object.assign(state, { conflict_passed: false, status_without_user_auth: false })
  assert.deepEqual(sections(await adapter.fetch()).respond, ['atomgit-cli/cli#646 conflict', 'openHiTLS/openhitls#1881 conflict'])
})

test('a pull request whose gates were not re-checked keeps its last state but is never ready to merge from it; the next refresh checks it first', async () => {
  const requests = myPulls()
  let failing = null
  const { adapter, api } = await setup({
    fake: {
      requests,
      override: (path) => (path === failing ? { status: 429, headers: { 'retry-after': '0' }, body: { error_message: 'Limited' } } : undefined),
    },
  })
  assert.deepEqual(sections(await adapter.fetch()).merge, ['atomgit-cli/cli#646 ready-to-merge'])
  failing = '/repos/atomgit-cli/cli/pulls/646'
  const skipped = await adapter.fetch()
  assert.deepEqual(sections(skipped, { requireGreenChecks: false }).merge, undefined, 'cached gates never make it ready')
  assert.ok(skipped.warnings.some((warning) => warning.code === 'rate-limit'))

  // #1881 is the older one, so it is read second until a refresh skips it.
  failing = '/repos/openHiTLS/openhitls/pulls/1881'
  const cut = await adapter.fetch()
  assert.deepEqual(sections(cut).respond, ['openHiTLS/openhitls#1881 conflict'], 'the conflict the last check found is still shown')
  failing = null
  api.seen.length = 0
  await adapter.fetch()
  const details = api.seen.filter((entry) => /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(entry))
  assert.deepEqual(details, ['/repos/openHiTLS/openhitls/pulls/1881', '/repos/atomgit-cli/cli/pulls/646'], 'the one checked longest ago first')
})

/**
 * A clock whose time moves only when every pending promise waits on it:
 * `sleep(ms)` resolves `ms` of simulated time later, `timeout(ms)` aborts
 * then, and `run(promise)` moves the time from wait to wait until `promise`
 * settles.
 */
function simulatedClock(start) {
  let now = start
  const waits = []
  const timers = []
  return {
    now: () => now,
    sleep: (ms) => new Promise((resolve) => waits.push({ at: now + ms, resolve })),
    timeout(ms) {
      const controller = new AbortController()
      timers.push({ at: now + ms, controller })
      return controller.signal
    },
    async run(promise) {
      let settled = false
      const done = promise.finally(() => { settled = true })
      done.catch(() => {})
      while (!settled) {
        for (let index = 0; index < 5 && !settled; index += 1) await tick()
        if (settled) break
        const due = [...waits.map((wait) => wait.at), ...timers.filter((timer) => !timer.controller.signal.aborted).map((timer) => timer.at)]
        if (due.length === 0) throw new Error('nothing to wait for, but the read has not ended')
        now = Math.max(now, Math.min(...due))
        for (const timer of timers) if (timer.at <= now && !timer.controller.signal.aborted) timer.controller.abort(new Error('the deadline passed'))
        for (const wait of waits.filter((each) => each.at <= now)) {
          waits.splice(waits.indexOf(wait), 1)
          wait.resolve()
        }
      }
      return done
    },
  }
}

/** Review requests over `requestRows` and the viewer's pull requests over `mineRows`, in one fake account. */
function account(requestRows, mineRows) {
  const requests = requestsOf(requestRows)
  const mine = minePulls(mineRows)
  return { rows: { ...requests.rows, ...mine.rows }, details: { ...requests.details, ...mine.details }, runs: mine.runs, comments: mine.comments }
}
const rowsIn = (repo, count, from = 1) => Array.from({ length: count }, (_, index) => syntheticRow(repo, from + index, `2026-11-${String(28 - (index % 27)).padStart(2, '0')}T10:00:00+08:00`))
/** GitCode's median latency (#70). */
const LATENCY_MS = 1400

test('past the cap, my pull requests show the 50 most recently updated, with a limit warning', async () => {
  const { adapter } = await setup({ fake: { requests: account([], rowsIn('cann/ops-nn', 60)) } })
  const result = await adapter.fetch()
  assert.equal(sections(result).merge.length, MAX_PULLS)
  assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.kind, warning.params]),
    [['prs-truncated', 'limit', { list: 'authored', read: MAX_PULLS, total: 60 }]])
})

test('a refresh at the cap with GitCode\'s latency ends at the read deadline, inside the tool timeout; unchecked pull requests are not ready and go first next time', async () => {
  const clock = simulatedClock(NOW)
  const { adapter, api } = await setup({
    clock,
    fake: { requests: account(rowsIn('cann/ops-nn', MAX_PULLS), rowsIn('cann/ops-math', MAX_PULLS)), delay: () => clock.sleep(LATENCY_MS) },
  })
  const result = await clock.run(adapter.fetch({ signal: clock.timeout(READ_DEADLINE.softMs) }))
  const took = clock.now() - NOW
  assert.ok(took <= READ_DEADLINE.softMs + LATENCY_MS, `took ${took} ms`)
  assert.ok(took < READ_DEADLINE.softMs + READ_DEADLINE.graceMs, 'inside the hard cutoff, which is inside the 60 s tool timeout')
  const checked = new Set(api.seen.filter((entry) => entry.startsWith('/v8/')).map((entry) => Number(/pull_request_id=(\d+)/.exec(entry)[1])))
  const ready = sections(result).merge || []
  assert.ok(ready.length > 0 && ready.length < MAX_PULLS, `${ready.length} ready`)
  for (const row of ready) assert.ok(checked.has(Number(row.split('#')[1].split(' ')[0])), `${row} was checked in this refresh`)
  assert.equal(sections(result).review.length, MAX_PULLS, 'every review request is shown, read or not')

  // Every gate passes here, so the ready ones are exactly those fully checked.
  const done = new Set(ready.map((row) => Number(row.split('#')[1].split(' ')[0])))
  api.seen.length = 0
  await clock.run(adapter.fetch({ signal: clock.timeout(READ_DEADLINE.softMs) }))
  const firstMine = api.seen.find((entry) => entry.startsWith('/repos/cann/ops-math/pulls/'))
  assert.ok(!done.has(Number(/pulls\/(\d+)/.exec(firstMine)[1])), 'the next refresh starts with one left unchecked')
})

test('an hour at the shortest refresh interval stays under half of GitCode\'s hourly limit; a costly read stretches the cache time and the forge reports it', async () => {
  const clock = simulatedClock(NOW)
  const { adapter, api, settings } = await setup({
    clock,
    shared: { refreshSeconds: 15 },
    fake: { requests: account(rowsIn('cann/ops-nn', MAX_PULLS), rowsIn('cann/ops-math', MAX_PULLS)), delay: () => clock.sleep(LATENCY_MS) },
  })
  assert.equal(settings.ttlMs, 600_000, 'the shortest cache time')
  const ttls = []
  let readAt = null
  const end = NOW + 3_600_000
  while (clock.now() < end) {
    // The panel asks every 15 s; the store reads GitCode once its cache time has passed.
    if (readAt === null || clock.now() - readAt >= adapter.cacheTtlMs()) {
      const result = await clock.run(adapter.fetch())
      readAt = clock.now()
      ttls.push(adapter.cacheTtlMs())
      assert.equal(result.meta.rateLimit.cost, result.meta.calls[0].count)
      if (ttls.length === 1) assert.equal(result.meta.rateLimit.ttlStretchedMs, adapter.cacheTtlMs())
    }
    await clock.run(clock.sleep(15_000))
  }
  assert.ok(api.seen.length < 2000, `${api.seen.length} requests in the hour`)
  assert.ok(ttls[0] > settings.ttlMs, `the first, costliest read stretched the cache time to ${ttls[0]} ms`)
  assert.ok(ttls.slice(1).every((ttl) => ttl >= settings.ttlMs))
})

const idsIn = (snapshot, section) => snapshot.sections.find((entry) => entry.id === section).items.map((item) => item.id)

test('in one snapshot, GitCode\'s rows join GitHub\'s sections, each naming its forge, and GitCode reports its request count', async () => {
  const { snapshot, settings } = await mixedSnapshot({ now: NOW, gitcode: myPulls() })
  assert.equal(snapshot.status, 'ok')
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7'])
  assert.deepEqual(idsIn(snapshot, 'merge'), ['gitcode:pr:atomgit-cli/cli#646'])
  assert.deepEqual(idsIn(snapshot, 'respond'), ['gitcode:pr:openHiTLS/openhitls#1881'])
  const conflict = snapshot.sections.find((entry) => entry.id === 'respond').items[0]
  assert.equal(conflict.forge, 'gitcode')
  assert.ok(conflict.mergeBlockers.includes('conflict'), 'the row carries the conflict pill field')
  assert.equal(conflict.approved, false)
  assert.ok(!('mergeable' in conflict) && !('reviewDecision' in conflict), 'no GitHub values on a GitCode row')
  const meta = snapshot.meta.forges.gitcode
  assert.equal(meta.outcome, 'complete')
  assert.equal(meta.ttlMs, settings.ttlMs)
  assert.deepEqual({ ...meta.rateLimit, remaining: null }, { cost: 13, remaining: null, resetAt: null, ttlStretchedMs: null })
})

test('a read that runs into the request budget warns on the GitCode source, and its cost stretches GitCode\'s cache time in meta.forges', async () => {
  // The clock stands still, so the 200-a-minute budget ends this read early.
  const { snapshot, settings } = await mixedSnapshot({ now: NOW, gitcode: account(rowsIn('cann/ops-nn', MAX_PULLS), rowsIn('cann/ops-math', MAX_PULLS)), config: { refreshSeconds: 15 } })
  assert.equal(snapshot.status, 'partial')
  const budget = snapshot.warnings.filter((warning) => warning.code === 'scan-budget')
  assert.deepEqual(budget.map((warning) => warning.forge), ['gitcode'])
  assert.match(budget[0].message, /^GitCode /)
  const meta = snapshot.meta.forges.gitcode
  assert.equal(meta.outcome, 'incomplete')
  assert.equal(meta.rateLimit.cost, 200)
  assert.ok(meta.ttlMs > settings.ttlMs, `${meta.ttlMs} ms`)
  assert.equal(meta.rateLimit.ttlStretchedMs, meta.ttlMs)
  assert.equal(snapshot.meta.forges.github.ttlMs, settings.ttlMs, 'GitHub\'s cache time is its own')
})

test('no email from a comment author or a pipeline run\'s actor reaches a fact or a row', async () => {
  const requests = withComments({ ...comment(1, 'user-a', '2026-11-30T10:00:00+08:00'), user: { ...commenter('user-a'), email: 'commenter@example.com' } })
  requests.runs['atomgit-cli/cli#646'][0].actor = { ...requests.runs['atomgit-cli/cli#646'][0].actor, email: 'actor@example.com' }
  const result = await (await setup({ fake: { requests } })).adapter.fetch()
  const text = JSON.stringify({ result, rows: classify(result.facts, { me: result.me, ...RULES }, NOW) })
  assert.ok(!text.includes('@example.com'))
  assert.ok(!text.includes(FAKE_TOKEN))
})

for (const total of ['', '0']) {
  test(`a runs page whose total_page is ${JSON.stringify(total)} is no last page: a failing run on page 2 is still read`, async () => {
    // A full first page of passing runs, and one failing workflow on the second.
    const requests = withRuns(...Array.from({ length: 50 }, () => ['COMPLETED', undefined, 'a'.repeat(32)]), ['FAILED', undefined, 'b'.repeat(32)])
    const api = fakeGitcode({ requests })
    const transport = {
      async get(url, options) {
        const answer = await api.transport.get(url, options)
        return url.includes('/actions/runs?') ? { ...answer, headers: { ...answer.headers, total_page: total } } : answer
      },
    }
    const clock = fixedClock(NOW)
    const account = createGitcodeAccount({ lookup: async () => lookedUp(credential), clock })
    await account.refresh()
    const adapter = createGitcodeAdapter({ settings: normalizeSettings({}), transport, clock, account })
    const result = await adapter.fetch()
    assert.ok(api.seen.includes('/v8/repos/atomgit-cli/cli/actions/runs?pull_request_id=646&per_page=50&page=2'))
    assert.deepEqual(sections(result), { respond: ['openHiTLS/openhitls#1881 conflict'], ci: ['atomgit-cli/cli#646 checks-failing'] })
  })
}

test('a pipeline runs answer without workflow_runs is not "no CI": the pull request is not ready', async () => {
  const requests = myPulls()
  const { adapter } = await setup({
    fake: { requests, override: (path) => (path.startsWith('/v8/') ? { status: 200, headers: {}, body: { code: 0, msg: 'ok', data: [] } } : undefined) },
  })
  const result = await adapter.fetch()
  assert.deepEqual(sections(result, { requireGreenChecks: false }).merge, undefined)
  assert.ok(result.warnings.some((warning) => warning.code === 'request-failed'))
})

test('a token that may not read GitCode Actions warns once, naming the permission, and reads no more runs that refresh', async () => {
  const { adapter, api } = await setup({
    fake: { requests: minePulls(rowsIn('cann/ops-nn', 10)), override: (path) => (path.startsWith('/v8/') ? { ...recordedAnswer('error-actions-forbidden') } : undefined) },
  })
  const result = await adapter.fetch()
  assert.ok(api.seen.filter((entry) => entry.startsWith('/v8/')).length <= CONCURRENCY, 'only reads already in flight')
  // GitCode's answer names no scope, so neither does the warning.
  const forbidden = result.warnings.filter((warning) => /lacks a permission: read access to GitCode Actions \(HTTP 403\)/.test(warning.message))
  assert.equal(forbidden.length, 1)
  assert.deepEqual(sections(result, { requireGreenChecks: false }).merge, undefined)
})

test('a token that may not read comments warns once with the notes permission, not the pull request one, and reads no more comments that refresh', async () => {
  for (const name of ['error-scope-note', 'error-forbidden']) {
    const { adapter, api } = await setup({
      fake: { requests: minePulls(rowsIn('cann/ops-nn', 10)), override: (path) => (path.endsWith('/comments') ? { ...recordedAnswer(name) } : undefined) },
    })
    const result = await adapter.fetch()
    assert.ok(api.seen.filter((entry) => entry.includes('/comments')).length <= CONCURRENCY, `${name}: only reads already in flight`)
    const forbidden = result.warnings.filter((each) => /^GitCode comments/.test(each.message))
    assert.equal(forbidden.length, 1, name)
    assert.match(forbidden[0].message, /lacks a permission: read-only access to notes, that is comments and logs \(read_note\)/, `${name}: from the body, else from the endpoint`)
  }
})

test('a failed created_by_me listing keeps the comments and check order of the last read', async () => {
  let failList = false
  const requests = withComments(comment(1, 'user-a', '2026-11-30T10:00:00+08:00'))
  const { adapter, api } = await setup({
    fake: { requests, override: (path, query) => (failList && path === '/user/pulls' && query.get('scope') === 'created_by_me' ? { status: 502, headers: {}, body: null } : undefined) },
  })
  await adapter.fetch()
  failList = true
  await adapter.fetch()
  failList = false
  const before = api.seen.filter((entry) => entry.includes('/comments')).length
  await adapter.fetch()
  assert.equal(api.seen.filter((entry) => entry.includes('/comments')).length, before, 'the cached comments survived the failed listing')
})

test('when only the cached detail is left, the row\'s title, update time and draft flag come from the fresh list row', async () => {
  let failDetail = false
  const requests = myPulls()
  const { adapter } = await setup({
    fake: { requests, override: (path) => (failDetail && path === '/repos/atomgit-cli/cli/pulls/646' ? { status: 500, headers: {}, body: null } : undefined) },
  })
  await adapter.fetch()
  const row = requests.rows.created_by_me.find((each) => each.number === 646)
  Object.assign(row, { title: 'Renamed', updated_at: '2026-11-30T12:00:00+08:00' })
  failDetail = true
  const pull = (await adapter.fetch()).facts.sources.flatMap((facts) => facts.pulls).find((each) => each.number === 646)
  assert.equal(pull.title, 'Renamed')
  assert.equal(pull.updatedAt, '2026-11-30T04:00:00.000Z')
  assert.ok(pull.mergeability.unknown.includes('policy'), 'the cached gates are marked out of date')
})

test('a workflow\'s latest run is told by start time, whatever type run_number has', async () => {
  const requests = myPulls()
  const [recordedRun] = requests.runs['atomgit-cli/cli#646']
  requests.runs['atomgit-cli/cli#646'] = [
    { ...recordedRun, workflow_run_id: 'new', status: 'COMPLETED', run_number: 637, start_time: 1794916170000 },
    { ...recordedRun, workflow_run_id: 'old', status: 'FAILED', run_number: '640', start_time: 1794908260000 },
  ]
  assert.deepEqual(await ready(requests), ['atomgit-cli/cli#646 ready-to-merge'])
})

test('a bot account named in meLogins replies as me', async () => {
  const requests = withComments(comment(1, 'user-a', '2026-11-30T10:00:00+08:00'), comment(2, 'my-agent-bot', '2026-11-30T11:00:00+08:00'))
  const { adapter } = await setup({ fake: { requests }, config: { meLogins: ['my-agent-bot'] } })
  assert.deepEqual(sections(await adapter.fetch()).feedback, undefined)
})
