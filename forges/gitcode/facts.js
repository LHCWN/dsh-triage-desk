/**
 * Triage Desk — GitCode answers into the classifier's facts (shapes in
 * `../../classify.js`). Only identity fields are copied: GitCode user objects
 * can carry `email`, which never reaches a fact.
 */

import { parseSlug } from './slug.js'

/**
 * The zone of a GitCode time sent without one: every time recorded with a
 * zone carries `+08:00` (#70, `test/gitcode-fixtures.test.js`).
 */
const GITCODE_ZONE = '+08:00'
const GITCODE_OFFSET_MS = 8 * 3_600_000

/**
 * A GitCode time as UTC ISO, or null. GitCode sends `2026-11-30T23:05:59+08:00`
 * (with milliseconds on some objects) and `""` when unset. An ISO date and
 * time without a zone (`2026-11-30T23:05:59`, or with a space) is read in
 * GitCode's `+08:00`; other formats without a zone (`11/26/26, 2:08 PM` on
 * organizations) are not guessed.
 */
export function utcIso(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  const local = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)$/.exec(text)
  if (local !== null) return utcIso(`${local[1]}T${local[2]}${GITCODE_ZONE}`)
  if (!/(?:Z|[+-]\d\d:?\d\d)$/.test(text)) return null
  const at = Date.parse(text)
  return Number.isNaN(at) ? null : new Date(at).toISOString()
}

/**
 * `ms` (milliseconds since the epoch) as GitCode writes a time:
 * `yyyy-MM-ddTHH:mm:ss+08:00`, the format `/notifications` documents for
 * `since`.
 */
export function gitcodeTime(ms) {
  return `${new Date(ms + GITCODE_OFFSET_MS).toISOString().slice(0, 19)}${GITCODE_ZONE}`
}

/**
 * The opaque ID of a GitCode item: the kind is part of it, since GitCode
 * numbers pull requests and issues separately, so a mention matches the row
 * of its item (`forges/contract.js`).
 */
const itemId = (kind, slug, number) => `gitcode:${kind === 'pull' ? 'pr' : 'issue'}:${slug}#${number}`

/** The login of a GitCode user object, or null. */
export const loginOf = (user) => (user !== null && typeof user === 'object' && typeof user.login === 'string' && user.login !== '' ? user.login : null)

/**
 * Whether a GitCode account is a bot. GitCode has no bot flag (#70): bot
 * logins mostly contain `bot` or `robot` as a word between separators
 * (`ci-bot-a`, `robot-c`, `cann_robot`), and some bots without one show a
 * `（机器人）` ("robot") suffix in their display name. True for those, else
 * null (unknown), never false: a person whose login merely ends in `bot`
 * (`talbot`) stays a person.
 */
export function botFlag(user) {
  const login = loginOf(user) || ''
  const name = user && typeof user.name === 'string' ? user.name : ''
  return /(?:^|[-_.])(?:ro)?bots?(?:$|[-_.\d])/i.test(login) || /[(（]\s*机器人\s*[)）]\s*$/.test(name) ? true : null
}

/** A row author: identity only, with the bot flag GitCode lets us tell (`botFlag`). */
function person(user) {
  return {
    login: loginOf(user) || 'unknown',
    name: user && typeof user.name === 'string' && user.name !== '' ? user.name : null,
    isBot: botFlag(user),
    avatarUrl: null,
  }
}

/** Labels as `{ name, color }`, the color without its `#`. */
const labelsOf = (labels) => (Array.isArray(labels) ? labels : []).filter((label) => label && typeof label.name === 'string')
  .map((label) => ({ name: label.name, color: typeof label.color === 'string' ? label.color.replace(/^#/, '') : null }))
/** The logins of a list of user objects. */
const loginsOf = (people) => (Array.isArray(people) ? people : []).map(loginOf).filter((login) => login !== null)

/**
 * The repository of a pull request: the target repository's `full_path`
 * (list rows; it keeps nested owners), else the path of its `html_url`
 * before `/merge_requests/<n>`, whatever the host. `full_name` is not used:
 * on some objects it is a display name (`CANN / cann-local-lm`, #70).
 */
export function pullRepo(pull) {
  const fullPath = pull && pull.base && pull.base.repo && pull.base.repo.full_path
  const fromPath = parseSlug(fullPath)
  if (fromPath !== null) return fromPath
  if (typeof pull.html_url !== 'string') return null
  try {
    const match = /^\/(.+?)\/(?:merge_requests|pulls?)\/\d+(?:\/|$)/.exec(new URL(pull.html_url).pathname)
    return match === null ? null : parseSlug(decodeURIComponent(match[1]))
  } catch {
    return null
  }
}

/**
 * A pull request's or issue's number: GitCode sends pull request numbers as
 * numbers, but issue numbers as strings (#70), so a numeric string is
 * accepted too. Null otherwise.
 */
export function numberOf(row) {
  if (Number.isInteger(row.number)) return row.number
  return typeof row.number === 'string' && /^\d+$/.test(row.number) ? Number(row.number) : null
}

/**
 * The request roles of a pull request detail, each person with the state
 * of their `accept` flag. GitCode names three role lists: `assignees`
 * (reviewers on the web page), `approval_reviewers` (approvers, also with
 * `accept_status`) and `testers`. List rows leave them empty (#70), so only
 * a detail read has them.
 */
const ROLE_LISTS = [['assignees', 'assignee'], ['approval_reviewers', 'approver'], ['testers', 'tester']]

function detailRequests(detail) {
  const requests = []
  for (const [field, role] of ROLE_LISTS) {
    for (const entry of Array.isArray(detail[field]) ? detail[field] : []) {
      const login = loginOf(entry)
      if (login === null) continue
      const state = entry.accept === true ? 'accepted' : entry.accept === false ? 'pending' : null
      requests.push({ role, reviewer: { type: 'user', login }, state })
    }
  }
  return requests
}

/** The requests of a detail read that name the viewer (`isMe(login)`). */
const viewerRequests = (detail, isMe) => detailRequests(detail).filter((request) => isMe(request.reviewer.login))

/**
 * Whether a detail read names the viewer (`isMe(login)`) in at least one
 * role and the viewer accepted every role that names them: GitCode asks
 * nothing more of them, so only what followed the acceptance can ask for
 * another look (`./scan.js` reads it).
 */
export function viewerAccepted(detail, isMe) {
  const mine = viewerRequests(detail, isMe)
  return mine.length > 0 && mine.every((request) => request.state === 'accepted')
}

/** Whether a detail read names the viewer (`isMe(login)`) in at least one role, accepted or not. */
export const namesViewer = (detail, isMe) => viewerRequests(detail, isMe).length > 0

/** The roles a detail read names the viewer (`isMe(login)`) in, each as `role:state` (`accepted`, `pending` or `null`). */
export const viewerRoles = (detail, isMe) => viewerRequests(detail, isMe).map((request) => `${request.role}:${request.state}`)

/**
 * The state of the viewer's review of a pull request they accepted:
 * `changes-requested` when an approval of theirs reads rejected
 * (`accept_status`; whether GitCode keeps `accept` true then is to be
 * confirmed, #84), else `approved`.
 */
export function viewerReviewState(detail, isMe) {
  const rejected = (Array.isArray(detail.approval_reviewers) ? detail.approval_reviewers : [])
    .some((entry) => isMe(loginOf(entry) || '') && typeof entry.accept_status === 'string' && /reject/i.test(entry.accept_status))
  return rejected ? 'changes-requested' : 'approved'
}

/**
 * The merge gates of `mergeable_state` (detail reads only, #70) as the
 * classifier's gate names. Every field ending in `_passed` is a gate: one
 * GitCode adds later counts as `policy`, so it blocks instead of being
 * ignored.
 */
const GATES = Object.freeze({
  conflict_passed: 'conflict',
  branch_missing_passed: 'missing-branch',
  non_ff_passed: 'behind',
  mr_state_passed: 'policy',
  work_in_progress_passed: 'draft',
  resolve_discussion_passed: 'discussions',
  ci_state_passed: 'checks',
  approval_reviewers_required_passed: 'approvals',
  approval_approvers_required_passed: 'approvals',
  approval_testers_required_passed: 'approvals',
  all_depend_merge_request_merged_passed: 'dependencies',
  // "Disable merge by self": `status_without_user_auth` leaves it out (#84:
  // the author's own pull request read `merge_by_self_passed: false` with
  // the verdict true), so it is read as a gate of its own: false blocks.
  merge_by_self_passed: 'policy',
})
/**
 * Gates about the viewer, not the pull request: `merged_by_user_passed` is
 * false whenever the viewer lacks push permission (#70), so it never blocks.
 */
const VIEWER_GATES = Object.freeze(['merged_by_user_passed'])
const APPROVAL_GATES = Object.freeze(Object.keys(GATES).filter((gate) => GATES[gate] === 'approvals'))
const isObject = (value) => value !== null && typeof value === 'object'

/**
 * A detail read's `mergeable_state` as `{ blockers, unknown }`. Fails closed:
 * a gate that is false blocks, one that is missing or not a boolean is
 * unknown, and so is the whole state when the detail has none. The pull
 * request's own verdict is `status_without_user_auth` (every gate but the
 * viewer's, #70); `can_merge_check` follows the viewer's verdict, so it
 * counts only where the viewer may merge (`merged_by_user_passed`).
 */
export function mergeabilityOf(detail) {
  const state = isObject(detail) ? detail.mergeable_state : null
  if (!isObject(state)) return { blockers: [], unknown: ['policy'] }
  const blockers = new Set()
  const unknown = new Set()
  for (const [gate, name] of Object.entries(GATES)) if (!(gate in state)) unknown.add(name)
  for (const [key, value] of Object.entries(state)) {
    if (!key.endsWith('_passed') || VIEWER_GATES.includes(key)) continue
    const name = GATES[key] || 'policy'
    if (value === false) blockers.add(name)
    else if (value !== true) unknown.add(name)
  }
  const verdict = (value) => {
    if (value === false && blockers.size === 0) blockers.add('policy')
    else if (typeof value !== 'boolean') unknown.add('policy')
  }
  verdict(state.status_without_user_auth)
  if (state.merged_by_user_passed === true) verdict(detail.can_merge_check)
  return { blockers: [...blockers], unknown: [...unknown].filter((name) => !blockers.has(name)) }
}

/**
 * The review verdict of a detail read: not approved while an approval gate
 * fails, approved once every one passes where the repository requires
 * approvals, else unknown.
 * @returns {import('../../classify.js').Tri}
 */
function approvedOf(detail) {
  const state = isObject(detail) ? detail.mergeable_state : null
  if (!isObject(state)) return null
  if (APPROVAL_GATES.some((gate) => state[gate] === false)) return false
  const required = isObject(state.merge_request_switch) && Number(state.merge_request_switch.approval_required_reviewers_count) > 0
  return required && APPROVAL_GATES.every((gate) => state[gate] === true) ? true : null
}

/** GitCode Actions run statuses (upper case, no `conclusion`, #70) as check states; `IGNORED` is a skipped run. */
const RUN_STATES = Object.freeze({ COMPLETED: 'success', FAILED: 'failure', CANCELED: 'failure', RUNNING: 'pending', PAUSED: 'pending', IGNORED: 'skipped' })
/** Which of two runs is newer: by start time (epoch milliseconds, #70), then run number, either sent as a number or a string. */
const newer = (a, b) => (Number(a.start_time) || 0) - (Number(b.start_time) || 0) || (Number(a.run_number) || 0) - (Number(b.run_number) || 0)

/**
 * CI on `headSha` from a pull request's pipeline runs
 * (`actions/runs?pull_request_id=N`): each workflow's latest run on that
 * commit counts, so a re-run replaces a failed one. No run on the head is
 * `none`, never success. `complete` is false when runs were left unread; a
 * result that would then be green is `unknown`. A status GitCode does not
 * document is unknown too.
 * @returns {import('../../classify.js').Checks}
 */
export function checksOf(runs, headSha, complete) {
  const latest = new Map()
  for (const run of runs) {
    if (!isObject(run) || run.head_sha !== headSha) continue
    const key = run.workflow_id || run.workflow_name || run.workflow_run_id
    const previous = latest.get(key)
    if (previous === undefined || newer(run, previous) > 0) latest.set(key, run)
  }
  const failing = []
  let pending = 0
  let unknown = 0
  let passed = 0
  for (const run of latest.values()) {
    const state = RUN_STATES[run.status]
    if (state === 'failure') failing.push({ name: typeof run.workflow_name === 'string' && run.workflow_name !== '' ? run.workflow_name : 'pipeline', url: null })
    else if (state === 'pending') pending += 1
    else if (state === 'success') passed += 1
    else if (state === undefined) unknown += 1
  }
  let state = failing.length > 0 ? 'failure' : pending > 0 ? 'pending' : unknown > 0 ? 'unknown' : passed > 0 ? 'success' : 'none'
  if (!complete && (state === 'success' || state === 'none')) state = 'unknown'
  return { state, failing, pending, total: latest.size, truncated: !complete }
}

/**
 * A pull request comment as a `Comment`. Ordered by `created_at`: bots edit
 * their comments later (#70). GitCode's replies are discussions, not a
 * comment answering a login, so `replyTo` is null.
 * @returns {import('../../classify.js').Comment | null}
 */
export function commentFact(comment) {
  if (!isObject(comment)) return null
  const login = loginOf(comment.user)
  return {
    author: login === null ? null : { login, isBot: botFlag(comment.user) },
    at: utcIso(comment.created_at),
    body: typeof comment.body === 'string' ? comment.body : null,
    replyTo: null,
  }
}

/** An @-mention of anyone in a comment, outside code (`mentions`). */
const MENTION = /(?:^|[^\w-])@[\w-]/
/** Whether a comment body @-mentions anyone outside fenced and inline code (`@Override`). */
const mentions = (body) => typeof body === 'string' && MENTION.test(body.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, ' ').replace(/`[^`\n]*`/g, ' '))

/**
 * A pull request's comments (`rows`, any order) as `Comment`s, each thread
 * flattened: a comment's `reply` list holds the replies of its thread (#74,
 * `pull-comments-reply`), which GitCode does not list on their own. A reply
 * answers the comment before it in the thread (`replyTo`), as GitCode shows
 * a thread. A top-level comment of the pull request's `author` (if given) that
 * @-mentions no one answers the viewer: authors answer a review with a new
 * comment rather than inside the reviewer's thread (issue 84,
 * `pull-comments-top-level-reply`), and such a comment names no one it
 * answers; one that mentions someone answers them (the classifier reads a
 * mention of the viewer itself). The classifier counts it only when it is
 * newer than the viewer's last action. The viewer's logins (`isMe`) are
 * spelled as `viewer`, so the classifier knows them in any case.
 * @returns {import('../../classify.js').Comment[]}
 */
export function threadComments(rows, isMe, viewer, author) {
  const fact = (row) => {
    const comment = commentFact(row)
    return comment !== null && comment.author !== null && isMe(comment.author.login) ? { ...comment, author: { ...comment.author, login: viewer } } : comment
  }
  const answering = typeof author === 'string' && !isMe(author) ? author.toLowerCase() : null
  const comments = []
  for (const row of rows) {
    const first = fact(row)
    if (first === null) continue
    const answers = first.author !== null && first.author.login.toLowerCase() === answering && !mentions(first.body)
    comments.push(answers ? { ...first, replyTo: viewer } : first)
    const replies = (Array.isArray(row.reply) ? row.reply : []).map(fact).filter((reply) => reply !== null)
      .sort((a, b) => (a.at || '').localeCompare(b.at || ''))
    let previous = first
    for (const reply of replies) {
      comments.push({ ...reply, replyTo: previous.author && previous.author.login })
      previous = reply
    }
  }
  return comments
}

/** A push in a pull request's log: "added N commit(s)" (#74). An "update merge request" entry is a new virtual merge, which GitCode also logs without a push (`/compile`, a target-branch change). */
const PUSH = /^added \d+ commits?\b/i
/**
 * An acceptance, logged by the person who accepted: "Review Gate : pass",
 * "Approval Gate : pass" (#74; an assignee's too, #84) and a tester's "Test
 * Gate : pass" (#84). Any other gate is not the viewer's acceptance.
 */
const ACCEPTANCE = /^\s*(?:review|approval|test) gate\s*:\s*pass\s*$/i
/**
 * A reset of acceptances, logged by whoever caused it and naming the people
 * reset: "Reset approvers: user-a" after a push that reset an assignee's
 * acceptance (issue 84), "Reset reviewers: …" and "Reset approvers: …" after a
 * target-branch change (#74), one entry per role list, naming logins (the
 * recorded viewer's display name differed from their login). Which word
 * stands for which role is not known: the reset of an assignee read
 * "approvers".
 */
const RESET = /^\s*reset (\w+)\s*:(.*)$/is
/** The newest of UTC ISO times (they order as text), skipping nulls; null for none. */
export const latestIso = (...times) => times.reduce((newest, at) => (at !== null && at !== undefined && (newest === null || at > newest) ? at : newest), null)

/** How long after a logged push the virtual merges GitCode logs with it can come. */
const PUSH_MERGES_MS = 60_000
/** The short ID of the newest commit a push entry names (its first `<li>`). */
const PUSHED_COMMIT = /<li>\s*([0-9a-f]{7,40})\b/i

/**
 * What a pull request's log (`operate_logs` entries) says for a re-review,
 * each time UTC ISO or null: `pushedAt`, the newest push by someone other
 * than the viewer (`isMe`), `pushedSha`, the newest commit that push named,
 * `merges`, the times of every `commit` entry by someone else (a push GitCode
 * logs only as a new virtual merge is one of these), `acceptedAt`, the
 * viewer's newest acceptance, `resetAt`, the newest reset naming the
 * viewer, and `resets`, every such reset as `{ at, list }` (the list word it
 * named, lower case). `since` is the facts of the pages read before (newer
 * entries), which these add to.
 */
export function logFacts(entries, isMe, since = { pushedAt: null, pushedSha: null, merges: [], acceptedAt: null, resetAt: null, resets: [] }) {
  let { pushedAt, pushedSha, acceptedAt, resetAt } = since
  const merges = [...since.merges]
  const resets = [...since.resets]
  for (const entry of entries) {
    if (!isObject(entry) || typeof entry.content !== 'string') continue
    const at = utcIso(entry.created_at)
    const login = loginOf(entry.user)
    const mine = login !== null && isMe(login)
    if (entry.action === 'commit' && !mine) {
      if (at !== null) merges.push(at)
      if (PUSH.test(entry.content) && latestIso(pushedAt, at) !== pushedAt) {
        pushedAt = at
        const named = PUSHED_COMMIT.exec(entry.content)
        pushedSha = named === null ? null : named[1].toLowerCase()
      }
    }
    if (entry.action === 'mr_change' && mine && ACCEPTANCE.test(entry.content)) acceptedAt = latestIso(acceptedAt, at)
    const reset = entry.action === 'mr_change' ? RESET.exec(entry.content) : null
    if (reset !== null && reset[2].split(/[,;]/).map((name) => name.trim()).some((name) => name !== '' && isMe(name))) {
      resetAt = latestIso(resetAt, at)
      resets.push({ at, list: reset[1].toLowerCase() })
    }
  }
  return { pushedAt, pushedSha, merges, acceptedAt, resetAt, resets }
}

/**
 * When the head of a pull request at `headSha` became current, judged
 * against the viewer's review at `reviewAt`, from its log facts
 * (`logFacts`): the newest push, unless the head is not the commit that push
 * named. GitCode then logged the push only as one of the virtual merges
 * since (a force push, a rebase, #74), alongside those of `/compile` or a
 * target change: when all of them followed the review, the first does; when
 * none did, the push is older than the review; otherwise which one was the
 * push can't be told, and the answer is `undefined`.
 */
export function headTime(log, headSha, reviewAt) {
  const unnamed = log.pushedSha !== null && typeof headSha === 'string' && !headSha.toLowerCase().startsWith(log.pushedSha)
  // GitCode logs a virtual merge a second before and after each push (#74, `pull-operate-logs-reset`): those are the push's own.
  const ownUntil = unnamed ? Date.parse(log.pushedAt) + PUSH_MERGES_MS : 0
  const since = unnamed ? log.merges.filter((at) => Date.parse(at) > ownUntil) : []
  if (since.length === 0 || since.every((at) => at <= reviewAt)) return log.pushedAt
  return since.every((at) => at > reviewAt) ? since.reduce((first, at) => (at < first ? at : first)) : undefined
}

/**
 * A GitCode pull request as a `PullFact`. `row` is the `/user/pulls` row,
 * `detail` its detail read or null when that read failed, `roles` the
 * roles the listing scopes imply for the viewer, and `me` the viewer's logins.
 * `extra` adds what only the viewer's own pull requests read: `checks` (the
 * head commit's pipeline runs), `comments`, and `stale` (`{ gates, checks }`:
 * the gates or the checks are a previous read's, which may be out of date,
 * so they add an unknown gate and never make the pull request ready).
 *
 * When the detail names the viewer in a role, its `accept` flags decide: a
 * role the viewer already accepted is closed. When it names the viewer
 * nowhere, or was not read, the scope's role is added with an unknown state,
 * so the row is shown rather than lost (`./scan.js` maps each scope to the
 * role it was measured to list).
 *
 * For a review request the viewer accepted, `extra` adds what followed the
 * acceptance (`./scan.js`): `reviews` (the viewer's last action as one
 * review), `headAt` (the newest push) and `comments`; or `unconfirmed`, when
 * those reads failed, which makes the viewer's accepted roles unknown, so the
 * row is shown under review rather than lost. `reset` adds the same for a
 * request whose author pushed after the viewer accepted: GitCode then resets
 * the acceptance (issue 84), but the viewer did review it, so their pending
 * roles count as accepted and the push asks for a re-review, as a push after
 * a GitHub review does.
 * @returns {import('../../classify.js').PullFact | null}
 */
export function pullFact(row, detail, roles, me, extra = {}) {
  const repo = pullRepo(row)
  const number = numberOf(row)
  if (repo === null || number === null || typeof row.html_url !== 'string') return null
  const stale = extra.stale || {}
  // A previous read's detail serves the gates and roles only; the fresh row shows the rest.
  const source = detail !== null && !stale.gates ? detail : row
  // The viewer's roles are spelled as `me[0]`: GitCode logins compare without
  // case, the classifier's do not. Unconfirmed, an accepted one is unknown;
  // reset by a push, a pending one is accepted.
  const mine = (login) => me.some((each) => each.toLowerCase() === login.toLowerCase())
  const stateOf = (state) => (extra.unconfirmed && state === 'accepted' ? null : extra.reset && state === 'pending' ? 'accepted' : state)
  const requests = (detail === null ? [] : detailRequests(detail)).map((request) => (!mine(request.reviewer.login) ? request : {
    ...request,
    reviewer: { ...request.reviewer, login: me[0] },
    state: stateOf(request.state),
  }))
  const named = requests.some((request) => request.reviewer.login === me[0])
  if (!named) for (const role of roles) requests.push({ role, reviewer: { type: 'user', login: me[0] }, state: null })
  const head = source.head || row.head || {}
  // The list row's `mergeable` can be stale (#70): gates come from the detail only.
  const { blockers, unknown } = mergeabilityOf(detail)
  if (stale.gates) unknown.push('policy')
  if (stale.checks) unknown.push('checks')
  return {
    id: itemId('pull', repo.slug, number),
    repo: repo.slug,
    number,
    title: typeof source.title === 'string' ? source.title : '',
    url: row.html_url,
    author: person(source.user || row.user),
    createdAt: utcIso(source.created_at),
    updatedAt: utcIso(source.updated_at),
    draft: typeof source.draft === 'boolean' ? source.draft : null,
    headRef: typeof head.ref === 'string' ? head.ref : null,
    headSha: typeof head.sha === 'string' ? head.sha : (row.diff_refs && typeof row.diff_refs.head_sha === 'string' ? row.diff_refs.head_sha : null),
    // Not in the list row or the detail read: the push log's, for review requests the viewer accepted.
    headAt: extra.headAt || null,
    approved: approvedOf(detail),
    requests,
    // GitCode has no reviews list (#70: `/pulls/{n}/reviews` is a 404): the
    // viewer's acceptance and comments stand in for their review.
    reviews: extra.reviews || [],
    comments: extra.comments || [],
    mergeability: { blockers, unknown: [...new Set(unknown)] },
    checks: extra.checks || { state: 'unknown', failing: [], pending: 0, total: 0, truncated: false },
    labels: labelsOf(source.labels),
    assignees: loginsOf(source.assignees),
    display: {},
  }
}

/** The longest notification text kept as a row title. */
const MAX_TEXT = 200
/** The named entities GitCode's message texts are known to use, plus the XML ones. */
const ENTITIES = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' })

/**
 * GitCode's HTML message text (`/notifications` `content`: "may contain
 * HTML") as one line of plain text, at most `MAX_TEXT` characters. Script and
 * style blocks are dropped with their contents, other tags leave a space,
 * known and numeric entities are decoded once (so `&lt;b&gt;` stays the text
 * `<b>`), and control characters and runs of white space become one space.
 * The result is text for a row title, never markup.
 */
export function plainText(html) {
  if (typeof html !== 'string') return ''
  const decode = (whole, name) => {
    if (name[0] !== '#') return Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()] : whole
    const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole
  }
  const text = html.slice(0, 20_000)
    // A tag the length bound cut in half.
    .replace(/<[^>]*$/, ' ')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, decode)
    .replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ')
    .trim()
  // Cut by code points, so no character is split in half.
  const chars = Array.from(text)
  return chars.length > MAX_TEXT ? `${chars.slice(0, MAX_TEXT - 1).join('').trimEnd()}…` : text
}

/**
 * The repository of an issue row: its `html_url`, through the adapter's own
 * link parser `parseUrl`, which keeps nested owners; `repository.full_name`
 * only when the link says nothing (on repository objects it is the path, but
 * on organization lists a display name, #70).
 */
function issueLink(row, parseUrl) {
  const link = typeof row.html_url === 'string' ? parseUrl(row.html_url) : null
  if (link !== null) return link.kind === 'issue' ? link : null
  const repo = parseSlug(row.repository && row.repository.full_name)
  return repo === null ? null : { ...repo, number: '', kind: 'issue' }
}

/**
 * A `/user/issues` row as an `IssueFact`, or null when it is closed or
 * rejected, or has no repository, number or link. Any other `state` counts
 * as open, since the list asked for `state=open`. The row carries no
 * workflow state (`user-issues-assigned-sandbox` has no `issue_state`), so an
 * open issue in a "done" workflow state is listed (issue 94).
 * `parseUrl` is the adapter's link parser. The ID carries the kind
 * (`gitcode:issue:…`), so an issue never collides with the pull request of
 * the same number. Whether the viewer maintains the repository is not read.
 * @returns {import('../../classify.js').IssueFact | null}
 */
export function issueFact(row, parseUrl) {
  if (!isObject(row) || typeof row.html_url !== 'string' || row.state === 'closed' || row.state === 'rejected') return null
  const link = issueLink(row, parseUrl)
  const number = numberOf(row) ?? (link && link.number !== '' ? Number(link.number) : null)
  if (link === null || number === null) return null
  return {
    id: itemId('issue', link.slug, number),
    repo: link.slug,
    number,
    title: typeof row.title === 'string' ? row.title : '',
    url: row.html_url,
    author: person(row.user),
    createdAt: utcIso(row.created_at),
    updatedAt: utcIso(row.updated_at),
    labels: labelsOf(row.labels),
    assignees: loginsOf(row.assignees),
    viewerMaintains: null,
  }
}

/**
 * The pull request a `type=pull_request` notification is about, as `{ id,
 * repo, number, updatedAt }` (`repo` the link's `{ owner, name, slug }`,
 * `updatedAt` the notification's UTC ISO time or null), or null for another type or a link
 * that is no pull request. GitCode notifies each person a new pull request
 * names in a role, a tester too, whom no `/user/pulls` scope lists (#84).
 * The notification doesn't say why it was sent, so only a detail read tells
 * a request from other news (`./scan.js`).
 */
export function notifiedPull(entry, parseUrl) {
  if (!isObject(entry) || entry.type !== 'pull_request' || typeof entry.html_url !== 'string') return null
  const link = parseUrl(entry.html_url)
  if (link === null || link.kind !== 'pull') return null
  return { id: itemId('pull', link.slug, link.number), repo: { owner: link.owner, name: link.name, slug: link.slug }, number: Number(link.number), updatedAt: utcIso(entry.created_at) }
}

/**
 * A `type=mention` notification as a `MentionFact`, or null when it is read
 * (`unread: false`; one without the flag counts as unread) or its link is not
 * one of an issue or pull request on GitCode. A notification has no item
 * number or kind (#70): both come from `html_url` through the adapter's own
 * link parser `parseUrl`, which never reads IDs. The row's title is the
 * notification's text (`plainText`), or the item when it has none; its
 * author is the person who mentioned the viewer (`actor`); both times are the
 * notification's. The item's comments are not read: unread is unanswered
 * (`./scan.js`), so `comments` is empty.
 * @returns {import('../../classify.js').MentionFact | null}
 */
export function mentionFact(entry, parseUrl) {
  if (!isObject(entry) || typeof entry.html_url !== 'string' || entry.unread === false) return null
  const link = parseUrl(entry.html_url)
  if (link === null || link.kind === '' || link.number === '') return null
  const at = utcIso(entry.created_at)
  return {
    id: itemId(link.kind, link.slug, link.number),
    kind: link.kind,
    repo: link.slug,
    number: Number(link.number),
    title: plainText(entry.content) || `${link.slug}#${link.number}`,
    url: entry.html_url,
    author: person(entry.actor),
    createdAt: at,
    updatedAt: at,
    labels: [],
    assignees: [],
    comments: [],
    // A notification does not say how the pull request stands.
    draft: null,
    approved: null,
    mergeability: null,
    display: {},
  }
}
