/**
 * Rewrites the pinned characterization output under `test/pinned/` by running
 * the `node:test` suite with `UPDATE_PINNED=1`. Review the resulting diff like
 * code. Run with `npm run test:update`; extra arguments go to `node --test`.
 * Without a test file among them the whole suite runs, and pinned files that
 * no test wrote any more are deleted, so the diff shows them as removed.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const pinned = path.join(root, 'test', 'pinned')
const args = process.argv.slice(2)
const wholeSuite = args.every((arg) => arg.startsWith('-'))
// assertPinned appends each name it writes to this log.
const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-')), 'written.txt')
fs.writeFileSync(log, '')
const result = spawnSync(process.execPath, ['--test', ...args, ...(wholeSuite ? ['test/**/*.test.js'] : [])], {
  cwd: root,
  env: { ...process.env, UPDATE_PINNED: '1', UPDATE_PINNED_LOG: log },
  stdio: 'inherit',
})
// A filtered run (--test-name-pattern) writes only some files; keep the rest.
const filtered = args.some((arg) => arg.startsWith('--test-name-pattern') || arg.startsWith('--test-skip-pattern'))
if (result.status === 0 && wholeSuite && !filtered) {
  const written = new Set(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((name) => name + '.json'))
  for (const name of fs.readdirSync(pinned)) {
    if (!name.endsWith('.json') || written.has(name)) continue
    fs.rmSync(path.join(pinned, name))
    console.log(`removed test/pinned/${name}: no test pins it`)
  }
}
fs.rmSync(path.dirname(log), { recursive: true, force: true })
process.exit(result.status ?? 1)
