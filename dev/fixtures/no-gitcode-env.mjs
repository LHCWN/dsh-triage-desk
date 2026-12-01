/**
 * Imported first by the smokes that apply the host: removes any GitCode
 * token from this process's environment and points the `gc` login file at a
 * directory that does not exist, so a developer's own token never makes a
 * smoke reach GitCode. A smoke that tests GitCode sets its fake token itself.
 */
import os from 'node:os'
import path from 'node:path'

for (const name of ['GC_TOKEN', 'GITCODE_TOKEN', 'ATOMGIT_TOKEN', 'GC_HOST']) delete process.env[name]
process.env.GC_CONFIG_DIR = path.join(os.tmpdir(), 'triage-desk-no-gc-login')
