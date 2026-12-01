/**
 * The GitCode connection state Settings shows, as checks and inbox reads
 * keep it: a read never invents what only a check knows (organizations, the
 * token's expiry, a permission the read does not use), and a read that
 * started with another token leaves the state alone.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ForgeError } from '../forges/contract.js'
import { checkGitcodeConnection } from '../forges/gitcode/connection.js'
import { createGitcodeAccount, createGitcodeAdapter } from '../forges/gitcode/index.js'
import { normalizeSettings } from '../settings.js'
import { FAKE_TOKEN, fakeGitcode, lookedUp, recorded } from './fixtures/fake-gitcode.js'
import { fixedClock } from './helpers/forge-contract.js'
import { tick } from './helpers/ticks.js'

const NOW = Date.parse('2026-12-01T00:00:00.000Z')
const credentialOf = (token, fingerprint) => ({ token, host: 'gitcode.com', source: { variable: 'GITCODE_TOKEN', where: 'shell' }, fingerprint })

async function setup({ override } = {}) {
  const clock = fixedClock(NOW)
  let found = credentialOf(FAKE_TOKEN, 'fp-a')
  const account = createGitcodeAccount({ lookup: async () => lookedUp(found), clock })
  await account.refresh()
  const api = fakeGitcode({ override: (path, query) => (override ? override.current?.(path, query) : undefined) })
  const adapter = createGitcodeAdapter({ settings: normalizeSettings({}), transport: api.transport, clock, account })
  const check = () => checkGitcodeConnection({ account, transport: api.transport, clock, refresh: false })
  return { account, adapter, check, api, switchTo: async (credential) => { found = credential; await account.refresh() } }
}

test('an inbox read before any check leaves the state unknown, so Settings still runs a full check', async () => {
  const { account, adapter } = await setup()
  await adapter.fetch()
  assert.equal(account.status(), null)
})

test('a read keeps what the check found: organizations, the expiry, and a missing permission the read does not use', async () => {
  const override = {}
  const { account, adapter, check } = await setup({ override })
  await check()
  assert.deepEqual(account.status().orgs, [{ path: 'my-org', name: 'my-org' }])
  const { expiresAt } = account.status()
  assert.equal(expiresAt, '2026-12-30T16:00:00.000Z')

  override.current = (path) => (path === '/user/pulls' ? recorded('error-invalid-token') : undefined)
  await assert.rejects(adapter.fetch())
  assert.equal(account.status().state, 'rejected')
  override.current = undefined
  await adapter.fetch()
  assert.deepEqual([account.status().state, account.status().orgs, account.status().expiresAt], ['connected', [{ path: 'my-org', name: 'my-org' }], expiresAt])

  override.current = (path) => (path === '/users/orgs' ? recorded('error-scope-groups') : undefined)
  await check()
  assert.deepEqual([account.status().state, account.status().permission], ['forbidden', 'read_groups'])
  override.current = undefined
  await adapter.fetch()
  assert.deepEqual([account.status().state, account.status().permission], ['forbidden', 'read_groups'],
    'the inbox read does not call /users/orgs, so it cannot clear that')
})

test('a missing permission is the scope GitCode names in its 403, else the one the endpoint needs', async () => {
  const override = {}
  const { account, adapter, check } = await setup({ override })
  const permissionWhen = async (failing, answer) => {
    override.current = (path) => (path === failing ? answer : undefined)
    await check()
    return [account.status().state, account.status().permission]
  }
  assert.deepEqual(await permissionWhen('/user/pulls', recorded('error-scope-pr')), ['forbidden', 'read_pr'])
  assert.deepEqual(await permissionWhen('/user', recorded('error-forbidden')), ['forbidden', 'read_user'], 'no scope in the body: the endpoint\'s')
  const named = (scope) => ({ ...recorded('error-scope-pr'), body: { ...recorded('error-scope-pr').body, error_message: `CH.00000403 authByApiAuthScopeHeader failed, requested scope:${scope} is not covered` } })
  assert.deepEqual(await permissionWhen('/user/pulls', named('read_projects')), ['forbidden', 'read_projects'], 'the body wins over the table')

  // The token is fixed on GitCode's page (same token): a read that gets /user/pulls clears whatever scope it lacked.
  for (const answer of [named('read_projects'), recorded('error-scope-pr')]) {
    await permissionWhen('/user/pulls', answer)
    override.current = undefined
    await adapter.fetch()
    assert.equal(account.status().state, 'connected', `a successful inbox read proves ${answer.body.error_message}`)
  }
})

test('a read that started with the previous token never writes onto the new token\'s state', async () => {
  let release
  const override = { current: (path) => (path === '/user' ? new Promise((resolve) => { release = () => resolve(recorded('error-invalid-token')) }) : undefined) }
  const { account, adapter, check, switchTo } = await setup({ override })
  const reading = adapter.fetch()
  await tick()
  await switchTo(credentialOf(FAKE_TOKEN, 'fp-b'))
  override.current = undefined
  await check()
  assert.equal(account.status().state, 'connected')
  release()
  await assert.rejects(reading)
  assert.equal(account.status().state, 'connected', 'the old token\'s 401 does not mark the new token rejected')
})

test('the state says whether the token is for a self-hosted GitCode (GC_HOST), so the card can name its host', async () => {
  const clock = fixedClock(NOW)
  const unreachable = { get: async () => { throw new ForgeError('network', 'GitCode could not be reached (ENOTFOUND)', { reason: 'network' }) } }
  const stateFor = async (credential, host = credential.host) => {
    const account = createGitcodeAccount({ lookup: async () => lookedUp(credential, host), clock })
    const { state, host: shown, selfHosted } = await checkGitcodeConnection({ account, transport: unreachable, clock })
    return { state, host: shown, selfHosted }
  }
  assert.deepEqual(await stateFor({ ...credentialOf(FAKE_TOKEN, 'fp-a'), host: 'git.example.com', source: { file: 'gc' } }), { state: 'unreachable', host: 'git.example.com', selfHosted: true })
  assert.deepEqual(await stateFor(credentialOf(FAKE_TOKEN, 'fp-a')), { state: 'unreachable', host: 'gitcode.com', selfHosted: false })
  assert.deepEqual(await stateFor({ ...credentialOf(FAKE_TOKEN, 'fp-a'), host: 'atomgit.com' }), { state: 'unreachable', host: 'atomgit.com', selfHosted: false })
  assert.deepEqual(await stateFor(null, 'gitcode.com'), { state: 'no-token', host: 'gitcode.com', selfHosted: false })
})

test('with no token found, the state still names a self-hosted GC_HOST, so the card does not suggest the ignored token variables', async () => {
  const clock = fixedClock(NOW)
  const unused = { get: async () => { throw new Error('no request without a token') } }
  let host = 'git.example.com'
  const account = createGitcodeAccount({ lookup: async () => lookedUp(null, host), clock })
  const { state, source, host: shown, selfHosted } = await checkGitcodeConnection({ account, transport: unused, clock })
  assert.deepEqual({ state, source, host: shown, selfHosted }, { state: 'no-token', source: null, host: 'git.example.com', selfHosted: true })
  assert.equal((await checkGitcodeConnection({ account, transport: unused, clock })).invalidHost, false)
  host = 'localhost:8080'
  const invalid = await checkGitcodeConnection({ account, transport: unused, clock })
  assert.deepEqual([invalid.host, invalid.selfHosted, invalid.invalidHost], ['localhost:8080', true, true], 'a GC_HOST that is no host name says so: no gc login can help')
  host = 'gitcode.com'
  assert.equal(await account.refresh(), true, 'a changed GC_HOST is a change, so the kept status is dropped')
  assert.equal(account.status(), null)
  assert.equal(account.host(), 'gitcode.com')
})
