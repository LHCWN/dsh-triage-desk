/**
 * Triage Desk — GitCode answers into the classifier's facts (shapes in
 * `../../classify.js`). Only identity fields are copied: GitCode user objects
 * can carry `email`, which never reaches a fact.
 */

import { parseSlug } from './slug.js'

/**
 * A GitCode time as UTC ISO, or null. GitCode sends `2026-11-30T23:05:59+08:00`
 * (with milliseconds on some objects), `""` when unset, and on a few objects
 * a time with no zone (`11/26/26, 2:08 PM`), which is not guessed.
 */
export function utcIso(value) {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d\d:?\d\d)$/.test(value.trim())) return null
  const at = Date.parse(value)
  return Number.isNaN(at) ? null : new Date(at).toISOString()
}

/** The login of a GitCode user object, or null. */
const loginOf = (user) => (user !== null && typeof user === 'object' && typeof user.login === 'string' && user.login !== '' ? user.login : null)

/** A row author: identity only. GitCode has no bot flag (#70), so `isBot` is unknown. */
function person(user) {
  return {
    login: loginOf(user) || 'unknown',
    name: user && typeof user.name === 'string' && user.name !== '' ? user.name : null,
    isBot: null,
    avatarUrl: null,
  }
}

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
 * A pull request's number: GitCode sends numbers, but issue numbers arrive as
 * strings (#70), so a numeric string is accepted too. Null otherwise.
 */
export function pullNumber(row) {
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

/**
 * A review-request pull request as a `PullFact`. `row` is the `/user/pulls`
 * row, `detail` its detail read or null when that read failed, `roles` the
 * roles the listing scopes imply for the viewer, and `me` the viewer's logins.
 *
 * When the detail names the viewer in a role, its `accept` flags decide: a
 * role the viewer already accepted is closed. When it names the viewer
 * nowhere, or was not read, the scope's role is added with an unknown state,
 * so the row is shown rather than lost. Which role each scope returns is to
 * be confirmed from real use (#84).
 * @returns {import('../../classify.js').PullFact | null}
 */
export function pullFact(row, detail, roles, me) {
  const repo = pullRepo(row)
  const number = pullNumber(row)
  if (repo === null || number === null || typeof row.html_url !== 'string') return null
  const source = detail || row
  const requests = detail === null ? [] : detailRequests(detail)
  const named = requests.some((request) => me.includes(request.reviewer.login))
  if (!named) for (const role of roles) requests.push({ role, reviewer: { type: 'user', login: me[0] }, state: null })
  const head = source.head || row.head || {}
  const labels = Array.isArray(source.labels) ? source.labels : []
  return {
    id: `gitcode:pr:${repo.slug}#${number}`,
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
    // Not in the list row or the detail read.
    headAt: null,
    // Reviews, comments, merge gates and CI are read for the other sections
    // (later slices); a review request needs none of them.
    approved: null,
    requests,
    reviews: [],
    comments: [],
    mergeability: { blockers: [], unknown: ['policy'] },
    checks: { state: 'unknown', failing: [], pending: 0, total: 0, truncated: false },
    labels: labels.filter((label) => label && typeof label.name === 'string')
      .map((label) => ({ name: label.name, color: typeof label.color === 'string' ? label.color.replace(/^#/, '') : null })),
    assignees: (Array.isArray(source.assignees) ? source.assignees : []).map(loginOf).filter((login) => login !== null),
    display: {},
  }
}
