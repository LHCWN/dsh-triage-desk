/**
 * Triage Desk — the GitCode HTTP transport: one GET with the headers set in
 * one place. Node's `fetch` by default; another transport (such as a `curl`
 * runner) can replace it without touching the adapter.
 *
 * The token goes only in `Authorization: Bearer`, never in a query string or
 * a command argument. `redirect: 'error'` refuses any redirect, so the token
 * is never sent onward; `fetch` and `curl` would drop `Authorization` on a
 * cross-host redirect but forward a custom header such as `PRIVATE-TOKEN`
 * (measured in #70), which is why Bearer is the one header used. Bearer was
 * accepted by every endpoint the spike called (#70).
 */

import fs from 'node:fs'
import { ForgeError } from '../contract.js'

/** How long one request may take before it counts as unreachable. */
const REQUEST_TIMEOUT_MS = 20_000

const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version
  } catch {
    return 'unknown'
  }
})()

/** The `User-Agent`: the plugin's name and version, nothing about the user or the machine. */
export const USER_AGENT = `dsh-triage-desk/${VERSION}`

/**
 * One answer: `status`, `headers` (lower-case names) and `body` (parsed
 * JSON, or null when it is not JSON).
 * @typedef {{ status: number, headers: Record<string, string>, body: unknown }} GitcodeResponse
 */

/**
 * A transport over `fetch` (looked up per call, so a test can replace the
 * global). `get(url, { token, signal })` resolves a `GitcodeResponse` for any
 * HTTP status and throws a `ForgeError` when no answer came: `network`
 * (reason `network` or `timeout`), or `server` with reason `redirect` for a
 * refused redirect. An abort of `signal` rethrows the abort.
 */
export function createFetchTransport({ fetch: fetchImpl, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  return {
    async get(url, { token, signal } = {}) {
      const doFetch = fetchImpl || globalThis.fetch
      const bound = AbortSignal.timeout(timeoutMs)
      const combined = signal === undefined ? bound : AbortSignal.any([signal, bound])
      let response
      try {
        response = await doFetch(url, {
          method: 'GET',
          headers: { accept: 'application/json', 'user-agent': USER_AGENT, authorization: `Bearer ${token}` },
          redirect: 'error',
          signal: combined,
        })
      } catch (error) {
        if (signal !== undefined && signal.aborted) throw signal.reason ?? error
        throw transportFailure(error, bound.aborted, timeoutMs)
      }
      const headers = {}
      response.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = value
      })
      // A redirect status that reaches us (a `fetch` that does not refuse it) is refused here.
      if (response.status >= 300 && response.status < 400) throw redirectRefused()
      let text
      try {
        text = await response.text()
      } catch (error) {
        // The body stopped arriving: the caller's abort, the timeout, or the connection.
        if (signal !== undefined && signal.aborted) throw signal.reason ?? error
        throw transportFailure(error, bound.aborted, timeoutMs)
      }
      let body = null
      try {
        if (text !== '') body = JSON.parse(text)
      } catch {
        // Not JSON: the body stays null.
      }
      return { status: response.status, headers, body }
    },
  }
}

const redirectRefused = () => new ForgeError('server', 'GitCode answered with a redirect, which is refused so the token is not sent onward', { reason: 'redirect' })

/** A `fetch` that threw: a refused redirect, a timeout, or no connection. Never includes the request headers. */
function transportFailure(error, timedOut, timeoutMs) {
  if (timedOut) return new ForgeError('network', `GitCode did not answer within ${timeoutMs / 1000} s`, { reason: 'timeout' })
  const cause = error && error.cause
  const text = `${(error && error.message) || ''} ${(cause && cause.message) || ''}`
  if (/redirect/i.test(text)) return redirectRefused()
  const code = (cause && cause.code) || (error && error.code) || ''
  return new ForgeError('network', `GitCode could not be reached${code ? ` (${code})` : ''}`, { reason: 'network' })
}
