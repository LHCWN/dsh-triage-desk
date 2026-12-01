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
import { LOOKUP_TIMEOUT_MS, MARKER, PUBLIC_HOSTS, TOKEN_VARIABLES, VARIABLES, probePrintf } from './credential.js'

/**
 * A POSIX single-quoted word, like `shellQuote` of
 * `launcher/agent-command.js` (repeated because forge modules don't import
 * the launcher layer), but with an apostrophe written `'"'"'` rather than
 * `'\''`: the SSH host check
 * reaches the host as a single-quoted `sh -c` argument its login shell
 * parses, and fish reads `\'` inside single quotes as an escape (fish(1),
 * "Quotes"), which would end the quoting in the wrong place.
 */
const quote = (value) => "'" + String(value).split("'").join(`'"'"'`) + "'"
/** A PowerShell list of single-quoted strings. */
const psList = (values) => values.map((value) => "'" + value + "'").join(', ')

/**
 * The lookup's constants, from credential.js, so the scripts follow the
 * host's lookup, then the script's lines; a CRLF checkout (`.gitattributes`
 * asks for LF) still gives single lines.
 */
const POSIX_LINES = Object.freeze([
  'td_gc_vars=' + quote(VARIABLES.join(' ')),
  'td_gc_tokens=' + TOKEN_VARIABLES.length,
  'td_gc_public=' + quote(PUBLIC_HOSTS.join(' ')),
  'td_gc_marker=' + quote(MARKER),
  'td_gc_printf=' + quote(probePrintf()),
  'td_gc_timeout=' + LOOKUP_TIMEOUT_MS / 1000,
  ...readFileSync(new URL('./launch-credential.sh', import.meta.url), 'utf8').trimEnd().split(/\r?\n/),
])
const POWERSHELL_LINES = Object.freeze([
  '$tdGcNames = ' + psList(VARIABLES),
  '$tdGcTokens = ' + psList(TOKEN_VARIABLES),
  '$tdGcPublic = ' + psList(PUBLIC_HOSTS),
  ...readFileSync(new URL('./launch-credential.ps1', import.meta.url), 'utf8').trimEnd().split(/\r?\n/),
])

/**
 * The lines a launcher script runs before the agent so it gets the
 * credential: `shell` is the launcher's (`posix` or `powershell`), `where`
 * names the machine in the notice when no token is found.
 * @returns {string[]}
 */
export function gitcodeLaunchEnvironment({ shell, where = 'this computer' }) {
  if (shell === 'powershell') return [...POWERSHELL_LINES]
  return ['td_gc_where=' + quote(where), ...POSIX_LINES, 'td_gitcode_export']
}

/**
 * POSIX lines for the SSH host check: print `__td_credential__gitcode`, a
 * tab and `present` or `missing`, never the token.
 * @returns {string[]}
 */
export function gitcodeCredentialCheck() {
  return [...POSIX_LINES, 'td_gitcode_report']
}
