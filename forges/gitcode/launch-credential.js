/**
 * Triage Desk — the GitCode credential in launcher scripts. The token never
 * passes through DSH: a launcher script for a GitCode row looks it up on the
 * machine the agent runs on (the local computer or the SSH host), with the
 * host's lookup order (`./credential.js`), and exports it to the agent as
 * `GITCODE_TOKEN`; the scripts hold the lookup, never a token. The SSH host
 * check runs the same lookup and prints only whether a token was found.
 *
 * `launch-credential.sh` (POSIX sh, also run by macOS's zsh launchers and on
 * SSH hosts) and `launch-credential.ps1` (Windows PowerShell 5.1) are the two
 * implementations; `dev/smoke-gitcode-launch.mjs` runs each against the
 * same cases.
 */

import { readFileSync } from 'node:fs'

const POSIX = readFileSync(new URL('./launch-credential.sh', import.meta.url), 'utf8')
const POWERSHELL = readFileSync(new URL('./launch-credential.ps1', import.meta.url), 'utf8')

/** A POSIX single-quoted word. */
const quote = (value) => "'" + String(value).split("'").join("'\\''") + "'"

/**
 * The lines a launcher script runs before the agent so it gets the
 * credential: `shell` is the launcher's (`posix` or `powershell`),
 * `platform` the machine's (`darwin` probes zsh, as the host does), `where`
 * names the machine in the notice when no token is found.
 * @returns {string[]}
 */
export function gitcodeLaunchEnvironment({ shell, platform, where = 'this computer' }) {
  if (shell === 'powershell') return POWERSHELL.trimEnd().split('\n')
  return [
    'td_gc_where=' + quote(where),
    ...(platform === 'darwin' ? ['td_gc_login_shell=/bin/zsh'] : []),
    ...POSIX.trimEnd().split('\n'),
    'td_gitcode_export',
  ]
}

/**
 * POSIX lines for the SSH host check: print `__td_credential__gitcode`, a
 * tab and `present` or `missing`, never the token.
 * @returns {string[]}
 */
export function gitcodeCredentialCheck() {
  return [...POSIX.trimEnd().split('\n'), 'td_gitcode_report']
}
