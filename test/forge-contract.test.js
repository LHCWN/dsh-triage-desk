/**
 * The contract suite's own guard: a read that takes time or network from the
 * system instead of the injected clock and transport fails.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withoutSystemClockOrNetwork } from './helpers/forge-contract.js'

test('the guard refuses the system clock, timers and fetch, and restores them', async () => {
  for (const use of [() => Date.now(), () => new Date(), () => setTimeout(() => {}, 0), () => fetch('https://example.com')]) {
    await assert.rejects(withoutSystemClockOrNetwork(async () => use()), /injected clock and transport/)
  }
  assert.equal(await withoutSystemClockOrNetwork(async () => new Date('2026-01-08T12:00:00Z').toISOString()), '2026-01-08T12:00:00.000Z')
  assert.equal(typeof Date.now(), 'number', 'the real clock is back')
})
