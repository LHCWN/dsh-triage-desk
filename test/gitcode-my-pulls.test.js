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
import { FAKE_TOKEN, commenter, fakeGitcode, myPulls } from './fixtures/fake-gitcode.js'
import { fixedClock } from './helpers/forge-contract.js'

const NOW = Date.parse('2026-12-01T00:00:00.000Z')
const credential = { token: FAKE_TOKEN, host: 'gitcode.com', source: { variable: 'GC_TOKEN', where: 'process' }, fingerprint: 'fp' }
const RULES = { includeBotReviews: false, requireGreenChecks: true }

async function setup({ fake = {}, config = {}, clock = fixedClock(NOW), shared = {} } = {}) {
  const api = fakeGitcode({ requests: myPulls(), ...fake })
  const account = createGitcodeAccount({ lookup: async () => credential, clock })
  await account.refresh()
  const settings = normalizeSettings({ ...shared, forges: { gitcode: config } })
  const adapter = createGitcodeAdapter({ settings, transport: api.transport, clock, account })
  return { api, adapter, account, clock, settings }
}

/** `{ section: [id reason, …] }` for the non-empty sections. */
function sections(result, rules = {}) {
  const classified = classify(result.facts, { me: result.me, ...RULES, ...rules }, NOW)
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
    // Whether status_without_user_auth leaves this gate out is open (#84): the gate itself decides.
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
  assert.deepEqual(conflict.display, { reviewDecision: 'REVIEW_REQUIRED', mergeable: 'CONFLICTING' })
  assert.equal(conflict.approved, false)
  const open = pulls.find((pull) => pull.number === 646)
  assert.deepEqual(open.mergeability, { blockers: [], unknown: [] })
  assert.deepEqual(open.display, { reviewDecision: null, mergeable: 'MERGEABLE' })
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

/** A comment on a pull request as GitCode answers it, by `login` at `at`. */
const comment = (id, login, at, body = '<redacted>', name = login) => ({
  id, discussion_id: String(id).padStart(40, '0'), comment_type: 'pr_comment', body, created_at: at, updated_at: at, user: commenter(login, name),
})
/** `myPulls()` with #646's comments (oldest first, as GitCode keeps them). */
function withComments(...comments) {
  const requests = myPulls()
  requests.comments['atomgit-cli/cli#646'] = comments
  return requests
}
const feedback = async (requests, rules) => sections(await (await setup({ fake: { requests } })).adapter.fetch(), rules).feedback || []

test('a person\'s comment after my last one is feedback; my reply answers it; slash commands to bots are not feedback', async () => {
  const asked = comment(1, 'user-a', '2026-11-30T10:00:00+08:00')
  assert.deepEqual(await feedback(withComments(asked)), ['atomgit-cli/cli#646 review-feedback'])
  assert.deepEqual(await feedback(withComments(asked, comment(2, 'me', '2026-11-30T11:00:00+08:00'))), [])
  assert.deepEqual(await feedback(withComments(comment(2, 'me', '2026-11-30T11:00:00+08:00'), comment(3, 'user-a', '2026-11-30T12:00:00+08:00', '/lgtm\n/approve'))), [],
    'an approval by command asks nothing of me')
})

test('with bot reviews off, a bot\'s comment after my last reply is not feedback; on, a bot\'s reply answers a person', async () => {
  const mineFirst = [comment(1, 'me', '2026-11-30T10:00:00+08:00'), comment(2, 'ci-bot-a', '2026-11-30T11:00:00+08:00')]
  assert.deepEqual(await feedback(withComments(...mineFirst)), [])
  // A bot without bot in its login, told apart by its display name (#70).
  assert.deepEqual(await feedback(withComments(comment(1, 'me', '2026-11-30T10:00:00+08:00'), comment(2, 'user-bc', '2026-11-30T11:00:00+08:00', '<redacted>', 'user-bc（机器人）'))), [])
  const answeredByBot = withComments(comment(1, 'user-a', '2026-11-30T10:00:00+08:00'), comment(2, 'robot-c', '2026-11-30T11:00:00+08:00'))
  assert.deepEqual(await feedback(answeredByBot), ['atomgit-cli/cli#646 review-feedback'])
  assert.deepEqual(await feedback(answeredByBot, { includeBotReviews: true }), [])
})

test('a comment time without a zone is GitCode\'s +08:00 and is ordered correctly against my reply', async () => {
  // GitCode keeps comments in time order. 20:00 at +08:00 is 12:00 UTC: a reply at 12:30 UTC answers it.
  const answered = withComments(comment(1, 'robot-c', '2026-11-30T19:00:00'), comment(2, 'user-a', '2026-11-30T20:00:00'), comment(3, 'robot-c', '2026-11-30T12:30:00Z'))
  const result = await (await setup({ fake: { requests: answered } })).adapter.fetch()
  const pull = result.facts.sources.flatMap((facts) => facts.pulls).find((each) => each.number === 646)
  assert.deepEqual(pull.comments.map((each) => each.at), ['2026-11-30T12:30:00.000Z', '2026-11-30T12:00:00.000Z'])
  assert.deepEqual(sections(result, { includeBotReviews: true }).feedback, undefined, 'my bot\'s 12:30 UTC reply is after the 12:00 UTC comment')
  const later = withComments(comment(1, 'me', '2026-11-30T13:00:00Z'), comment(2, 'user-a', '2026-11-30 22:00:00'))
  assert.deepEqual(await feedback(later), ['atomgit-cli/cli#646 review-feedback'])
})

test('comments are read newest first and reading stops at my last one', async () => {
  const older = Array.from({ length: 30 }, (_, index) => comment(100 + index, index % 2 ? 'user-a' : 'robot-c', `2026-11-2${index % 9}T10:00:00+08:00`))
  const recent = [comment(200, 'me', '2026-11-30T09:00:00+08:00'), ...Array.from({ length: 25 }, (_, index) => comment(300 + index, 'ci-bot-a', '2026-11-30T10:00:00+08:00'))]
  const { adapter, api } = await setup({ fake: { requests: withComments(...older, ...recent) } })
  const result = await adapter.fetch()
  const reads = api.seen.filter((entry) => entry.includes('/646/comments'))
  assert.deepEqual(reads, [
    '/repos/atomgit-cli/cli/pulls/646/comments?direction=desc&per_page=20&page=1',
    '/repos/atomgit-cli/cli/pulls/646/comments?direction=desc&per_page=20&page=2',
  ])
  assert.deepEqual(sections(result).feedback, undefined)
})
