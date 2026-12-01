/**
 * Triage Desk — GitCode API reads: the request budget, the failure mapping
 * onto the shared error codes, and a client that sends each GET through the
 * transport.
 *
 * GitCode documents 400 requests a minute and 4,000 an hour per user, shared
 * by everything that uses the token (`gc`, agents). Its answers carry no
 * rate-limit header (#70), so the budget is our own count, kept under half of
 * each limit.
 */

import { ForgeError } from '../contract.js'

/** The default API host; a self-hosted `GC_HOST` of `example.com` is read at `api.example.com`. */
export const DEFAULT_HOST = 'gitcode.com'
/** At most this many requests per window: under half of GitCode's documented per-user limits. */
const REQUEST_BUDGET = Object.freeze({ perMinute: 200, perHour: 2000 })
const MINUTE = 60_000
export const HOUR = 3_600_000
/** How long a 429 without `Retry-After` holds further requests back; the read never retries in a loop. */
const DEFAULT_RATE_LIMIT_WAIT_MS = MINUTE
/** The longest a 429's `Retry-After` holds requests back: GitCode's longest limit window. */
const MAX_RATE_LIMIT_WAIT_MS = HOUR

/**
 * The API base of web host `host` (as `normalizeHost` spells it):
 * `api.gitcode.com`, `api.atomgit.com` or `api.<GC_HOST>`. `api` is the
 * version: `v5`, or `v8` for GitCode Actions (#70).
 */
const apiBase = (host, api) => `https://api.${host}/api/${api}`

/**
 * The request budget of one GitCode account, shared by every read and
 * connection check of the plugin. `take()` counts a request or throws a
 * `rate-limit` `ForgeError`: reason `rate-limit` while a 429's
 * `Retry-After` has not passed, `budget` when a window is full; `retryAt` is
 * when a request may go out again. `block(at)` records a 429's retry time.
 * `usedThisHour()` counts the requests of the last hour; `budget` is the
 * limits.
 */
export function createRequestLimiter({ clock, budget = REQUEST_BUDGET }) {
  let sent = []
  let blockedUntil = 0
  const retryIso = (at) => new Date(at).toISOString()
  return {
    take() {
      const now = clock.now()
      if (now < blockedUntil) {
        throw new ForgeError('rate-limit', `GitCode asked to wait until ${retryIso(blockedUntil)}`, { reason: 'rate-limit', retryAt: retryIso(blockedUntil) })
      }
      sent = sent.filter((at) => now - at < HOUR)
      const lastMinute = sent.filter((at) => now - at < MINUTE)
      if (lastMinute.length >= budget.perMinute || sent.length >= budget.perHour) {
        const full = lastMinute.length >= budget.perMinute ? lastMinute[0] + MINUTE : sent[0] + HOUR
        throw new ForgeError('rate-limit', `the GitCode request budget is used up until ${retryIso(full)}`, { reason: 'budget', retryAt: retryIso(full) })
      }
      sent.push(now)
    },
    block(at) {
      blockedUntil = Math.max(blockedUntil, at)
    },
    usedThisHour() {
      const now = clock.now()
      return sent.filter((at) => now - at < HOUR).length
    },
    budget,
  }
}

/**
 * The read-only token scopes the inbox reads with, each in the words a
 * message uses: the section of GitCode's token page (Users, Organizations),
 * or what the scope covers. Measured with a token that had only Users,
 * read-only (issue 84); `/notifications` needs no further scope.
 */
const SCOPE_NAMES = Object.freeze({
  read_user: 'Users set to Read-only',
  read_groups: 'Organizations set to Read-only',
  read_pr: 'read-only access to pull requests',
  read_issue: 'read-only access to issues',
  read_note: 'read-only access to notes, that is comments and logs',
})

/**
 * The scope each endpoint needs, for a 403 whose body names none. The first
 * match wins, so comments and logs come before the rest of `/pulls`. GitCode
 * Actions answers a bare `FORBIDDEN` that names no scope (issue 84), so its
 * row names the permission in words only.
 */
const PERMISSIONS = [
  [/^\/user$/, 'read_user'],
  [/^\/users\/orgs$/, 'read_groups'],
  [/\/pulls\/[^/]+\/(?:comments|operate_logs)$/, 'read_note'],
  [/\/pulls(?:\/|$)/, 'read_pr'],
  [/^\/user\/issues$/, 'read_issue'],
  [/\/actions\//, null, 'read access to GitCode Actions'],
]

/** GitCode's 403 for a scope the token lacks: `CH.00000403 authByApiAuthScopeHeader failed, requested scope:read_pr is not covered`. */
const SCOPE_NOT_COVERED = /requested scope:\s*(\w+) is not covered/

/**
 * The permission a 403 to `path` asks for, GitCode having said `said`:
 * `scope`, the one GitCode named, else the one the endpoint needs (null when
 * neither is known), `named`, whether GitCode named it, and `words`, how a
 * message names it (null when unknown).
 */
function missingPermission(path, said) {
  const named = SCOPE_NOT_COVERED.exec(said)
  const [, scope = null, words = null] = named ? [null, named[1]] : PERMISSIONS.find(([pattern]) => pattern.test(path)) || []
  if (scope === null) return { scope, named: false, words }
  return { scope, named: named !== null, words: Object.hasOwn(SCOPE_NAMES, scope) ? `${SCOPE_NAMES[scope]} (${scope})` : scope }
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g

/** The shortest start of the token that, ending GitCode's text, is taken for the token cut short. */
const MIN_TOKEN_PART = 4

/**
 * `text` with `token` removed: each whole token, and a start of it (at
 * least `MIN_TOKEN_PART` characters) that ends the text, as when GitCode
 * cut its own echo of the token short.
 */
function withoutToken(text, token) {
  if (token === '') return text
  const scrubbed = text.split(token).join('<token>')
  for (let length = Math.min(token.length - 1, scrubbed.length); length >= MIN_TOKEN_PART; length -= 1) {
    if (scrubbed.endsWith(token.slice(0, length))) return `${scrubbed.slice(0, -length)}<token>`
  }
  return scrubbed
}

/**
 * GitCode's own words for a failure, from any of its error shapes:
 * `{ error_code, error_code_name, error_message, trace_id }`, `{ message,
 * docs_url }` (401 without a token) and Spring's `{ timestamp, status, error,
 * path }` (unknown route). Any email and any part of `token` are removed
 * before the text is cut short, so no cut keeps part of the token.
 */
function apiMessage(body, token) {
  if (body === null || typeof body !== 'object') return ''
  const text = [body.error_message, body.message, body.error].find((value) => typeof value === 'string' && value.trim() !== '') || ''
  return withoutToken(text.replace(EMAIL, '<email>'), token).slice(0, 200)
}

/**
 * Seconds or an HTTP date in `Retry-After`, as milliseconds since the epoch;
 * null when absent or unreadable. A wait past `MAX_RATE_LIMIT_WAIT_MS` (a
 * Unix time sent as seconds, a far date, a number no date can hold) is cut
 * to it, so a bad header never holds requests back until DSH restarts.
 */
function retryAfterAt(header, now) {
  if (typeof header !== 'string' || header.trim() === '') return null
  const value = header.trim()
  const at = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value)
  return Number.isNaN(at) ? null : Math.min(at, now + MAX_RATE_LIMIT_WAIT_MS)
}

/**
 * The `ForgeError` of an answer with status `status` to `path`, sent with
 * `token`, which GitCode's words could echo: no part of it reaches the
 * message, nor the stack built from it. A 403 carries `permission`, the
 * missing scope, and `scopeNamed`, whether GitCode named it
 * (`missingPermission`): a scope is the token's, so it is missing everywhere.
 */
export function gitcodeError(status, body, headers, path, now, token = '') {
  const said = apiMessage(body, token)
  const detail = said === '' ? '' : `: ${said}`
  if (status === 401) {
    // GitCode tokens can expire; a made-up one answers 401 "token not found" (#70).
    return new ForgeError('credential-rejected', `GitCode rejected the token (HTTP 401)${detail}`, { reason: 'token-rejected' })
  }
  if (status === 403) {
    const { scope, named, words } = missingPermission(path, said)
    const error = new ForgeError('forbidden', `the GitCode token lacks a permission${words ? `: ${words}` : ''} (HTTP 403)${detail}`, { reason: 'forbidden' })
    error.permission = scope
    error.scopeNamed = named
    return error
  }
  if (status === 429) {
    const at = retryAfterAt(headers['retry-after'], now)
    return new ForgeError('rate-limit', `GitCode limited the requests (HTTP 429)${detail}`, {
      reason: 'rate-limit',
      retryAt: at === null ? null : new Date(at).toISOString(),
    })
  }
  if (status === 404) return new ForgeError('server', `GitCode answered HTTP 404 for ${path}${detail}`, { reason: 'not-found' })
  // 418 is documented as "rejected as suspected unsafe" (the WAF).
  if (status === 418) return new ForgeError('server', `GitCode refused the request as unsafe (HTTP 418)${detail}`, { reason: 'rejected' })
  return new ForgeError('server', `GitCode answered HTTP ${status}${detail}`, { reason: status >= 500 ? 'server' : 'bad-request' })
}

/**
 * A client of one account: `get(path, query, { api })` sends one GET through
 * `transport` after `limiter.take()` and resolves `{ body, headers }` for a
 * 2xx JSON answer; any other answer throws its `ForgeError`. `api` is the
 * API version (`v5` unless given). A 429 blocks the limiter until its
 * `Retry-After` (a minute without one), so no request goes out before then.
 * `requests` counts what was sent.
 */
export function createGitcodeClient({ transport, token, host = DEFAULT_HOST, limiter, clock, signal }) {
  const client = {
    requests: 0,
    async get(path, query = {}, { api = 'v5' } = {}) {
      limiter.take()
      client.requests += 1
      const search = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)])).toString()
      const answer = await transport.get(`${apiBase(host, api)}${path}${search === '' ? '' : `?${search}`}`, { token, signal })
      if (answer.status >= 200 && answer.status < 300) {
        if (answer.body === null || typeof answer.body !== 'object') {
          throw new ForgeError('server', `GitCode answered ${path} with something other than JSON`, { reason: 'bad-response' })
        }
        return { body: answer.body, headers: answer.headers }
      }
      const error = gitcodeError(answer.status, answer.body, answer.headers, path, clock.now(), token)
      if (error.code === 'rate-limit') {
        const at = error.retryAt === null ? clock.now() + DEFAULT_RATE_LIMIT_WAIT_MS : Date.parse(error.retryAt)
        limiter.block(at)
        error.retryAt = new Date(at).toISOString()
      }
      throw error
    },
  }
  return client
}
