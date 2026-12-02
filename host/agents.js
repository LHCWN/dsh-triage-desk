/**
 * Triage Desk — agent detection (configured agents) and discovery (known agent
 * CLIs) through one login-environment probe each.
 */

import path from 'node:path'
import { DISCOVERABLE_AGENTS, SSH_AGENTS, SSH_PROFILE_LIMIT_S, sshAgentProbe, agentExecutable, isWindowsShim } from '../launcher.js'
import { LaunchError } from './errors.js'

const DETECTION_CACHE_MS = 120_000
/** The time the SSH host check adds for each forge credential it looks up. */
const CREDENTIAL_CHECK_MS = 10_000

export async function probeRemoteAgents(alias, runProcess) {
  return (await probeRemoteHost(alias, runProcess)).agents
}

/**
 * The SSH host check: the preset agents found on `alias` and, for each of
 * `forges` with a `credentialCheck`, whether the host has a credential for
 * it (`credentials[forge]`: its `label` and `state`, `present` or `missing`;
 * never a value).
 */
export async function probeRemoteHost(alias, runProcess, forges = []) {
  // The agent scan gets 15 s plus one remote profile probe's limit: the two
  // probes may take up to that limit each, after the connect (up to 8 s). Each
  // credential check bounds its own probe on the host (GitCode's: 8 s,
  // LOOKUP_TIMEOUT_MS) and gets that time on top.
  const checks = forges.filter((forge) => typeof forge.credentialCheck === 'function').length
  const result = await runProcess(sshAgentProbe(alias, forges), { timeoutMs: 15000 + SSH_PROFILE_LIMIT_S * 1000 + checks * CREDENTIAL_CHECK_MS })
  if (result.code !== 0 || result.timedOut) throw new LaunchError('scan-failed', result.stderr?.trim() || 'SSH connection failed')
  const found = new Set(result.stdout.split(/\r?\n/))
  const credentials = {}
  for (const { id, label } of forges) {
    for (const state of ['present', 'missing']) if (found.has(`__td_credential__${id}\t${state}`)) credentials[id] = { label, state }
  }
  return { agents: SSH_AGENTS.filter(({ id }) => found.has('__td_agent__' + id)), credentials }
}

export function createAgents({ launcherSettings, platform, locateExecutables, isExecutableFile }) {
  /**
   * Agent availability keyed by agent id: `{ available, path, executable }`
   * (`executable` is the word agentExecutable parsed from the command, '' when
   * none), plus
   * `reason` when unavailable — `missing`, `not-executable` (an absolute
   * command path without X_OK), `alias` (only an alias that is not one plain
   * absolute executable path), `function` (a shell function or builtin), or
   * `probe-failed` with `available: null` when the login shell itself failed.
   * On Windows a command path is reported resolved (`\x` gets the current
   * drive), which is the path fs.access checks (path.toNamespacedPath).
   * On Windows every found agent also carries `shim` (isWindowsShim on that
   * reported path): `true`
   * for a known shim layout, `false` otherwise; only `false` allows the draft.
   */
  const detectionCache = { at: 0, value: null }
  const detectAgents = async (force = false) => {
    if (!force && detectionCache.value !== null && Date.now() - detectionCache.at < DETECTION_CACHE_MS) {
      return detectionCache.value
    }
    const results = new Map()
    const unresolved = []
    for (const agent of launcherSettings.agents) {
      const executable = agentExecutable(agent.command, platform)
      if (executable === '') {
        results.set(agent.id, { available: false, path: null, reason: 'missing', executable })
        continue
      }
      if ((platform === 'win32' ? path.win32 : path.posix).isAbsolute(executable)) {
        const checked = platform === 'win32' ? path.win32.resolve(executable) : executable
        results.set(agent.id, (await isExecutableFile(checked))
          ? { available: true, path: checked, executable }
          : { available: false, path: null, reason: 'not-executable', executable })
        continue
      }
      unresolved.push([agent.id, executable])
    }
    if (unresolved.length > 0) {
      // One login shell for every agent instead of one per agent: login-shell
      // startup dominates the cost of detection.
      const executables = Array.from(new Set(unresolved.map((entry) => entry[1])))
      const { found, seen, ok } = await locateExecutables(executables, 8000)
      if (!ok || seen.size === 0) {
        // The login shell itself failed (broken rc, timeout). Treat detection
        // as unknown rather than blocking every agent permanently.
        for (const [id, executable] of unresolved) {
          results.set(id, { available: null, path: null, reason: 'probe-failed', executable })
        }
      } else {
        for (const [id, executable] of unresolved) {
          const verdict = found.get(executable) || { path: null, reason: 'missing' }
          results.set(id, verdict.path !== null
            ? { available: true, path: verdict.path, executable }
            : { available: false, path: null, reason: verdict.reason, executable })
        }
      }
    }
    if (platform === 'win32') {
      const found = Array.from(results.values()).filter((status) => status.available === true)
      const paths = Array.from(new Set(found.map((status) => status.path)))
      const shims = new Map(await Promise.all(paths.map(async (file) => [file, await isWindowsShim(file)])))
      // An explicit verdict for every found agent: a missing one means no draft.
      for (const status of found) status.shim = shims.get(status.path) === true
    }
    const value = Object.fromEntries(results)
    detectionCache.at = Date.now()
    detectionCache.value = value
    return value
  }

  /**
   * Scans the machine for the known agent CLIs through the login environment.
   * `commands` (already configured agent commands) excludes found agents whose
   * executable equals the executable of one of those commands.
   */
  const discoverAgents = async (commands = []) => {
    const configured = new Set(
      commands.map((command) => agentExecutable(command, platform)).filter((executable) => executable !== ''),
    )
    const catalog = DISCOVERABLE_AGENTS.map((entry) => ({
      id: entry.id,
      label: entry.label,
      command: entry.command,
      executable: agentExecutable(entry.command, platform),
    })).filter((entry) => entry.executable !== '')
    const unique = Array.from(new Set(catalog.map((entry) => entry.executable)))
    let located = new Map()
    if (unique.length > 0) {
      const result = await locateExecutables(unique, 10_000)
      if (!result.ok) throw new LaunchError('scan-failed', 'agent discovery failed')
      located = result.found
    }
    const pathOf = (entry) => located.get(entry.executable)?.path || null
    return {
      found: catalog
        .filter((entry) => pathOf(entry) !== null && !configured.has(entry.executable))
        .map((entry) => ({
          id: entry.id,
          label: entry.label,
          command: entry.command,
          executable: entry.executable,
          path: pathOf(entry),
        })),
      checked: catalog.length,
    }
  }

  return { detectAgents, discoverAgents }
}
