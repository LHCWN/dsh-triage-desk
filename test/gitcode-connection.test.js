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
import { FAKE_TOKEN, fakeGitcode, recorded } from './fixtures/fake-gitcode.js'
import { fixedClock } from './helpers/forge-contract.js'

const NOW = Date.parse('2026-12-01T00:00:00.000Z')
const credentialOf = (token, fingerprint) => ({ token, host: 'gitcode.com', source: { variable: 'GITCODE_TOKEN', where: 'shell' }, fingerprint })

async function setup({ override } = {}) {
  const clock = fixedClock(NOW)
  let found = credentialOf(FAKE_TOKEN, 'fp-a')
  const account = createGitcodeAccount({ lookup: async () => found, clock })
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

  override.current = (path) => (path === '/users/orgs' ? recorded('error-forbidden') : undefined)
  await check()
  assert.deepEqual([account.status().state, account.status().permission], ['forbidden', 'all_groups'])
  override.current = undefined
  await adapter.fetch()
  assert.deepEqual([account.status().state, account.status().permission], ['forbidden', 'all_groups'],
    'the inbox read does not call /users/orgs, so it cannot clear that')
})

test('a read that started with the previous token never writes onto the new token\'s state', async () => {
  let release
  const override = { current: (path) => (path === '/user' ? new Promise((resolve) => { release = () => resolve(recorded('error-invalid-token')) }) : undefined) }
  const { account, adapter, check, switchTo } = await setup({ override })
  const reading = adapter.fetch()
  await new Promise((resolve) => setImmediate(resolve))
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
  const stateFor = async (credential) => {
    const account = createGitcodeAccount({ lookup: async () => credential, clock })
    const { host, selfHosted } = await checkGitcodeConnection({ account, transport: unreachable, clock })
    return { host, selfHosted }
  }
  assert.deepEqual(await stateFor({ ...credentialOf(FAKE_TOKEN, 'fp-a'), host: 'git.example.com', source: { file: 'gc' } }), { host: 'git.example.com', selfHosted: true })
  assert.deepEqual(await stateFor(credentialOf(FAKE_TOKEN, 'fp-a')), { host: 'gitcode.com', selfHosted: false })
  assert.deepEqual(await stateFor({ ...credentialOf(FAKE_TOKEN, 'fp-a'), host: 'atomgit.com' }), { host: 'atomgit.com', selfHosted: false })
  assert.deepEqual(await stateFor(null), { host: null, selfHosted: false })
})
