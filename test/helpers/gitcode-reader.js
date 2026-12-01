/**
 * `gitcodeReader(now, fake)`: the GitCode adapter with default settings over
 * the fake GitCode API (`fake`: `fakeGitcode` options) at a fixed `now`, its
 * account refreshed, with `read(signal)` fetching once, failing on any
 * request the fake rejected, and classifying the facts with bot reviews left
 * out and green checks required. `reasons(classified)` is
 * `{ section: [id reason, …] }` for the non-empty sections.
 */
import assert from 'node:assert/strict'
import { classify } from '../../classify.js'
import { createGitcodeAccount, createGitcodeAdapter } from '../../forges/gitcode/index.js'
import { normalizeSettings } from '../../settings.js'
import { FAKE_CREDENTIAL, fakeGitcode, lookedUp } from '../fixtures/fake-gitcode.js'
import { fixedClock } from './forge-contract.js'

export async function gitcodeReader(now, fake) {
  const clock = fixedClock(now)
  const api = fakeGitcode(fake)
  const account = createGitcodeAccount({ lookup: async () => lookedUp(FAKE_CREDENTIAL), clock })
  await account.refresh()
  const adapter = createGitcodeAdapter({ settings: normalizeSettings({}), transport: api.transport, clock, account })
  const read = async (signal) => {
    const result = await adapter.fetch({ signal })
    assert.deepEqual(api.errors, [], 'the fake GitCode accepted every request')
    const classified = classify(result.facts, { me: result.me, includeBotReviews: false, requireGreenChecks: true }, now)
    return { result, classified }
  }
  return { api, read }
}

export const reasons = (classified) => Object.fromEntries(Object.entries(classified).filter(([, rows]) => rows.length > 0)
  .map(([id, rows]) => [id, rows.map((row) => `${row.id} ${row.reason}`)]))
