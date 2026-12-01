/**
 * A fake second forge for multi-forge tests: an adapter that answers from
 * hand-written facts (the shapes in `classify.js`) and can be switched to
 * fail, hang or lose part of its read between builds, plus a clock the test
 * moves by hand so deadlines and cache times are deterministic.
 *
 * Its IDs follow the rule for forges other than GitHub:
 * `<forge>:pr:owner/repo#N`, `<forge>:issue:owner/repo#N` and
 * `<forge>:branch:<login>@<repo>@<branch>`; owners may be nested.
 */
import { ForgeError } from '../../forges/contract.js'

export const FAKE_ME = 'me'

/**
 * A clock that moves only through `advance(ms)`. `timeout(ms)` signals abort
 * once the clock has moved `ms` past the call; `sleep` returns at once.
 */
export function manualClock(start) {
  let now = start
  const timers = []
  return {
    now: () => now,
    sleep: async () => {},
    timeout(ms) {
      const controller = new AbortController()
      timers.push({ at: now + ms, controller })
      return controller.signal
    },
    advance(ms) {
      now += ms
      for (const timer of timers) {
        if (timer.at <= now && !timer.controller.signal.aborted) {
          timer.controller.abort(new Error('the deadline passed'))
        }
      }
    },
  }
}

const person = (login) => ({ login, name: null, isBot: false, avatarUrl: null })

/** A pull request someone else opened in `repo` that asks the fake viewer for a review. */
export function fakePull(forge, repo, number, fields = {}) {
  return {
    id: `${forge}:pr:${repo}#${number}`,
    repo,
    number,
    title: `Fake PR ${number}`,
    url: `https://forge.example/${repo}/pulls/${number}`,
    author: person('alice'),
    createdAt: '2026-01-05T09:00:00Z',
    updatedAt: '2026-01-07T09:00:00Z',
    draft: false,
    headRef: 'feature',
    headSha: `sha-${number}`,
    headAt: '2026-01-06T09:00:00Z',
    approved: false,
    requests: [{ role: 'reviewer', reviewer: { type: 'user', login: FAKE_ME }, state: 'pending' }],
    reviews: [],
    comments: [],
    mergeability: { blockers: [], unknown: [] },
    checks: { state: 'success', failing: [], pending: 0, total: 1, truncated: false },
    labels: [],
    assignees: [],
    display: {},
    ...fields,
  }
}

/** An issue in `repo` assigned to the fake viewer. */
export function fakeIssue(forge, repo, number, fields = {}) {
  return {
    id: `${forge}:issue:${repo}#${number}`,
    repo,
    number,
    title: `Fake issue ${number}`,
    url: `https://forge.example/${repo}/issues/${number}`,
    author: person('alice'),
    createdAt: '2026-01-05T09:00:00Z',
    updatedAt: '2026-01-07T10:00:00Z',
    labels: [],
    assignees: [FAKE_ME],
    viewerMaintains: true,
    ...fields,
  }
}

/** A default branch with failing CI in a repository the fake viewer maintains. */
export function fakeBranch(forge, login, repo, ref, fields = {}) {
  return {
    id: `${forge}:branch:${login}@${repo}@${ref}`,
    repo,
    ref,
    isDefault: true,
    commit: `commit-${ref}`,
    committedAt: '2026-01-07T08:00:00Z',
    author: 'alice',
    url: `https://forge.example/${repo}/tree/${ref}`,
    checks: { state: 'failure', failing: [{ name: 'build', url: null }], pending: 0, total: 1, truncated: false },
    viewerMaintains: true,
    ...fields,
  }
}

/** One source's facts; lists default to empty. */
export function fakeSource(kind, login, lists = {}) {
  return {
    source: { kind, login, label: login },
    pulls: [],
    branches: [],
    mentions: [],
    assignedIssues: [],
    newIssues: [],
    ...lists,
  }
}

/** `{ owner, name, slug }` for `owner/…/name`; the owner may be nested. */
export function fakeParseSlug(slug) {
  if (typeof slug !== 'string' || !FAKE_SLUG.test(slug)) return null
  const split = slug.lastIndexOf('/')
  return { owner: slug.slice(0, split), name: slug.slice(split + 1), slug }
}

const FAKE_SLUG = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/
// Path segments that end the repository part of a link, GitLab style: an
// optional `-`, then the route. Merge requests and pulls are both pull requests.
const FAKE_ROUTES = { merge_requests: 'pull', pulls: 'pull', issues: 'issue', tree: '' }

/**
 * A fake forge link: `https://forge.example/<owner…>/<name>[/-]/<route>/<n>[/…]`,
 * with a nested owner and a path that may continue after the number.
 */
export function fakeParseUrl(value) {
  let url
  try {
    url = new URL(String(value).trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.hostname !== 'forge.example') return null
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0)
  let end = segments.findIndex((segment, index) => index >= 2 && (segment === '-' || Object.hasOwn(FAKE_ROUTES, segment)))
  if (end === -1) end = segments.length
  const repo = fakeParseSlug(segments.slice(0, end).join('/').replace(/\.git$/, ''))
  if (repo === null) return null
  const at = segments[end] === '-' ? end + 1 : end
  const number = /^\d+$/.test(segments[at + 1] || '') ? segments[at + 1] : ''
  const kind = number !== '' && FAKE_ROUTES[segments[at]] ? FAKE_ROUTES[segments[at]] : ''
  return { forge: 'fake', ...repo, number: kind === '' ? '' : number, kind }
}

/**
 * The fake forge's launch module (the `ForgeLaunch` shape in
 * `forges/contract.js`): its links, remote hosts, a built-in text for two
 * scenarios that names the shell it was rendered for, and a tooling note.
 */
export const fakeForgeLaunch = Object.freeze({
  id: 'fake',
  label: 'Fake',
  parseUrl: fakeParseUrl,
  webHosts: ['forge.example'],
  parseSlug: fakeParseSlug,
  remoteHosts: { any: ['forge.example'], ssh: ['ssh.forge.example'] },
  prompt: (id, { shell }) => ({
    'review-pr': `Fake review of {url} in {repo} (${shell}).`,
    'review-all': `Fake review of each merge request (${shell}):\n{links}`,
  })[id] ?? null,
  toolingNote: ({ shell }) => `Fake items: use the fake CLI in ${shell}, not gh.`,
})

/**
 * The fake adapter. `state` is read on every call, so a test changes the
 * forge between builds: `sources` (facts per source), `credential`
 * (null: not connected), `mode` (`ok`, `fail`, `rate-limit`, `hang`, `slow`:
 * answers only once its signal aborted, `abort-fail`: fails once its signal
 * aborted, `gated`: answers when the test calls `release()`), `warnings`
 * and `ttlMs`. `reads` counts the reads.
 */
export function createFakeForge({ id = 'fake', label = 'Fake', ...initial } = {}) {
  const state = {
    sources: [],
    credential: 'token-a',
    mode: 'ok',
    warnings: [],
    ttlMs: 600_000,
    viewer: FAKE_ME,
    ...initial,
  }
  const orgs = () => state.sources.filter((source) => source.source.kind === 'org').map((source) => source.source.login)
  const gates = []
  const forge = {
    state,
    reads: 0,
    signals: [],
    /** Lets the oldest `gated` read answer. */
    release: () => gates.shift()(),
    adapter: {
      id,
      kind: 'fake',
      label,
      capabilities: { sections: ['review', 'rereview', 'feedback', 'merge', 'respond', 'ci', 'issues'] },
      credential: () => state.credential,
      cacheTtlMs: () => state.ttlMs,
      parseSlug: fakeParseSlug,
      parseUrl: fakeParseUrl,
      settingsSummary: () => ({ orgs: orgs() }),
      async fetch({ signal } = {}) {
        forge.reads += 1
        forge.signals.push(signal)
        if (state.mode === 'fail') throw new ForgeError('server', 'the fake forge answered 500', { reason: 'http-500' })
        if (state.mode === 'rate-limit') {
          throw new ForgeError('rate-limit', 'the fake forge quota is used up', { reason: 'rate-limit', retryAt: '2026-01-08T13:00:00Z' })
        }
        if (state.mode === 'hang') return new Promise(() => {})
        if (state.mode === 'slow' || state.mode === 'abort-fail') {
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
          if (state.mode === 'abort-fail') throw new ForgeError('server', 'the request was killed', { reason: 'failed' })
        }
        if (state.mode === 'gated') await new Promise((resolve) => gates.push(resolve))
        return {
          viewer: { login: state.viewer, name: null, avatarUrl: null },
          me: [state.viewer],
          orgs: orgs(),
          sources: state.sources.map(({ source }) => ({ ...source, repos: 1, large: false })),
          facts: { sources: state.sources },
          warnings: state.warnings,
          meta: { calls: [{ call: 'fake', cost: 1, remaining: 99 }], rateLimit: { cost: 1, remaining: 99, resetAt: null } },
        }
      },
    },
  }
  return forge
}

// Owners may have several segments, and `_`/`.` are allowed (GitHub's
// organization pattern rejects both).
const FAKE_OWNER = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/

/**
 * The fake forge's settings module (the `ForgeSettings` shape in
 * `forges/contract.js`): saved under `forges.fake`, with `orgs` (nested
 * owners allowed) and `includePersonal`.
 */
export const fakeForgeSettings = {
  id: 'fake',
  fields: ['orgs', 'includePersonal'],
  normalize: (block) => ({
    orgs: Array.isArray(block.orgs) ? block.orgs.filter((entry) => typeof entry === 'string' && entry.length > 0) : [],
    includePersonal: block.includePersonal !== false,
  }),
  validate(block) {
    const value = {}
    if (block.orgs !== undefined) {
      if (!Array.isArray(block.orgs)) return { ok: false, error: 'orgs must be an array of owners' }
      for (const entry of block.orgs) {
        if (typeof entry !== 'string' || !FAKE_OWNER.test(entry.trim())) return { ok: false, error: `invalid owner "${entry}"` }
      }
      value.orgs = block.orgs.map((entry) => entry.trim())
    }
    if (block.includePersonal !== undefined) {
      if (typeof block.includePersonal !== 'boolean') return { ok: false, error: 'includePersonal must be a boolean' }
      value.includePersonal = block.includePersonal
    }
    return { ok: true, value }
  },
  summary: (settings) => ({ orgs: settings.orgs, includePersonal: settings.includePersonal }),
}
