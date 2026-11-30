/**
 * The shared forge adapter contract, run against the GitHub adapter on the
 * fake `gh`: its canned GraphQL payloads are GitHub's recorded fixtures.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGithubAdapter } from '../forges/github/index.js'
import { normalizeSettings } from '../settings.js'
import { everySection, fakeCtx, handle, ok, pr, rateLimit, rateLimited, searchData } from './fixtures/fake-gh.js'
import { adapterContract, fixedClock } from './helpers/forge-contract.js'

/** One failing `gh` answer to ViewerSources. */
const viewerFails = (stderr, stdout = '') => ({ answers: { viewer: () => handle(1, stdout, stderr) } })

adapterContract({
  name: 'GitHub',
  now: Date.parse('2026-01-08T12:00:00.000Z'),
  create: ({ answers = {}, config = {} }, clock) => {
    const { ctx, errors } = fakeCtx(answers)
    const settings = normalizeSettings({ cwd: '/work', orgs: answers.orgs, ...config })
    const adapter = createGithubAdapter({ settings, transport: ctx.subprocess, clock })
    return { adapter, done: () => assert.deepEqual(errors, [], 'the fake gh accepted every query and answer') }
  },
  scenarios: [
    { name: 'every section', fixture: { answers: everySection() } },
    { name: 'an empty account', fixture: {} },
  ],
  failures: [
    { name: 'gh without a login', code: 'unauthenticated', fixture: viewerFails('To get started with GitHub CLI, please run:  gh auth login') },
    { name: 'a rejected token', code: 'credential-rejected', fixture: viewerFails('gh: Bad credentials (HTTP 401)') },
    { name: 'a missing permission', code: 'forbidden', fixture: viewerFails('gh: Resource not accessible by integration (HTTP 403)') },
    { name: 'an SSO organization the token is not authorized for', code: 'forbidden', fixture: viewerFails('gh: Resource protected by organization SAML enforcement. You must grant your OAuth token access to this organization.') },
    { name: 'a missing token scope', code: 'forbidden', fixture: viewerFails("gh: Your token has not been granted the required scopes to execute this query. The 'teams' field requires one of the following scopes: ['read:org'].") },
    { name: 'a used-up quota', code: 'rate-limit', fixture: { answers: { viewer: rateLimited } } },
    { name: 'an unreachable host', code: 'network', fixture: viewerFails('error connecting to api.github.com') },
    { name: 'a server error', code: 'server', fixture: viewerFails('gh: HTTP 500') },
    { name: 'a GraphQL error without a status', code: 'server', fixture: viewerFails('gh: Could not resolve to an Organization with the login of \'nope\'.') },
    { name: 'a gh that cannot start', code: 'unavailable', fixture: { answers: { viewer: () => { throw new Error('spawn gh ENOENT') } } } },
    { name: 'no enabled source', code: 'no-sources', fixture: { config: { includePersonal: false } } },
  ],
  slugs: {
    valid: [['acme/app', 'acme', 'app'], ['me/dotfiles.git-tools', 'me', 'dotfiles.git-tools']],
    invalid: ['acme', 'group/sub/app', '/app', 'acme/', ''],
  },
  urls: {
    valid: [
      ['https://github.com/acme/app/pull/12/files', { owner: 'acme', name: 'app', slug: 'acme/app', number: '12', kind: 'pull' }],
      ['https://github.com/acme/app/issues/3#issuecomment-9', { owner: 'acme', name: 'app', slug: 'acme/app', number: '3', kind: 'issue' }],
      ['https://github.com/acme/app/tree/main', { owner: 'acme', name: 'app', slug: 'acme/app', number: '', kind: '' }],
    ],
    invalid: ['https://gitlab.com/acme/app/-/merge_requests/1', 'https://github.com/acme', 'file:///etc/passwd', 'not a url'],
  },
})

test('GitHub adapter: a rate limit carries the reset time the read last saw', async () => {
  const { ctx } = fakeCtx({ search: rateLimited })
  const adapter = createGithubAdapter({ settings: normalizeSettings({ cwd: '/work' }), transport: ctx.subprocess, clock: fixedClock(0) })
  await assert.rejects(adapter.fetch(), (error) => error.code === 'rate-limit' && error.retryAt === rateLimit.resetAt)
})

test('GitHub adapter: an aborted read starts no further query and returns what it read, without scan-budget', async () => {
  const controller = new AbortController()
  const { ctx, calls } = fakeCtx({
    orgs: ['acme', 'globex'],
    search: (login) => {
      // The host's deadline passes during the first search.
      controller.abort()
      return ok(searchData({ prs: login === 'me' ? [pr({ number: 7, headOid: 'h7', requested: true })] : [] }))
    },
  })
  const adapter = createGithubAdapter({ settings: normalizeSettings({ cwd: '/work', orgs: ['acme', 'globex'] }), transport: ctx.subprocess, clock: fixedClock(0) })
  const result = await adapter.fetch({ signal: controller.signal })
  assert.deepEqual(calls, ['viewer', 'search:me'], 'no query after the abort')
  assert.deepEqual(result.facts.sources.map((facts) => facts.pulls.map((pull) => pull.id)), [['acme/app#7']])
  assert.ok(!result.warnings.some((warning) => warning.code === 'scan-budget'))
})

test('GitHub adapter: a gh call killed by the abort is the deadline, not a failed source', async () => {
  const controller = new AbortController()
  const { ctx } = fakeCtx({
    orgs: ['acme'],
    search: (login) => {
      if (login === 'me') return ok(searchData({ prs: [pr({ number: 7, headOid: 'h7', requested: true })] }))
      controller.abort()
      return handle(1, '', 'gh: signal: killed')
    },
  })
  const adapter = createGithubAdapter({ settings: normalizeSettings({ cwd: '/work', orgs: ['acme'] }), transport: ctx.subprocess, clock: fixedClock(0) })
  const result = await adapter.fetch({ signal: controller.signal })
  assert.deepEqual(result.warnings.map((warning) => warning.code), [], 'no source-unavailable or scan-budget warning')
  assert.deepEqual(result.facts.sources.map((facts) => facts.source.login), ['me'])
})
