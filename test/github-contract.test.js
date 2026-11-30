/**
 * The shared forge adapter contract, run against the GitHub adapter on the
 * fake `gh`: its canned GraphQL payloads are GitHub's recorded fixtures.
 */
import assert from 'node:assert/strict'
import { createGithubAdapter } from '../forges/github/index.js'
import { normalizeSettings } from '../settings.js'
import { everySection, fakeCtx, handle, rateLimited } from './fixtures/fake-gh.js'
import { adapterContract } from './helpers/forge-contract.js'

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
    { name: 'a used-up quota', code: 'rate-limit', fixture: { answers: { viewer: rateLimited } } },
    { name: 'an unreachable host', code: 'network', fixture: viewerFails('error connecting to api.github.com') },
    { name: 'a server error', code: 'server', fixture: viewerFails('gh: HTTP 500') },
    { name: 'a gh that cannot start', code: 'unavailable', fixture: { answers: { viewer: () => { throw new Error('spawn gh ENOENT') } } } },
    { name: 'no enabled source', code: 'no-sources', fixture: { config: { includePersonal: false } } },
  ],
  slugs: {
    valid: [['acme/app', 'acme', 'app'], ['me/dotfiles.git-tools', 'me', 'dotfiles.git-tools']],
    invalid: ['acme', 'group/sub/app', '/app', 'acme/', ''],
  },
})
