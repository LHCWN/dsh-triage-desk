/**
 * Triage Desk — the GitCode forge adapter (contract in `../contract.js`).
 * It reads GitCode's REST API through the injected HTTP transport with the
 * token of the plugin's GitCode account (`createGitcodeAccount`), and owns
 * how GitCode is read: the request plan (`./scan.js`), the request budget and
 * the 429 wait (`./api.js`). It supplies review requests and re-reviews, the
 * sections of the viewer's own pull requests, assigned issues and mentions.
 */

import { createHash } from 'node:crypto'
import { ForgeError } from '../contract.js'
import { DEFAULT_HOST, HOUR, createGitcodeClient, createRequestLimiter } from './api.js'
import { noteGitcodeRead } from './connection.js'
import { gitcodeLaunch } from './launch.js'
import { WEB_HOSTS, parseGitcodeUrl } from './links.js'
import { createScanCache, scanGitcode } from './scan.js'
import { gitcodeInputs, gitcodeRowInputs, gitcodeSettings, gitcodeSettingsSummary } from './settings.js'
import { parseSlug } from './slug.js'

const GITCODE_ID = gitcodeSettings.id
/**
 * The sections GitCode's facts fill: *Awaiting my review*, and *Awaiting my
 * re-review* for requests the viewer accepted that a push or the author's
 * reply followed (from the log and the comments, `./scan.js`); for the
 * viewer's own pull requests *Feedback on my PRs*, *Ready to merge*, merge
 * conflicts under *Needs your action* and *CI is failing*; and assigned
 * issues and mentions under *Needs your action*. New issues are not read:
 * that would mean listing repositories.
 */
export const GITCODE_SECTIONS = Object.freeze(['review', 'rereview', 'feedback', 'merge', 'respond', 'ci'])
/**
 * The share of the hourly request budget timed refreshes plan for: half of
 * it (1,000 an hour, a quarter of GitCode's limit), so Refresh, Check again
 * and agents using the same token keep room before the budget stops reads.
 */
const REFRESH_SHARE = 0.5

/**
 * GitCode's cache time after a read of `cost` requests: the shared cache
 * time, stretched so that refreshes of that size stay inside
 * `REFRESH_SHARE` of the hourly budget.
 */
function cacheTime(ttlMs, cost, budget) {
  return Math.max(ttlMs, Math.ceil((cost * HOUR) / (budget.perHour * REFRESH_SHARE)))
}

/**
 * The account a credential reads as, for its request budget: a hash of its
 * host and token, not of where the token was found, since GitCode counts
 * requests per user. Never the token.
 */
const budgetKey = (credential) => createHash('sha256').update(JSON.stringify([credential.host, credential.token])).digest('hex')

/**
 * The plugin's GitCode account: the credential the last lookup found and the
 * host it is for, the request budget every read and check share (GitCode
 * counts requests per user), and the connection state Settings shows. It
 * outlives settings saves. Each token on each host has its own budget and
 * 429 wait, kept while DSH runs: a lookup that finds another switches
 * `limiter` to that one's, and one that finds the same token in another
 * place, or none, keeps the current one, so neither lifts a 429's wait.
 * `lookup()` resolves
 * `{ credential, host }`, the credential null when no token is found
 * (`lookupGitcodeCredential` bound to the machine); `clock` is a `Clock`.
 */
export function createGitcodeAccount({ lookup, clock }) {
  let current = null
  let host = DEFAULT_HOST
  let pending = null
  let first = null
  let status = null
  // The budget of each token on each host, by `budgetKey`.
  const budgets = new Map()
  const account = {
    limiter: createRequestLimiter({ clock }),
    /** The credential of the last lookup, or null. */
    current: () => current,
    /** The host of the last lookup, also when it found no token (`gitcode.com` before any). */
    host: () => host,
    /** Resolves once the first lookup has ended, starting it when none ran. */
    ready: () => first || account.refresh(),
    /**
     * Looks the credential up again; concurrent calls share one lookup.
     * Resolves whether the credential changed.
     */
    refresh() {
      if (pending === null) {
        pending = Promise.resolve()
          .then(() => lookup())
          .catch(() => ({ credential: null, host }))
          .then((found) => {
            const changed = (found.credential && found.credential.fingerprint) !== (current && current.fingerprint) || found.host !== host
            current = found.credential
            host = found.host
            if (changed) status = null
            if (current !== null) {
              const key = budgetKey(current)
              if (!budgets.has(key)) budgets.set(key, createRequestLimiter({ clock }))
              account.limiter = budgets.get(key)
            }
            return changed
          })
          .finally(() => {
            pending = null
          })
        if (first === null) first = pending
      }
      return pending
    },
    /** The last connection state (`./connection.js`), or null before any check. */
    status: () => status,
    setStatus(next) {
      status = next
    },
  }
  return account
}

/** The web hosts a read with `credential` parses links on: the public ones, and a self-hosted `GC_HOST`. */
const readHosts = (credential) => (WEB_HOSTS.includes(credential.host) ? WEB_HOSTS : [...WEB_HOSTS, credential.host])

/**
 * GitCode as one of the host's forges (`createSnapshotStore`): its ID, the
 * saved values its read and its rows depend on, and its adapter.
 */
export function gitcodeForge(options) {
  return {
    id: GITCODE_ID,
    inputs: gitcodeInputs(options.settings),
    rowInputs: gitcodeRowInputs(options.settings),
    // Until the first lookup ends, GitCode's credential is not known yet.
    ready: () => options.account.ready(),
    create: () => createGitcodeAdapter(options),
  }
}

/**
 * The GitCode adapter over normalized `settings`: its block
 * `settings.forges.gitcode` and the shared cache time. `transport` is a
 * GitCode transport (`createFetchTransport`), `clock` a `Clock`, `account`
 * the plugin's GitCode account, whose connection state each read updates,
 * so Settings shows a token that expired since its last check.
 * @returns {import('../contract.js').ForgeAdapter}
 */
export function createGitcodeAdapter({ settings, transport, clock, account }) {
  const own = settings.forges[GITCODE_ID]
  // What reads with one credential keep between them (`createScanCache`),
  // and the cache time planned from the last read's request count. The
  // account starts a new budget for each credential: another account,
  // whose reads start afresh too.
  let cache = createScanCache()
  let cacheFor = null
  let ttlMs = settings.ttlMs
  return {
    id: GITCODE_ID,
    kind: 'gitcode',
    // The platform also presents itself as AtomGit; Settings names both.
    label: 'GitCode',
    // No token found: the forge is skipped, not failed.
    credential: () => {
      const credential = account.current()
      return credential === null ? null : credential.fingerprint
    },
    errorPrefix: 'gitcode',
    capabilities: { sections: GITCODE_SECTIONS },
    async fetch({ signal } = {}) {
      const credential = account.current()
      if (credential === null) throw new ForgeError('unauthenticated', 'no GitCode token was found', { reason: 'no-token' })
      // This credential's budget, for the whole read, should a lookup switch the account's meanwhile.
      const { limiter } = account
      if (limiter !== cacheFor) {
        cache = createScanCache()
        ttlMs = settings.ttlMs
        cacheFor = limiter
      }
      const client = createGitcodeClient({ transport, token: credential.token, host: credential.host, limiter, clock, signal })
      try {
        const scanned = await scanGitcode({ settings: own, client, signal, cache, now: clock.now(), parseUrl: (url) => parseGitcodeUrl(url, readHosts(credential)) })
        const { budget } = limiter
        ttlMs = cacheTime(settings.ttlMs, client.requests, budget)
        // GitCode sends no rate-limit headers (#70): this is the plugin's own count.
        const rateLimit = {
          cost: client.requests,
          remaining: Math.max(0, budget.perHour - limiter.usedThisHour()),
          resetAt: null,
          ttlStretchedMs: ttlMs > settings.ttlMs ? ttlMs : null,
        }
        const result = { ...scanned, meta: { ...scanned.meta, rateLimit } }
        noteGitcodeRead(account, credential, result, null)
        return result
      } catch (error) {
        noteGitcodeRead(account, credential, null, error)
        throw error
      }
    },
    cacheTtlMs: () => ttlMs,
    parseSlug,
    // The launch module's: a self-hosted GC_HOST's rows are read, not launched.
    parseUrl: gitcodeLaunch.parseUrl,
    settingsSummary: () => gitcodeSettingsSummary(own),
  }
}
