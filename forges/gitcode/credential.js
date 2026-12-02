/**
 * Triage Desk — the GitCode credential lookup, defined once: the host's
 * connection check and reads use it, and the launcher scripts follow the
 * same order (`TOKEN_VARIABLES`, `GC_CONFIG`).
 *
 * The token variables are checked as the `gc` CLI checks them (`GC_TOKEN`,
 * then `GITCODE_TOKEN`; read in `atomgit-cli/cli` at `fc5a6c3`, #70), then
 * `ATOMGIT_TOKEN`, the name the official API guide uses. Where:
 * 1. the plugin's own environment, so a session token wins when DSH was
 *    started from a terminal;
 * 2. on macOS and Linux, the login shell's environment, so a DSH started
 *    from the GUI sees the exports in the shell profile;
 * 3. on Windows, the user and then the machine environment, so a `setx` made
 *    after DSH started is found without a restart;
 * 4. the `gc` login file, `auth.json` in `GC_CONFIG_DIR` or `~/.config/gc`
 *    (also under the user profile on Windows): the token of the host's
 *    active user (`hosts.<host>.users.<active_user>.token`); gitcode.com and
 *    atomgit.com each read the other's login when they have none.
 * `GC_HOST` (a self-hosted deployment) is looked up the same way; like `gc`,
 * the token variables count only for the public hosts, and another host's
 * token comes from the login file.
 *
 * A token reaches the host only through a subprocess's output or the login
 * file, never through command arguments, and it is never logged or saved.
 */

import { createHash } from 'node:crypto'
import path from 'node:path'
import { loginProbe } from '../login-probe.js'
import { DEFAULT_HOST } from './api.js'

/** The token variables, in the order they are tried. */
export const TOKEN_VARIABLES = Object.freeze(['GC_TOKEN', 'GITCODE_TOKEN', 'ATOMGIT_TOKEN'])
/** The variables the lookup reads besides the tokens. */
const OTHER_VARIABLES = ['GC_HOST', 'GC_CONFIG_DIR']
/** Every variable the lookup reads, in the probe's field order. */
export const VARIABLES = Object.freeze([...TOKEN_VARIABLES, ...OTHER_VARIABLES])
/** Hosts whose token the variables hold: the public platform under either name. */
export const PUBLIC_HOSTS = Object.freeze(['gitcode.com', 'atomgit.com'])
/** The field before the values in a probe's output line. */
export const MARKER = '__td_gc__'
/** How long the login-shell or PowerShell probe may take; the launcher scripts' probe gets as long. */
export const LOOKUP_TIMEOUT_MS = 8000
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d{1,5})?$/

/**
 * A found credential. `source` says where, never what: `{ variable, where }`
 * (`where`: `process`, `shell`, `user` or `machine`) or `{ file: 'gc' }`.
 * @typedef {{ token: string, host: string, source: { variable: string, where: string } | { file: 'gc' }, fingerprint: string }} GitcodeCredential
 */

/**
 * A host as `GC_HOST` may spell it (`https://Example.com/`), or null when it
 * is not a host name. The port is read as a number, and as the API and
 * the web host are https, port 443 is left out (`git.example.com:443` is
 * `git.example.com`), as links and `URL.host` write it; another port stays.
 */
export function normalizeHost(value) {
  if (typeof value !== 'string') return null
  const host = value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '').replace(/^www\./, '')
  return HOSTNAME.test(host) ? host.replace(/:0+(?=\d)/, ':').replace(/:443$/, '') : null
}

/**
 * Argv of the login-shell probe: prints one marked, tab-separated line with
 * every variable. zsh and bash run `-lic`, other shells `-lc`, and `printf`
 * goes through `builtin` where the shell has it, as the executable probe
 * (`launcher/executable-probe.js`) does, for the reasons recorded there:
 * zsh reads `.zshrc` and a Debian-style `.bashrc` sets its exports only in
 * interactive shells, and an interactive shell expands rc-file aliases. The
 * script names the variables only; their values reach the host on stdout.
 * Verified under an isolated HOME, stdin closed: bash 5.3 `-lic` printed an
 * export from `.bashrc` (sourced by `.bash_profile`) after rc-file noise,
 * and dash 0.5 `-lc` an export from `.profile`; an unset variable prints an
 * empty field. zsh is not installed on the machine that verified this; it
 * gets the flags the executable probe verified with zsh 5.9. `+m` and the
 * runner (`../login-probe.js`) keep an interactive shell off a terminal DSH
 * was started from, and stop it with what it started at the limit.
 */
function shellProbe(shell) {
  const base = path.basename(String(shell || ''))
  const interactive = base === 'zsh' || base === 'bash'
  return [shell, ...(interactive ? ['+m', '-lic'] : ['-lc']), `${interactive ? 'builtin ' : ''}${probePrintf()}`]
}

/**
 * The probe's command: one marked, tab-separated line with every variable.
 * The launcher scripts' lookup (`launch-credential.sh`) runs the same text.
 */
export function probePrintf() {
  const fields = VARIABLES.map((name) => `"\${${name}-}"`).join(' ')
  return `printf '${MARKER}${'\\t%s'.repeat(VARIABLES.length)}\\n' ${fields}`
}

/**
 * Argv of the Windows probe: PowerShell 5.1 reads each variable from the
 * user and the machine environment with
 * `[Environment]::GetEnvironmentVariable(name, 'User' | 'Machine')`, which
 * reads the registry, so a value `setx` wrote after DSH started is seen
 * (https://learn.microsoft.com/en-us/dotnet/api/system.environment.getenvironmentvariable#system-environment-getenvironmentvariable(system-string-system-environmentvariabletarget)).
 * One line per target: the marker, the target, then each value, written to
 * stdout as UTF-8 bytes as the host reads them, not in the console's code
 * page, and without changing it (`locateExecutables` in host/processes.js).
 */
function windowsProbe() {
  const names = VARIABLES.map((name) => `'${name}'`).join(',')
  const script = `$tdOut=[Console]::OpenStandardOutput(); foreach($t in 'User','Machine'){ $v=@(${names}) | ForEach-Object { [string][Environment]::GetEnvironmentVariable($_, $t) }; $tdBytes=[Text.UTF8Encoding]::new($false).GetBytes('${MARKER}' + [char]9 + $t + [char]9 + ($v -join [char]9) + [char]10); $tdOut.Write($tdBytes,0,$tdBytes.Length) }`
  return ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script]
}

/** The probe's lines as `{ where, values }`, values keyed by variable. Noise from rc files is ignored. */
function parseProbe(stdout, where) {
  const found = []
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const fields = line.split('\t')
    const at = fields.indexOf(MARKER)
    if (at === -1) continue
    const rest = fields.slice(at + 1)
    const target = where === null ? rest.shift() : where
    if (rest.length < VARIABLES.length) continue
    found.push({ where: target.toLowerCase(), values: Object.fromEntries(VARIABLES.map((name, index) => [name, rest[index].trim()])) })
  }
  return found
}

/** A fingerprint of a credential: a short hash of where it came from, the host and the token. Never the token. */
function fingerprint(host, source, token) {
  return createHash('sha256').update(JSON.stringify([host, source, token])).digest('hex').slice(0, 16)
}

/**
 * The active user's token for `host` in a parsed `auth.json`, or null. A
 * public host without a login of its own reads the other public host's:
 * gitcode.com and atomgit.com are one platform. This goes further than `gc`,
 * which reads only the login saved for its host, and is safe because a
 * token belongs to the account, not to a host name: the same token read the
 * same data from `api.gitcode.com` and `api.atomgit.com` (#70,
 * `test/fixtures/gitcode/README.md`), and the token variables already serve
 * either host. A self-hosted host never takes a public login. `host` is
 * normalized (no `:443`), and a login `gc` saved under `<host>:443` is the
 * same server's. The first of those keys present wins, also when it holds no
 * login, as in the launch scripts.
 */
function loginFileToken(auth, host) {
  const hosts = auth && typeof auth === 'object' && auth.hosts && typeof auth.hosts === 'object' ? auth.hosts : {}
  const other = PUBLIC_HOSTS.includes(host) ? PUBLIC_HOSTS.find((name) => name !== host) : undefined
  const key = [host, `${host}:443`, other].find((name) => name !== undefined && Object.hasOwn(hosts, name))
  const entry = key === undefined ? undefined : hosts[key]
  if (!entry || typeof entry !== 'object' || typeof entry.active_user !== 'string') return null
  const user = entry.users && typeof entry.users === 'object' ? entry.users[entry.active_user] : null
  return user && typeof user.token === 'string' && user.token.trim() !== '' ? user.token.trim() : null
}

/**
 * Looks the credential up. `env` is the plugin's environment, `platform`
 * `process.platform`, `runProcess(argv, { timeoutMs })` the host's process
 * runner (`{ code, stdout }`), `readFile(path)` reads a file as text,
 * `homedir` the user's home and `shell` the login shell (macOS: zsh).
 * Resolves the credential (null when no token is found) and the host it is
 * for, found or not: `GC_HOST` as a host name, as set when it is not one,
 * else `gitcode.com`.
 * @returns {Promise<{ credential: GitcodeCredential | null, host: string }>}
 */
export async function lookupGitcodeCredential({ env, platform, runProcess, readFile, homedir, shell }) {
  const layers = [{ where: 'process', values: Object.fromEntries(VARIABLES.map((name) => [name, typeof env[name] === 'string' ? env[name].trim() : ''])) }]
  const probe = platform === 'win32' ? { argv: windowsProbe(), timeoutMs: LOOKUP_TIMEOUT_MS } : loginProbe(shellProbe(shell), LOOKUP_TIMEOUT_MS)
  try {
    const result = await runProcess(probe.argv, { timeoutMs: probe.timeoutMs })
    layers.push(...parseProbe(result.stdout, platform === 'win32' ? null : 'shell'))
  } catch {
    // The probe could not run: the plugin's environment and the login file still count.
  }
  const first = (name) => layers.map((layer) => layer.values[name]).find((value) => typeof value === 'string' && value !== '') || ''
  const setHost = first('GC_HOST')
  const host = setHost === '' ? DEFAULT_HOST : normalizeHost(setHost)
  // A GC_HOST that is not a host name finds no credential: its token must never go to the public API.
  if (host === null) return { credential: null, host: setHost }
  return { credential: await findCredential(layers, host, first('GC_CONFIG_DIR') || path.join(homedir, '.config', 'gc'), readFile), host }
}

/** The credential for `host` in the probe's `layers` or the gc login file in `dir`, or null. */
async function findCredential(layers, host, dir, readFile) {
  const found = (token, source) => ({ token, host, source, fingerprint: fingerprint(host, source, token) })
  if (PUBLIC_HOSTS.includes(host)) {
    for (const layer of layers) {
      for (const variable of TOKEN_VARIABLES) {
        const token = layer.values[variable]
        if (typeof token === 'string' && token !== '') return found(token, { variable, where: layer.where })
      }
    }
  }
  let auth = null
  try {
    auth = JSON.parse(await readFile(path.join(dir, 'auth.json')))
  } catch {
    return null
  }
  const token = loginFileToken(auth, host)
  return token === null ? null : found(token, { file: 'gc' })
}
