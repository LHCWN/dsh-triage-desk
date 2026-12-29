/**
 * Checks that the published package loads: copies exactly the files
 * `npm pack` would ship into a temporary directory and imports the host entry
 * from there, so a module missing from package.json `files` fails here with
 * ERR_MODULE_NOT_FOUND instead of in a user's install. The package has no
 * runtime dependencies, so nothing else is installed.
 * Run by `npm run check:package` and as part of `npm run check`.
 */
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import semver from 'semver'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const pack = JSON.parse(execSync('npm pack --dry-run --json --ignore-scripts', { cwd: root, encoding: 'utf8' }))
const files = pack[0].files.map((file) => file.path)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-desk-pack-'))
try {
  for (const file of files) {
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true })
    fs.copyFileSync(path.join(root, file), path.join(dir, file))
  }
  // DSH's evaluatePluginCompatibility includes prereleases in range checks.
  const { engines } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const supports = (version) => semver.satisfies(version, engines.dsh, { includePrerelease: true })
  for (const version of ['0.2.2-rc.2', '0.3.0', '0.4.0-rc.1', '0.4.0']) {
    assert.ok(supports(version), `engines.dsh "${engines.dsh}" must allow DSH ${version}`)
  }
  for (const version of ['0.2.2-rc.1', '0.5.0-alpha.1', '0.5.0']) {
    assert.ok(!supports(version), `engines.dsh "${engines.dsh}" must exclude DSH ${version}`)
  }
  const host = await import(pathToFileURL(path.join(dir, 'index.js')).href)
  assert.equal(typeof host.apply, 'function', 'the packed host entry exports apply')
  console.log(`package OK: ${files.length} files, the host entry loads from the packed files`)
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
