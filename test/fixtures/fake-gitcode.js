/**
 * A fake GitCode API over the recorded answers in `test/fixtures/gitcode/`
 * (listed in its README), for the GitCode adapter's tests. It answers the
 * requests the adapter makes and rejects the ones GitCode would reject: a
 * wrong token (401, recorded body), an unknown `/user/pulls` scope (400,
 * recorded body), a missing `state=open`/sort, an unknown route.
 *
 * The recording account had no pull requests or review requests (#70), so
 * `/user/pulls` rows are recorded `/repos/{o}/{r}/pulls` rows, and the
 * details are recorded detail reads with the viewer (`me`) put into a role,
 * or made the author for `created_by_me`. Real `/user/pulls` rows look like
 * repository list rows (`user-pulls-roles-*`, #84). Each scope lists the role
 * it was measured to: `need_my_review` approval reviewers, `need_my_approve`
 * assignees. Comments and pipeline runs are recorded ones, served per pull
 * request.
 *
 * It had no assigned issues or mentions either: `/user/issues` rows are
 * recorded repository issue rows with the viewer assigned (`assignedIssue`),
 * and mention notifications follow the recorded entry shape with a link to
 * an issue or pull request (`mentionOf`), pull request notifications the
 * recorded `notifications-pull-request` entry (`notificationOf`).
 * `/user/issues` answers the recorded 400 for `state=progressing`, and
 * `/notifications` keeps the entries of the asked `type` and `state` created
 * since `since`, as documented.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ForgeError } from '../../forges/contract.js'
import { DEFAULT_HOST } from '../../forges/gitcode/api.js'

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'gitcode')
/** A recorded answer: `{ request, status, headers, body }`. */
export const recorded = (name) => JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), 'utf8'))

/** The token the fake accepts. Not a real token. */
export const FAKE_TOKEN = 'fake-gitcode-token-0000'
/** A credential the token lookup could find, holding `FAKE_TOKEN`. */
export const FAKE_CREDENTIAL = Object.freeze({ token: FAKE_TOKEN, host: 'gitcode.com', source: { variable: 'GC_TOKEN', where: 'process' }, fingerprint: 'fp' })
/** What the account's lookup resolves: `credential` (or null) and the host it is for. */
export const lookedUp = (credential, host = credential === null ? DEFAULT_HOST : credential.host) => ({ credential, host })
export const API = 'https://api.gitcode.com/api/v5'
/** The API version GitCode Actions is read from. */
const API_V8 = 'https://api.gitcode.com/api/v8'
const SCOPES = ['need_my_review', 'need_my_approve', 'assigned_to_me', 'created_by_me']
/** The paging headers, spelled as the recorded `/user/pulls` answer has them. */
const PAGING = (() => {
  const names = Object.keys(recorded('user-pulls-need_my_review').headers)
  const pick = (name) => {
    if (!names.includes(name)) throw new Error(`the recorded /user/pulls answer has no ${name} header`)
    return name
  }
  return { count: pick('total_count'), pages: pick('total_page') }
})()

const me = { id: '000000000000000000000001', login: 'me', name: 'me', html_url: 'https://gitcode.com/me' }
/** A person's or a bot's user object as comments carry it. */
export const commenter = (login, name = login) => ({ id: '0000000000000000000000ff', login, name, html_url: `https://gitcode.com/${login}` })

/** A copy of a recorded row or detail with the viewer as its author. */
export function byViewer(pull) {
  return { ...structuredClone(pull), user: { ...me } }
}

/** A recorded detail with the viewer added to `role` (`assignees`, `approval_reviewers`, `testers`). */
export function withViewer(detail, role, accept) {
  const copy = structuredClone(detail)
  const entry = { ...me, assignee: role === 'assignees', code_owner: false, accept }
  if (role === 'approval_reviewers') entry.accept_status = accept ? 'approved' : 'pending'
  copy[role] = [...(copy[role] || []), entry]
  return copy
}

const firstRow = (name) => recorded(name).body[0]
const rowFor = (name, number) => recorded(name).body.find((row) => row.number === number)

/**
 * The default review requests:
 * - openHiTLS/openhitls#1968, listed in `need_my_review`, the viewer a pending approval reviewer;
 * - openHiTLS/openhitls#1881, listed in `need_my_approve`, the viewer an assignee who already accepted,
 *   its log holding only that acceptance;
 * - atomgit-cli/cli#646, listed in both scopes, the detail naming the viewer in no role.
 */
export function reviewRequests() {
  return {
    rows: {
      need_my_review: [rowFor('repo-pulls', 646), firstRow('repo-pulls-roles-missing')],
      need_my_approve: [rowFor('repo-pulls', 646), firstRow('repo-pulls-stale-mergeable')],
    },
    details: {
      'openHiTLS/openhitls#1968': withViewer(recorded('pull-detail-approval-required').body, 'approval_reviewers', false),
      'openHiTLS/openhitls#1881': withViewer(recorded('pull-detail-conflict').body, 'assignees', true),
      'atomgit-cli/cli#646': recorded('pull-detail-open').body,
    },
    // The viewer's acceptance of #1881, after its last push.
    logs: { 'openHiTLS/openhitls#1881': acceptedLog().filter((entry) => entry.user.login === 'me' && entry.content === 'Review Gate : pass').slice(0, 1) },
  }
}

/**
 * The viewer's own pull requests (`created_by_me`):
 * - atomgit-cli/cli#646, every gate passing but the viewer's merge permission,
 *   its head commit's pipeline run passed;
 * - openHiTLS/openhitls#1881, listed as mergeable while the detail reports a
 *   conflict (#70), no pipeline run.
 * Neither has comments.
 */
export function myPulls() {
  const row646 = byViewer(rowFor('repo-pulls', 646))
  const row1881 = byViewer(firstRow('repo-pulls-stale-mergeable'))
  return {
    rows: { created_by_me: [row646, row1881] },
    details: {
      'atomgit-cli/cli#646': byViewer(recorded('pull-detail-open').body),
      'openHiTLS/openhitls#1881': byViewer(recorded('pull-detail-conflict').body),
    },
    runs: { 'atomgit-cli/cli#646': recorded('actions-runs-pull').body.workflow_runs },
    comments: {},
  }
}

/**
 * The viewer's pull requests over `rows` (`syntheticRow`s), each detail its
 * row with every gate passing and the viewer as author, its head commit with
 * one passed pipeline run and no comments.
 */
export function minePulls(rows) {
  const open = recorded('pull-detail-open').body
  const [run] = recorded('actions-runs-pull').body.workflow_runs
  const key = (row) => `${row.base.repo.full_path}#${row.number}`
  const mine = rows.map(byViewer)
  return {
    rows: { created_by_me: mine },
    details: Object.fromEntries(mine.map((row) => [key(row), { ...structuredClone(open), ...row, assignees: [], head: { ...open.head, sha: row.diff_refs.head_sha } }])),
    runs: Object.fromEntries(mine.map((row) => [key(row), [{ ...run, head_sha: row.diff_refs.head_sha, pull_request_id: String(row.number) }]])),
    comments: {},
  }
}

/** A list row in `repo` (a slug, owners may nest) numbered `number`, updated at `updatedAt`. */
export function syntheticRow(repo, number, updatedAt = '2026-11-20T10:00:00+08:00') {
  const row = structuredClone(rowFor('repo-pulls', 646))
  row.number = number
  row.id = 90_000_000 + number
  row.html_url = `https://gitcode.com/${repo}/merge_requests/${number}`
  row.base.repo.full_path = repo
  row.base.repo.full_name = repo
  row.updated_at = updatedAt
  row.diff_refs = { ...row.diff_refs, head_sha: String(number).padStart(40, '0') }
  return row
}

/**
 * Review requests over `rows` (`syntheticRow`s) listed for `scope`
 * (`need_my_approve`, which lists assignees): each detail is its row with
 * the viewer as a pending assignee.
 */
export function requestsOf(rows, scope = 'need_my_approve') {
  const details = Object.fromEntries(rows.map((row) => [`${row.base.repo.full_path}#${row.number}`, withViewer({ ...row, assignees: [] }, 'assignees', false)]))
  return { rows: { [scope]: rows }, details }
}

/** A recorded answer's JSON with the login `from` renamed `to`, in people and in log texts. */
const renameLogin = (value, from, to) => JSON.parse(JSON.stringify(value).replace(new RegExp(`(?<![\\w-])${from}(?![\\w-])`, 'g'), to))
/** A recorded answer's JSON with the placeholder `login` as the viewer (`me`). */
export const asViewer = (value, login = 'user-ca') => renameLogin(value, login, 'me')

/** A comment on a pull request as GitCode answers it, by `login` at `at`. */
export const commentOf = (id, login, at, body = '<redacted>', name = login) => ({
  id, discussion_id: String(id).padStart(40, '0'), comment_type: 'pr_comment', body, created_at: at, updated_at: at, user: commenter(login, name),
})

/** A reply in a thread as GitCode nests it (`pull-comments-reply`), by `login` at `at`. */
export const replyOf = (id, login, at, body = '<redacted>') => ({ id, body, created_at: at, updated_at: at, user: commenter(login) })

/** `comment` (`commentOf`) as an inline comment opening a thread that holds `replies` (`replyOf`); a reply leaves its `updated_at`. */
export const threadOf = (comment, ...replies) => ({ ...comment, comment_type: 'diff_comment', resolved: false, reply: replies })

/** The key of openHiTLS/openhitls#1120, the recorded pull request of `acceptedRequest`. */
export const ACCEPTED = 'openHiTLS/openhitls#1120'

/**
 * The recorded push log of openHiTLS/openhitls#1120 (`pull-operate-logs-reset`),
 * newest first, with user-ca as the viewer and the merge left out: the viewer
 * accepted as reviewer and approver at 14:31, a target-branch change reset both
 * at 15:04 (no new commit), the viewer accepted again at 17:01. The last push
 * was at 12:47:56 (+08:00).
 */
export const acceptedLog = () => asViewer(recorded('pull-operate-logs-reset').body).filter((entry) => entry.action !== 'merged')

/** A push log entry: `login` pushed `sha` at `at` (GitCode's "added N commit" text, #74). */
export function pushLog(at, sha, login = 'user-cb') {
  const entry = structuredClone(recorded('pull-operate-logs-reset').body.find((each) => /^added /.test(each.content)))
  return {
    ...entry,
    id: entry.id + 1_000 + Number.parseInt(sha.slice(0, 4), 16),
    content: `added 1 commit, force_push=false\n\n<ul><li>${sha.slice(0, 8)} - <redacted></li></ul>`,
    created_at: at,
    updated_at: at,
    user: { ...entry.user, name: login, login, nick_name: login, web_url: `https://gitcode.com/${login}` },
  }
}

/**
 * The recorded review thread (`pull-comments-reply`) on openHiTLS/openhitls#1120:
 * the viewer's inline comment at `at` and the author's reply at `replyAt`
 * (the reply left out without one), the author being user-cb.
 */
export function reviewThread({ at, replyAt, replyBody } = {}) {
  const [thread] = asViewer(recorded('pull-comments-reply').body)
  const author = renameLogin(thread.reply[0].user, 'user-cc', 'user-cb')
  return {
    ...thread,
    created_at: at || thread.created_at,
    reply: replyAt === undefined ? [] : [{ ...thread.reply[0], user: author, created_at: replyAt, updated_at: replyAt, ...(replyBody ? { body: replyBody } : {}) }],
  }
}

/**
 * openHiTLS/openhitls#1120 as a review request (`need_my_review`) the viewer
 * accepted in both roles, from the recorded detail (`pull-detail-accepted`)
 * reopened: its push log (`acceptedLog` unless `logs`), its `comments` (none
 * by default), `headSha` (the last recorded push's unless given) and `detail`
 * fields to change. `numbers` lists it again under other numbers, each with
 * the same log and comments.
 */
export function acceptedRequest({ logs = acceptedLog(), comments = [], headSha, detail = {}, numbers = [1120] } = {}) {
  const recordedDetail = asViewer(recorded('pull-detail-accepted').body)
  const head = headSha === undefined ? recordedDetail.head : { ...recordedDetail.head, sha: headSha }
  const open = { ...recordedDetail, state: 'open', merged_at: '', closed_at: '', merged_by: null, head, ...detail }
  const key = (number) => `openHiTLS/openhitls#${number}`
  const rows = numbers.map((number) => {
    const row = syntheticRow('openHiTLS/openhitls', number, open.updated_at)
    row.user = structuredClone(open.user)
    row.created_at = open.created_at
    row.diff_refs = { ...row.diff_refs, head_sha: open.head.sha }
    return row
  })
  const each = (value) => Object.fromEntries(numbers.map((number) => [key(number), typeof value === 'function' ? value(number) : value]))
  return { rows: { need_my_review: rows }, details: each((number) => ({ ...open, number })), logs: each(logs), comments: each(comments) }
}

/** The key of me/td-sandbox-a#6, the recorded pull request of `resetRequest`. */
export const RESET = 'me/td-sandbox-a#6'

/**
 * me/td-sandbox-a#6 as a review request (`need_my_approve`) whose author
 * pushed after the viewer accepted as its assignee (issue 84, sandbox): the
 * recorded detail with the acceptance reset (`pull-detail-role-assignee-reset`),
 * its log (`pull-operate-logs-reset-push` unless `logs`: the viewer's
 * acceptance at 18:48:02, the reset and the push at 19:16:19 and 19:16:20,
 * +08:00) and its comments (`pull-comments-top-level-reply` unless
 * `comments`: the viewer's at 18:49:40, the author's top-level answer at
 * 19:15:49). `detail` changes detail fields; the row follows its `updated_at`.
 */
export function resetRequest({ logs = recorded('pull-operate-logs-reset-push').body, comments = recorded('pull-comments-top-level-reply').body, detail = {} } = {}) {
  const open = { ...recorded('pull-detail-role-assignee-reset').body, ...detail }
  const row = { ...rowFor('user-pulls-roles-need_my_approve', open.number), updated_at: open.updated_at }
  return { rows: { need_my_approve: [row] }, details: { [RESET]: open }, logs: { [RESET]: logs }, comments: { [RESET]: comments } }
}

const firstIssue = () => recorded('repo-issues').body.find((row) => row.number === '79')

/**
 * A `/user/issues` row: the recorded repository issue (`repo-issues`, its
 * `number` a string) moved to `repo` (a slug, owners may nest) and `number`,
 * with the viewer assigned. `extra` overrides fields.
 */
export function assignedIssue(repo, number, extra = {}) {
  const row = structuredClone(firstIssue())
  row.id = 80_000_000 + number
  row.number = String(number)
  row.html_url = `https://gitcode.com/${repo}/issues/${number}`
  row.repository = { ...row.repository, full_name: repo, path: repo.split('/').pop(), name: repo.split('/').pop() }
  row.assignees = [{ ...me }]
  return { ...row, ...extra }
}

/**
 * A notification from the recorded entry `fixture` (its first), linking
 * `url`, by `actor` (a login) at `createdAt`, each with its own ID; `fields`
 * set its type and text, and `extra` overrides any field.
 */
let notifications = 0
function notificationFrom(fixture, url, { actor = 'user-a', createdAt = '2026-11-30T10:00:00+08:00', ...extra }, fields) {
  notifications += 1
  return {
    ...structuredClone(recorded(fixture).body.list[0]),
    id: String(notifications).padStart(32, '0'),
    html_url: url,
    actor: { id: '0000000000000000000000aa', login: actor },
    created_at: createdAt,
    ...fields(actor),
    ...extra,
  }
}

/**
 * A `type=mention` notification (the `notifications-all` entry's shape),
 * unread unless `extra` says otherwise. `content` is HTML, as GitCode
 * documents it ("may contain HTML"), so the adapter's HTML removal is
 * exercised; a real mention's is a sentence naming the actor and the item's
 * title (issue 84).
 */
export const mentionOf = (url, options = {}) => notificationFrom('notifications-all', url, options, (actor) => ({
  type: 'mention',
  unread: true,
  content: `<a href="https://gitcode.com/${actor}">${actor}</a> mentioned you: <b>please look</b>`,
}))

/**
 * A `type=pull_request` notification from the recorded one
 * (`notifications-pull-request`); GitCode links it as `…/pull/<n>`.
 */
export const notificationOf = (url, options = {}) => notificationFrom('notifications-pull-request', url, options, () => ({}))

const answer = (status, body, headers = {}) => ({ status, headers, body })
/** One page of `items` for `per_page`/`page`, with GitCode's paging headers. */
function paged(items, query, wrap = (page) => page) {
  const perPage = Number(query.get('per_page') || 20)
  const page = Number(query.get('page') || 1)
  const headers = { [PAGING.count]: String(items.length), [PAGING.pages]: String(Math.ceil(items.length / perPage)) }
  return answer(200, wrap(items.slice((page - 1) * perPage, page * perPage)), headers)
}
const fromFixture = (name) => {
  const { status, headers, body } = recorded(name)
  return answer(status, body, headers)
}

/**
 * The fake: `transport.get(url, { token, signal })` as `createFetchTransport`
 * has it. `requests` (`{ rows: { <scope>: rows }, details: { 'slug#n': detail } }`)
 * is what the account sees, with optional `issues` (`/user/issues` rows, see
 * `assignedIssue`), `mentions` (notification entries, see `mentionOf`),
 * `notified` (`type=pull_request` notifications, see `notificationOf`) and
 * `logs` (`{ 'slug#n': entries }`, operate logs newest first);
 * `override(path, query)` may return an answer (or
 * throw) before the default handling, for failure cases. `seen` lists every
 * request as `path?query`, `events` each request's start and end as
 * `start <path?query>` and `end <path?query>`, `errors` every request the fake rejected as one
 * the adapter should not make, `tokens` the tokens sent. `pagingHeaders:
 * false` answers `/user/pulls` without `total_count`/`total_page`.
 */
export function fakeGitcode({ requests = reviewRequests(), override, delay, pagingHeaders = true } = {}) {
  const seen = []
  const events = []
  const errors = []
  const tokens = []
  let inFlight = 0
  const state = { maxInFlight: 0 }
  const handle = (pathname, query) => {
    if (pathname === '/user') return fromFixture('user')
    if (pathname === '/users/orgs') return fromFixture('users-orgs')
    if (pathname === '/user/issues') {
      // `progressing` is documented but rejected (#70).
      if (query.get('state') === 'progressing') return fromFixture('user-issues-progressing')
      if (!['open', 'closed', 'rejected', 'all'].includes(query.get('state'))) errors.push('/user/issues without a state')
      if (query.get('filter') !== 'assigned') errors.push('/user/issues without filter=assigned')
      // Newest first, as asked (`sort=updated_at&direction=desc`).
      const issues = [...(requests.issues || [])]
      if (query.get('sort') === 'updated_at') issues.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      return paged(issues, query)
    }
    if (pathname === '/notifications') {
      const type = query.get('type')
      if (type !== 'mention' && type !== 'pull_request') errors.push(`/notifications with type=${type}`)
      const since = query.get('since')
      if (since !== null && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/.test(since)) errors.push(`/notifications with since=${since}, not yyyy-MM-ddTHH:mm:ss+08:00`)
      const state = query.get('state') || 'unread'
      const shown = ((type === 'pull_request' ? requests.notified : requests.mentions) || []).filter((entry) => (state === 'all' || entry.unread === (state === 'unread')) &&
        (since === null || Date.parse(entry.created_at) >= Date.parse(since)))
      return paged(shown, query, (page) => ({ total: shown.length, list: page }))
    }
    if (pathname === '/user/pulls') {
      const scope = query.get('scope')
      if (!SCOPES.includes(scope)) return fromFixture('error-bad-enum')
      for (const [key, value] of [['state', 'open'], ['sort', 'updated'], ['direction', 'desc']]) {
        if (query.get(key) !== value) errors.push(`/user/pulls without ${key}=${value}`)
      }
      const listed = paged(requests.rows[scope] || [], query)
      return pagingHeaders ? listed : { ...listed, headers: {} }
    }
    const detail = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(pathname)
    if (detail !== null) {
      const key = `${decodeURIComponent(detail[1])}/${decodeURIComponent(detail[2])}#${detail[3]}`
      const body = requests.details[key]
      return body === undefined ? fromFixture('error-pull-not-found') : answer(200, body)
    }
    const logs = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/operate_logs$/.exec(pathname)
    if (logs !== null) {
      const key = `${decodeURIComponent(logs[1])}/${decodeURIComponent(logs[2])}#${logs[3]}`
      if (requests.details[key] === undefined) return fromFixture('error-pull-not-found')
      // Newest first, as GitCode answers (#70).
      return paged((requests.logs && requests.logs[key]) || [], query)
    }
    const comments = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/comments$/.exec(pathname)
    if (comments !== null) {
      const key = `${decodeURIComponent(comments[1])}/${decodeURIComponent(comments[2])}#${comments[3]}`
      if (requests.details[key] === undefined) return fromFixture('error-pull-not-found')
      // Recorded oldest first, as GitCode answers by default.
      const all = (requests.comments && requests.comments[key]) || []
      const ordered = query.get('direction') === 'desc' ? [...all].reverse() : all
      if (query.get('direction') !== 'desc') errors.push('comments read oldest first')
      return paged(ordered, query)
    }
    const runs = /^\/v8\/repos\/([^/]+)\/([^/]+)\/actions\/runs$/.exec(pathname)
    if (runs !== null) {
      const pull = query.get('pull_request_id')
      if (pull === null) errors.push('pipeline runs read without pull_request_id')
      const key = `${decodeURIComponent(runs[1])}/${decodeURIComponent(runs[2])}#${pull}`
      // Newest first, as recorded.
      return paged((requests.runs && requests.runs[key]) || [], query, (page) => ({ total_count: ((requests.runs && requests.runs[key]) || []).length, workflow_runs: page }))
    }
    errors.push(`unexpected request ${pathname}`)
    return fromFixture('pull-reviews-not-found')
  }
  const transport = {
    async get(url, { token, signal } = {}) {
      tokens.push(token)
      const v8 = url.startsWith(API_V8 + '/')
      if (!url.startsWith(API + '/') && !v8) {
        errors.push(`request outside the API: ${url}`)
        throw new ForgeError('network', 'unexpected host', { reason: 'network' })
      }
      const parsed = new URL(url)
      // v8 paths keep their prefix, so tests tell the two APIs apart.
      const pathname = v8 ? parsed.pathname.slice('/api'.length) : parsed.pathname.slice('/api/v5'.length)
      seen.push(pathname + parsed.search)
      events.push(`start ${pathname}${parsed.search}`)
      inFlight += 1
      state.maxInFlight = Math.max(state.maxInFlight, inFlight)
      try {
        if (delay) await delay(pathname)
        if (signal !== undefined && signal.aborted) throw signal.reason
        if (token !== FAKE_TOKEN) return fromFixture('error-invalid-token')
        const custom = override ? await override(pathname, parsed.searchParams) : undefined
        if (custom !== undefined) return custom
        return handle(pathname, parsed.searchParams)
      } finally {
        inFlight -= 1
        events.push(`end ${pathname}${parsed.search}`)
      }
    },
  }
  return { transport, seen, events, errors, tokens, state }
}
