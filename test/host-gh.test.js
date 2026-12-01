/**
 * GitHub CLI discovery (`createGh`) over a fake executable lookup: the path
 * a read runs `gh` from.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGh } from '../host/gh.js'

/** A machine whose `gh` is installed at `state.installed`, or missing while it is null. */
function machine() {
  const state = { installed: null, lookups: 0 }
  const findExecutable = async (candidates) => {
    state.lookups += 1
    return state.installed !== null && candidates.includes(state.installed) ? state.installed : null
  }
  const settings = { ghCommand: 'gh', cwd: '/work' }
  const gh = createGh({ settings, platform: 'darwin', findExecutable, runProcess: async () => ({ code: 1, stdout: '', stderr: '' }) })
  return { state, settings, gh }
}

test('a gh installed after the first read is found by the next read, without a restart', async () => {
  const { state, settings, gh } = machine()
  await gh.resolveGh()
  assert.equal(settings.ghCommand, 'gh', 'nothing found: the saved command stays')
  state.installed = '/opt/homebrew/bin/gh'
  await gh.resolveGh()
  assert.equal(settings.ghCommand, '/opt/homebrew/bin/gh')
})

test('a gh once found is not looked up again', async () => {
  const { state, settings, gh } = machine()
  state.installed = '/opt/homebrew/bin/gh'
  await gh.resolveGh()
  await gh.resolveGh()
  assert.equal(settings.ghCommand, '/opt/homebrew/bin/gh')
  assert.equal(state.lookups, 1)
})
