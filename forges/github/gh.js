/**
 * Triage Desk — the `gh api graphql` runner over the injected subprocess
 * transport (`{ spawn }`, the shape of `ctx.subprocess`). Failures become
 * `ForgeError`s: `reason` keeps the codes GitHub users already see
 * (`unauthenticated`, `rate-limit`, `gateway-timeout`, `failed`, `timeout`,
 * `too-large`, `unavailable`); `code` is the shared code.
 */

import { existsSync } from 'node:fs'
import { ForgeError } from '../contract.js'

const GH_MAX_BYTES = 12 * 1024 * 1024

const GH_ENV = {
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  GH_PAGER: 'cat',
  NO_COLOR: '1',
  CLICOLOR: '0',
}

const AUTHENTICATION = /gh auth login|authentication|bad credentials|HTTP 401/i
/**
 * gh's own words when nobody is signed in and no token variable is set: "To
 * get started with GitHub CLI, please run:  gh auth login" (exit 4, before
 * any request; measured with gh 2.103 and an empty `GH_CONFIG_DIR`). Only
 * this, never another authentication failure, says GitHub is not set up.
 */
const SIGN_IN_PROMPT = /please run:\s+gh auth login/i
// gh is signed in, but GitHub refused its token.
const CREDENTIAL_REJECTED = /bad credentials|HTTP 401/i
const RATE_LIMIT = /\b(?:rate limit|secondary rate limit|abuse detection)\b/i
const HTTP_STATUS = /\bHTTP (\d{3})\b/
// GitHub's answer when a GraphQL request runs past its server time limit, as
// gh reports it (measured): `gh: HTTP 502` or `gh: HTTP 504` for the HTML
// error page, `unexpected end of JSON input` for an empty body.
const GATEWAY_TIMEOUT = /\bHTTP 50[24]\b|unexpected end of JSON input/i
// GitHub was not reached. gh prints `error connecting to <host>` for a
// network error it recognizes; the rest are Go's net/http wordings it passes
// through (DNS, refused or reset connections, timeouts before an answer, TLS
// and proxy failures). Checked with gh 2.103.3: the binary has the first
// wording, and an unreachable proxy prints `Post "https://api.github.com/
// graphql": proxyconnect tcp: dial tcp …: connect: connection refused`.
const NETWORK = /error connecting to|dial tcp|no such host|connection refused|connection reset|network is unreachable|i\/o timeout|tls handshake|proxyconnect/i
// GitHub answered that the token may not do this: an SSO (SAML) organization
// the token is not authorized for, a missing OAuth scope, or GraphQL's
// FORBIDDEN wording.
const FORBIDDEN = /SAML|required scopes|not been granted|Resource not accessible/i

/** A GraphQL `errors` entry that reports a rate limit. */
export const isGraphqlRateLimit = (error) => Boolean(error &&
  (error.type === 'RATE_LIMITED' || RATE_LIMIT.test(String(error.message || ''))))

function firstLine(text) {
  const line = String(text || '')
    .split('\n')
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0)
  return line === undefined ? '' : line
}

function classifyGhFailure(result) {
  const message = firstLine(result.stderr) || firstLine(result.stdout) || `gh exited with code ${String(result.exitCode)}`
  if (AUTHENTICATION.test(message)) {
    const code = CREDENTIAL_REJECTED.test(message) ? 'credential-rejected' : 'unauthenticated'
    const signedOut = code === 'unauthenticated' && SIGN_IN_PROMPT.test(message)
    return new ForgeError(code, message, { reason: 'unauthenticated', ...(signedOut ? { setUp: false } : {}) })
  }
  const status = message.match(HTTP_STATUS)
  // GitHub also uses 403 for permission/SAML denials. Only an explicit
  // rate-limit message (or 429) means later sources must stop for quota.
  if (RATE_LIMIT.test(message) || (status !== null && status[1] === '429')) {
    return new ForgeError('rate-limit', message)
  }
  // Retried once like 'failed'; a pull search that still times out retries
  // lighter instead (PULL_LEVELS in scan.js).
  if (GATEWAY_TIMEOUT.test(message)) return new ForgeError('server', message, { reason: 'gateway-timeout' })
  // Everything else is transient or unknown; ghGraphql retries 'failed'.
  const code = NETWORK.test(message) ? 'network'
    : FORBIDDEN.test(message) || (status !== null && status[1] === '403') ? 'forbidden'
    : 'server'
  return new ForgeError(code, message, { reason: 'failed' })
}

function runGh(transport, settings, args, options = {}) {
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : settings.timeoutMs
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = options.signal == null ? timeout : AbortSignal.any([options.signal, timeout])
  let handle
  try {
    handle = transport.spawn({
      argv: [settings.ghCommand, ...args],
      cwd: settings.cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: GH_MAX_BYTES },
        stderr: { maxBytes: 64 * 1024 },
      },
      graceMs: 2000,
      signal,
      env: GH_ENV,
    })
  } catch (error) {
    throw new ForgeError('unavailable', `gh could not start: ${error instanceof Error ? error.message : String(error)}`)
  }
  return handle.done.then(
    (outcome) => {
      const out = handle.collected.stdout.readFrom(0)
      const err = handle.collected.stderr.readFrom(0)
      if (timeout.aborted) throw new ForgeError('network', `gh ${args[0] || ''} timed out after ${timeoutMs}ms`, { reason: 'timeout' })
      if (out.lossy) throw new ForgeError('server', `gh ${args[0] || ''} output was too large`, { reason: 'too-large' })
      const result = { exitCode: outcome.exitCode, signal: outcome.signal, stdout: out.text, stderr: err.text }
      if (result.exitCode !== 0) {
        // `gh api graphql` exits 1 when the response contains GraphQL `errors`,
        // even if partial `data` is present. Let ghGraphql parse and report it.
        const trimmed = out.text.trim()
        if (trimmed.startsWith('{')) {
          try {
            const payload = JSON.parse(trimmed)
            if (payload && payload.data !== undefined && payload.data !== null) return result
          } catch {
            // fall through to the classified failure
          }
        }
        throw classifyGhFailure(result)
      }
      return result
    },
    (error) => {
      if (error && error.code === 'ENOENT') {
        // ENOENT is the binary or the working directory. With the directory
        // there, gh is not installed: GitHub is not set up on this machine.
        throw new ForgeError('unavailable', 'gh was not found on this machine, or its working directory is missing',
          existsSync(settings.cwd) ? { setUp: false } : {})
      }
      throw new ForgeError('unavailable', `gh could not run: ${error instanceof Error ? error.message : String(error)}`)
    },
  )
}

/**
 * One GraphQL request through `gh`: `{ data, errors }`, with partial errors
 * left to the caller. Waits only through `clock.sleep`.
 */
export async function ghGraphql({ transport, settings, clock }, query, variables, options = {}) {
  const args = ['api', 'graphql', '-f', `query=${query}`]
  for (const [key, value] of Object.entries(variables)) {
    // gh's -F parses typed scalars (booleans, numbers); -f keeps raw strings.
    const typed = typeof value === 'boolean' || typeof value === 'number'
    args.push(typed ? '-F' : '-f', `${key}=${value}`)
  }
  // One quiet retry for transient transport failures (TLS/proxy hiccups are
  // common on VPNs) and GitHub timeouts (one may be a blip; a pull search
  // that times out twice retries lighter, see PULL_LEVELS); authentication
  // and rate-limit failures are final. An oversized response would be just as
  // large again, and a cancelled caller wants no second attempt, so neither
  // is retried.
  const retryable = ['failed', 'timeout', 'gateway-timeout']
  let result
  for (let attempt = 0; ; attempt += 1) {
    try {
      result = await runGh(transport, settings, args, options)
      break
    } catch (error) {
      const transient = error instanceof ForgeError && retryable.includes(error.reason)
      const cancelled = options.signal?.aborted === true
      if (attempt === 0 && transient && !cancelled) {
        await clock.sleep(600)
        continue
      }
      throw error
    }
  }
  let payload
  try {
    payload = JSON.parse(result.stdout)
  } catch {
    throw new ForgeError('server', 'gh returned non-JSON output', { reason: 'failed' })
  }
  // JSON that is no object (`null`) is a response without data.
  const errors = Array.isArray(payload?.errors) ? payload.errors : []
  if (payload?.data === undefined || payload.data === null) {
    const message = errors.length > 0 ? String(errors.find((error) => error?.message)?.message || 'GraphQL error') : 'GraphQL response had no data'
    if (errors.some(isGraphqlRateLimit)) throw new ForgeError('rate-limit', message)
    throw new ForgeError('server', message, { reason: 'failed' })
  }
  return { data: payload.data, errors }
}
