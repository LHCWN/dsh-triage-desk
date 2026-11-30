/**
 * Pinned output for characterization tests: `assertPinned(name, value)`
 * compares `value`, as JSON, with `test/pinned/<name>.json` by
 * `assert.deepStrictEqual`. With `UPDATE_PINNED=1` (set by
 * `npm run test:update`) it rewrites the file instead, so a deliberate
 * behavior change is reviewed as a diff of that file.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const UPDATE = process.env.UPDATE_PINNED === '1'

export function assertPinned(name, value) {
  const shown = `test/pinned/${name}.json`
  const file = fileURLToPath(new URL(`../pinned/${name}.json`, import.meta.url))
  // What the file can hold: undefined fields are dropped.
  const actual = JSON.parse(JSON.stringify(value))
  if (UPDATE) {
    fs.writeFileSync(file, JSON.stringify(actual, null, 2) + '\n')
    return
  }
  assert.ok(fs.existsSync(file), `${name}: no pinned file ${shown}; run npm run test:update and review it`)
  const expected = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepStrictEqual(actual, expected, `${name}: output differs from ${shown}; if the change is intended, run npm run test:update and review the diff`)
}
