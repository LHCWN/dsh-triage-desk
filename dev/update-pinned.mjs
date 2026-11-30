/**
 * Rewrites the pinned characterization output under `test/pinned/` by running
 * the `node:test` suite with `UPDATE_PINNED=1`. Review the resulting diff like
 * code. Run with `npm run test:update`; extra arguments go to `node --test`
 * (for example one test file).
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const result = spawnSync(process.execPath, ['--test', ...(args.length > 0 ? args : ['test/**/*.test.js'])], {
  cwd: root,
  env: { ...process.env, UPDATE_PINNED: '1' },
  stdio: 'inherit',
})
process.exit(result.status ?? 1)
