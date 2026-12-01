/**
 * Triage Desk — the GitCode connection state Settings shows: whether a token
 * was found and where (the variable name or the `gc` login, never the
 * value), the account, the organizations to offer, and why it does not work.
 * A check makes three requests at once from the shared budget: `/user`,
 * `/users/orgs` and one `/user/pulls` row, which proves the permission the
 * inbox needs.
 */

import { ForgeError } from '../contract.js'
import { createGitcodeClient } from './api.js'
import { normalizeHost, PUBLIC_HOSTS } from './credential.js'
import { utcIso } from './facts.js'

/**
 * @typedef {object} GitcodeConnection
 * @property {'no-token' | 'connected' | 'rejected' | 'forbidden' | 'rate-limited' | 'unreachable' | 'error'} state
 * @property {{ variable: string, where: string } | { file: 'gc' } | null} source  where the token came from
 * @property {string} host  the host, also with no token: `gitcode.com`, `atomgit.com` or a self-hosted `GC_HOST`
 * @property {boolean} selfHosted  whether `host` is a self-hosted GitCode, not one of its public hosts
 * @property {boolean} invalidHost  whether `host` is a `GC_HOST` that is not a host name (`localhost:8080`)
 * @property {string | null} login  the account, once GitCode answered
 * @property {{ path: string, name: string }[] | null} orgs  the organizations `/users/orgs` lists
 * @property {string | null} expiresAt  when the token expires, as GitCode reports it
 * @property {string | null} permission  the missing permission (`forbidden`)
 * @property {string | null} retryAt  when requests may go out again (`rate-limited`)
 * @property {string | null} message  GitCode's or the transport's words (`unreachable`, `error`)
 */

const STATES = {
  'credential-rejected': 'rejected',
  unauthenticated: 'rejected',
  forbidden: 'forbidden',
  'rate-limit': 'rate-limited',
  network: 'unreachable',
}

/** The state a failed request leaves, over `base` (the connection's known fields). */
function failedConnection(error, base) {
  const code = error instanceof ForgeError ? error.code : 'server'
  return {
    ...base,
    state: STATES[code] || 'error',
    permission: code === 'forbidden' ? error.permission || null : null,
    retryAt: code === 'rate-limit' ? error.retryAt : null,
    message: error instanceof Error ? error.message : String(error),
  }
}

const empty = (credential, host) => ({
  state: 'no-token',
  source: credential === null ? null : credential.source,
  host,
  selfHosted: !PUBLIC_HOSTS.includes(host),
  // A GC_HOST that is no host name finds no token at all, so no gc login can help.
  invalidHost: normalizeHost(host) === null,
  login: null,
  orgs: null,
  expiresAt: null,
  permission: null,
  retryAt: null,
  message: null,
})

/**
 * Checks the connection of `account` (`createGitcodeAccount`), looking the
 * credential up again first when `refresh` is true, and keeps the result as
 * the account's status.
 * @returns {Promise<GitcodeConnection>}
 */
export async function checkGitcodeConnection({ account, transport, clock, refresh = true }) {
  if (refresh) await account.refresh()
  const credential = account.current()
  const base = empty(credential, account.host())
  if (credential === null) {
    account.setStatus(base)
    return base
  }
  const client = createGitcodeClient({ transport, token: credential.token, host: credential.host, limiter: account.limiter, clock })
  // The three reads at once; the first failure in this order names the state.
  const [user, orgs, pulls] = await Promise.allSettled([
    client.get('/user'),
    client.get('/users/orgs', { per_page: 100 }),
    client.get('/user/pulls', { state: 'open', sort: 'updated', direction: 'desc', scope: 'need_my_review', per_page: 1, page: 1 }),
  ])
  let status
  if (user.status === 'rejected') {
    status = failedConnection(user.reason, base)
  } else {
    const known = {
      ...base,
      login: typeof user.value.body.login === 'string' ? user.value.body.login : null,
      expiresAt: utcIso(user.value.headers['gitcode-authentication-token-expiration']),
    }
    if (orgs.status === 'fulfilled') {
      known.orgs = (Array.isArray(orgs.value.body) ? orgs.value.body : [])
        .filter((org) => org && typeof org.path === 'string' && org.path !== '')
        .map((org) => ({ path: org.path, name: typeof org.name === 'string' && org.name !== '' ? org.name : org.path }))
    }
    const failure = [orgs, pulls].find((read) => read.status === 'rejected')
    status = failure === undefined ? { ...known, state: 'connected' } : failedConnection(failure.reason, known)
  }
  account.setStatus(status)
  return status
}

/**
 * The missing permissions a successful inbox read does not prove present.
 * A forbidden state comes from a check (`/user`, `/users/orgs`,
 * `/user/pulls`) or a failed inbox read (`/user`, `/user/pulls`), and the
 * inbox reads all of those but the organizations. Whatever scope GitCode
 * named for `/user` or `/user/pulls`, a read that got them proves it.
 */
const CHECK_ONLY_PERMISSIONS = ['read_groups']

/**
 * Keeps the account's status in step with inbox reads made with
 * `credential`: a failed read shows its state (a token that expired since
 * the check reads as rejected), a successful one shows the account as
 * connected again, keeping the organizations and expiry the check found.
 * Only a check knows those, so before the first check a read leaves the
 * status unknown and Settings checks. A read that started with another
 * credential, or a missing permission the read does not use, is left alone.
 */
export function noteGitcodeRead(account, credential, result, error) {
  const current = account.current()
  if (current === null || current.fingerprint !== credential.fingerprint) return
  const previous = account.status()
  if (previous === null) return
  if (error !== null) {
    // A deadline abort or a missing token says nothing about the connection.
    if (!(error instanceof ForgeError) || error.reason === 'no-token') return
    account.setStatus(failedConnection(error, previous))
    return
  }
  if (previous.state === 'forbidden' && CHECK_ONLY_PERMISSIONS.includes(previous.permission)) return
  account.setStatus({ ...previous, state: 'connected', login: result.viewer.login, permission: null, retryAt: null, message: null })
}
