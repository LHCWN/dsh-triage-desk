/**
 * Fact-level tests for the forge-neutral classifier: hand-written facts in,
 * inbox sections out. No `gh`, no recorded payloads and no clock: `now` is an
 * argument.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify } from '../classify.js'

const NOW = Date.parse('2026-01-08T12:00:00.000Z')
const SOURCE = { kind: 'org', login: 'acme', label: 'acme' }
const SETTINGS = { me: ['me'], includeBotReviews: false, requireGreenChecks: true }

const person = (login, isBot = false) => ({ login, name: null, isBot, avatarUrl: null })
/** A conversation comment by a person, or by a bot with `isBot`. */
const comment = (login, at, isBot = false, body = 'text') => ({ author: person(login, isBot), at, body, replyTo: null })
const userRequest = (login, role = 'reviewer', state = 'pending') => ({ role, reviewer: { type: 'user', login }, state })

/** A pull request by someone else, open, not a draft, mergeable, green, with no activity. */
function pullFact(fields = {}) {
  const number = fields.number || 1
  return {
    id: `acme/app#${number}`,
    repo: 'acme/app',
    number,
    title: `PR ${number}`,
    url: `https://forge.example/acme/app/pull/${number}`,
    author: person('alice'),
    createdAt: '2026-01-05T09:00:00Z',
    updatedAt: '2026-01-07T09:00:00Z',
    draft: false,
    headRef: 'feature',
    headSha: 'head-sha',
    headAt: '2026-01-06T09:00:00Z',
    approved: false,
    requests: [],
    reviews: [],
    comments: [],
    mergeability: { blockers: [], unknown: [] },
    checks: { state: 'success', failing: [], pending: 0, total: 1, truncated: false },
    labels: [],
    assignees: [],
    display: {},
    ...fields,
  }
}

/** A mention of the viewer by carol, without comments; a pull request's state unread. */
function mentionFact(number, kind, fields = {}) {
  return {
    id: `acme/app#${number}`,
    kind,
    repo: 'acme/app',
    number,
    title: `Item ${number}`,
    url: `https://forge.example/acme/app/${kind === 'pull' ? 'pull' : 'issues'}/${number}`,
    author: person('carol'),
    createdAt: '2026-01-04T10:00:00Z',
    updatedAt: '2026-01-06T10:00:00Z',
    labels: [],
    assignees: [],
    comments: [],
    draft: null,
    approved: null,
    mergeability: null,
    display: {},
    ...fields,
  }
}

const facts = (fields) => ({
  sources: [{ source: SOURCE, pulls: [], branches: [], mentions: [], assignedIssues: [], newIssues: [], ...fields }],
})

/** `{ section: [reason, …] }` for the non-empty sections. */
function reasons(sections) {
  return Object.fromEntries(Object.entries(sections)
    .filter(([, items]) => items.length > 0)
    .map(([id, items]) => [id, items.map((item) => `${item.id} ${item.reason}`)]))
}

test('a direct request to review someone else\'s pull request lists it under review', () => {
  const sections = classify(facts({ pulls: [pullFact({ requests: [userRequest('me')] })] }), SETTINGS, NOW)
  assert.deepEqual(reasons(sections), { review: ['acme/app#1 review-requested'] })
  const [item] = sections.review
  assert.equal(item.reasonDetail, 'direct review request')
  assert.deepEqual(item.waitingOn, ['you'])
  assert.equal(item.optional, false)
  assert.deepEqual(item.source, SOURCE)
})

test('a GitCode-shaped pull request with requests in three roles fits the same facts', () => {
  // GitCode requests assignees, approval reviewers and testers, each with its
  // own accepted state; its repositories can sit under nested namespaces.
  const gitcode = (number, fields) => pullFact({
    id: `gitcode:pr:group/sub/app#${number}`,
    repo: 'group/sub/app',
    number,
    url: `https://gitcode.com/group/sub/app/pull/${number}`,
    ...fields,
  })
  const passing = { blockers: [], unknown: [] }
  const sections = classify(facts({
    pulls: [
      // Someone else's PR: I'm a pending approver and an accepted tester.
      gitcode(10, { requests: [userRequest('bob', 'assignee'), userRequest('me', 'approver'), userRequest('me', 'tester', 'accepted')] }),
      // Someone else's PR whose only request to me I already accepted.
      gitcode(11, { requests: [userRequest('me', 'tester', 'accepted')] }),
      // Mine: one approval gate failed and the check state is unknown.
      gitcode(12, {
        author: person('me'),
        requests: [userRequest('bob', 'approver'), userRequest('carol', 'tester'), userRequest('bob', 'assignee')],
        mergeability: { blockers: ['approvals'], unknown: [] },
        checks: { state: 'unknown', failing: [], pending: 0, total: 0, truncated: false },
      }),
      // Mine: every gate passed, but the check state is unknown.
      gitcode(13, { author: person('me'), mergeability: passing, checks: { state: 'unknown', failing: [], pending: 0, total: 0, truncated: false } }),
      // Mine: every gate passed and the checks are green.
      gitcode(14, { author: person('me'), approved: true, mergeability: passing }),
    ],
  }), SETTINGS, NOW)
  assert.deepEqual(reasons(sections), {
    review: ['gitcode:pr:group/sub/app#10 review-requested'],
    merge: ['gitcode:pr:group/sub/app#14 ready-to-merge'],
  })
  assert.equal(sections.review[0].reasonDetail, 'direct approval request')
  assert.equal(sections.review[0].repo, 'group/sub/app')
})

test('unknown mergeability, an unknown check state or an unknown draft flag is never ready to merge', () => {
  const mine = (number, fields) => pullFact({ number, author: person('me'), ...fields })
  const unknownChecks = { state: 'unknown', failing: [], pending: 0, total: 0, truncated: false }
  const pulls = [
    mine(1),
    mine(2, { mergeability: { blockers: [], unknown: ['conflict'] } }),
    mine(3, { checks: unknownChecks }),
    mine(4, { draft: null }),
    mine(5, { mergeability: { blockers: ['policy'], unknown: [] } }),
  ]
  for (const requireGreenChecks of [true, false]) {
    const sections = classify(facts({ pulls }), { ...SETTINGS, requireGreenChecks }, NOW)
    assert.deepEqual(sections.merge.map((item) => item.id), ['acme/app#1'], `requireGreenChecks ${requireGreenChecks}`)
  }
})

test('failing checks block ready to merge only when green checks are required', () => {
  const failing = { state: 'failure', failing: [{ name: 'test', url: null }], pending: 0, total: 1, truncated: false }
  const pulls = [pullFact({ author: person('me'), checks: failing })]
  assert.deepEqual(reasons(classify(facts({ pulls }), SETTINGS, NOW)), { ci: ['acme/app#1 checks-failing'] })
  assert.deepEqual(reasons(classify(facts({ pulls }), { ...SETTINGS, requireGreenChecks: false }, NOW)), {
    merge: ['acme/app#1 ready-to-merge'],
    ci: ['acme/app#1 checks-failing'],
  })
})

test('the branch window is measured from the now argument, without reading the clock', (t) => {
  t.mock.method(Date, 'now', () => { throw new Error('the classifier read the clock') })
  const failing = { state: 'failure', failing: [], pending: 0, total: 0, truncated: false }
  const branch = {
    id: 'acme@acme/app@fix',
    repo: 'acme/app',
    ref: 'fix',
    isDefault: false,
    commit: 'abc',
    committedAt: '2026-01-02T12:00:00Z',
    author: 'me',
    url: 'https://forge.example/acme/app/tree/fix',
    checks: failing,
    viewerMaintains: false,
  }
  const sixDaysLater = classify(facts({ branches: [branch] }), SETTINGS, Date.parse('2026-01-08T12:00:00Z'))
  assert.deepEqual(reasons(sixDaysLater), { ci: ['acme@acme/app@fix branch-checks-failing'] })
  const eightDaysLater = classify(facts({ branches: [branch] }), SETTINGS, Date.parse('2026-01-10T12:00:00Z'))
  assert.deepEqual(reasons(eightDaysLater), {})
  // A failing default branch of a repository I maintain counts at any age.
  const defaultBranch = { ...branch, id: 'acme@acme/app@main', ref: 'main', isDefault: true, author: 'bob', viewerMaintains: true }
  assert.deepEqual(reasons(classify(facts({ branches: [defaultBranch] }), SETTINGS, NOW)), {
    ci: ['acme@acme/app@main branch-checks-failing'],
  })
})

test('only the default branch names a scheduled failure when two branches share a head', () => {
  const checks = {
    state: 'failure', failing: [{ name: 'nightly', url: null }], pending: 0,
    total: 1, truncated: false, onlyScheduledFailures: true,
  }
  const branches = ['main', 'feature'].map((ref) => ({
    id: `acme@acme/app@${ref}`, repo: 'acme/app', ref, isDefault: ref === 'main',
    commit: 'abc', committedAt: '2026-01-07T12:00:00Z', author: 'me',
    url: `https://forge.example/acme/app/tree/${ref}`, checks, viewerMaintains: false,
  }))
  const { ci } = classify(facts({ branches }), SETTINGS, NOW)
  assert.deepEqual(Object.fromEntries(ci.map((row) => [row.ref, row.reason])), {
    main: 'scheduled-run-failed', feature: 'branch-checks-failing',
  })
})

test('a new head after my review asks for a re-review; an author reply does too', () => {
  const myReview = { author: person('me'), state: 'commented', at: '2026-01-05T10:00:00Z', commit: 'old-sha' }
  const sections = classify(facts({
    pulls: [
      pullFact({ number: 1, reviews: [myReview], headSha: 'new-sha' }),
      pullFact({
        number: 2,
        reviews: [{ ...myReview, commit: 'head-sha' }],
        comments: [{ author: person('alice'), at: '2026-01-06T10:00:00Z', body: 'fixed', replyTo: 'me' }],
      }),
      pullFact({ number: 3, reviews: [{ ...myReview, commit: 'head-sha' }] }),
    ],
  }), SETTINGS, NOW)
  assert.deepEqual(reasons(sections), {
    rereview: ['acme/app#1 changes-after-my-review', 'acme/app#2 author-replied'],
  })
  assert.equal(sections.rereview[0].myReview.state, 'COMMENTED')
})

test('GitCode-shaped re-review facts: an acceptance without a commit is compared with the push time, and a thread reply names me', () => {
  // GitCode has no reviews list: the adapter makes the viewer's acceptance one
  // approving review with no commit, the newest push the head's time, and a
  // reply in a thread the viewer wrote in a comment replying to the viewer.
  const accepted = { author: person('me'), state: 'approved', at: '2026-01-06T10:00:00Z', commit: null }
  const gitcode = (number, fields) => pullFact({
    id: `gitcode:pr:group/app#${number}`, repo: 'group/app', number, headSha: 'head-sha', headAt: null,
    requests: [userRequest('me', 'approver', 'accepted')], reviews: [accepted], ...fields,
  })
  const sections = classify(facts({
    pulls: [
      gitcode(1, { headAt: '2026-01-07T09:00:00Z' }),
      gitcode(2, { comments: [{ author: person('alice'), at: '2026-01-07T09:00:00Z', body: 'fixed', replyTo: 'me' }] }),
      // A push before the acceptance, and no push at all: nothing new.
      gitcode(3, { headAt: '2026-01-06T09:00:00Z' }),
      gitcode(4),
      // Accepted but open again (a reset): awaiting review, as any open approver request.
      gitcode(5, { requests: [userRequest('me', 'approver', 'pending')], headAt: '2026-01-07T09:00:00Z' }),
    ],
  }), SETTINGS, NOW)
  assert.deepEqual(reasons(sections), {
    review: ['gitcode:pr:group/app#5 review-requested'],
    rereview: ['gitcode:pr:group/app#1 changes-after-my-review', 'gitcode:pr:group/app#2 author-replied'],
  })
  assert.equal(sections.rereview[0].reasonDetail, 'new head head-sh committed 2026-01-07T09:00:00Z; your last action was 2026-01-06T10:00:00Z')
  assert.deepEqual(sections.rereview[0].myReview, { state: 'APPROVED', submittedAt: '2026-01-06T10:00:00Z' })
})

test('my pull request with requested changes and a conflict needs feedback; a mention needs a reply', () => {
  const sections = classify(facts({
    pulls: [pullFact({
      author: person('me'),
      reviews: [{ author: person('bob'), state: 'changes-requested', at: '2026-01-06T10:00:00Z', commit: 'head-sha' }],
      mergeability: { blockers: ['conflict', 'changes-requested'], unknown: [] },
    })],
    mentions: [mentionFact(7, 'issue', {
      title: 'Question',
      comments: [{ author: person('carol'), at: '2026-01-06T10:00:00Z', body: '@me?', replyTo: null }],
    })],
  }), SETTINGS, NOW)
  assert.deepEqual(reasons(sections), {
    feedback: ['acme/app#1 changes-requested'],
    respond: ['acme/app#7 mentioned'],
  })
  assert.equal(sections.feedback[0].reasonDetail, 'changes-requested; review-feedback; conflict')
})

test('an approver or tester request still pending after my comment stays a review; a pending reviewer request is a re-request', () => {
  // A reviewer request clears when the review is submitted, so one pending
  // after my review was made again. Approver, tester and assignee requests
  // stay pending until accepted: a comment does not do what they ask.
  const myReview = { author: person('me'), state: 'commented', at: '2026-01-05T10:00:00Z', commit: 'head-sha' }
  const sections = classify(facts({
    pulls: [
      pullFact({ number: 1, reviews: [myReview], requests: [userRequest('me', 'approver')] }),
      pullFact({ number: 2, reviews: [myReview], requests: [userRequest('me', 'tester')] }),
      pullFact({ number: 3, reviews: [myReview], requests: [userRequest('me', 'reviewer')] }),
      pullFact({ number: 4, reviews: [myReview], requests: [userRequest('me', 'approver', 'accepted')] }),
    ],
  }), SETTINGS, NOW)
  assert.deepEqual(reasons(sections), {
    review: ['acme/app#1 review-requested', 'acme/app#2 review-requested'],
    rereview: ['acme/app#3 re-review-requested'],
  })
  assert.deepEqual(sections.review.map((item) => item.reasonDetail), ['direct approval request', 'direct test request'])
})

test('a team the adapter marks as mine counts even without a slug or name; display never replaces a rule field', () => {
  const team = { role: 'reviewer', reviewer: { type: 'team', slug: '', name: null, member: true }, state: 'pending' }
  const sections = classify(facts({
    pulls: [pullFact({ requests: [team], display: { draft: 'wip', url: 'https://elsewhere.example', mergeable: 'MERGEABLE' } })],
  }), SETTINGS, NOW)
  assert.deepEqual(reasons(sections), { review: ['acme/app#1 team-review-requested'] })
  const [item] = sections.review
  assert.deepEqual(item.waitingOn, ['team:team'])
  assert.equal(item.draft, false)
  assert.equal(item.url, 'https://forge.example/acme/app/pull/1')
  assert.equal(item.mergeable, 'MERGEABLE')
})

test('pull request rows, mentions included, carry draft, the review verdict and merge blockers for the pills; issue rows do not', () => {
  const bare = mentionFact(10, 'pull')
  delete bare.draft
  delete bare.approved
  delete bare.mergeability
  const sections = classify(facts({
    pulls: [pullFact({ author: person('me'), approved: true, mergeability: { blockers: ['conflict', 'policy'], unknown: ['checks'] } })],
    mentions: [
      mentionFact(7, 'pull', { draft: true, approved: false, mergeability: { blockers: ['approvals'], unknown: [] } }),
      mentionFact(8, 'pull', {}),
      mentionFact(9, 'issue', {}),
      bare,
    ],
  }), SETTINGS, NOW)
  const rows = Object.fromEntries(Object.values(sections).flat().map((item) => [item.number, item]))
  const pills = (row) => [row.draft, row.approved, row.mergeBlockers]
  assert.deepEqual(pills(rows[1]), [false, true, ['conflict', 'policy']])
  assert.deepEqual(pills(rows[7]), [true, false, ['approvals']], 'a mentioned draft says so')
  assert.deepEqual(pills(rows[8]), [false, null, null], 'a mention without the pull request\'s state is no draft and its verdict unknown, as a pull request row')
  assert.deepEqual(pills(rows[10]), [false, null, null], 'a fact that leaves them out says the same, not a crash')
  assert.ok(!('draft' in rows[9]) && !('approved' in rows[9]) && !('mergeBlockers' in rows[9]), 'an issue has no pill fields')
})

test('a bot\'s comment on my pull request is neither feedback nor my reply, whatever the bot-reviews setting', () => {
  const mine = (number, comments) => pullFact({ number, author: person('me'), comments, mergeability: { blockers: [], unknown: ['policy'] } })
  const pulls = [
    // A person's comment after my reply is feedback.
    mine(1, [comment('me', '2026-01-06T10:00:00Z'), comment('bob', '2026-01-06T11:00:00Z')]),
    // A bot's comment after my reply (a CI notice on every push) is not.
    mine(2, [comment('me', '2026-01-06T10:00:00Z'), comment('ci-bot', '2026-01-06T11:00:00Z', true)]),
    // A person's comment, then a bot's: the CI notice does not answer the person.
    mine(3, [comment('bob', '2026-01-06T11:00:00Z'), comment('ci-bot', '2026-01-06T12:00:00Z', true)]),
  ]
  for (const includeBotReviews of [false, true]) {
    const sections = classify(facts({ pulls }), { ...SETTINGS, includeBotReviews }, NOW)
    assert.deepEqual(reasons(sections), { feedback: ['acme/app#1 review-feedback', 'acme/app#3 review-feedback'] }, `includeBotReviews ${includeBotReviews}`)
    assert.equal(sections.feedback.find((item) => item.number === 3).lastActivity.at, '2026-01-06T11:00:00Z', 'an ignored bot comment is not the last activity')
  }
})

test('a bot\'s comment-only review on my pull request is not feedback, whatever the bot-reviews setting; its requested changes are while bot reviews aren\'t mine', () => {
  const review = (login, state, at, isBot = true) => ({ author: { login, isBot }, state, at, commit: 'head-sha' })
  const mine = (number, fields) => pullFact({ number, author: person('me'), mergeability: { blockers: [], unknown: ['policy'] }, ...fields })
  const pulls = [
    // A person's comment-only review after my reply is feedback.
    mine(1, { comments: [comment('me', '2026-01-06T10:00:00Z')], reviews: [review('bob', 'commented', '2026-01-06T11:00:00Z', false)] }),
    // A bot's comment-only review after my reply asks nothing of me, like its comment.
    mine(2, { comments: [comment('me', '2026-01-06T10:00:00Z')], reviews: [review('review-app', 'commented', '2026-01-06T11:00:00Z')] }),
    // A person's comment, then a bot's comment-only review: the bot does not answer the person.
    mine(3, { comments: [comment('bob', '2026-01-06T11:00:00Z')], reviews: [review('review-app', 'commented', '2026-01-06T12:00:00Z')] }),
    // A bot's request for changes is a verdict: still feedback when bot reviews are not mine.
    mine(4, { comments: [comment('me', '2026-01-06T10:00:00Z')], reviews: [review('review-app', 'changes-requested', '2026-01-06T11:00:00Z')] }),
    // A bot's approval creates no feedback task, as a person's doesn't.
    mine(5, { comments: [comment('me', '2026-01-06T10:00:00Z')], reviews: [review('review-app', 'approved', '2026-01-06T11:00:00Z')] }),
    // A bot named in meLogins reviews as me: my reply, after the person's comment.
    mine(6, { comments: [comment('bob', '2026-01-06T11:00:00Z')], reviews: [review('my-agent', 'commented', '2026-01-06T12:00:00Z')] }),
    // A person's review, then a bot's: the person's is the last activity.
    mine(7, { comments: [comment('me', '2026-01-06T10:00:00Z')], reviews: [review('bob', 'commented', '2026-01-06T11:00:00Z', false), review('review-app', 'commented', '2026-01-06T12:00:00Z')] }),
  ]
  const settings = { ...SETTINGS, me: ['me', 'my-agent'] }
  const off = classify(facts({ pulls }), settings, NOW)
  assert.deepEqual(reasons(off), { feedback: ['acme/app#1 review-feedback', 'acme/app#3 review-feedback', 'acme/app#4 review-feedback', 'acme/app#7 review-feedback'] })
  assert.equal(off.feedback.find((item) => item.number === 3).lastActivity.at, '2026-01-06T11:00:00Z', 'an ignored bot review is not the last activity')
  assert.deepEqual(off.feedback.find((item) => item.number === 7).lastActivity, { kind: 'review', author: 'bob', at: '2026-01-06T11:00:00Z', mine: false })
  // Counted as mine, a bot's review of any kind is my last action.
  const on = classify(facts({ pulls }), { ...settings, includeBotReviews: true }, NOW)
  assert.deepEqual(reasons(on), { feedback: ['acme/app#1 review-feedback'] })
})

test('a review request names a bot\'s first pass, even one that only commented, while the bot\'s review is not mine', () => {
  const pulls = [pullFact({ requests: [userRequest('me')], reviews: [{ author: { login: 'review-app', isBot: true }, state: 'commented', at: '2026-01-06T11:00:00Z', commit: 'head-sha' }] })]
  const [row] = classify(facts({ pulls }), SETTINGS, NOW).review
  assert.equal(row.reasonDetail, 'direct review request; first pass by review-app (COMMENTED review)')
  assert.equal(row.lastActivity, null, 'the bot\'s review is no activity')
})

test('a bot\'s comment on a mention is neither somebody\'s activity nor my reply, unless the bot is one of my logins', () => {
  const mentions = [
    // My reply, then a bot's comment (a CI notice): answered.
    mentionFact(1, 'issue', { comments: [comment('me', '2026-01-06T10:00:00Z'), comment('ci-bot', '2026-01-06T11:00:00Z', true)] }),
    // My reply, a person's comment, then a bot's: the person's comment is the latest activity.
    mentionFact(2, 'pull', { comments: [comment('me', '2026-01-06T10:00:00Z'), comment('bob', '2026-01-06T11:00:00Z'), comment('ci-bot', '2026-01-06T12:00:00Z', true)] }),
    // My own issue with only a bot's comment: nobody else is waiting for me.
    mentionFact(3, 'issue', { author: person('me'), comments: [comment('ci-bot', '2026-01-06T11:00:00Z', true)] }),
    // No reply yet, only a bot's comment: the mention still waits, and the bot is no activity.
    mentionFact(4, 'issue', { comments: [comment('ci-bot', '2026-01-06T11:00:00Z', true)] }),
    // A person's comment, then a reply by a bot that is one of my logins: answered.
    mentionFact(5, 'issue', { comments: [comment('bob', '2026-01-06T10:00:00Z'), comment('helper-bot', '2026-01-06T11:00:00Z', true)] }),
  ]
  const sections = classify(facts({ mentions }), { ...SETTINGS, me: ['me', 'helper-bot'] }, NOW)
  assert.deepEqual(reasons(sections), { respond: ['acme/app#2 mentioned', 'acme/app#4 mentioned'] })
  const row = (number) => sections.respond.find((item) => item.number === number)
  assert.equal(row(2).lastActivity.at, '2026-01-06T11:00:00Z', 'an ignored bot comment is not the last activity')
  assert.equal(row(2).reasonDetail, 'you were @-mentioned; the latest comment is newer than your reply (2026-01-06T11:00:00Z)')
  assert.equal(row(4).reasonDetail, 'you were @-mentioned and have not replied yet')
  assert.equal(row(4).lastActivity, null)
})

test('a bot\'s comment that @-mentions me asks me as a person\'s would, after my reply and on my own issue', () => {
  const backport = (at) => comment('backport-bot', at, true, '@me the backport to release-1.2 failed, please resolve')
  const mentions = [
    mentionFact(1, 'issue', { comments: [comment('me', '2026-01-06T10:00:00Z'), backport('2026-01-06T11:00:00Z')] }),
    mentionFact(2, 'pull', { author: person('me'), comments: [backport('2026-01-06T11:00:00Z')] }),
    // Mentioning me in code is no mention, as for a person.
    mentionFact(3, 'issue', { comments: [comment('me', '2026-01-06T10:00:00Z'), comment('ci-bot', '2026-01-06T11:00:00Z', true, 'Run `notify @me` to subscribe')] }),
  ]
  const sections = classify(facts({ mentions }), SETTINGS, NOW)
  assert.deepEqual(reasons(sections), { respond: ['acme/app#2 mentioned', 'acme/app#1 mentioned'] })
  assert.equal(sections.respond.find((item) => item.number === 1).lastActivity.at, '2026-01-06T11:00:00Z')
})
