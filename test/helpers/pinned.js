/**
 * Pinned output for characterization tests: `assertPinned(name, value)`
 * compares `value` with `test/pinned/<name>.json` by `assert.deepStrictEqual`.
 * With `UPDATE_PINNED=1` (set by `npm run test:update`) it rewrites the file
 * instead, so a deliberate behavior change is reviewed as a diff of that file.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const UPDATE = process.env.UPDATE_PINNED === '1'

/** Fields that differ between runs of the same build; dropped before comparing. */
function stable(snapshot) {
  const copy = structuredClone(snapshot)
  if (copy.meta) delete copy.meta.durationMs
  return copy
}

/** Plain JSON data: what the file can hold (undefined fields dropped). */
const asJson = (value) => JSON.parse(JSON.stringify(value))

export function assertPinned(name, { snapshot, ...rest }) {
  const file = fileURLToPath(new URL(`../pinned/${name}.json`, import.meta.url))
  const actual = asJson({ snapshot: stable(snapshot), ...rest })
  if (UPDATE) {
    fs.writeFileSync(file, JSON.stringify(actual, null, 2) + '\n')
    return
  }
  assert.ok(fs.existsSync(file), `${name}: no pinned file test/pinned/${name}.json; run npm run test:update and review it`)
  const expected = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepStrictEqual(actual, expected, `${name}: output differs from test/pinned/${name}.json; if the change is intended, run npm run test:update and review the diff`)
}
