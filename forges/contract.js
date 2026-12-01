/**
 * Triage Desk — the forge adapter contract.
 *
 * A forge adapter reads one forge connection (GitHub, later GitCode), turns
 * what its API returns into the classifier's facts (shapes in
 * `../classify.js`), and declares which sections it can supply. The shared
 * snapshot layer (`../snapshot.js`) only runs adapters and keeps their
 * results: query order, degradation, the quota gate and the cache time all
 * live inside the adapter.
 *
 * JSDoc only; there is no TypeScript and no build step.
 */

/**
 * The connection an adapter reads, such as `github`. Opaque and never parsed:
 * it names a connection, not a product, so a self-hosted deployment of the
 * same adapter type gets its own ID. v1 has one connection per adapter type.
 * @typedef {string} ForgeId
 */

/**
 * A repository. `owner` may contain `/` (GitCode and GitLab nest
 * namespaces); `name` never does, and `slug` is `${owner}/${name}`. Shared
 * code keeps a slug whole and never splits it on `/`: only the adapter that
 * made it parses it (`ForgeAdapter.parseSlug`).
 * @typedef {object} RepoIdentity
 * @property {string} owner
 * @property {string} name
 * @property {string} slug
 */

/**
 * The failures every adapter maps its own onto, so the shared layer and the UI
 * handle each one once:
 * - `unauthenticated`: not signed in;
 * - `credential-rejected`: the forge refused the credential;
 * - `forbidden`: signed in, but without the permission;
 * - `rate-limit`: the forge's quota is used up (`retryAt` when it says when);
 * - `network`: the forge could not be reached, or did not answer in time;
 * - `server`: the forge answered with an error, or with something unusable;
 * - `unavailable`: the adapter's client cannot run on this machine;
 * - `no-sources`: the settings leave nothing to read.
 * @typedef {'unauthenticated' | 'credential-rejected' | 'forbidden' | 'rate-limit' | 'network' | 'server' | 'unavailable' | 'no-sources'} ForgeErrorCode
 */

/** @type {readonly ForgeErrorCode[]} */
export const ERROR_CODES = Object.freeze([
  'unauthenticated',
  'credential-rejected',
  'forbidden',
  'rate-limit',
  'network',
  'server',
  'unavailable',
  'no-sources',
])

/**
 * A failure an adapter reports. `code` is the shared code; `reason` is the
 * adapter's own finer code, which the snapshot shows (`meta.lastError.code`,
 * and `error.code` after the adapter's prefix). `retryAt` is an ISO time or
 * null.
 */
export class ForgeError extends Error {
  /**
   * @param {ForgeErrorCode} code
   * @param {string} message
   * @param {{ reason?: string, retryAt?: string | null, setUp?: false }} [options]
   *   `setUp: false` says the forge was never set up on this machine (GitHub:
   *   no `gh`, or nobody signed in to it), which the adapter must know for
   *   certain: the snapshot then counts the forge as not connected while
   *   another one is, without a warning. Any other failure leaves it out.
   */
  constructor(code, message, { reason = code, retryAt = null, setUp } = {}) {
    super(message)
    this.name = 'ForgeError'
    this.code = code
    this.reason = reason
    this.retryAt = retryAt
    if (setUp === false) this.setUp = false
  }
}

/**
 * How an adapter reaches its forge, passed in by the caller so the contract
 * suite can answer from recorded fixtures. Its shape belongs to the adapter
 * type: GitHub's is a subprocess runner (`{ spawn }`, the shape of
 * `ctx.subprocess`); an HTTP adapter's can be a `fetch` or a `curl` runner.
 * An adapter reaches the forge only through it.
 * @typedef {object} Transport
 */

/**
 * Time, passed in like the transport. An adapter reads the time only through
 * `now` (milliseconds since the epoch) and waits only through `sleep`. It may
 * bound a request with `AbortSignal.timeout`, which neither reads the time nor
 * changes a result unless the forge is too slow. `timeout(ms)` is a signal
 * that aborts `ms` from now; the host bounds each forge read with it, so a
 * test clock can fire a deadline without waiting.
 * @typedef {object} Clock
 * @property {() => number} now
 * @property {(ms: number) => Promise<void>} sleep
 * @property {(ms: number) => AbortSignal} timeout
 */

/** The machine's clock, for the host. */
export const systemClock = Object.freeze({
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeout: (ms) => AbortSignal.timeout(ms),
})

/**
 * What an adapter can supply. A section the adapter cannot fill (its facts
 * are missing on that forge) stays empty in its snapshot.
 * @typedef {object} Capabilities
 * @property {readonly string[]} sections  IDs from `SECTION_IDS`
 */

/**
 * A source summary, as the snapshot lists it. `large`: read in the adapter's
 * lighter mode.
 * @typedef {object} SourceSummary
 * @property {string} kind
 * @property {string} login
 * @property {string} label
 * @property {number} repos
 * @property {boolean} large
 */

/**
 * A warning. A `kind: 'limit'` warning is a coverage bound (the data is
 * complete within it); any other warning is data that failed to load and
 * makes the snapshot partial. The panel renders a warning from `code` and
 * `params` in the UI language, and shows `message` (English, also the agent
 * tool's text) for a code it doesn't know. The shared layer adds
 * `kind: 'refresh-failed'` to a forge's failed refresh, whose `code` is the
 * failure's reason.
 * @typedef {object} Warning
 * @property {string} code
 * @property {string} message
 * @property {'limit' | 'refresh-failed'} [kind]
 * @property {string | null} [source]
 * @property {object} [params]
 */

/**
 * One read of a forge.
 * @typedef {object} ForgeResult
 * @property {{ login: string, name: string | null, avatarUrl: string | null }} viewer
 * @property {string[]} me  the viewer's logins, for the classifier
 * @property {string[]} [people]  logins the user says are people though they read as bots
 *   (the forge's `humanLogins`), for the classifier
 * @property {string[]} orgs  the organizations the read covered, in order
 * @property {SourceSummary[]} sources  the sources that returned data
 * @property {import('../classify.js').Facts} facts
 * @property {Warning[]} warnings
 * @property {{ calls: object[], rateLimit: object | null }} meta
 */

/**
 * @typedef {object} ForgeAdapter
 * @property {ForgeId} id
 * @property {string} kind  the adapter type, such as `github`
 * @property {string} [label]  the forge's name in messages and source chips; the `id` when absent
 * @property {() => string | null} credential  a fingerprint of the credential the next read
 *   uses, or null when the forge is not connected (it is skipped). Never the secret itself:
 *   it only tells the host whether cached rows belong to the current account.
 * @property {string} [errorPrefix]  put before `ForgeError.reason` in a failed snapshot's
 *   `error.code`; the `id` when absent (GitHub's is `gh`)
 * @property {Capabilities} capabilities
 * @property {(options?: { signal?: AbortSignal }) => Promise<ForgeResult>} fetch
 *   reads the forge; throws a `ForgeError` when nothing could be read
 * @property {() => number} cacheTtlMs  how long the last result stays fresh
 * @property {(slug: string) => RepoIdentity | null} parseSlug  null for a slug this forge cannot have
 * @property {(url: string) => ForgeLink | null} parseUrl  its launch module's `parseUrl`
 * @property {() => { orgs: string[] }} settingsSummary  the forge's part of a snapshot's
 *   `settings`; `orgs` lists the organizations the settings name (empty for none)
 */

/**
 * A web link of a forge, as its adapter parses it: the repository, and the
 * pull request (or merge request) or issue it points at. `number` is `''`
 * and `kind` is `''` for any other link, such as a branch or the repository.
 * The owner may have several segments, and a path may continue after the
 * number (`…/merge_requests/12/diffs`).
 * @typedef {object} ForgeLink
 * @property {ForgeId} forge
 * @property {string} owner
 * @property {string} name
 * @property {string} slug
 * @property {string} number
 * @property {'pull' | 'issue' | ''} kind
 */

/**
 * What the launcher needs from a forge (`forges/<kind>/launch.js`),
 * registered in `FORGE_LAUNCH` (`launcher/forges.js`). It needs no connection,
 * so the host parses links and matches clones of a forge that is not signed in.
 * - `parseUrl`: a link on one of the forge's web hosts, else null. Only the
 *   forge that owns a link parses it; shared code never splits a slug.
 * - `remoteHosts`: the hosts a clone remote names. `any` matches remotes of
 *   every transport (HTTPS, `git://`, `ssh://` and the scp form); `ssh` adds
 *   hosts reached only over SSH (`ssh://` and the scp form). An OpenSSH
 *   `Host` alias counts for the forge when its `HostName` is one of either
 *   list. Plain lower-case host names: the remote shell matches them too
 *   (`ssh-repositories.sh`).
 * - `prompt(id, { shell })`: the forge's own text for a built-in scenario, or
 *   null for the forge-neutral built-in (`launcher/scenarios.js`). `shell` is
 *   where the agent runs commands: `posix` (macOS, Linux, any SSH host) or
 *   `powershell` (Windows 5.1).
 * - `toolingNote({ shell, linkOnly })`: told to an agent whose prompt is not
 *   the forge's own text (an edited prompt, a forge-neutral built-in, a group
 *   spanning forges): which tools reach the forge and how. `linkOnly` says
 *   the template is only the link (`{url}`, `{links}`); the note may then be
 *   `''` (GitHub's is; GitCode's is not, since an agent would try `gh`). A
 *   forge supplies `prompt`, `toolingNote` or both; one without either leaves
 *   the agent guessing how to reach it.
 * - `launchEnvironment({ shell, where })`: lines a launcher script (POSIX for
 *   `posix`, PowerShell 5.1 for `powershell`) runs before the agent or shell
 *   of a launch that includes the forge's rows, on the machine the agent runs
 *   on (`where` names it in notices: an SSH alias or `this computer`), such as
 *   GitCode's credential lookup. They never hold a secret. GitHub has none:
 *   `gh` keeps its own login.
 * - `credentialCheck()`: POSIX lines for the SSH host check that print
 *   `__td_credential__<id>`, a tab and `present` or `missing`, never a value.
 * @typedef {object} ForgeLaunch
 * @property {ForgeId} id
 * @property {string} label  the forge's name in prompts
 * @property {(url: string) => ForgeLink | null} parseUrl
 * @property {(slug: string) => RepoIdentity | null} parseSlug
 * @property {{ any: readonly string[], ssh: readonly string[] }} remoteHosts
 * @property {(id: string, target: { shell: 'posix' | 'powershell' }) => string | null} [prompt]
 * @property {(target: { shell: 'posix' | 'powershell', linkOnly?: boolean }) => string} [toolingNote]
 * @property {(target: { shell: 'posix' | 'powershell', where?: string }) => string[]} [launchEnvironment]
 * @property {() => string[]} [credentialCheck]
 */

/**
 * A forge's settings module (`forges/<kind>/settings.js`), registered in
 * `FORGE_SETTINGS` (`settings.js`). The host reads every registered forge's
 * block as `settings.forges.<id>`; a config save sends blocks under `forges`.
 * Credentials are never part of a block: an adapter reads them from where the
 * forge's own tools keep them.
 * @typedef {object} ForgeSettings
 * @property {ForgeId} id  the connection the block belongs to
 * @property {boolean} [topLevel]  the block's fields are the saved config's top-level
 *   fields (GitHub's, saved there before forges had blocks); else they are saved under
 *   `forges.<id>`
 * @property {string[]} fields  the keys a save may set; any other key in a sent block is
 *   rejected, and a field the sent block leaves out reads as its default
 * @property {(block: object) => object} normalize  the saved block (keys missing or of
 *   the wrong type) with defaults; never throws
 * @property {(block: object) => ({ ok: true, value: object } | { ok: false, error: string })} validate
 *   a sent block (only `fields` keys, each optional) as it is saved, or why it is rejected
 * @property {(settings: object) => object} summary  the normalized block as the client
 *   sees it in the public config's `forges.<id>`
 */
