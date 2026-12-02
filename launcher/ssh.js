import { promises as fs, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { AGENT_PRESETS } from './agents.js'
import { agentExecutable, shellQuote } from './agent-command.js'
import { environmentLines } from './common.js'
import { FORGE_LAUNCH, repoKey } from './forges.js'
import { LOGIN_PROBE_RUNNER } from '../forges/login-probe.js'
import { PASTE_WRAPPER_PY, sanitizePastePrompt } from './paste-wrapper.js'

// Remote presets run the installed program by name, independent of any local
// executable path, platform-specific command or agent discovery result.
export const SSH_AGENTS = AGENT_PRESETS.map(({ id, label }) => ({ id, label }))

const scanScript = readFileSync(new URL('./ssh-repositories.sh', import.meta.url), 'utf8')
const selectFolder = readFileSync(new URL('./ssh-select-folder.sh', import.meta.url), 'utf8')
const selectAgent = readFileSync(new URL('./ssh-select-agent.sh', import.meta.url), 'utf8')

/**
 * How long each remote profile probe of ssh-environment.sh may take, in
 * seconds. The probes (`$SHELL -ic`, then `-lic`) run through the host
 * probes' runner, `td_probe_run` (`forges/login-probe.js`), so a profile that
 * hangs or waits for input holds neither the launch nor the host check:
 * - under `ssh -tt` an interactive bash takes the terminal and keeps it when
 *   it is killed, so the probe runs without one: under setsid(1) where the
 *   host has it, else perl's `POSIX::setsid` (`PERL_SETSID`; macOS and the
 *   BSDs have perl but no setsid(1)). With neither, a bash stopped at the
 *   limit can leave the terminal unusable; zsh's `+m` keeps it off the
 *   terminal;
 * - its output goes to a file (a pipe only without mktemp), so a command an
 *   rc file left running, which the runner stops only with ps(1) or a
 *   session of its own, holds no pipe open;
 * - a probe stopped at the limit (status above 128) contributes nothing, and
 *   the launch names it; the other still runs, since a bash .bash_profile
 *   need not read .bashrc.
 */
export const SSH_PROFILE_LIMIT_S = 10
/** Lets the probe runner detach with perl where setsid(1) is missing; every SSH script sets it, for GitCode's lookup too. */
const PERL_SETSID = 'td_probe_perl_setsid=yes'
const environment = 'agent_names=' + shellQuote(SSH_AGENTS.map(({ id }) => id).join(' ')) + '\n' +
  'td_profile_limit=' + SSH_PROFILE_LIMIT_S + '\n' + LOGIN_PROBE_RUNNER.join('\n') + '\n' +
  readFileSync(new URL('./ssh-environment.sh', import.meta.url), 'utf8')
export const SSH_ALIAS = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/

/**
 * The remote command that runs `script` under sh. OpenSSH hands it to the
 * user's login shell, which may be fish: inside single quotes fish reads
 * `\\` and `\'` as escapes (fish(1), "Quotes", checked with fish 4.2), so
 * a backslash in the script, or before `shellQuote`'s `'\''`, would change. Here
 * an apostrophe is written `'"'"'` and a backslash `'\\'` (outside the
 * quotes, where sh and fish both read `\\` as one backslash), so sh and fish
 * pass the same script to `sh -c`. Every remote `sh -c` script goes through it.
 */
function remoteSh(script) {
  return "sh -c '" + script.replace(/['\\]/g, (char) => (char === "'" ? `'"'"'` : `'\\\\'`)) + "'"
}

// OpenSSH resolves the connection settings when the user selects a named host.
export async function configuredSshHosts(home = os.homedir()) {
  const directory = path.join(home, '.ssh')
  const aliases = new Set()
  const visited = new Set()
  async function read(file) {
    if (visited.has(file) || visited.size >= 64) return
    visited.add(file)
    let contents
    try {
      const stat = await fs.stat(file)
      if (!stat.isFile() || stat.size > 1024 * 1024) return
      contents = await fs.readFile(file, 'utf8')
    } catch { return }
    for (const line of contents.split(/\r?\n/)) {
      const directive = /^\s*(Host|Include)(?:\s*=\s*|\s+)([^#]+)/i.exec(line)
      if (!directive) continue
      const words = directive[2].match(/"[^"]*"|'[^']*'|[^\s]+/g) || []
      for (const word of words) {
        const value = word.replace(/^["']|["']$/g, '')
        if (directive[1].toLowerCase() === 'host') {
          if (SSH_ALIAS.test(value)) aliases.add(value)
        } else {
          const pattern = value.startsWith('~/') ? path.join(home, value.slice(2)) : path.resolve(directory, value)
          if (!/[*?\[]/.test(pattern)) await read(pattern)
          else if (fs.glob) {
            try {
              for await (const match of fs.glob(pattern)) {
                if (visited.size >= 64) break
                await read(match)
              }
            } catch { /* an unavailable Include contributes no hosts */ }
          }
        }
      }
    }
  }
  await read(path.join(directory, 'config'))
  return [...aliases].sort()
}

/**
 * The SSH host check: `__td_agent__<id>` for each preset agent found, then,
 * for each of `forges` with a `credentialCheck`, its line
 * (`__td_credential__<forge>`, a tab, `present` or `missing`; never a value).
 */
export function sshAgentProbe(alias, forges = []) {
  if (!SSH_ALIAS.test(alias)) throw new Error('Invalid SSH host alias')
  const checks = forges.flatMap((forge) => (typeof forge.credentialCheck === 'function' ? forge.credentialCheck() : []))
  const probe = PERL_SETSID + '\n' + environment + '\nfor agent in ' + SSH_AGENTS.map(({ id }) => id).join(' ') +
    '; do if agent_available "$agent"; then printf "__td_agent__%s\\n" "$agent"; fi; done' +
    (checks.length > 0 ? '\n' + checks.join('\n') : '')
  return ['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', alias, remoteSh(probe)]
}

/**
 * `forge_hosts=…` for ssh-repositories.sh: one `H <forge> <any|ssh> <host>
 * [<key prefix>]` line per remote host of each forge, in matching order. The
 * prefix is what `repoKey` puts before a slug (none for GitHub). Forge IDs
 * and hosts are plain words (`FORGE_ID`, lower-case host names), so awk
 * splits each line into its fields.
 */
function forgeHostsAssignment(forges) {
  const lines = []
  for (const forge of forges) {
    const prefix = repoKey(forge.id, '')
    for (const scope of ['any', 'ssh']) {
      for (const host of forge.remoteHosts[scope]) lines.push(`H ${forge.id} ${scope} ${host}${prefix === '' ? '' : ' ' + prefix}`)
    }
  }
  return 'forge_hosts=' + shellQuote(lines.join('\n'))
}

function repositoryFolders(server) {
  return server.folders ?? (server.cwd === undefined ? [] : [server.cwd])
}

/** The Settings scan: `<repository key>\t<folder>` lines for `forges` (`FORGE_LAUNCH`). */
export function sshRepositoryScan(server, forges = FORGE_LAUNCH) {
  const folders = repositoryFolders(server).map(shellQuote).join(' ')
  return ['ssh', '-T', '-o', 'BatchMode=yes', '--', server.alias,
    remoteSh(forgeHostsAssignment(forges) + '\n' + scanScript + '\nscan_repositories ' + folders)]
}

function sshServerError(server, previous) {
  if (!server || typeof server.alias !== 'string' || !SSH_ALIAS.test(server.alias)) {
    return 'SSH destinations need a literal host alias'
  }
  if (previous.some((entry) => entry.alias === server.alias)) return 'duplicate SSH alias'
  if (server.agent !== '' && !SSH_AGENTS.some((agent) => agent.id === server.agent)) return 'unknown remote agent'
  const folders = repositoryFolders(server)
  if (!Array.isArray(folders) || folders.length > 8 || folders.some((folder) =>
    typeof folder !== 'string' || !(folder.startsWith('/') || folder === '~' || folder.startsWith('~/')) || /[\x00-\x1f\x7f]/.test(folder) || folder.length > 1024)) {
    return 'SSH repository folders must be a list of up to eight absolute paths or paths starting with ~/'
  }
  if (server.alternatives !== undefined && (!Array.isArray(server.alternatives) ||
    server.alternatives.some((id) => !SSH_AGENTS.some((agent) => agent.id === id)))) return 'unknown remote alternative'
  return ''
}

export function normalizeSshServers(input, strict = false) {
  const servers = []
  if (!Array.isArray(input)) {
    if (strict) throw new Error('sshServers must be a list')
    return servers
  }
  for (const server of input) {
    const error = sshServerError(server, servers)
    if (error && strict) throw new Error(error)
    if (!error) {
      const folders = [...new Set(repositoryFolders(server))]
      servers.push({ alias: server.alias, agent: server.agent, cwd: folders[0] || '', folders,
        alternatives: [...new Set(server.alternatives || [])].filter((id) => id !== server.agent) })
    }
  }
  return servers
}

/**
 * ssh(1): -T disables the remote tty (byte-preserving upload); -tt forces
 * a tty for the interactive agent. ssh returns the remote status or 255 on
 * connection errors. Keep the interactive channel's stdin attached to the
 * terminal, and the (possibly 16k Unicode characters) draft off the local
 * command line, including PowerShell 5.1's native argument conversion.
 */
export function buildSshScripts(server, prompt, platform, repo = '', forges = FORGE_LAUNCH, forgeLines = []) {
  const preset = AGENT_PRESETS.find((entry) => entry.id === server.agent)
  if (!preset) throw new Error('unknown remote agent')
  const alternatives = AGENT_PRESETS.filter((entry) => entry.id !== preset.id && server.alternatives?.includes(entry.id))
  const executable = (entry) => shellQuote(agentExecutable(entry.command, 'linux'))
  const candidates = [preset, ...alternatives]
  const native = candidates.filter((entry) => entry.draftFlag)
  const pasteAllowed = prompt === sanitizePastePrompt(prompt)
  const remote = [
    ...sshWorkingFolder(server, repo, forges),
    'agent=' + executable(preset),
    'native_agents=' + shellQuote(native.map((entry) => agentExecutable(entry.command, 'linux')).join(' ')),
    'paste_allowed=' + (pasteAllowed ? 'yes' : 'no'),
    'set -- ' + alternatives.map(executable).join(' '),
    // The forges' lines run before the agent is chosen: ssh-select-agent.sh may open a shell instead.
    environment, ...environmentLines(forgeLines), selectAgent,
    "trap ':' INT",
    'case "$agent" in',
  ]
  for (const entry of native) {
    remote.push(executable(entry) + ')',
      'export TD_DRAFT=' + shellQuote(prompt),
      'if agent_executable "$agent"; then',
      '  "$agent" ' + shellQuote(entry.draftFlag) + ' "$TD_DRAFT"',
      'else',
      '  "$user_shell" "$shortcut_mode" ' + shellQuote(agentExecutable(entry.command, 'linux') + ' ' + entry.draftFlag + ' "$TD_DRAFT"'),
      'fi || printf "Agent exited with status %s\\n" "$?" >&2 ;;')
  }
  if (pasteAllowed && candidates.some((entry) => !entry.draftFlag)) {
    remote.push('*)', 'umask 077', 'prompt_file=$(mktemp)', 'trap \'rm -f "$prompt_file"\' EXIT',
      'printf %s ' + shellQuote(prompt) + ' > "$prompt_file"',
      'if agent_executable "$agent"; then set -- "$agent"; else set -- "$user_shell" "$shortcut_mode" "$agent"; fi',
      'python3 -I -c ' + shellQuote(PASTE_WRAPPER_PY) + ' --remote "$prompt_file" "$@" ;;')
  }
  remote.push('esac')
  const mode = preset.draftFlag ? 'draft' : 'paste'
  return sshTransport(server, remote, platform, mode)
}

/**
 * Staging lines that enter the working copy of repository key `repo`
 * (`repoKey`, '' for a group spanning repositories). A remembered choice is
 * stored under the SHA-256 of `[alias, key]`: GitHub's keys are bare slugs,
 * so a choice remembered before forges keeps applying to GitHub rows.
 */
function sshWorkingFolder(server, repo, forges) {
  const choiceKey = createHash('sha256').update(JSON.stringify([server.alias, repo.toLowerCase()])).digest('hex')
  return [
    'set -eu',
    'rm -f "$0"',
    PERL_SETSID,
    'repo=' + shellQuote(repo.toLowerCase()),
    'server=' + shellQuote(server.alias),
    'choice_file="$HOME/.triage-desk/working-copies/' + choiceKey + '"',
    'set -- ' + repositoryFolders(server).map(shellQuote).join(' '),
    forgeHostsAssignment(forges), scanScript, selectFolder,
  ]
}

export function buildSshShellScripts(server, platform, repo, forges = FORGE_LAUNCH, forgeLines = []) {
  // An exported Bash SHELLOPTS must not carry staging's errexit/nounset into the user's shell.
  const remote = [...sshWorkingFolder(server, repo, forges), ...environmentLines(forgeLines), 'set +eu', '"${SHELL:-/bin/sh}" -i || :']
  return sshTransport(server, remote, platform, 'shell')
}

function sshTransport(server, remote, platform, mode) {
  const file = '.triage-desk-' + randomUUID() + '.sh'
  // The staging shell reads the prompt as quoted data. An interrupted
  // transfer cannot execute the incomplete payload. The random name belongs
  // to this launch and the interactive shell unlinks it as soon as it starts.
  const stage = 'set -eu\numask 077\nprintf %s ' + shellQuote(remote.join('\n') + '\n') + ' > ' + file + '\nexit 0\n'
  const upload = 'ssh -T -- ' + server.alias + ' sh -s'
  const connect = 'ssh -tt -- ' + server.alias + ' sh ' + file
  // Cleanup runs without stdin or authentication prompts, including on exit
  // from the retry dialog. Restrict deletion to this launch's random name.
  const cleanup = 'ssh -nT -o BatchMode=yes -o ConnectTimeout=5 -- ' + server.alias + ' rm -f ' + file
  const retained = 'Cleanup could not be confirmed. Check ' + server.alias + ':~/' + file
  const retry = mode === 'shell' ? 'SSH connection failed. Retry? [y/N]' : 'SSH launch failed. Retry the same draft? [y/N]'
  const local = platform === 'win32'
    ? [
        "$ErrorActionPreference = 'Stop'",
        "$stage = Join-Path $PSScriptRoot 'stage.sh'",
        'Push-Location -LiteralPath $PSScriptRoot',
        '$remotePending = $true',
        'try {', '  do {',
        // cmd's file redirection passes the UTF-8 file directly to ssh.
        // Both the alias and the relative filename are plain command words.
        "    cmd.exe /d /c '" + upload + " < stage.sh'",
        '    if ($LASTEXITCODE -eq 0) { ' + connect + ' }',
        '    if ($LASTEXITCODE -eq 0) { $remotePending = $false; break }',
        "  } while ((Read-Host '" + retry + "') -eq 'y')",
        '} finally {',
        '  try {',
        '    if ($remotePending) {',
        '      ' + cleanup,
        "      if ($LASTEXITCODE -ne 0) { Write-Warning '" + retained + "' }",
        '    }',
        '  } finally {',
        '    Pop-Location',
        '    Remove-Item -LiteralPath $stage, $PSCommandPath -Force',
        '    [System.IO.Directory]::Delete($PSScriptRoot)',
        '  }',
        '}',
      ].join('\r\n')
    : [
        '#!/bin/sh',
        'stage="$(dirname "$0")/stage.sh"',
        'remote_pending=yes',
        'cleanup() {',
        '  if [ "$remote_pending" = yes ]; then',
        '    ' + cleanup + ' || printf "%s\\n" ' + shellQuote(retained) + ' >&2',
        '  fi',
        '  rm -f "$stage" "$0"',
        '  rmdir "$(dirname "$0")" 2>/dev/null || :',
        '}',
        'trap cleanup EXIT',
        "trap 'exit 1' HUP INT TERM",
        'while :; do',
        '  if ' + upload + ' < "$stage" && ' + connect + '; then remote_pending=no; break; fi',
        "  printf '%s ' '" + retry + "'", '  IFS= read -r answer || break',
        '  case "$answer" in y|Y) ;; *) break ;; esac', 'done',
      ].join('\n')
  return { stage, local, mode }
}
