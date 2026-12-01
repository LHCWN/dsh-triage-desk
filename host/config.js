/**
 * Triage Desk — config route helpers: the client-facing `publicConfig` view and
 * the sanitizers that turn a POST /triage-desk/config body into a profile patch.
 * Every sanitizer throws BadRequest; nothing here touches Cordis services.
 */

import path from 'node:path'
import {
  AGENT_COMMAND_RULE,
  AGENT_ID_PATTERN,
  DEFAULT_CLONE_DIRS,
  MAX_AGENTS,
  normalizeSshServers,
  SSH_AGENTS,
  MAX_AGENT_COMMAND,
  MAX_AGENT_LABEL,
  MAX_CLONE_DIRS,
  MAX_REPO_PATHS,
  MAX_SCENARIOS,
  PROMPT_DELIVERY_MODES,
  FORGE_LAUNCH,
  parseRepoKey,
  SCENARIO_REASON_LABELS,
  SCENARIO_SECTION_LABELS,
  SCENARIOS_VERSION,
  TERMINAL_AUTO,
  TERMINAL_IDS,
  BUILTIN_SCENARIOS,
  defaultScenarios,
  draftCommandForStatus,
  AGENT_PRESETS,
  AGENTS_VERSION,
  defaultAgentCommand,
  DSH_TARGET,
  effectiveDefaultAgent,
  expandHome,
  installedAgents,
  panelDefaultTarget,
  hasSafePromptPlaceholder,
  validateDefaultScenario,
  validateScenario,
} from '../launcher.js'
import { githubSettings, githubSettingsSummary } from '../forges/github/settings.js'
import { FORGE_SETTINGS, isBlock, REFRESH_SECONDS, savedBlock } from '../settings.js'
import { BadRequest } from './errors.js'

/**
 * The top-level keys a save may send. GitHub's fields come first: a client
 * that predates `forges` sends them top-level.
 */
export const EDITABLE_FIELDS = [
  ...githubSettings.fields,
  'forges',
  'refreshSeconds',
  'requireGreenChecks',
  'includeBotReviews',
  'agents',
  'sshServers',
  'defaultAgent',
  'cloneDirs',
  'repoPaths',
  'scenarios',
  'defaultScenario',
  'terminal',
  'promptDelivery',
]

/**
 * The agent detection map as the client sees it: each detected agent also
 * carries `draft`, whether a launch uses its native draft (draftCommandForStatus,
 * as the launch decides it). The Windows `shim` verdict stays on the host.
 */
function detectedAgentsView(detected, agents, platform) {
  const view = { ...detected }
  for (const agent of agents) {
    const status = view[agent.id]
    if (status === undefined || status === null) continue
    const { shim, ...shown } = status
    view[agent.id] = { ...shown, draft: draftCommandForStatus(agent, status, platform) !== null }
  }
  return view
}

/**
 * The agents the panel offers. A saved list is shown as saved. Without one
 * (`agentsAuto`) the candidates are the discovery catalog and only the ones
 * detection found are shown; before detection has answered, the presets.
 */
function shownAgents(launcher, detected) {
  if (!launcher.agentsAuto) return launcher.agents
  // An agent the saved default or a scenario points to stays listed (marked
  // missing by detection), so Settings can still show and save those choices.
  const referenced = new Set([launcher.defaultAgent, ...launcher.scenarios.map((scenario) => scenario.agent)])
  const installed = new Set(installedAgents(launcher.agents, detected).map((agent) => agent.id))
  const found = launcher.agents.filter((agent) => installed.has(agent.id) || referenced.has(agent.id))
  // Before detection has answered: the presets (and the references).
  const answered = launcher.agents.some((agent) => detected[agent.id] && typeof detected[agent.id].available === 'boolean')
  if (answered) return found
  const presets = new Set(AGENT_PRESETS.map((agent) => agent.id))
  return launcher.agents.filter((agent) => presets.has(agent.id) || referenced.has(agent.id))
}

/**
 * `detected` is the agent detection map; `environment` carries what the host
 * found on this machine: `terminals` (detectTerminals) and `promptPaste`
 * (whether the paste wrapper can run, and why not).
 */
export function publicConfig(settings, runtime, launcher, detected, environment = {}, forgeSettings = FORGE_SETTINGS) {
  const platform = environment.platform || process.platform
  return {
    // GitHub's settings also stay top-level for a client that predates `forges`.
    ...githubSettingsSummary(settings.forges.github),
    sources: runtime.sources,
    refreshSeconds: settings.refreshSeconds,
    requireGreenChecks: settings.requireGreenChecks,
    includeBotReviews: settings.includeBotReviews,
    agents: shownAgents(launcher, detected || {}),
    // Saved agents set aside because their command breaks the prompt rule:
    // [{ id, label, command, reason: 'placeholder' }], [] when none.
    invalidAgents: launcher.invalidAgents,
    defaultAgent: launcher.defaultAgent,
    sshServers: launcher.sshServers,
    sshAgents: SSH_AGENTS,
    sshHosts: environment.sshHosts || [],
    // Each forge's settings as the client edits them; a client sends `forges`
    // in a save only to a host that advertises `supportsForgeSettings`.
    forges: Object.fromEntries(forgeSettings.map((module) => [module.id, module.summary(settings.forges[module.id])])),
    supportsForgeSettings: true,
    // The Connections card for GitCode and its route `/triage-desk/connections/gitcode`.
    supportsGitcodeConnection: true,
    // The forges whose rows can launch an agent; the client disables the others' launch buttons.
    launchForges: FORGE_LAUNCH.map((forge) => forge.id),
    // Each of those forges' web hosts; a row whose link names another host (a self-hosted GitCode's) can't launch.
    launchHosts: Object.fromEntries(FORGE_LAUNCH.map((forge) => [forge.id, forge.webHosts])),
    // The forges with their own texts for the built-in templates (the scenario editor says so).
    promptForges: FORGE_LAUNCH.filter((forge) => typeof forge.prompt === 'function').map(({ id, label }) => ({ id, label })),
    supportsEditablePrompt: true,
    supportsRunOn: true,
    supportsTerminalTarget: true,
    // `defaultAgent` (the saved choice, shown in Settings) may be DSH_TARGET.
    // `defaultTarget`: what the panel opens for "default" (the saved agent
    // while it can start, else DSH); `effectiveDefaultAgent`: what a launch
    // without DSH uses (the host's own launches, a panel that cannot open DSH).
    defaultTarget: panelDefaultTarget(launcher.defaultAgent, detected || {}),
    effectiveDefaultAgent: effectiveDefaultAgent(launcher.defaultAgent, launcher.agents, detected || {}),
    cloneDirs: launcher.cloneDirs,
    cloneDirsDefault: DEFAULT_CLONE_DIRS,
    repoPaths: launcher.repoPaths,
    scenarios: launcher.scenarios,
    defaultScenario: launcher.defaultScenario,
    scenarioDefaults: defaultScenarios(),
    terminal: launcher.terminal,
    promptDelivery: launcher.promptDelivery,
    terminals: environment.terminals || null,
    promptPaste: environment.promptPaste || null,
    platform,
    supportsSshRepositoryFolders: true,
    // `repoPaths` keys may name a forge (`<forge>:owner/repo`); a client sends
    // such a key only to a host that advertises it, since an older host's key
    // check rejects `:`.
    supportsForgeRepoKeys: true,
    supportsPrompt: true,
    supportsTaskDefault: true,
    supportsAgentDiscovery: true,
    detectedAgents: detectedAgentsView(detected || {}, launcher.agents, platform),
    editable: runtime.editable,
    // Display labels the client preview uses instead of its own copies.
    labels: { sections: SCENARIO_SECTION_LABELS, reasons: SCENARIO_REASON_LABELS },
  }
}

function sanitizeAgents(input) {
  if (!Array.isArray(input)) throw new BadRequest('agents must be an array')
  const agents = []
  const seen = new Set()
  for (const entry of input) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new BadRequest('each agent must be an object with id, label, and command')
    }
    const id = typeof entry.id === 'string' ? entry.id.trim().toLowerCase() : ''
    const label = typeof entry.label === 'string' ? entry.label.trim() : ''
    const command = typeof entry.command === 'string' ? entry.command.trim() : ''
    if (!AGENT_ID_PATTERN.test(id)) throw new BadRequest(`invalid agent id "${id}"`)
    if (id === DSH_TARGET) throw new BadRequest(`the agent id "${DSH_TARGET}" is reserved for the DSH launch target`)
    if (label === '' || label.length > MAX_AGENT_LABEL) {
      throw new BadRequest(`agent "${id}" needs a label of up to ${MAX_AGENT_LABEL} characters`)
    }
    if (command === '' || command.length > MAX_AGENT_COMMAND) {
      throw new BadRequest(`agent "${id}" needs a command of up to ${MAX_AGENT_COMMAND} characters`)
    }
    if (/[\r\n\u0000]/.test(command)) throw new BadRequest(`agent "${id}" command must be a single line`)
    if (!hasSafePromptPlaceholder(command)) {
      throw new BadRequest(`agent "${id}" ${AGENT_COMMAND_RULE}`, { code: 'invalid-agent', agent: id })
    }
    if (seen.has(id)) throw new BadRequest(`duplicate agent id "${id}"`)
    seen.add(id)
    // An unedited known agent is saved without its command, so it follows the
    // default when a release changes it (normalizeAgentConfig fills it back in).
    agents.push({ id, label, command: command === defaultAgentCommand(id) ? '' : command })
  }
  if (agents.length === 0) throw new BadRequest('at least one agent is required')
  if (agents.length > MAX_AGENTS) throw new BadRequest(`at most ${MAX_AGENTS} agents are supported`)
  return agents
}

const BUILTIN_PROMPTS = new Map(BUILTIN_SCENARIOS.map((scenario) => [scenario.id, scenario.prompt]))

function sanitizeScenarios(input, agents) {
  if (!Array.isArray(input)) throw new BadRequest('scenarios must be an array')
  if (input.length === 0) throw new BadRequest('at least one scenario is required')
  if (input.length > MAX_SCENARIOS) throw new BadRequest(`at most ${MAX_SCENARIOS} scenarios are supported`)
  const scenarios = []
  const seen = new Set()
  for (const entry of input) {
    const validation = validateScenario(entry, agents)
    if (!validation.ok) throw new BadRequest(validation.error)
    const id = entry.id.trim()
    if (seen.has(id)) throw new BadRequest(`duplicate scenario id "${id}"`)
    seen.add(id)
    const prompt = entry.prompt.replace(/\r\n/g, '\n').trim()
    scenarios.push({
      id,
      label: entry.label.trim(),
      scope: entry.scope,
      sections: entry.sections.slice(),
      // An unedited built-in prompt is saved empty, so it follows the default
      // when a release changes it (normalizeScenarios fills it back in).
      prompt: prompt === BUILTIN_PROMPTS.get(id) ? '' : prompt,
      agent: entry.agent.trim(),
      enabled: entry.enabled,
    })
  }
  return scenarios
}

function sanitizeCloneDirs(input) {
  if (!Array.isArray(input)) throw new BadRequest('cloneDirs must be an array of paths')
  const dirs = []
  for (const entry of input) {
    if (typeof entry !== 'string') throw new BadRequest('cloneDirs must be an array of paths')
    const expanded = expandHome(entry)
    if (expanded === '') continue
    if (!path.isAbsolute(expanded)) throw new BadRequest(`clone directory must be absolute: "${entry}"`)
    if (/[\r\n\u0000]/.test(expanded) || expanded.length > 300) throw new BadRequest(`invalid clone directory: "${entry}"`)
    const clean = path.normalize(expanded)
    if (!dirs.includes(clean)) dirs.push(clean)
  }
  if (dirs.length > MAX_CLONE_DIRS) throw new BadRequest(`at most ${MAX_CLONE_DIRS} clone directories are supported`)
  return dirs
}

/**
 * Manual clone paths by repository key: a bare `owner/repo` is GitHub's,
 * `<forge>:owner/repo` the key of another of `forges` (`parseRepoKey`).
 */
function sanitizeRepoPaths(input, forges) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequest('repoPaths must be an object of "owner/repo" or "<forge>:owner/repo" to absolute path')
  }
  const paths = {}
  const seen = new Set()
  for (const key of Object.keys(input)) {
    if (seen.size >= MAX_REPO_PATHS) throw new BadRequest(`at most ${MAX_REPO_PATHS} manual clone paths are supported`)
    const parsed = parseRepoKey(key, forges)
    if (parsed === null) throw new BadRequest(`invalid repository key "${key}"`)
    const normalized = parsed.key.toLowerCase()
    if (seen.has(normalized)) throw new BadRequest(`duplicate repository override "${key}"`)
    const expanded = expandHome(typeof input[key] === 'string' ? input[key] : '')
    if (expanded === '') throw new BadRequest(`missing path for "${key}"`)
    if (!path.isAbsolute(expanded)) throw new BadRequest(`clone path must be absolute: "${input[key]}"`)
    if (/[\r\n\u0000]/.test(expanded) || expanded.length > 300) throw new BadRequest(`invalid clone path for "${key}"`)
    paths[parsed.key] = path.normalize(expanded)
    seen.add(normalized)
  }
  return paths
}

/** `block` validated by `module`; `prefix` names the block in error messages. */
function validated(module, block, prefix) {
  const result = module.validate(block)
  if (!result.ok) throw new BadRequest(prefix === '' ? result.error : `${prefix}: ${result.error}`)
  return result.value
}

/**
 * The `forges` of a save: `{ <id>: block }`, each block for a registered
 * forge, with only the keys its module lets a save set (so a credential is
 * never saved by mistake), validated by that module.
 */
function sanitizeForges(input, forgeSettings) {
  if (!isBlock(input)) throw new BadRequest('forges must be an object of forge settings blocks')
  const forges = {}
  for (const [id, block] of Object.entries(input)) {
    const module = forgeSettings.find((entry) => entry.id === id)
    if (module === undefined) throw new BadRequest(`unknown forge "${id}"`)
    if (!isBlock(block)) throw new BadRequest(`forges.${id} must be an object`)
    for (const key of Object.keys(block)) {
      if (!module.fields.includes(key)) throw new BadRequest(`unknown setting "forges.${id}.${key}"`)
    }
    forges[id] = validated(module, block, `forges.${id}`)
  }
  return forges
}

/**
 * A POST /triage-desk/config body as a profile patch. `forgeSettings` are
 * the registered forges' settings modules; the patch's `forges` is applied
 * by `mergeSavedConfig`. `forges` are the forges a launch knows
 * (`FORGE_LAUNCH`), which decide the valid `repoPaths` keys.
 */
export function sanitizePatch(input, currentLauncher, forgeSettings = FORGE_SETTINGS, forges = FORGE_LAUNCH) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequest('config patch must be a JSON object')
  }
  const patch = {}
  for (const key of Object.keys(input)) {
    if (!EDITABLE_FIELDS.includes(key)) throw new BadRequest(`unknown setting "${key}"`)
  }
  // GitHub's fields from a client that predates `forges`, validated as GitHub's block.
  const legacy = githubSettings.fields.filter((key) => input[key] !== undefined)
  if (legacy.length > 0) {
    if (isBlock(input.forges) && input.forges.github !== undefined) {
      throw new BadRequest("send GitHub's settings either top-level or under forges.github")
    }
    Object.assign(patch, validated(githubSettings, Object.fromEntries(legacy.map((key) => [key, input[key]])), ''))
  }
  if (input.forges !== undefined) patch.forges = sanitizeForges(input.forges, forgeSettings)
  for (const key of ['requireGreenChecks', 'includeBotReviews']) {
    if (input[key] === undefined) continue
    if (typeof input[key] !== 'boolean') throw new BadRequest(`${key} must be a boolean`)
    patch[key] = input[key]
  }
  if (input.refreshSeconds !== undefined) {
    const value = Number(input.refreshSeconds)
    const { min, max } = REFRESH_SECONDS
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new BadRequest(`refreshSeconds must be an integer between ${min} and ${max}`)
    }
    patch.refreshSeconds = value
  }
  if (input.terminal !== undefined) {
    const id = typeof input.terminal === 'string' ? input.terminal.trim().toLowerCase() : ''
    if (id !== TERMINAL_AUTO && !TERMINAL_IDS.includes(id)) throw new BadRequest(`unknown terminal "${id}"`)
    patch.terminal = id
  }
  if (input.promptDelivery !== undefined) {
    if (!PROMPT_DELIVERY_MODES.includes(input.promptDelivery)) {
      throw new BadRequest(`promptDelivery must be one of ${PROMPT_DELIVERY_MODES.join(', ')}`)
    }
    patch.promptDelivery = input.promptDelivery
  }
  if (input.agents !== undefined) {
    patch.agents = sanitizeAgents(input.agents)
    patch.agentsVersion = AGENTS_VERSION
  }
  if (input.defaultAgent !== undefined) {
    if (typeof input.defaultAgent !== 'string' || input.defaultAgent.trim() === '') {
      throw new BadRequest('defaultAgent must be an agent id')
    }
    const id = input.defaultAgent.trim().toLowerCase()
    const agents = patch.agents !== undefined ? patch.agents : currentLauncher.agents
    if (id !== DSH_TARGET && !agents.some((agent) => agent.id === id)) throw new BadRequest(`unknown agent "${id}"`)
    patch.defaultAgent = id
  }
  if (input.sshServers !== undefined) {
    try {
      patch.sshServers = normalizeSshServers(input.sshServers, true)
    } catch (error) {
      throw new BadRequest(error.message)
    }
  }
  if (input.cloneDirs !== undefined) patch.cloneDirs = sanitizeCloneDirs(input.cloneDirs)
  if (input.repoPaths !== undefined) patch.repoPaths = sanitizeRepoPaths(input.repoPaths, forges)
  if (input.scenarios !== undefined) {
    const agents = patch.agents !== undefined ? patch.agents : currentLauncher.agents
    patch.scenarios = sanitizeScenarios(input.scenarios, agents)
    patch.scenariosVersion = SCENARIOS_VERSION
  }
  if (input.defaultScenario !== undefined) {
    const scenarios = patch.scenarios !== undefined ? patch.scenarios : currentLauncher.scenarios
    const validation = validateDefaultScenario(input.defaultScenario, scenarios)
    if (!validation.ok) throw new BadRequest(validation.error)
    patch.defaultScenario = input.defaultScenario.trim()
  }
  if (input.agents !== undefined && input.scenarios === undefined) {
    // An agents-only patch must not orphan the agents referenced by the saved
    // scenarios; otherwise the panel would be unable to save the scenarios later.
    for (const scenario of currentLauncher.scenarios) {
      const validation = validateScenario(scenario, patch.agents)
      if (!validation.ok) {
        throw new BadRequest(`agents: ${validation.error}; the saved scenarios still use it`)
      }
    }
  }
  return patch
}

/**
 * The saved config after a save of `patch` (from `sanitizePatch`); `saved`
 * is not changed. A sent forge block replaces the fields a save may set for
 * that forge (one the block leaves out reads as its default), keeps the ones
 * only the profile sets, and leaves every other forge's block as saved.
 * GitHub's block is written to the top-level fields; other blocks to
 * `forges.<id>`. The other keys of `patch` replace their saved values.
 */
export function mergeSavedConfig(saved, patch, forgeSettings = FORGE_SETTINGS) {
  const current = isBlock(saved) ? saved : {}
  const { forges, ...fields } = patch
  const next = { ...current, ...fields }
  if (forges === undefined) return next
  const blocks = isBlock(current.forges) ? { ...current.forges } : {}
  for (const [id, block] of Object.entries(forges)) {
    const module = forgeSettings.find((entry) => entry.id === id)
    if (module.topLevel) {
      for (const key of module.fields) delete next[key]
      Object.assign(next, block)
      continue
    }
    const old = savedBlock(current, module)
    blocks[id] = { ...Object.fromEntries(Object.entries(old).filter(([key]) => !module.fields.includes(key))), ...block }
  }
  if (Object.keys(blocks).length > 0 || current.forges !== undefined) next.forges = blocks
  return next
}
