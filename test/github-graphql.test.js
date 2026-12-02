/**
 * One GraphQL request through `gh` (`ghGraphql`) over a fake transport that
 * answers every run with fixed output: the cancel signal it hands `gh` and
 * the errors it reports for output that is no GraphQL response.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ForgeError } from '../forges/contract.js'
import { ghGraphql } from '../forges/github/gh.js'
import { handle } from './fixtures/fake-gh.js'

/** A `gh` that exits with `exitCode` and prints `stdout`; `runs` records each spawn spec. */
function fakeGh(stdout, exitCode = 0) {
  const runs = []
  const transport = {
    spawn: (spec) => {
      runs.push(spec)
      return handle(exitCode, stdout)
    },
  }
  const deps = { transport, settings: { ghCommand: 'gh', cwd: '/work', timeoutMs: 5000 }, clock: { sleep: async () => {} } }
  return { deps, runs }
}

test('a null cancel signal is no signal: gh still gets its time limit', async () => {
  const { deps, runs } = fakeGh('{"data":{"viewer":{"login":"me"}}}')
  const result = await ghGraphql(deps, 'query { viewer { login } }', {}, { signal: null })
  assert.deepEqual(result, { data: { viewer: { login: 'me' } }, errors: [] })
  assert.ok(runs[0].signal instanceof AbortSignal, 'the run is stopped at the time limit')
})

test('a JSON answer that is no object is a server error, not a crash', async () => {
  for (const stdout of ['null', '42', '"text"', '[]']) {
    const { deps } = fakeGh(stdout)
    await assert.rejects(ghGraphql(deps, 'query { viewer { login } }', {}),
      (error) => error instanceof ForgeError && error.code === 'server' && error.reason === 'failed', stdout)
  }
})

test('a null entry in GraphQL errors is reported, not a crash', async () => {
  const { deps } = fakeGh('{"data":null,"errors":[null]}')
  await assert.rejects(ghGraphql(deps, 'query { viewer { login } }', {}),
    (error) => error instanceof ForgeError && error.code === 'server' && error.message === 'GraphQL error')
})

test('an empty entry before a GraphQL error leaves its message', async () => {
  const { deps } = fakeGh('{"data":null,"errors":[null,{"type":"RATE_LIMITED","message":"API rate limit exceeded for user"}]}')
  await assert.rejects(ghGraphql(deps, 'query { viewer { login } }', {}),
    (error) => error instanceof ForgeError && error.code === 'rate-limit' && error.message === 'API rate limit exceeded for user')
})
