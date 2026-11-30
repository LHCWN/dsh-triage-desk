/**
 * Triage Desk launcher — repository identity of clones: the forge and slug of
 * a git remote URL, matched against each registered forge's remote hosts
 * (`ForgeLaunch.remoteHosts`), and the OpenSSH host aliases that map a remote
 * host to one of them.
 */

import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FORGE_LAUNCH } from './forges.js'

/** Every host name of `forges` an SSH remote or an alias's `HostName` may name. */
function sshHostnames(forges) {
  return new Set(forges.flatMap((forge) => [...forge.remoteHosts.any, ...forge.remoteHosts.ssh]))
}

/**
 * Literal `Host` aliases from an OpenSSH client config whose `HostName` is a
 * host of one of `forges`, as a Map of lowercased alias → hostname. Verified against
 * ssh_config(5) (OpenSSH 10.3 man page): keywords are case-insensitive,
 * `Keyword value` and `Keyword=value` are both valid, `#` lines are comments,
 * arguments may be double-quoted, `Host` lists whitespace-separated patterns
 * (`*`/`?` wildcards, `!` negation) up to the next `Host`/`Match`, `HostName`
 * accepts the `%h`/`%%` tokens, and for each parameter the first obtained
 * value wins. Deliberate simplifications: only literal patterns become
 * aliases (wildcard blocks are not evaluated, so an earlier `Host *` that sets
 * HostName is ignored here although ssh would apply it), `Match` blocks and
 * `Include` files are skipped, and aliases compare case-insensitively.
 */
export function parseSshConfigHosts(text, forges = FORGE_LAUNCH) {
  const hostnames = sshHostnames(forges)
  const aliases = new Map()
  const decided = new Set()
  let current = null
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const match = line.match(/^([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/)
    if (match === null) continue
    const keyword = match[1].toLowerCase()
    const argument = match[2].trim()
    if (keyword === 'host') {
      const patterns = argument.split(/\s+/).map((pattern) => pattern.replace(/^"(.*)"$/, '$1'))
      const negated = new Set(patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1).toLowerCase()))
      current = patterns
        .filter((p) => p !== '' && !p.startsWith('!') && !/[*?]/.test(p))
        .map((p) => p.toLowerCase())
        .filter((p) => !negated.has(p))
      continue
    }
    if (keyword === 'match') {
      current = null
      continue
    }
    if (keyword !== 'hostname' || current === null) continue
    const value = argument.replace(/^"(.*)"$/, '$1')
    for (const alias of current) {
      if (decided.has(alias)) continue
      decided.add(alias)
      const expanded = value.replace(/%(%|h)/g, (token, key) => (key === 'h' ? alias : '%'))
      if (expanded.includes('%')) continue
      const hostname = expanded.toLowerCase()
      if (hostnames.has(hostname)) aliases.set(alias, hostname)
    }
  }
  return aliases
}

/** Reads `~/.ssh/config` aliases of `forges`; a missing or unreadable file yields none. */
export async function readSshHostAliases({ file = path.join(os.homedir(), '.ssh', 'config'), forges = FORGE_LAUNCH } = {}) {
  try {
    return parseSshConfigHosts(await fs.readFile(file, 'utf8'), forges)
  } catch {
    return new Map()
  }
}

/**
 * The forge and repository of a git remote URL, `{ forge, owner, name, slug }`,
 * or null. Accepts http(s)/ssh/git URLs and scp-like `[user@]host:path`. The
 * first forge of `forges` whose `remoteHosts` name the host owns the remote
 * (an SSH remote also matches its `ssh` hosts) and parses the path as its
 * slug. `sshHosts` (from readSshHostAliases) maps SSH host aliases such as
 * `github-work` to a forge's host.
 */
export function remoteToRepo(value, sshHosts, forges = FORGE_LAUNCH) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  const aliases = sshHosts instanceof Map ? sshHosts : new Map()
  let host = ''
  let repoPath = ''
  let viaSsh = false
  const scp = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text) ? null : text.match(/^(?:[^@/:]+@)?([^/:]+):(.+)$/)
  if (scp !== null) {
    host = scp[1]
    repoPath = scp[2]
    viaSsh = true
  } else {
    try {
      const url = new URL(text)
      host = url.hostname
      repoPath = decodeURIComponent(url.pathname)
      viaSsh = url.protocol === 'ssh:' || url.protocol === 'git+ssh:'
    } catch {
      return null
    }
  }
  host = host.toLowerCase()
  if (viaSsh && aliases.has(host)) host = aliases.get(host)
  const forge = forges.find(({ remoteHosts }) => remoteHosts.any.includes(host) || (viaSsh && remoteHosts.ssh.includes(host)))
  if (forge === undefined) return null
  // Empty path segments (`acme//app`) are ignored, as git hosts do.
  const repo = forge.parseSlug(repoPath.replace(/\/{2,}/g, '/').replace(/^\/|\/$/g, '').replace(/\.git$/i, ''))
  return repo === null ? null : { forge: forge.id, ...repo }
}
