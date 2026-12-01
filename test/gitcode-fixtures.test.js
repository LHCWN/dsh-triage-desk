/**
 * The GitCode API facts the GitCode adapter builds on, asserted against the
 * recorded answers in `test/fixtures/gitcode/` (listed in its README). A failure here means a re-recorded fixture no longer shows what
 * the adapter relies on.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { issueFact, mergeabilityOf } from '../forges/gitcode/facts.js'
import { parseGitcodeUrl } from '../forges/gitcode/links.js'

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'gitcode')
/** A recorded answer: `{ request, status, headers, body }`. */
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), 'utf8'))
const body = (name) => fixture(name).body

const GATES = [
  'conflict_passed', 'branch_missing_passed', 'non_ff_passed', 'mr_state_passed', 'work_in_progress_passed',
  'resolve_discussion_passed', 'ci_state_passed', 'merge_by_self_passed', 'merged_by_user_passed',
  'approval_reviewers_required_passed', 'approval_approvers_required_passed', 'approval_testers_required_passed',
  'all_depend_merge_request_merged_passed',
]
const DETAILS = ['open', 'conflict', 'approval-required', 'draft', 'roles', 'merged', 'accepted'].map((name) => body(`pull-detail-${name}`))
const ISO_WITH_OFFSET = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?[+-]\d\d:\d\d$/
const SHA = /^[0-9a-f]{40}$/

test('the four /user/pulls scopes are accepted, and the answer is a bare array with paging headers', () => {
  for (const scope of ['need_my_review', 'need_my_approve', 'assigned_to_me', 'created_by_me']) {
    const answer = fixture(`user-pulls-${scope}`)
    assert.equal(answer.status, 200, scope)
    assert.ok(Array.isArray(answer.body), scope)
    assert.match(answer.headers.total_count, /^\d+$/, scope)
    // The adapter follows pages by these two names; the fake GitCode answers with them.
    assert.match(answer.headers.total_page, /^\d+$/, scope)
  }
  assert.match(body('error-bad-enum').error_message, /scope, enum value required/)
})

test('authenticated answers carry no rate-limit headers, but name the token scopes and expiry', () => {
  const { headers } = fixture('user-pulls-need_my_review')
  assert.deepEqual(Object.keys(headers).filter((name) => /rate|limit|remaining|retry|reset/i.test(name)), [])
  assert.ok(headers['x-oauth-scopes'])
  assert.match(headers['gitcode-authentication-token-expiration'], ISO_WITH_OFFSET)
})

test('list rows lack mergeable_state and approval_reviewers, and leave assignees and testers empty; the detail read has them', () => {
  const rows = [...body('repo-pulls'), ...body('repo-pulls-stale-mergeable'), ...body('repo-pulls-roles-missing')]
  for (const row of rows) {
    assert.equal('mergeable_state' in row, false)
    assert.equal('approval_reviewers' in row, false)
    assert.deepEqual([row.assignees, row.testers, row.assignees_number, row.testers_number], [[], [], 0, 0])
    assert.equal(typeof row.notes, 'number')
    assert.equal(typeof row.can_merge_check, 'boolean')
    assert.match(row.diff_refs.head_sha, SHA)
  }
  // The same pull request: the list row says nobody is assigned, the detail names its assignees.
  const [listed] = body('repo-pulls-roles-missing')
  const detail = body('pull-detail-approval-required')
  assert.equal(listed.number, detail.number)
  assert.ok(detail.assignees.length > 0)
  assert.ok(detail.approval_reviewers.length > 0)
  // The detail read lacks the comment count and diff refs; the head commit is head.sha.
  for (const pull of DETAILS) {
    assert.equal('notes' in pull, false)
    assert.equal('diff_refs' in pull, false)
    assert.match(pull.head.sha, SHA)
  }
})

test('request roles carry accept flags; approval reviewers also carry accept_status', () => {
  const pull = body('pull-detail-roles')
  for (const person of [...pull.assignees, ...pull.approval_reviewers]) assert.equal(typeof person.accept, 'boolean')
  for (const person of pull.approval_reviewers) assert.equal(typeof person.accept_status, 'string')
  assert.ok(Array.isArray(pull.testers))
})

test('mergeable_state has every documented gate, and status_without_user_auth leaves out the viewer gate', () => {
  for (const pull of DETAILS) {
    const state = pull.mergeable_state
    for (const gate of GATES) assert.equal(typeof state[gate], 'boolean', `#${pull.number} ${gate}`)
    // merge_by_self_passed is true in these public PRs; the sandbox one where it is false (below) shows
    // that this verdict leaves it out too, so the adapter must not treat the verdict as proof that the
    // viewer may self-merge.
    assert.equal(state.merge_by_self_passed, true, `#${pull.number}`)
    const prGates = Object.entries(state).filter(([key]) => key.endsWith('_passed') && key !== 'merged_by_user_passed')
    assert.equal(state.status_without_user_auth, prGates.every(([, passed]) => passed), `#${pull.number}`)
    // can_merge_check follows the viewer-dependent verdict.
    assert.equal(pull.can_merge_check, state.state, `#${pull.number}`)
  }
  const open = body('pull-detail-open').mergeable_state
  assert.equal(open.merged_by_user_passed, false)
  assert.equal(typeof open.reason.merged_by_user_passed, 'string')
  // ci_state_passed is true where the repository does not require the pipeline.
  assert.equal(open.merge_request_switch.only_allow_merge_if_pipeline_succeeds, false)
  assert.equal(open.ci_state_passed, true)
  const draft = body('pull-detail-draft')
  assert.equal(draft.draft, true)
  assert.equal(draft.mergeable_state.work_in_progress_passed, false)
})

test('a list row can say mergeable while the detail reports a conflict, with updated_at unchanged', () => {
  const [listed] = body('repo-pulls-stale-mergeable')
  const detail = body('pull-detail-conflict')
  assert.equal(listed.number, detail.number)
  assert.equal(listed.mergeable, true)
  assert.equal(detail.mergeable, false)
  assert.equal(detail.mergeable_state.conflict_passed, false)
  assert.equal(listed.updated_at, detail.updated_at)
})

test('pipeline runs for a pull request give the head commit, an upper-case status and epoch-millisecond times', () => {
  const runs = body('actions-runs-pull')
  assert.equal(runs.total_count, runs.workflow_runs.length)
  const [run] = runs.workflow_runs
  assert.equal(run.head_sha, body('pull-detail-open').head.sha)
  assert.equal(run.pull_request_id, String(body('pull-detail-open').number))
  assert.equal(typeof run.workflow_run_id, 'string')
  assert.equal(typeof run.start_time, 'number')
  assert.equal('conclusion' in run, false)
  // The documented status values; a failed run is FAILED, a passed one COMPLETED.
  const STATUSES = ['COMPLETED', 'RUNNING', 'FAILED', 'CANCELED', 'IGNORED', 'PAUSED']
  for (const each of body('actions-runs-mr').workflow_runs) assert.ok(STATUSES.includes(each.status), each.status)
  // One repository read lists the runs of several pull requests.
  assert.ok(new Set(body('actions-runs-mr').workflow_runs.map((each) => each.pull_request_id)).size > 1)
})

test('comments come oldest first by default, newest first with direction=desc, and carry no bot flag', () => {
  const answer = fixture('pull-comments')
  assert.ok(Number(answer.headers.total_page) > 1)
  assert.ok(Number(answer.headers.total_count) > answer.body.length)
  const times = answer.body.map((comment) => comment.created_at)
  assert.deepEqual(times, [...times].sort())
  const desc = body('pull-comments-desc').map((comment) => comment.id)
  assert.deepEqual(desc, [...desc].sort((a, b) => b - a))
  for (const comment of [...answer.body, ...body('pull-comments-commands'), ...body('pull-comments-reply')]) {
    assert.equal(typeof comment.id, 'number')
    assert.match(comment.discussion_id, SHA)
    assert.ok(['pr_comment', 'diff_comment'].includes(comment.comment_type))
    // resolved is only on inline comments.
    assert.equal('resolved' in comment, comment.comment_type === 'diff_comment')
    assert.ok(!['type', 'bot', 'is_bot'].some((key) => key in comment.user))
  }
})

test('operate logs are newest first and log virtual merges and label changes, but not comments', () => {
  const logs = body('pull-operate-logs')
  const times = logs.map((log) => log.created_at)
  assert.deepEqual(times, [...times].sort().reverse())
  const actions = new Set(logs.map((log) => log.action))
  for (const action of ['commit', 'mr_change', 'enterprise_label', 'merged']) assert.ok(actions.has(action), action)
  // The whole log of a pull request with 13 comments (pull-comments-commands): none is logged.
  assert.equal(logs.length, Number(fixture('pull-operate-logs').headers.total_count))
  assert.deepEqual([...actions].filter((action) => /comment|note/.test(action)), [])
  // A `commit` entry is not always a push: each `/compile` command was followed by an
  // "update merge request" (a new virtual merge), while the pull request kept its one commit.
  assert.ok(logs.some((log) => /^update merge request\[.*commit_id: [0-9a-f]{40}\]/.test(log.content)))
  assert.equal(logs.filter((log) => /^added \d+ commits?/.test(log.content)).length, 0)
  assert.equal(body('pull-commits').length, 1)
  assert.ok(body('pull-operate-logs-ci-labels').some((log) => log.action === 'label' && /CI:/.test(log.content)))
})

test('operate logs log a push as "added N commits" with the new head, an acceptance as a gate passing, and a reset by login', () => {
  const logs = body('pull-operate-logs-reset')
  const times = logs.map((log) => log.created_at)
  assert.deepEqual(times, [...times].sort().reverse())
  const detail = body('pull-detail-accepted')
  // A push names its commits' short IDs, newest first; the newest push names the head.
  const pushes = logs.filter((log) => log.action === 'commit' && /^added \d+ commits?, force_push=(?:true|false)\n/.test(log.content))
  assert.equal(pushes.length, 3)
  assert.equal(/<li>([0-9a-f]{8}) - /.exec(pushes[0].content)[1], detail.head.sha.slice(0, 8))
  // The commit_id of an "update merge request" entry is the virtual merge, not the head.
  const merges = logs.filter((log) => /^update merge request\[/.test(log.content)).map((log) => /commit_id: ([0-9a-f]{40})/.exec(log.content)[1])
  assert.ok(merges.length > pushes.length)
  assert.ok(!merges.includes(detail.head.sha))
  // Accepting is logged by the person who accepted, as a gate passing: user-ca accepted as reviewer and approver.
  const passes = logs.filter((log) => log.action === 'mr_change' && /^\w+ Gate : pass$/.test(log.content))
  assert.deepEqual(passes.map((log) => `${log.user.login} ${log.content}`), [
    'user-ca Approval Gate : pass', 'user-ca Review Gate : pass', 'user-cd Review Gate : pass',
    'user-ca Approval Gate : pass', 'user-ca Review Gate : pass',
  ])
  // The target branch changed (no new commit): a virtual merge, and both of user-ca's acceptances
  // reset in the same second, by the author, naming the people reset.
  const resets = logs.filter((log) => /^Reset (?:reviewers|approvers): /.test(log.content))
  assert.deepEqual(resets.map((log) => log.content), ['Reset reviewers: user-ca', 'Reset approvers: user-ca'])
  assert.ok(resets.every((log) => log.user.login === detail.user.login && log.created_at === resets[0].created_at))
  assert.ok(Date.parse(resets[0].created_at) > Date.parse(pushes[0].created_at))
  // After accepting again, the detail shows both roles accepted, with no acceptance time.
  const roles = [...detail.assignees, ...detail.approval_reviewers].filter((person) => person.login === 'user-ca')
  assert.deepEqual(roles.map((person) => [person.accept, person.accept_status]), [[true, undefined], [true, 'approved']])
  assert.deepEqual(Object.keys(roles[0]).filter((key) => /time|_at$|date/.test(key)), [])
})

test('a diff comment carries the replies of its thread in reply, outside the top-level count', () => {
  const answer = fixture('pull-comments-reply')
  const [review] = answer.body
  assert.equal(review.comment_type, 'diff_comment')
  assert.equal(review.reply.length, 1)
  const [reply] = review.reply
  assert.deepEqual(Object.keys(reply).sort(), ['body', 'created_at', 'id', 'updated_at', 'user'])
  assert.notEqual(reply.user.login, review.user.login)
  assert.ok(Date.parse(reply.created_at) > Date.parse(review.created_at))
  // The author's push to a commented line is logged in the thread as the author's reply.
  assert.match(reply.body, /^changed this line on \[[0-9a-f]{8}\]/)
  // total_count counts top-level comments only (6 on the pull request, 1 reply besides).
  assert.equal(answer.headers.total_count, '6')
})

test('pull commits have an author date but no committer date, and /reviews does not exist', () => {
  for (const { commit } of body('pull-commits')) {
    assert.match(commit.author.date, ISO_WITH_OFFSET)
    assert.equal('date' in commit.committer, false)
  }
  const reviews = fixture('pull-reviews-not-found')
  assert.equal(reviews.status, 404)
  assert.deepEqual(Object.keys(reviews.body).sort(), ['error', 'path', 'status', 'timestamp'])
})

test('issue numbers are strings, "in progress" is a workflow state and not a state parameter', () => {
  for (const issue of body('repo-issues')) {
    assert.equal(typeof issue.number, 'string')
    assert.equal(issue.state, 'open')
  }
  assert.ok(body('repo-issues').some((issue) => issue.issue_state === '已完成'))
  for (const name of ['user-issues-progressing', 'repo-issues-state-progressing']) {
    assert.equal(fixture(name).status, 400)
    assert.match(body(name).error_message, /state, enum value required/)
  }
})

test('the assigned-issue list carries no workflow state, so every open row is listed; repository reads carry it (issue 94)', () => {
  const assigned = fixture('user-issues-assigned-sandbox')
  assert.equal(assigned.body.length, Number(assigned.headers.total_count))
  for (const row of assigned.body) {
    assert.equal(row.state, 'open')
    assert.equal('issue_state' in row || 'issue_state_detail' in row, false, row.html_url)
    assert.notEqual(issueFact(row, parseGitcodeUrl), null, row.html_url)
  }
  // The same organization issue, read on its own: workflow states are off, so it reads "to do".
  const off = body('issue-state-off')
  assert.ok(assigned.body.some((row) => row.html_url === off.html_url))
  assert.equal(off.issue_state, '待办的')
  assert.deepEqual(off.issue_state_detail, { title: '待办的', serial: 0 })
  // Where states are on, an open issue can be "done", and `serial` doesn't tell it from "to do".
  const [done, todo] = ['已完成', '待办的'].map((state) => body('repo-issues').find((issue) => issue.issue_state === state))
  assert.equal(done.state, 'open')
  assert.equal(done.issue_state_detail.serial, todo.issue_state_detail.serial)
})

test('the assigned-issue and mention queries the adapter sends are accepted (recorded 2026-12-01)', () => {
  const issues = fixture('user-issues-assigned')
  assert.equal(issues.status, 200)
  assert.deepEqual(Object.fromEntries(new URL(`https://x${issues.request.slice(4)}`).searchParams),
    { filter: 'assigned', state: 'open', sort: 'updated_at', direction: 'desc', per_page: '50', page: '1' })
  const mentions = fixture('notifications-mention-unread')
  assert.equal(mentions.status, 200)
  assert.deepEqual(Object.fromEntries(new URL(`https://x${mentions.request.slice(4)}`).searchParams),
    { type: 'mention', state: 'unread', since: '2026-11-01T00:00:00+08:00', per_page: '50', page: '1' })
  assert.deepEqual(mentions.body, { total: 0, list: [] })
  // An empty notification list announces no page at all.
  assert.equal(mentions.headers.total_page, '0')
})

test('notifications are { total, list } with a link and text but no item number', () => {
  assert.deepEqual(body('notifications-mention'), { total: 0, list: [] })
  for (const entry of body('notifications-all').list) {
    for (const key of ['html_url', 'content', 'type', 'actor', 'created_at']) assert.ok(key in entry, key)
    assert.ok(!['number', 'iid'].some((key) => key in entry))
    assert.equal(typeof entry.unread, 'boolean')
  }
})

test('both error body shapes, and the 401 for a missing and an invalid token', () => {
  assert.deepEqual(Object.keys(body('error-no-token')).sort(), ['docs_url', 'message'])
  for (const name of ['error-invalid-token', 'error-forbidden', 'error-repo-not-found', 'error-pull-not-found', 'error-bad-enum']) {
    const answer = fixture(name)
    assert.deepEqual(Object.keys(answer.body).sort(), ['error_code', 'error_code_name', 'error_message', 'trace_id'], name)
    assert.equal(answer.body.error_code, answer.status, name)
  }
  assert.equal(body('error-invalid-token').error_code_name, 'UNAUTHORIZED')
})

test('a token without a scope gets a 403 that names the scope, except for Actions runs', () => {
  // Recorded with a token that has only Users, read-only (issue 84).
  const scopes = {
    'error-scope-pr': 'read_pr',
    'error-scope-issue': 'read_issue',
    'error-scope-note': 'read_note',
    'error-scope-note-logs': 'read_note',
    'error-scope-groups': 'read_groups',
  }
  for (const [name, scope] of Object.entries(scopes)) {
    const answer = fixture(name)
    assert.equal(answer.status, 403, name)
    assert.equal(answer.body.error_message, `CH.00000403 authByApiAuthScopeHeader failed, requested scope:${scope} is not covered`, name)
  }
  assert.deepEqual([fixture('error-actions-forbidden').status, body('error-actions-forbidden').error_code_name, body('error-actions-forbidden').error_message],
    [403, 'FORBIDDEN', 'Forbidden'])
})

test('timestamps carry an offset, at +08:00, except the organization list, and unset ones are empty strings', () => {
  // Every zone is +08:00, so the adapter reads an ISO time without one in that zone.
  const formats = new Map()
  const zones = new Set()
  const walk = (value, file, key) => {
    if (Array.isArray(value)) return value.forEach((item) => walk(item, file, key))
    if (value && typeof value === 'object') return Object.entries(value).forEach(([k, v]) => walk(v, file, k))
    if (typeof value !== 'string' || !key?.endsWith('_at') || value === '') return
    if (ISO_WITH_OFFSET.test(value)) zones.add(value.slice(-6))
    else formats.set(`${file} ${key}`, value)
  }
  for (const file of fs.readdirSync(DIR).filter((name) => name.endsWith('.json'))) {
    walk(JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8')).body, file)
  }
  assert.deepEqual([...formats.keys()].sort(), ['users-orgs.json created_at', 'users-orgs.json updated_at'])
  assert.match(formats.get('users-orgs.json created_at'), /^\d\d?\/\d\d?\/\d\d, \d\d?:\d\d [AP]M$/)
  assert.deepEqual([...zones], ['+08:00'])
  assert.equal(body('pull-detail-open').merged_at, '')
})

test('ID types differ by endpoint', () => {
  const pull = body('pull-detail-open')
  assert.equal(typeof pull.id, 'number')
  assert.equal(typeof pull.number, 'number')
  assert.equal(typeof pull.user.id, 'string')
  assert.equal(typeof body('notifications-all').list[0].id, 'string')
  assert.equal(typeof body('users-orgs')[0].id, 'number')
})

test('web links use /merge_requests/N and /issues/N; nested owners are one %2F-encoded API segment', () => {
  for (const pull of DETAILS) assert.match(pull.html_url, /^https:\/\/gitcode\.com\/[^/]+\/[^/]+\/merge_requests\/\d+$/)
  assert.match(body('repo-issues')[0].html_url, /^https:\/\/gitcode\.com\/[^/]+\/[^/]+\/issues\/\d+$/)
  // List rows link the API without the api. subdomain.
  assert.match(body('repo-pulls')[0].url, /^https:\/\/gitcode\.com\/api\/v5\/repos\//)
  assert.match(body('pull-detail-open').url, /^https:\/\/api\.gitcode\.com\/api\/v5\/repos\//)
  const nested = body('repo-nested-owner')
  assert.equal(nested.full_name.split('/').length, 3)
  assert.match(nested.url, /\/repos\/hf_mirrors%2FQwen\/Qwen3-0\.6B$/)
  // An organization's repository list shows display names in full_name.
  assert.match(body('org-repos')[0].full_name, / \/ /)
})

// Recorded 2026-12-01 in sandbox repositories (issue 84): helper accounts named the viewer in one role each.
const numbersOf = (rows) => rows.map((row) => row.number).sort((a, b) => a - b)
const viewerIn = (detail) => ['assignees', 'approval_reviewers', 'testers'].filter((role) => detail[role].some((person) => person.login === 'me'))
const ALL_SCOPES = ['need_my_review', 'need_my_approve', 'assigned_to_me', 'created_by_me']

test('need_my_review lists approval reviewer requests, need_my_approve assignee requests, and no scope a tester-only one', () => {
  assert.deepEqual(viewerIn(body('pull-detail-role-approver')), ['approval_reviewers'])
  assert.deepEqual(viewerIn(body('pull-detail-role-assignee-accepted')), ['assignees'])
  assert.deepEqual(viewerIn(body('pull-detail-role-tester')), ['testers'])
  assert.deepEqual(numbersOf(body('user-pulls-roles-need_my_review')), [body('pull-detail-role-approver').number])
  assert.deepEqual(numbersOf(body('user-pulls-roles-need_my_approve')), [body('pull-detail-role-assignee-accepted').number])
  const tester = body('pull-detail-role-tester')
  for (const scope of ALL_SCOPES) {
    assert.ok(!body(`user-pulls-roles-${scope}`).some((row) => row.html_url === tester.html_url), `${scope} lists the tester-only request`)
  }
})

test('assigned_to_me lists a pull request whose detail names the viewer in no role', () => {
  const [row] = body('user-pulls-roles-assigned_to_me')
  const detail = body('pull-detail-role-none')
  assert.equal(row.number, detail.number)
  assert.deepEqual(viewerIn(detail), [])
})

test('a request the viewer accepted stays listed, and a tester acceptance is logged as "Test Gate : pass"', () => {
  const accepted = body('pull-detail-role-assignee-accepted')
  assert.equal(accepted.assignees.find((person) => person.login === 'me').accept, true)
  assert.ok(body('user-pulls-roles-need_my_approve').some((row) => row.number === accepted.number))
  assert.equal(body('pull-detail-role-tester').testers[0].accept, false)
  assert.equal(body('pull-detail-role-tester-accepted').testers[0].accept, true)
  assert.deepEqual(body('pull-operate-logs-test-gate').map((entry) => [entry.action, entry.content, entry.user.login]), [['mr_change', 'Test Gate : pass', 'me']])
})

test('/user/pulls rows look like repository list rows: a comment count, the target full_path, and empty roles', () => {
  for (const scope of ALL_SCOPES) {
    for (const row of body(`user-pulls-roles-${scope}`)) {
      assert.equal(typeof row.notes, 'number', scope)
      assert.equal(row.state, 'open', scope)
      assert.match(row.base.repo.full_path, /^[^/]+\/[^/]+$/, scope)
      assert.deepEqual([row.assignees, row.testers, row.assignees_number], [[], [], 0], scope)
    }
  }
})

test('status_without_user_auth leaves out merge_by_self_passed, so the adapter reads that gate itself', () => {
  const detail = body('pull-detail-merge-by-self')
  assert.equal(detail.mergeable_state.merge_request_switch.disable_merge_by_self, true)
  assert.equal(detail.mergeable_state.merge_by_self_passed, false)
  assert.equal(detail.mergeable_state.status_without_user_auth, true)
  assert.deepEqual(mergeabilityOf(detail).blockers, ['policy'])
})

test('a pull request notification follows each new pull request naming the viewer in a role, the tester-only one included', () => {
  const answer = fixture('notifications-pull-request')
  assert.equal(answer.body.total, answer.body.list.length)
  assert.ok(answer.body.list.every((entry) => entry.type === 'pull_request' && typeof entry.repository.full_name === 'string'))
  // Linked as /pull/N, not /merge_requests/N; the text is the title, so it gives no reason.
  const linkOf = (detail) => detail.html_url.replace('/merge_requests/', '/pull/')
  for (const name of ['role-assignee-accepted', 'role-tester', 'role-approver']) {
    const detail = body(`pull-detail-${name}`)
    const entry = answer.body.list.find((each) => each.html_url === linkOf(detail))
    assert.ok(entry, `no notification for ${name}`)
    const delay = Date.parse(entry.created_at) - Date.parse(detail.created_at)
    assert.ok(delay >= 0 && delay < 10_000, `${name}: notified ${delay} ms after creation`)
  }
  // The pull request that names nobody was not notified.
  assert.ok(!answer.body.list.some((entry) => entry.html_url === linkOf(body('pull-detail-role-none'))))
})

test('a push after an assignee\'s acceptance resets it: logged as "Reset approvers: <login>" by the author, the push a second later, and only the push moves updated_at', () => {
  const accepted = body('pull-detail-role-assignee-accepted')
  const reset = body('pull-detail-role-assignee-reset')
  assert.equal(reset.number, accepted.number)
  // Accepting left updated_at at the creation; the push moved it to the reset's time, and the head to the pushed commit.
  assert.equal(accepted.updated_at, accepted.created_at)
  assert.deepEqual(reset.assignees.map((person) => [person.login, person.accept]), [['me', false]])
  const logs = body('pull-operate-logs-reset-push')
  assert.deepEqual(logs.map((entry) => [entry.action, entry.content.split('\n')[0], entry.user.login]), [
    ['commit', 'added 1 commit, force_push=false', reset.user.login],
    ['mr_change', 'Reset approvers: me', reset.user.login],
    ['mr_change', 'Approval Gate : pass', 'me'],
  ])
  assert.equal(logs[1].created_at, reset.updated_at)
  assert.ok(Date.parse(logs[0].created_at) - Date.parse(logs[1].created_at) <= 1_000)
  assert.equal(/<li>([0-9a-f]{8}) - /.exec(logs[0].content)[1], reset.head.sha.slice(0, 8))
  // The request stays listed in need_my_approve (issue 84).
  assert.ok(body('user-pulls-roles-need_my_approve').some((row) => row.number === reset.number))
})

test('the author answers a review with a new top-level comment, not a reply in the reviewer\'s discussion', () => {
  const [mine, answer] = body('pull-comments-top-level-reply')
  assert.equal(mine.user.login, 'me')
  assert.equal(answer.user.login, body('pull-detail-role-assignee-reset').user.login)
  for (const comment of [mine, answer]) {
    assert.equal(comment.comment_type, 'pr_comment')
    assert.equal(comment.reply, undefined)
  }
  assert.notEqual(answer.discussion_id, mine.discussion_id)
  assert.ok(Date.parse(answer.created_at) > Date.parse(mine.created_at))
})

test('newest first, a thread stays at its opening comment: a reply in an older thread can be the newest comment, and the reply leaves the thread\'s updated_at', () => {
  const answer = fixture('pull-comments-thread-reply')
  const opened = answer.body.map((comment) => Date.parse(comment.created_at))
  assert.deepEqual(opened, [...opened].sort((a, b) => b - a))
  const newestTop = Math.max(...opened)
  const last = answer.body.at(-1)
  const newestReply = last.reply.at(-1)
  assert.ok(Date.parse(newestReply.created_at) > newestTop, 'the last thread read holds the newest comment')
  assert.ok(Date.parse(last.updated_at) < Date.parse(newestReply.created_at))
  // The pull request's author answers inside the reviewer's threads, and GitCode notes a push to a commented line there in the author's name.
  assert.notEqual(newestReply.user.login, last.user.login)
  assert.ok(last.reply.some((reply) => reply.user.login === newestReply.user.login && /^changed this line on \[[0-9a-f]{8}\]\(/.test(reply.body)))
})

test('a reply in a thread moves the pull request\'s updated_at, and notes counts top-level comments only', () => {
  const comments = fixture('pull-comments-reply-updated')
  const [row] = body('repo-pulls-reply-updated')
  const [thread] = comments.body
  const newest = thread.reply.at(-1).created_at
  assert.ok(comments.body.every((comment) => Date.parse(comment.created_at) < Date.parse(newest)), 'the newest comment is a reply')
  assert.equal(row.updated_at, newest)
  // The whole answer: notes and total_count count its top-level comments, not the replies.
  assert.equal(comments.body.length, Number(comments.headers.total_count))
  assert.equal(row.notes, comments.body.length)
  assert.ok(thread.reply.length > 0)
})
