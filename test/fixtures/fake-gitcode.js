/**
 * A fake GitCode API over the recorded answers in `test/fixtures/gitcode/`
 * (listed in its README), for the GitCode adapter's tests. It answers the
 * requests the adapter makes and rejects the ones GitCode would reject: a
 * wrong token (401, recorded body), an unknown `/user/pulls` scope (400,
 * recorded body), a missing `state=open`/sort, an unknown route.
 *
 * The recording account had no review requests (#70), so `/user/pulls` rows
 * are recorded `/repos/{o}/{r}/pulls` rows, and the details are recorded
 * detail reads with the viewer (`me`) put into a role. That `/user/pulls`
 * rows look like repository list rows is to be confirmed from real use (#84).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ForgeError } from '../../forges/contract.js'

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'gitcode')
/** A recorded answer: `{ request, status, headers, body }`. */
export const recorded = (name) => JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), 'utf8'))

/** The token the fake accepts. Not a real token. */
export const FAKE_TOKEN = 'fake-gitcode-token-0000'
export const API = 'https://api.gitcode.com/api/v5'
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
 * - openHiTLS/openhitls#1968, listed for approval, the viewer a pending approval reviewer;
 * - openHiTLS/openhitls#1881, listed for review, the viewer an assignee who already accepted;
 * - atomgit-cli/cli#646, listed in both scopes, the detail naming the viewer in no role.
 */
export function reviewRequests() {
  return {
    rows: {
      need_my_review: [rowFor('repo-pulls', 646), firstRow('repo-pulls-stale-mergeable')],
      need_my_approve: [rowFor('repo-pulls', 646), firstRow('repo-pulls-roles-missing')],
    },
    details: {
      'openHiTLS/openhitls#1968': withViewer(recorded('pull-detail-approval-required').body, 'approval_reviewers', false),
      'openHiTLS/openhitls#1881': withViewer(recorded('pull-detail-conflict').body, 'assignees', true),
      'atomgit-cli/cli#646': recorded('pull-detail-open').body,
    },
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
  return row
}

/**
 * Review requests over `rows` (`syntheticRow`s) listed for `scope`: each
 * detail is its row with the viewer as a pending assignee.
 */
export function requestsOf(rows, scope = 'need_my_review') {
  const details = Object.fromEntries(rows.map((row) => [`${row.base.repo.full_path}#${row.number}`, withViewer({ ...row, assignees: [] }, 'assignees', false)]))
  return { rows: { [scope]: rows }, details }
}

const answer = (status, body, headers = {}) => ({ status, headers, body })
const fromFixture = (name) => {
  const { status, headers, body } = recorded(name)
  return answer(status, body, headers)
}

/**
 * The fake: `transport.get(url, { token, signal })` as `createFetchTransport`
 * has it. `requests` (`{ rows: { <scope>: rows }, details: { 'slug#n': detail } }`)
 * is what the account sees; `override(path, query)` may return an answer (or
 * throw) before the default handling, for failure cases. `seen` lists every
 * request as `path?query`, `errors` every request the fake rejected as one
 * the adapter should not make, `tokens` the tokens sent. `pagingHeaders:
 * false` answers `/user/pulls` without `total_count`/`total_page`.
 */
export function fakeGitcode({ requests = reviewRequests(), override, delay, pagingHeaders = true } = {}) {
  const seen = []
  const errors = []
  const tokens = []
  let inFlight = 0
  const state = { maxInFlight: 0 }
  const handle = (pathname, query) => {
    if (pathname === '/user') return fromFixture('user')
    if (pathname === '/users/orgs') return fromFixture('users-orgs')
    if (pathname === '/user/pulls') {
      const scope = query.get('scope')
      if (!SCOPES.includes(scope)) return fromFixture('error-bad-enum')
      for (const [key, value] of [['state', 'open'], ['sort', 'updated'], ['direction', 'desc']]) {
        if (query.get(key) !== value) errors.push(`/user/pulls without ${key}=${value}`)
      }
      const rows = requests.rows[scope] || []
      const perPage = Number(query.get('per_page') || 20)
      const page = Number(query.get('page') || 1)
      const pages = Math.ceil(rows.length / perPage)
      const headers = pagingHeaders ? { [PAGING.count]: String(rows.length), [PAGING.pages]: String(pages) } : {}
      return answer(200, rows.slice((page - 1) * perPage, page * perPage), headers)
    }
    const detail = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(pathname)
    if (detail !== null) {
      const key = `${decodeURIComponent(detail[1])}/${decodeURIComponent(detail[2])}#${detail[3]}`
      const body = requests.details[key]
      return body === undefined ? fromFixture('error-pull-not-found') : answer(200, body)
    }
    errors.push(`unexpected request ${pathname}`)
    return fromFixture('pull-reviews-not-found')
  }
  const transport = {
    async get(url, { token, signal } = {}) {
      tokens.push(token)
      if (!url.startsWith(API + '/')) {
        errors.push(`request outside the API: ${url}`)
        throw new ForgeError('network', 'unexpected host', { reason: 'network' })
      }
      const parsed = new URL(url)
      const pathname = parsed.pathname.slice('/api/v5'.length)
      seen.push(pathname + parsed.search)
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
      }
    },
  }
  return { transport, seen, errors, tokens, state }
}
