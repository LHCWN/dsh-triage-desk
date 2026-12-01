/**
 * The shared forge adapter contract suite. `adapterContract(spec)` registers
 * the same `node:test` cases for any adapter, run on that adapter's recorded
 * fixtures with a fake transport and a fixed clock:
 *
 * - `spec.name`: the adapter, for test names;
 * - `spec.now`: the fixed clock's time, in milliseconds;
 * - `spec.create(fixture, clock)`: returns `{ adapter, done? }` for one
 *   fixture, the adapter reading it through a fake transport; `done()`
 *   asserts what the fake transport saw after a successful read;
 * - `spec.scenarios`: `[{ name, fixture }]` reads that must succeed; each
 *   section the adapter declares must have rows in at least one of them, and
 *   no section it does not declare may have any;
 * - `spec.failures`: `[{ name, fixture, code }]` reads that must fail with
 *   that shared error code;
 * - `spec.slugs`: `{ valid: [[slug, owner, name]], invalid: [slug] }`;
 * - `spec.urls`: `{ valid: [[url, link]], invalid: [url] }`, each `link` the
 *   `ForgeLink` without its `forge` (the adapter's `id`).
 *
 * Every read runs with the system clock, timers and `fetch` replaced by
 * versions that throw, so an adapter that reaches the network or the clock
 * on its own fails the suite.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify, SECTION_IDS } from '../../classify.js'
import { ERROR_CODES, ForgeError } from '../../forges/contract.js'

const TRI = [true, false, null]
const ROLES = ['reviewer', 'approver', 'tester', 'assignee']
const REQUEST_STATES = ['pending', 'accepted', null]
const REVIEW_STATES = ['approved', 'changes-requested', 'commented', 'dismissed', 'pending', null]
const CHECK_STATES = ['success', 'failure', 'pending', 'none', 'unknown']
const GATES = ['conflict', 'checks', 'approvals', 'changes-requested', 'discussions', 'draft', 'behind', 'missing-branch', 'dependencies', 'policy']

/**
 * A fixed clock: `now` never moves, `sleep` returns at once, counting its
 * calls, and a `timeout` signal never aborts.
 */
export function fixedClock(now) {
  const clock = {
    sleeps: [],
    now: () => now,
    sleep: async (ms) => {
      clock.sleeps.push(ms)
    },
    timeout: () => new AbortController().signal,
  }
  return clock
}

/**
 * Runs `run` with `Date.now()`, `new Date()` without arguments,
 * `performance.now()`, `setTimeout`, `setInterval` and `fetch` throwing.
 * `new Date(value)` and `Date.parse` still work: converting a forge's
 * timestamp is not reading the clock. `AbortSignal.timeout` is allowed: it
 * bounds a request without reading the time.
 */
export async function withoutSystemClockOrNetwork(run) {
  const saved = {
    Date: globalThis.Date,
    setTimeout: globalThis.setTimeout,
    setInterval: globalThis.setInterval,
    fetch: globalThis.fetch,
  }
  const performanceNow = Object.getOwnPropertyDescriptor(globalThis.performance, 'now')
  const RealDate = saved.Date
  const refuse = (what) => () => {
    throw new Error(`the adapter used ${what}; take time and network from the injected clock and transport`)
  }
  class GuardedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) refuse('new Date()')()
      super(...args)
    }
  }
  GuardedDate.now = refuse('Date.now()')
  globalThis.Date = GuardedDate
  globalThis.setTimeout = refuse('setTimeout')
  globalThis.setInterval = refuse('setInterval')
  globalThis.fetch = refuse('fetch')
  Object.defineProperty(globalThis.performance, 'now', { configurable: true, value: refuse('performance.now()') })
  try {
    return await run()
  } finally {
    Object.assign(globalThis, saved)
    if (performanceNow === undefined) delete globalThis.performance.now
    else Object.defineProperty(globalThis.performance, 'now', performanceNow)
  }
}

const isIso = (value) => value === null || (typeof value === 'string' && value.endsWith('Z') && !Number.isNaN(Date.parse(value)))

function assertPerson(person, where) {
  assert.equal(typeof person.login, 'string', `${where}: author login`)
  assert.ok(TRI.includes(person.isBot), `${where}: author isBot is true, false or null`)
}

function assertActor(actor, where) {
  if (actor === null) return
  assert.ok(actor.login === null || typeof actor.login === 'string', `${where}: actor login`)
  assert.ok(TRI.includes(actor.isBot), `${where}: actor isBot is true, false or null`)
}

function assertComment(comment, where) {
  assertActor(comment.author, where)
  assert.ok(isIso(comment.at), `${where}: comment time is UTC ISO`)
}

function assertChecks(checks, where) {
  assert.ok(CHECK_STATES.includes(checks.state), `${where}: checks.state ${checks.state}`)
  assert.ok(Array.isArray(checks.failing), `${where}: checks.failing`)
}

/** The fields every row fact has; its repository must be a slug the adapter itself accepts. */
function assertItem(item, adapter, where) {
  assert.equal(typeof item.id, 'string', `${where}: id`)
  assert.equal(typeof item.url, 'string', `${where}: url`)
  assert.equal(typeof item.repo, 'string', `${where}: repo`)
  assert.notEqual(adapter.parseSlug(item.repo), null, `${where}: ${item.repo} is a slug the adapter parses`)
}

function assertIssue(issue, adapter, where) {
  assertItem(issue, adapter, where)
  assert.ok(Number.isInteger(issue.number), `${where}: number`)
  assertPerson(issue.author, where)
  assert.ok(isIso(issue.createdAt) && isIso(issue.updatedAt), `${where}: timestamps are UTC ISO`)
  assert.ok(issue.assignees.every((login) => typeof login === 'string'), `${where}: assignees are logins`)
}

function assertMergeability(mergeability, where) {
  for (const list of ['blockers', 'unknown']) {
    for (const gate of mergeability[list]) assert.ok(GATES.includes(gate), `${where}: merge gate ${gate}`)
  }
}

function assertPull(pull, adapter, where) {
  assertIssue(pull, adapter, where)
  for (const key of ['draft', 'approved']) assert.ok(TRI.includes(pull[key]), `${where}: ${key} is true, false or null`)
  assert.ok(isIso(pull.headAt), `${where}: headAt is UTC ISO`)
  for (const request of pull.requests) {
    assert.ok(ROLES.includes(request.role), `${where}: request role ${request.role}`)
    assert.ok(REQUEST_STATES.includes(request.state), `${where}: request state ${request.state}`)
    assert.ok(['user', 'team'].includes(request.reviewer.type), `${where}: reviewer type`)
    if (request.reviewer.type === 'team') assert.ok(TRI.includes(request.reviewer.member), `${where}: team member`)
  }
  for (const review of pull.reviews) {
    assertActor(review.author, where)
    assert.ok(REVIEW_STATES.includes(review.state), `${where}: review state ${review.state}`)
    assert.ok(isIso(review.at), `${where}: review time is UTC ISO`)
  }
  for (const comment of pull.comments) assertComment(comment, where)
  assertMergeability(pull.mergeability, where)
  assertChecks(pull.checks, where)
  assert.equal(typeof pull.display, 'object', `${where}: display`)
}

function assertBranch(branch, adapter, where) {
  assertItem(branch, adapter, where)
  assert.equal(typeof branch.ref, 'string', `${where}: ref`)
  assert.equal(typeof branch.isDefault, 'boolean', `${where}: isDefault`)
  assert.ok(isIso(branch.committedAt), `${where}: committedAt is UTC ISO`)
  assertChecks(branch.checks, where)
  assert.ok(TRI.includes(branch.viewerMaintains), `${where}: viewerMaintains`)
}

/** The result of one read has the contract's shape, down to every fact. */
function assertResult(result, adapter) {
  assert.ok(typeof result.viewer.login === 'string' && result.viewer.login !== '', 'viewer login')
  assert.ok(result.me.includes(result.viewer.login), 'the viewer is among `me`')
  assert.ok(result.orgs.every((login) => typeof login === 'string'), 'orgs are logins')
  for (const source of result.sources) {
    for (const key of ['kind', 'login', 'label']) assert.equal(typeof source[key], 'string', `source ${key}`)
    assert.equal(typeof source.repos, 'number', 'source repos')
    assert.equal(typeof source.large, 'boolean', 'source large')
  }
  for (const warning of result.warnings) {
    assert.ok(typeof warning.code === 'string' && typeof warning.message === 'string', `warning ${warning.code}`)
    assert.ok(warning.kind === undefined || warning.kind === 'limit', `warning ${warning.code} kind`)
  }
  assert.ok(Array.isArray(result.meta.calls), 'meta.calls')
  for (const facts of result.facts.sources) {
    const where = `${facts.source.kind}:${facts.source.login}`
    for (const pull of facts.pulls) assertPull(pull, adapter, `${where} pull ${pull.id}`)
    for (const branch of facts.branches) assertBranch(branch, adapter, `${where} branch ${branch.id}`)
    for (const issue of [...facts.assignedIssues, ...facts.newIssues]) {
      assertIssue(issue, adapter, `${where} issue ${issue.id}`)
      assert.ok(TRI.includes(issue.viewerMaintains), `${where} issue ${issue.id}: viewerMaintains`)
    }
    for (const mention of facts.mentions) {
      assertIssue(mention, adapter, `${where} mention ${mention.id}`)
      assert.ok(['pull', 'issue'].includes(mention.kind), `${where} mention ${mention.id}: kind`)
      for (const comment of mention.comments) assertComment(comment, `${where} mention ${mention.id}`)
      for (const key of ['draft', 'approved']) assert.ok(TRI.includes(mention[key]), `${where} mention ${mention.id}: ${key} is true, false or null`)
      if (mention.mergeability !== null) assertMergeability(mention.mergeability, `${where} mention ${mention.id}`)
      if (mention.kind === 'issue') assert.ok(mention.draft === null && mention.approved === null && mention.mergeability === null, `${where} mention ${mention.id}: an issue has no pull request state`)
    }
  }
}

export function adapterContract({ name, now, create, scenarios, failures, slugs, urls }) {
  test(`${name} adapter: describes itself`, () => {
    const { adapter } = create(scenarios[0].fixture, fixedClock(now))
    assert.ok(typeof adapter.id === 'string' && adapter.id !== '', 'id')
    assert.ok(typeof adapter.kind === 'string' && adapter.kind !== '', 'kind')
    assert.ok(adapter.errorPrefix === undefined || typeof adapter.errorPrefix === 'string', 'errorPrefix')
    assert.ok(adapter.label === undefined || (typeof adapter.label === 'string' && adapter.label !== ''), 'label')
    const credential = adapter.credential()
    assert.ok(credential === null || (typeof credential === 'string' && credential !== ''), 'credential() is a fingerprint or null')
    assert.ok(adapter.capabilities.sections.length > 0, 'it supplies sections')
    for (const id of adapter.capabilities.sections) assert.ok(SECTION_IDS.includes(id), `capability ${id} is a section`)
    const summary = adapter.settingsSummary()
    assert.ok(Array.isArray(summary.orgs) && summary.orgs.every((login) => typeof login === 'string'), 'settingsSummary().orgs')
  })

  // The sections each scenario filled, for the capability check after them.
  const supplied = new Set()
  for (const scenario of scenarios) {
    test(`${name} adapter: ${scenario.name} reads into contract facts without the system clock or network`, async () => {
      const clock = fixedClock(now)
      const { adapter, done } = create(scenario.fixture, clock)
      const result = await withoutSystemClockOrNetwork(() => adapter.fetch())
      if (done) done()
      assertResult(result, adapter)
      const sections = classify(result.facts, { me: result.me, includeBotReviews: false, requireGreenChecks: true }, now)
      for (const [id, items] of Object.entries(sections)) {
        if (items.length === 0) continue
        assert.ok(adapter.capabilities.sections.includes(id), `${id} has rows but is no capability`)
        supplied.add(id)
      }
      const ttl = adapter.cacheTtlMs()
      assert.ok(Number.isFinite(ttl) && ttl > 0, 'cacheTtlMs is a positive time')
    })
  }

  test(`${name} adapter: every section it declares has rows in one of its scenarios`, () => {
    const { adapter } = create(scenarios[0].fixture, fixedClock(now))
    assert.deepEqual(adapter.capabilities.sections.filter((id) => !supplied.has(id)), [], 'declared sections no scenario filled')
  })

  for (const failure of failures) {
    test(`${name} adapter: ${failure.name} fails with the shared code ${failure.code}`, async () => {
      const { adapter } = create(failure.fixture, fixedClock(now))
      await assert.rejects(withoutSystemClockOrNetwork(() => adapter.fetch()), (error) => {
        assert.ok(error instanceof ForgeError, `a ForgeError, not ${error && error.name}: ${error && error.message}`)
        assert.ok(ERROR_CODES.includes(error.code), `${error.code} is a shared code`)
        assert.equal(error.code, failure.code)
        assert.equal(typeof error.reason, 'string', 'reason')
        return true
      })
    })
  }

  test(`${name} adapter: parses its own repository slugs and keeps the owner whole`, () => {
    const { adapter } = create(scenarios[0].fixture, fixedClock(now))
    for (const [slug, owner, repoName] of slugs.valid) {
      assert.deepEqual(adapter.parseSlug(slug), { owner, name: repoName, slug }, slug)
      assert.ok(!repoName.includes('/'), `${slug}: the name has no slash`)
    }
    for (const slug of slugs.invalid) assert.equal(adapter.parseSlug(slug), null, `${slug} is refused`)
  })

  test(`${name} adapter: parses its own links, including nested owners and paths after the number`, () => {
    const { adapter } = create(scenarios[0].fixture, fixedClock(now))
    for (const [url, link] of urls.valid) {
      assert.deepEqual(adapter.parseUrl(url), { forge: adapter.id, ...link }, url)
      assert.equal(adapter.parseSlug(link.slug)?.slug, link.slug, `${url}: the slug is one the adapter parses`)
    }
    for (const url of urls.invalid) assert.equal(adapter.parseUrl(url), null, `${url} is refused`)
  })
}
