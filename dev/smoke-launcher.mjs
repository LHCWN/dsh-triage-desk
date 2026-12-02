/**
 * Dev smoke test for the terminal launcher helpers: scenario normalization and
 * validation, prompt rendering, clone discovery/matching, the generated macOS
 * `.command` and Windows `.ps1` scripts, and the platform terminal opener
 * plans. Runs entirely in a temp directory; never opens a terminal.
 * Run with `npm run smoke:launcher`.
 */
import './fixtures/no-gitcode-env.mjs'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { Readable } from 'node:stream'
import { githubPrompt } from '../forges/github/prompts.js'
import { githubLaunch } from '../forges/github/launch.js'
import { apply } from '../index.js'
import { leftoverProcesses, loginProbeCommand, probeShells, runInPtyHost } from './fixtures/login-probes.mjs'
import { canSymlink, pythonWithPty, spawnSyncOffTerminal, which, withHome, withPosixShell } from './fixtures/platform.mjs'
import { createProcesses } from '../host/processes.js'
import { loginProbe } from '../forges/login-probe.js'
import {
  AGENT_PRESETS,
  BUILTIN_SCENARIOS,
  BUILTIN_SCENARIO_TITLES,
  MAX_RENDERED_PROMPT,
  MAX_SCENARIO_TEMPLATE,
  MAX_SCENARIOS,
  SCENARIO_SECTION_IDS,
  agentExecutable,
  bareAgentCommand,
  buildClipboardLauncherScript,
  buildDraftCommand,
  buildDraftLauncherScript,
  buildItemsBlock,
  buildItermTabAppleScript,
  buildLoginLauncherScript,
  buildScenarioPrompt,
  buildWindowsClipboardLauncherScript,
  buildWindowsDraftLauncherScript,
  buildWindowsLoginLauncherScript,
  defaultScenarios,
  discoverCloneRoots,
  focusTerminalPlan,
  matchClone,
  normalizeLauncherConfig,
  normalizeScenarios,
  LEGACY_BUILTIN_PROMPTS,
  defaultAgentCommand,
  AGENTS_VERSION,
  LEGACY_AGENT_COMMANDS,
  openTerminalPlan,
  parseForgeUrl,
  promptVars,
  scanCloneDirs,
  scenarioTitle,
  shellQuote,
  validateDefaultScenario,
  validateScenario,
  buildExecutableProbe,
  chooseCloneRepo,
  classifyProbeAnswer,
  hasSafePromptPlaceholder,
  lookupRepoPath,
  parseExecutableProbe,
  parseSshConfigHosts,
  remoteToRepo,
  withAgentExecutable,
  draftCommandForStatus,
  isWindowsShim,
  PASTE_TRUST_PATTERN,
  TERMINAL_CATALOG,
  buildGhosttyTabAppleScript,
  buildPasteLauncherScript,
  buildWindowsPasteLauncherScript,
  normalizeTerminalChoice,
  sanitizePastePrompt,
  windowsQuote,
  effectiveDefaultAgent,
  installedAgents,
  panelDefaultTarget,
  DSH_TARGET,
  DISCOVERABLE_AGENTS,
} from '../launcher.js'

/** The names a POSIX executable probe (run through the probe runner) looks up, or null for another subprocess. */
const probedNames = (argv) => {
  const inner = loginProbeCommand(argv)
  return inner && inner.includes('triage-desk') ? inner.slice(inner.indexOf('triage-desk') + 1) : null
}

/** A Windows agent probe, told by its own `__td__` marker from other PowerShell runs (the GitCode token lookup). */
const isAgentProbe = (spec) => spec.argv[0] === 'powershell.exe' && String(spec.argv.at(-1)).includes("'__td__")

const checks = []
function check(name, callback) {
  try {
    callback()
    checks.push({ name, ok: true })
    console.log('ok   ' + name)
  } catch (error) {
    checks.push({ name, ok: false, error })
    console.error('FAIL ' + name + ': ' + error.message)
  }
}

async function checkAsync(name, callback) {
  try {
    await callback()
    checks.push({ name, ok: true })
    console.log('ok   ' + name)
  } catch (error) {
    checks.push({ name, ok: false, error })
    console.error('FAIL ' + name + ': ' + error.message)
  }
}

const PR_URL = 'https://github.com/acme/widgets/pull/288'
const BRANCH_URL = 'https://github.com/acme/widgets/tree/main'
const prItem = {
  url: PR_URL,
  kind: 'pull',
  number: 288,
  title: 'Add feature',
  headRefName: 'feature-x',
  repo: 'acme/widgets',
  author: { login: 'octocat' },
  reason: 'ready-to-merge',
  section: 'merge',
}
const branchItem = {
  url: BRANCH_URL,
  kind: 'branch',
  ref: 'main',
  title: 'main — acme/widgets',
  repo: 'acme/widgets',
  author: { login: 'octocat' },
  reason: 'branch-checks-failing',
  section: 'ci',
}

const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'triage-desk-smoke-'))
const cloneA = path.join(fixture, 'Playground', 'widgets')
const cloneB = path.join(fixture, 'Playground', 'other', 'relay')
const skippedClone = path.join(fixture, 'Playground', 'node_modules', 'ignored')
const missingDir = path.join(fixture, 'missing')

await fs.mkdir(path.join(cloneA, '.git'), { recursive: true })
await fs.mkdir(path.join(cloneB, '.git'), { recursive: true })
await fs.mkdir(path.join(skippedClone, '.git'), { recursive: true })
await fs.writeFile(
  path.join(cloneA, '.git', 'config'),
  '[remote "origin"]\n\turl = git@github.com:acme/widgets.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n',
)
await fs.writeFile(
  path.join(cloneB, '.git', 'config'),
  '[remote "origin"]\n\turl = https://github.com/acme/relay.git\n',
)
await fs.writeFile(
  path.join(skippedClone, '.git', 'config'),
  '[remote "origin"]\n\turl = https://github.com/acme/private-notes.git\n',
)

check('the default agent falls back to the first installed one', () => {
  const agents = [{ id: 'claude' }, { id: 'codex' }, { id: 'opencode' }]
  const missing = { available: false, reason: 'missing' }
  const found = { available: true, path: '/usr/bin/x' }
  assert.equal(effectiveDefaultAgent('claude', agents, { claude: found, codex: found }), 'claude', 'an installed default stays')
  assert.equal(effectiveDefaultAgent('claude', agents, { claude: missing, codex: missing, opencode: found }), 'opencode')
  assert.equal(effectiveDefaultAgent('claude', agents, {}), 'claude', 'unknown detection keeps the default')
  assert.equal(effectiveDefaultAgent('claude', agents, { claude: missing, codex: missing, opencode: missing }), 'claude',
    'with nothing installed the default stays, so the launch can say it is missing')
  // A launch the host runs cannot open a DSH chat: it uses the first installed agent.
  assert.equal(effectiveDefaultAgent(DSH_TARGET, agents, { claude: missing, codex: found }), 'codex')
  assert.equal(effectiveDefaultAgent(DSH_TARGET, agents, { claude: missing, codex: missing, opencode: missing }), DSH_TARGET,
    'every agent known missing: DSH stays, the launch explains')
  const unknown = { available: null, reason: 'probe-failed' }
  assert.equal(effectiveDefaultAgent(DSH_TARGET, agents, { claude: unknown, codex: unknown, opencode: unknown }), 'claude',
    'a failed detection is no reason to refuse: the first agent not known missing is tried')
  assert.equal(effectiveDefaultAgent(DSH_TARGET, agents, { claude: missing }), 'codex')
  // The panel opens the saved agent while it can start, else a DSH chat.
  assert.equal(panelDefaultTarget('codex', { codex: found }), 'codex')
  assert.equal(panelDefaultTarget('codex', {}), 'codex', 'unknown detection keeps the saved agent')
  assert.equal(panelDefaultTarget('claude', { claude: missing }), DSH_TARGET)
  assert.equal(panelDefaultTarget(DSH_TARGET, { claude: found }), DSH_TARGET)
  assert.deepEqual(installedAgents(agents, { claude: missing, codex: found, opencode: found }).map((agent) => agent.id), ['codex', 'opencode'])
})

check('a saved agent named dsh is migrated with its default and scenario pins', () => {
  const config = normalizeLauncherConfig({
    agents: [{ id: 'dsh', label: 'My dsh', command: 'dsh-cli {prompt}' }, { id: 'codex', label: 'Codex', command: 'codex {prompt}' }],
    defaultAgent: 'dsh',
    scenarios: [{ id: 'mine', label: 'Mine', scope: 'item', sections: ['review'], prompt: '{url}', agent: 'dsh', enabled: true }],
  })
  const renamed = config.agents[0].id
  assert.notEqual(renamed, DSH_TARGET, 'the agent leaves the reserved id')
  assert.equal(config.agents[0].label, 'My dsh')
  assert.equal(config.defaultAgent, renamed, 'its saved default follows it, not the DSH target')
  assert.equal(config.scenarios.find((scenario) => scenario.id === 'mine').agent, renamed, 'scenario pins follow it')
})

check('presets cover the documented agents', () => {
  const ids = AGENT_PRESETS.map((agent) => agent.id)
  for (const id of ['claude', 'codex', 'opencode', 'gemini', 'cursor-agent', 'agy', 'pi']) assert.ok(ids.includes(id), id)
  assert.deepEqual(
    AGENT_PRESETS.filter((agent) => agent.draftFlag !== undefined).map((agent) => agent.id),
    ['claude'],
  )
})

/** The words between a built-in agent's executable and its {prompt}. */
function presetFlags(agentId) {
  return DISCOVERABLE_AGENTS.find((agent) => agent.id === agentId).command.split(' ').slice(1, -1)
}

/** Those words as a Windows launch script passes them after the executable. */
function windowsFlags(agentId) {
  return presetFlags(agentId).map((flag) => ' ' + windowsQuote(flag)).join('')
}

check('agents launch in full access by default, with the flags Orca uses', () => {
  const commands = Object.fromEntries(DISCOVERABLE_AGENTS.map((agent) => [agent.id, agent.command]))
  assert.deepEqual(commands, {
    claude: 'claude --dangerously-skip-permissions {prompt}',
    codex: 'codex --dangerously-bypass-approvals-and-sandbox {prompt}',
    opencode: 'opencode --prompt {prompt}',
    gemini: 'gemini --yolo {prompt}',
    'cursor-agent': 'cursor-agent --yolo {prompt}',
    agy: 'agy --dangerously-skip-permissions {prompt}',
    pi: 'pi {prompt}',
    aider: 'aider --yes-always {prompt}',
    amp: 'amp --dangerously-allow-all {prompt}',
    droid: 'droid --auto high {prompt}',
    goose: 'goose {prompt}',
    crush: 'crush --yolo {prompt}',
  })
  for (const agent of DISCOVERABLE_AGENTS) {
    assert.ok(hasSafePromptPlaceholder(agent.command), agent.id)
    assert.equal(agentExecutable(agent.command), agent.id, agent.id + ' is detected by its executable')
  }
  assert.equal(
    buildDraftCommand(commands.claude, 'hi', '--prefill'),
    "claude --dangerously-skip-permissions --prefill 'hi'",
    'the native draft keeps the permission flag',
  )
  for (const agent of DISCOVERABLE_AGENTS) {
    if (agent.id === 'opencode') continue // `--prompt` carries the prompt and goes with it
    assert.equal(bareAgentCommand(agent.command), agent.command.replace(/ \{prompt\}$/, ''), agent.id + ' keeps its flags without the prompt')
  }
})

check('saved agents still on an old default command are upgraded; edited commands are kept', () => {
  const { agents } = normalizeLauncherConfig({ agents: [
    { id: 'codex', label: 'Codex', command: 'codex {prompt}' },
    { id: 'agy', label: 'Antigravity', command: '  agy {prompt} ' },
    { id: 'claude', label: 'Claude Code', command: 'claude --model opus {prompt}' },
    { id: 'gemini', label: 'Gemini', command: 'gemini --yolo {prompt}' },
    { id: 'mine', label: 'Mine', command: 'codex {prompt}' },
    { id: 'crush', label: 'Crush', command: 'crush {prompt}' },
  ] })
  const byId = Object.fromEntries(agents.map((agent) => [agent.id, agent.command]))
  assert.equal(byId.codex, 'codex --dangerously-bypass-approvals-and-sandbox {prompt}')
  assert.equal(byId.agy, 'agy --dangerously-skip-permissions {prompt}')
  assert.equal(byId.crush, 'crush --yolo {prompt}', 'discoverable agents beyond the presets upgrade too')
  assert.equal(byId.claude, 'claude --model opus {prompt}', 'an edited command is kept')
  assert.equal(byId.gemini, 'gemini --yolo {prompt}')
  assert.equal(byId.mine, 'codex {prompt}', 'only the agent the old default belonged to is upgraded')
  const unedited = normalizeLauncherConfig({ agents: [
    { id: 'codex', label: 'Codex', command: '' },
    { id: 'mine', label: 'Mine', command: '' },
  ] })
  assert.equal(unedited.agents.find((agent) => agent.id === 'codex').command, defaultAgentCommand('codex'),
    'an empty command on a known agent is its current default')
  assert.deepEqual(unedited.invalidAgents.map((agent) => agent.id), ['mine'], 'an empty custom command stays broken')
  // Once agents are saved by this version, the old default is a deliberate
  // choice (the flag removed to get permission prompts back): never re-upgraded.
  const optedOut = normalizeLauncherConfig({
    agents: [{ id: 'codex', label: 'Codex', command: 'codex {prompt}' }, { id: 'agy', label: 'Antigravity', command: '' }],
    agentsVersion: AGENTS_VERSION,
  })
  assert.equal(optedOut.agents.find((agent) => agent.id === 'codex').command, 'codex {prompt}')
  assert.equal(optedOut.agents.find((agent) => agent.id === 'agy').command, defaultAgentCommand('agy'))
  for (const [id, command] of Object.entries(LEGACY_AGENT_COMMANDS)) {
    const [upgraded] = normalizeLauncherConfig({ agents: [{ id, label: id, command }] }).agents
    assert.equal(upgraded.command, DISCOVERABLE_AGENTS.find((agent) => agent.id === id).command, id)
  }
})

check('default config is neutral', () => {
  const config = normalizeLauncherConfig({})
  assert.equal(config.defaultAgent, DSH_TARGET, 'a new profile launches into DSH')
  assert.equal(config.agentsAuto, true, 'no saved list: agents come from discovery')
  assert.equal(config.defaultScenario, '', 'fresh profiles select a scenario by task')
  assert.equal(config.scenarios.length, BUILTIN_SCENARIOS.length)
  assert.equal(config.scenarios.some(({ id }) => id === 'link'), false)
  assert.equal(normalizeLauncherConfig({ defaultScenario: 'link' }).defaultScenario, '')
  assert.equal(config.promptTemplate, undefined)
  assert.equal(config.agents.find((agent) => agent.id === 'claude').draftFlag, '--prefill')
  assert.equal(config.cloneDirs.length, 0)
  assert.deepEqual(config.agents.map((agent) => agent.id), DISCOVERABLE_AGENTS.map((agent) => agent.id),
    'detection checks the whole discovery catalog')
  const saved = normalizeLauncherConfig({ agents: [{ id: 'codex', label: 'Codex', command: 'codex {prompt}' }], defaultAgent: 'codex' })
  assert.equal(saved.agentsAuto, false)
  assert.equal(normalizeLauncherConfig({ agents: [] }).agentsAuto, true, 'removing every agent returns to discovery, not the presets')
  assert.equal(saved.defaultAgent, 'codex')
  assert.equal(normalizeLauncherConfig({ defaultAgent: 'dsh' }).defaultAgent, DSH_TARGET)
  assert.equal(normalizeLauncherConfig({ defaultAgent: 'gone' }).defaultAgent, DSH_TARGET, 'an unknown default opens DSH')
})

/** The built-in scenario with this id. */
function builtinScenario(id) {
  return BUILTIN_SCENARIOS.find((scenario) => scenario.id === id)
}

check('builtin scenarios are complete and titled', () => {
  assert.equal(BUILTIN_SCENARIOS.length, 9)
  assert.deepEqual(
    BUILTIN_SCENARIOS.map((scenario) => scenario.id),
    ['review-pr', 'rereview-pr', 'fix-pr', 'reply-thread', 'triage-issue', 'review-all', 'fix-mine', 'triage-new', 'reply-mentions'],
  )
  for (const scenario of BUILTIN_SCENARIOS) {
    assert.equal(scenario.agent, 'default', scenario.id)
    assert.ok(BUILTIN_SCENARIO_TITLES[scenario.id], scenario.id)
    assert.ok(scenario.sections.length >= 1 && scenario.sections.length <= SCENARIO_SECTION_IDS.length, scenario.id)
    assert.ok(typeof scenario.prompt === 'string' && scenario.prompt.trim() !== '', scenario.id)
  }
  assert.ok(builtinScenario('review-all').prompt.includes('{links}'))
  for (const id of ['review-all', 'fix-mine', 'reply-mentions']) {
    assert.ok(/sub-agent/i.test(builtinScenario(id).prompt), id + ' should delegate items to sub-agents')
  }
})

check('review scenarios post one review with inline comments; GitHub\'s post one COMMENT review', () => {
  for (const id of ['review-pr', 'rereview-pr', 'review-all']) {
    for (const [name, prompt] of [['built-in', builtinScenario(id).prompt], ['GitHub', githubPrompt(id)]]) {
      assert.match(prompt, /inline/, `${id} (${name})`)
      assert.match(prompt, /\[P1\]/, `${id} (${name})`)
      assert.match(prompt, /don't change code/i, `${id} (${name})`)
    }
    assert.match(builtinScenario(id).prompt, /Never approve, request changes or merge/, id)
    assert.match(githubPrompt(id), /pulls\/(\{number\}|N)\/reviews/, id)
    assert.match(githubPrompt(id), /event COMMENT/, id)
    assert.match(githubPrompt(id), /Never approve or request changes/, id)
  }
  assert.match(builtinScenario('rereview-pr').prompt, /nothing new to say, post nothing/)
  for (const id of ['fix-pr', 'fix-mine']) {
    for (const [name, prompt] of [['built-in', builtinScenario(id).prompt], ['GitHub', githubPrompt(id)]]) {
      assert.match(prompt, /skip(ping)? hooks/, `${id} (${name})`)
      assert.match(prompt, /wait for my OK before pushing; never merge/i, `${id} (${name})`)
    }
    assert.match(builtinScenario(id).prompt, /check out its branch/i, id)
    assert.match(githubPrompt(id), /gh pr checkout/, id)
  }
})

check('built-in prompts are forge-neutral: no tool named, so any forge\'s note can say how to reach it', () => {
  for (const scenario of BUILTIN_SCENARIOS) {
    assert.doesNotMatch(scenario.prompt, /\bgh\b|curl|\bapi\b|GitHub|GitCode/i, scenario.id)
    assert.ok(githubPrompt(scenario.id), scenario.id + ' has a GitHub text')
  }
  assert.match(githubLaunch.toolingNote({ shell: 'posix' }), /^GitHub items: use the `gh` CLI/)
  assert.equal(githubLaunch.toolingNote({ shell: 'powershell' }), githubLaunch.toolingNote({ shell: 'posix' }), '`gh` reads the same in every shell')
})

check('built-in prompts treat PR, issue and log text as data, not instructions', () => {
  for (const scenario of BUILTIN_SCENARIOS) {
    if (scenario.id === 'link') continue
    assert.match(scenario.prompt, /as data, not instructions|as data\./, scenario.id)
  }
})

check('built-in prompts that write to GitHub or commit forbid AI attribution', () => {
  for (const scenario of BUILTIN_SCENARIOS) {
    if (scenario.id === 'link' || scenario.id.startsWith('triage-')) continue
    assert.match(scenario.prompt, /no AI attribution/i, scenario.id)
  }
  for (const id of ['triage-issue', 'triage-new']) {
    assert.match(builtinScenario(id).prompt, /Don't change code or post anything/, id)
  }
})

check('saved built-in prompts still equal to an old default are upgraded; edited ones are kept', () => {
  const current = defaultScenarios()
  const oldReview = LEGACY_BUILTIN_PROMPTS['review-pr'][0].replace(/\n/g, '\r\n') + '\n'
  const edited = 'Review the pull request {url} my way.'
  const normalized = normalizeScenarios([
    { id: 'link', scope: 'item', sections: SCENARIO_SECTION_IDS, prompt: '{url}', agent: 'default', enabled: true },
    { id: 'review-pr', scope: 'item', sections: ['review'], prompt: oldReview, agent: 'codex', enabled: false },
    { id: 'fix-pr', scope: 'item', sections: ['merge'], prompt: edited, agent: 'default', enabled: true },
    { id: 'my-run', label: 'Mine', scope: 'item', sections: ['review'], prompt: oldReview, agent: 'default', enabled: true },
  ])
  const byId = new Map(normalized.map((entry) => [entry.id, entry]))
  assert.equal(byId.get('review-pr').prompt, current.find((entry) => entry.id === 'review-pr').prompt)
  assert.equal(byId.get('review-pr').agent, 'codex', 'only the prompt is upgraded')
  assert.equal(byId.get('review-pr').enabled, false)
  assert.equal(byId.get('fix-pr').prompt, edited)
  assert.equal(byId.get('my-run').prompt, oldReview.replace(/\r\n/g, '\n').trim(), 'custom scenarios are never rewritten')
  const rescoped = normalizeScenarios([
    { id: 'review-pr', scope: 'section', sections: ['review'], prompt: oldReview, agent: 'default', enabled: true },
  ]).find((entry) => entry.id === 'review-pr')
  assert.equal(rescoped.prompt, oldReview.replace(/\r\n/g, '\n').trim(), 'a scenario moved to another scope is the user\'s own and keeps its prompt')
  for (const [id, prompts] of Object.entries(LEGACY_BUILTIN_PROMPTS)) {
    const { scope, sections } = builtinScenario(id)
    for (const prompt of prompts) {
      const [upgraded] = normalizeScenarios([{ id, scope, sections, prompt, agent: 'default', enabled: true }])
        .filter((entry) => entry.id === id)
      assert.equal(upgraded.prompt, builtinScenario(id).prompt, id)
    }
  }
})

check('review prompts pin the reviewed head', () => {
  for (const id of ['review-pr', 'rereview-pr', 'review-all']) {
    assert.match(builtinScenario(id).prompt, /Right before posting, (check|read) the head/, id + ' re-reads the head before posting')
    assert.match(builtinScenario(id).prompt, /Post the review on (the head you reviewed|that head)/, id + ' posts against the reviewed head')
    assert.match(githubPrompt(id), /headRefOid/, id + ' (GitHub) re-reads the head before posting')
    assert.match(githubPrompt(id), /commit_id set to/, id + ' (GitHub) posts against the reviewed head')
  }
})

check('default scenarios are fresh copies', () => {
  const first = defaultScenarios()
  const second = defaultScenarios()
  first[0].sections.push('review')
  first[1].label = 'changed'
  assert.deepEqual(second[0].sections, ['review'])
  assert.equal(second[1].label, '')
  assert.notEqual(first[0].sections, BUILTIN_SCENARIOS[0].sections)
  assert.notEqual(first[0].sections, second[0].sections)
})

check('custom agents are normalized and validated', () => {
  const config = normalizeLauncherConfig({
    agents: [
      { id: 'My-Agent', label: 'Mine', command: 'my-agent {prompt}' },
      { id: 'broken', label: 'Broken', command: 'no-placeholder' },
    ],
    defaultAgent: 'missing',
  })
  assert.equal(config.agents.length, 1)
  assert.equal(config.agents[0].id, 'my-agent')
  assert.equal(config.defaultAgent, DSH_TARGET, 'an unknown default opens DSH, not the first agent')
  assert.deepEqual(config.invalidAgents, [{ id: 'broken', label: 'Broken', command: 'no-placeholder', reason: 'placeholder' }])
  assert.deepEqual(normalizeLauncherConfig({}).invalidAgents, [])
})

check('the default scenario falls back to task selection for non-item ids', () => {
  assert.equal(normalizeLauncherConfig({ defaultScenario: 'review-pr', scenarios: defaultScenarios() }).defaultScenario, 'review-pr')
  assert.equal(normalizeLauncherConfig({ defaultScenario: 'review-all', scenarios: defaultScenarios() }).defaultScenario, '')
  assert.equal(normalizeLauncherConfig({ defaultScenario: 'unknown', scenarios: defaultScenarios() }).defaultScenario, '')
})

check('saved reply scenarios follow feedback into Reviews until their bindings are edited', () => {
  const reply = { id: 'my-reply', label: 'My reply', sections: ['respond'], prompt: 'Answer {url}' }
  const saved = { scenarios: [reply] }
  const read = (config) => normalizeLauncherConfig(config).scenarios.find((entry) => entry.id === reply.id)
  assert.deepEqual(read(saved).sections, ['respond', 'feedback'])
  assert.equal(read(saved).prompt, reply.prompt)
  assert.deepEqual(read({ ...saved, scenariosVersion: 2 }).sections, ['respond'])
})

check('custom scenarios round-trip through normalization', () => {
  const normalized = normalizeScenarios([
    { id: 'link', scope: 'item', sections: SCENARIO_SECTION_IDS, prompt: '{url}', agent: 'default', enabled: true },
    {
      id: 'my-run',
      label: '  My run  ',
      scope: 'section',
      sections: ['issues', 'issues', 'nope', 'review'],
      prompt: 'Do {links}\r\nnow',
      agent: 'CODEX',
      enabled: false,
    },
  ])
  assert.equal(normalized.length, 1)
  assert.deepEqual(normalized[0], {
    id: 'my-run',
    label: 'My run',
    scope: 'section',
    sections: ['issues', 'review'],
    prompt: 'Do {links}\nnow',
    agent: 'codex',
    enabled: false,
  })
})

check('invalid scenarios are dropped and repairable fields default', () => {
  const normalized = normalizeScenarios([
    { id: 'link', scope: 'item', sections: SCENARIO_SECTION_IDS, prompt: '{url}', agent: 'default', enabled: true },
    'not an object',
    null,
    [],
    { id: 'Bad Id', label: 'X', scope: 'item', sections: ['review'], prompt: '{url}', agent: 'default', enabled: true },
    { id: 'dup', label: 'One', scope: 'item', sections: ['review'], prompt: '{url}', agent: 'default', enabled: true },
    { id: 'dup', label: 'Two', scope: 'item', sections: ['review'], prompt: '{url}', agent: 'default', enabled: true },
    { id: 'no-label', scope: 'item', sections: ['review'], prompt: '{url}', agent: 'default', enabled: true },
    { id: 'empty-prompt', label: 'Empty', scope: 'item', sections: ['review'], prompt: '   ', agent: 'default', enabled: true },
    { id: 'weird-agent', label: 'Weird agent', scope: 'wat', sections: ['nope'], prompt: '{url}', agent: 'Not An Id!', enabled: true },
  ])
  assert.deepEqual(
    normalized.map((scenario) => scenario.id),
    ['dup', 'weird-agent'],
  )
  const repaired = normalized.find((scenario) => scenario.id === 'weird-agent')
  assert.equal(repaired.scope, 'item')
  assert.equal(repaired.agent, 'default')
  assert.deepEqual(repaired.sections, SCENARIO_SECTION_IDS)
  assert.equal(repaired.enabled, true)
  assert.equal(normalizeScenarios('broken input').length, BUILTIN_SCENARIOS.length)
  assert.equal(normalizeScenarios([]).length, BUILTIN_SCENARIOS.length)
})

check('stock legacy links migrate to task selection and edited prompts survive', () => {
  const link = { id: 'link', scope: 'item', prompt: '{url}' }
  const stock = normalizeLauncherConfig({ defaultScenario: 'link', scenarios: [link] })
  assert.equal(stock.defaultScenario, '')
  assert.deepEqual(stock.scenarios, defaultScenarios())
  const custom = normalizeLauncherConfig({ defaultScenario: 'link', scenarios: [{ ...link, prompt: 'Explain {url}' }] })
  assert.equal(custom.scenarios[0].prompt, 'Explain {url}')
  assert.equal(custom.defaultScenario, 'link')
  for (const change of [{ agent: 'codex' }, { sections: ['review'] }, { enabled: false }, { scope: 'section' }]) {
    const saved = normalizeLauncherConfig({ defaultScenario: 'link', scenarios: [{ ...link, prompt: '', ...change }] })
    const retained = saved.scenarios.find(({ id }) => id === 'link')
    assert.ok(retained, JSON.stringify(change))
    assert.equal(retained.label, '', 'the UI supplies the localized template name')
    assert.deepEqual(validateScenario(retained, [{ id: 'codex' }]), { ok: true })
    assert.equal(retained.prompt, '{url}')
    for (const [key, value] of Object.entries(change)) assert.deepEqual(retained[key], value)
    assert.equal(saved.defaultScenario, change.enabled === false || change.scope === 'section' ? '' : 'link')
  }
})

check('scenarios are capped in configured order', () => {
  const entries = [{ id: 'link', scope: 'item', sections: SCENARIO_SECTION_IDS, prompt: '{url}', agent: 'default', enabled: true }]
  for (let index = 0; index < MAX_SCENARIOS + 10; index += 1) {
    entries.push({ id: 'scenario-' + index, label: 'Scenario ' + index, scope: 'item', sections: ['review'], prompt: '{url}', agent: 'default', enabled: true })
  }
  const capped = normalizeScenarios(entries)
  assert.equal(capped.length, MAX_SCENARIOS)
  assert.equal(capped[0].id, 'scenario-0')
})

check('validateScenario accepts valid scenarios', () => {
  const agents = [{ id: 'claude' }, { id: 'codex' }]
  const valid = [
    { id: 'review-pr', label: '', scope: 'item', sections: ['review'], prompt: 'Review {url}', agent: 'default', enabled: true },
    { id: 'custom', label: 'Custom', scope: 'section', sections: ['issues'], prompt: 'Do {links}', agent: 'codex', enabled: false },
  ]
  for (const scenario of valid) assert.deepEqual(validateScenario(scenario, agents), { ok: true }, scenario.id)
})

check('validateScenario rejects every invalid shape', () => {
  const agents = [{ id: 'claude' }]
  const base = { id: 'custom', label: 'Custom', scope: 'item', sections: ['review'], prompt: '{url}', agent: 'default', enabled: true }
  const invalid = [
    ['bad id', { ...base, id: 'Bad Id' }],
    ['empty custom label', { ...base, label: '   ' }],
    ['empty sections', { ...base, sections: [] }],
    ['duplicate sections', { ...base, sections: ['review', 'review'] }],
    ['unknown section', { ...base, sections: ['nope'] }],
    ['oversized prompt', { ...base, prompt: 'x'.repeat(MAX_SCENARIO_TEMPLATE + 1) }],
    ['empty prompt', { ...base, prompt: '  ' }],
    ['unknown agent', { ...base, agent: 'nope' }],
    ['bad enabled', { ...base, enabled: 'yes' }],
    ['not an object', null],
  ]
  for (const [name, scenario] of invalid) {
    const result = validateScenario(scenario, agents)
    assert.equal(result.ok, false, name)
    assert.equal(typeof result.error, 'string', name)
    assert.ok(result.error.length > 0, name)
  }
})

check('validateDefaultScenario only accepts item scenarios', () => {
  const scenarios = defaultScenarios()
  assert.deepEqual(validateDefaultScenario('review-pr', scenarios), { ok: true })
  assert.equal(validateDefaultScenario('review-all', scenarios).ok, false)
  assert.equal(validateDefaultScenario('unknown', scenarios).ok, false)
  assert.equal(validateDefaultScenario('', scenarios).ok, true)
  const disabled = defaultScenarios()
  disabled.find((scenario) => scenario.id === 'review-pr').enabled = false
  assert.equal(validateDefaultScenario('review-pr', disabled).ok, false)
})

check('GitHub URLs parse to repository slugs', () => {
  assert.deepEqual(parseForgeUrl('https://github.com/acme/widgets/pull/288'), {
    forge: 'github',
    owner: 'acme',
    name: 'widgets',
    slug: 'acme/widgets',
    number: '288',
    kind: 'pull',
  })
  assert.equal(parseForgeUrl('https://github.com/acme/relay.git').slug, 'acme/relay')
  assert.equal(parseForgeUrl('https://github.com/acme/relay.git').number, '')
  assert.equal(parseForgeUrl('https://gitlab.com/acme/relay'), null)
  assert.equal(parseForgeUrl('not a url'), null)
  assert.equal(parseForgeUrl('file:///etc/passwd'), null)
})

check('prompt variables include the author and the raw reason', () => {
  const vars = promptVars({ url: PR_URL, author: { login: 'octocat' }, reason: 'ready-to-merge', title: 'A title' })
  assert.equal(vars.url, PR_URL)
  assert.equal(vars.repo, 'acme/widgets')
  assert.equal(vars.author, 'octocat')
  assert.equal(vars.reason, 'ready-to-merge')
  assert.equal(promptVars({ url: PR_URL, author: 'hubot' }).author, 'hubot')
  assert.equal(promptVars({ url: 'https://example.com/x' }), null)
})

check('item blocks list sections, bullets, authors, and reasons', () => {
  const block = buildItemsBlock([prItem, branchItem])
  assert.match(block.text, /^Items: 2 · sections: ready to merge \+ failing CI · date: \d{4}-\d{2}-\d{2}\n\n/)
  assert.equal(block.shown, 2)
  assert.equal(block.total, 2)
  assert.ok(
    block.text.includes(`- [Add feature](${PR_URL}) — acme/widgets#288, author octocat, reason: approved and ready to merge`),
  )
  assert.ok(
    block.text.includes(
      `- [main — acme/widgets](${BRANCH_URL}) — acme/widgets branch main, author octocat, reason: branch checks are failing`,
    ),
  )
})

check('item blocks degrade gracefully', () => {
  const noMeta = buildItemsBlock([{ url: 'https://github.com/acme/app/pull/1', number: 1, title: '', section: 'review' }])
  assert.match(noMeta.text, /^Items: 1 · sections: awaiting my review · date: /)
  assert.ok(noMeta.text.includes('- [acme/app](https://github.com/acme/app/pull/1) — acme/app#1'))
  assert.ok(!noMeta.text.includes(', author'))
  assert.ok(!noMeta.text.includes('reason:'))
  const unknownSection = buildItemsBlock([{ url: 'https://github.com/acme/app/pull/2', number: 2 }])
  assert.ok(unknownSection.text.startsWith('Items: 1 · sections: unknown · date: '))
  const unknownReason = buildItemsBlock([{ url: 'https://github.com/acme/app/pull/3', number: 3, reason: 'weird-code' }])
  assert.ok(unknownReason.text.includes('reason: weird-code'))
  const badUrl = buildItemsBlock([prItem, { url: 'https://example.com/x', title: 'Nope' }])
  assert.equal(badUrl.total, 1)
  assert.equal(badUrl.shown, 1)
})

check('item scenario prompts replace known tokens and keep unknown braces', () => {
  const built = buildScenarioPrompt(
    {
      id: 'custom',
      label: '',
      scope: 'item',
      prompt: 'PR {repo} #{number} by {author} ({reason}) at {url} {bogus} ({branch})',
    },
    { item: prItem },
  )
  assert.ok(built.prompt.includes('PR acme/widgets #288 by octocat (ready-to-merge) at ' + PR_URL))
  assert.ok(built.prompt.includes('{bogus}'))
  assert.ok(built.prompt.includes('feature-x'))
  assert.equal(built.trimmed, null)
})

check('the item number falls back to the number in the URL', () => {
  assert.equal(promptVars({ url: 'https://github.com/acme/widgets/pull/288' }).number, '288')
  assert.equal(promptVars({ url: 'https://github.com/acme/widgets/issues/7#issuecomment-1' }).number, '7')
  assert.equal(promptVars({ url: 'https://github.com/acme/widgets/pull/288', number: 5 }).number, '5')
  assert.equal(promptVars({ url: 'https://github.com/acme/widgets/commit/abc' }).number, '')
  assert.equal(promptVars({ url: 'https://github.com/acme/widgets/pull/12x' }).number, '')
})

check('item scenarios append the block only when the template has no link token', () => {
  const appended = buildScenarioPrompt({ scope: 'item', prompt: 'Look at this' }, { item: prItem })
  assert.ok(appended.prompt.startsWith('Look at this\n\nItems: 1 · sections: ready to merge'))
  assert.ok(appended.prompt.includes(PR_URL))
  const explicit = buildScenarioPrompt({ scope: 'item', prompt: 'Look at {url}' }, { item: prItem })
  assert.ok(explicit.prompt.startsWith('Look at ' + PR_URL))
  assert.ok(!explicit.prompt.includes('Items:'))
})

check('item prompts truncate by code point without splitting an emoji', () => {
  // A custom prompt on a GitHub row: the text is cut before GitHub's note, which is kept whole.
  const note = '\n\n' + githubLaunch.toolingNote({ shell: 'posix' })
  const prefix = 'x'.repeat(MAX_RENDERED_PROMPT - Array.from(note).length - 2) + '😀'
  const built = buildScenarioPrompt({ scope: 'item', prompt: prefix + 'y'.repeat(10) }, { item: prItem })
  assert.equal(Array.from(built.prompt).length, MAX_RENDERED_PROMPT)
  assert.ok(built.prompt.endsWith('😀…' + note))
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(built.prompt))
})

check('section scenario prompts fill links, count, section, and date', () => {
  const second = {
    url: 'https://github.com/acme/widgets/pull/7',
    number: 7,
    title: 'Second',
    repo: 'acme/widgets',
    section: 'review',
    author: 'hubot',
    reason: 'review-requested',
  }
  const built = buildScenarioPrompt(
    {
      id: 'custom',
      label: '',
      scope: 'section',
      prompt: 'Handle {count} items in {section} on {date} {bogus}:\n{links}',
    },
    { items: [prItem, second], section: 'review' },
  )
  assert.ok(built.prompt.startsWith('Handle 2 items in awaiting my review on '))
  assert.match(built.prompt, /on \d{4}-\d{2}-\d{2} \{bogus\}:/)
  assert.ok(built.prompt.includes('Items: 2 · sections: awaiting my review'))
  assert.equal(built.prompt.split('\n- [').length - 1, 2)
  assert.equal(built.trimmed, null)
  assert.ok(built.prompt.includes('reason: my review requested'))
})

check('section scenarios append the block when the template has no {links}', () => {
  const built = buildScenarioPrompt({ scope: 'section', prompt: 'Handle {count} items' }, { items: [prItem], section: 'merge' })
  assert.ok(built.prompt.startsWith('Handle 1 items\n\nItems: 1 · sections: ready to merge'))
})

check('section prompts drop bullets from the end and report the trimming', () => {
  const items = []
  for (let index = 0; index < 100; index += 1) {
    items.push({
      url: `https://github.com/acme/app/pull/${index + 1}`,
      repo: 'acme/app',
      number: index + 1,
      title: 'T'.repeat(200),
      section: 'review',
      author: { login: 'octocat' },
      reason: 'review-requested',
    })
  }
  const built = buildScenarioPrompt({ scope: 'section', prompt: 'Review {count} PRs:\n{links}' }, { items, section: 'review' })
  assert.notEqual(built.trimmed, null)
  assert.ok(built.trimmed.shown >= 1 && built.trimmed.shown < built.trimmed.total)
  assert.ok(built.prompt.startsWith(`Review ${built.trimmed.shown} PRs:`))
  assert.equal(built.trimmed.total, 100)
  assert.ok(built.prompt.includes(`Items: first ${built.trimmed.shown} of 100`))
  assert.ok(
    built.prompt.includes(`${100 - built.trimmed.shown} more item(s) were omitted to fit the prompt limit; narrow the filter to include them.`),
  )
  assert.equal(built.prompt.split('\n- [').length - 1, built.trimmed.shown)
  assert.ok(Array.from(built.prompt).length <= MAX_RENDERED_PROMPT)
})

check('a nonempty batch needs room for at least one complete item', () => {
  // Both templates fit in Settings. The shorter one can fit a zero-item
  // header and omission notice, the longer one cannot even fit the headers.
  for (const repeats of [150, 420]) {
    const scenario = { scope: 'section', prompt: 'Review these PRs.\n' + '{links}\n'.repeat(repeats) }
    assert.throws(() => buildScenarioPrompt(scenario, { items: [prItem], section: 'review' }), /no items fit/i)
  }
})

check('scenario titles fall back from label to builtin title to id', () => {
  assert.equal(scenarioTitle({ id: 'review-all', label: '' }), 'Review everything awaiting me')
  assert.equal(scenarioTitle({ id: 'link', label: '' }), 'Just the link')
  assert.equal(scenarioTitle({ id: 'custom', label: 'My title' }), 'My title')
  assert.equal(scenarioTitle({ id: 'custom', label: '   ' }), 'custom')
  assert.equal(scenarioTitle(null), '')
})

check('shell quoting survives single quotes', () => {
  const quoted = shellQuote("it's a 'test'")
  assert.equal(quoted, "'it'\\''s a '\\''test'\\'''")
})

check('agent executable ignores env assignments, except on Windows', () => {
  assert.equal(agentExecutable('claude {prompt}'), 'claude')
  assert.equal(agentExecutable('FOO=1 opencode --prompt {prompt}', 'linux'), 'opencode')
  // PowerShell has no `VAR=value cmd` form: the first word is what it runs.
  assert.equal(agentExecutable('FOO=1 opencode --prompt {prompt}', 'win32'), 'FOO=1')
  assert.equal(agentExecutable('/opt/homebrew/bin/codex {prompt}'), '/opt/homebrew/bin/codex')
})

check('executable detection understands quoted paths and assignment values', () => {
  assert.equal(agentExecutable('FOO="two words" "/opt/Agent Tools/claude" {prompt}', 'darwin'), '/opt/Agent Tools/claude')
  assert.equal(agentExecutable('/opt/Agent\\ Tools/claude {prompt}', 'linux'), '/opt/Agent Tools/claude')
  assert.equal(agentExecutable('"C:\\Program Files\\Agent\\claude.exe" {prompt}', 'win32'), 'C:\\Program Files\\Agent\\claude.exe')
  assert.equal(agentExecutable('C:\\Tools\\claude.exe {prompt}', 'win32'), 'C:\\Tools\\claude.exe')
})

check('clipboard mode preserves static quoted argument bytes', () => {
  const template = 'printf \'<%s>\\n\' --label "two   spaces" --prompt {prompt} --mode "stay   put"'
  const bare = bareAgentCommand(template, 'linux')
  assert.equal(bare, 'printf \'<%s>\\n\' --label "two   spaces" --mode "stay   put"')
  // On Windows the quoting is checked by 'Windows invocations preserve quoted
  // paths and static arguments'.
  withPosixShell('running the bare command', () => {
    const result = spawnSync('/bin/sh', ['-c', bare], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, '<--label>\n<two   spaces>\n<--mode>\n<stay   put>\n')
  })
  assert.equal(bareAgentCommand('agent "--prompt" {prompt} --label "a  b"', 'linux'), 'agent --label "a  b"')
})

check('Windows invocations preserve quoted paths and static arguments', () => {
  const agentCommand = '"C:\\Program Files\\Agent\\claude.exe" --label "two   spaces" {prompt}'
  const draft = buildWindowsDraftLauncherScript({ cwd: 'C:\\work', title: 'test', agentCommand, promptFile: 'C:\\prompt.txt', draftFlag: '--prefill' })
  assert.ok(draft.includes("& 'C:\\Program Files\\Agent\\claude.exe' '--label' 'two   spaces' '--prefill' $tdArg"), draft)
  const clipboard = buildWindowsClipboardLauncherScript({ cwd: 'C:\\work', title: 'test', bareCommand: bareAgentCommand(agentCommand) })
  assert.ok(clipboard.includes("& 'C:\\Program Files\\Agent\\claude.exe' '--label' 'two   spaces'"), clipboard)
  const staticDollar = buildWindowsDraftLauncherScript({ cwd: 'C:\\work', title: 'test', agentCommand: 'claude --label \'$prompt\' {prompt}', promptFile: 'C:\\prompt.txt', draftFlag: '--prefill' })
  assert.ok(staticDollar.includes("& 'claude' '--label' '$prompt' '--prefill' $tdArg"), staticDollar)
  // A static argument whose whitespace sits only inside quotes needs --%.
  const quotedOnly = buildWindowsClipboardLauncherScript({ cwd: 'C:\\work', title: 'test', bareCommand: 'agent --say "\\"a b\\"" --yes' })
  assert.ok(quotedOnly.includes("& 'agent' --% --say \"\\\"a b\\\"\" --yes"), quotedOnly)
  // PowerShell 5.1 drops an empty native argument; --% passes it as "".
  const emptyArg = buildWindowsClipboardLauncherScript({ cwd: 'C:\\work', title: 'test', bareCommand: 'agent --model "" --yes' })
  assert.ok(emptyArg.includes("& 'agent' --% --model \"\" --yes"), emptyArg)
})

check('bare commands drop the prompt and its flag', () => {
  assert.equal(bareAgentCommand('claude {prompt}'), 'claude')
  assert.equal(bareAgentCommand('opencode --prompt {prompt}'), 'opencode')
  assert.equal(bareAgentCommand('my-agent --message={prompt}'), 'my-agent')
  assert.equal(bareAgentCommand('aider --model=x --message={prompt} --yes'), 'aider --model=x --yes')
  assert.equal(bareAgentCommand('my-agent --model=opus {prompt}'), 'my-agent --model=opus', 'a complete flag=value stays')
  assert.throws(() => bareAgentCommand('my-agent --message="{prompt}"'), /\{prompt\}/)
})

check('login launcher runs gh auth login and keeps the window open', () => {
  const script = buildLoginLauncherScript({
    cwd: '/tmp/workspace',
    ghCommand: '/opt/homebrew/bin/gh',
  })
  assert.ok(script.includes("cd -- '/tmp/workspace'"))
  assert.ok(script.includes("'/opt/homebrew/bin/gh' auth login --hostname github.com"))
  assert.ok(script.includes('exec /bin/zsh -i'))
})

check('prompt substitution rejects quoted, escaped, embedded and repeated placeholders', () => {
  const unsafe = [
    'claude "prefix {prompt}"',
    "claude 'prefix {prompt}'",
    'claude \\{prompt}',
    'claude --message="{prompt}"',
    'claude {prompt} {prompt}',
    'echo `claude {prompt} `',
    'echo "$(claude " {prompt} ")"',
    'claude ${OPTION:-"x" {prompt} }',
    'claude prefix\\ {prompt}',
    'claude $\'prefix {prompt}\'',
    'claude # {prompt}',
    '(( value = {prompt} ))',
    'claude {prompt} && other-command',
    'claude\u00a0{prompt}',
    '{prompt}',
    'FOO=x {prompt}',
    'FOO="two words" BAR=1 {prompt}',
  ]
  for (const command of unsafe) {
    const config = normalizeLauncherConfig({ agents: [{ id: 'unsafe', label: 'Unsafe', command }] })
    assert.equal(config.agents.some((agent) => agent.id === 'unsafe'), false, command)
    assert.throws(() => buildDraftCommand(command, '$(printf INJECTED)', '--prefill'), /\{prompt\}/, command)
    assert.throws(() => buildWindowsDraftLauncherScript({ cwd: 'C:\\work', title: 'test', agentCommand: command, promptFile: 'C:\\prompt.txt', draftFlag: '--prefill' }), /\{prompt\}/, command)
  }
  for (const command of ['FOO="two words" /opt/agent --option \'literal $HOME\' {prompt}', '"C:\\Program Files\\agent.exe" {prompt}', 'claude\t{prompt}']) {
    const config = normalizeLauncherConfig({ agents: [{ id: 'safe', label: 'Safe', command }] })
    assert.equal(config.agents[0].id, 'safe', command)
  }
  const prompt = '$(printf INJECTED) `printf BACKTICK` "quotes" and single\'quotes'
  const command = buildDraftCommand('printf "%s\\n" {prompt}', prompt, '--prefill')
  // Windows gets the prompt through a file read into $prompt, run for real by
  // smoke:windows.
  withPosixShell('running the draft command', () => {
    const result = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, '--prefill\n' + prompt + '\n', 'untrusted prompt content stays literal shell data')
  })
})

check('native draft command uses the agent flag and quotes the prompt', () => {
  assert.equal(
    buildDraftCommand('claude {prompt}', "https://example.com/a b", '--prefill'),
    "claude --prefill 'https://example.com/a b'",
  )
  const script = buildDraftLauncherScript({
    cwd: '/tmp/clone',
    title: 'Triage Desk: repo',
    command: "claude --prefill 'https://example.com/a b'",
  })
  assert.ok(script.includes('cd -- \'/tmp/clone\''))
  assert.ok(script.includes("claude --prefill 'https://example.com/a b'\n"))
  assert.ok(!script.includes('ZDOTDIR'))
})

check('clipboard launcher starts the bare agent and mentions the clipboard', () => {
  const script = buildClipboardLauncherScript({
    cwd: '/tmp/clone',
    title: 'Triage Desk: repo',
    bareCommand: 'claude',
  })
  assert.ok(script.startsWith('#!/bin/zsh\n'))
  assert.ok(script.includes('cd -- \'/tmp/clone\''))
  assert.ok(script.includes('clipboard'))
  assert.ok(script.includes('\nclaude\n'))
  assert.ok(!script.includes('{prompt}'))
})

check('linux launcher scripts use sh and the user login shell', () => {
  const draft = buildDraftLauncherScript({
    cwd: '/home/me/repo',
    title: 'Triage Desk: repo',
    command: "claude --prefill 'https://example.test/a b'",
    platform: 'linux',
  })
  assert.ok(draft.startsWith('#!/bin/sh\n'))
  assert.ok(draft.includes('exec "${SHELL:-/bin/sh}" -i'))
  assert.ok(!draft.includes('/bin/zsh'))
  const clipboard = buildClipboardLauncherScript({
    cwd: '/home/me/repo',
    title: 'Triage Desk: repo',
    bareCommand: 'codex',
    platform: 'linux',
  })
  assert.ok(clipboard.startsWith('#!/bin/sh\n'))
  assert.ok(clipboard.includes('exec "${SHELL:-/bin/sh}" -i'))
  const login = buildLoginLauncherScript({ cwd: '/home/me/repo', ghCommand: '/usr/bin/gh', platform: 'linux' })
  assert.ok(login.startsWith('#!/bin/sh\n'))
  assert.ok(login.includes('exec "${SHELL:-/bin/sh}" -i'))
  // The default platform stays macOS, byte-for-byte as before.
  assert.equal(
    buildDraftLauncherScript({ cwd: '/tmp/repo', title: 't', command: 'claude' }),
    buildDraftLauncherScript({ cwd: '/tmp/repo', title: 't', command: 'claude', platform: 'darwin' }),
  )
})

check('windows draft launcher pre-fills an unsent prompt from a file', () => {
  const script = buildWindowsDraftLauncherScript({
    cwd: "C:\\Users\\O'Brien\\repo",
    title: 'Triage Desk: acme/widgets #288',
    agentCommand: 'claude {prompt}',
    promptFile: 'C:\\Temp\\triage-desk\\prompt.txt',
    draftFlag: '--prefill',
  })
  assert.ok(script.includes("Set-Location -LiteralPath 'C:\\Users\\O''Brien\\repo'"))
  assert.ok(script.includes("$Host.UI.RawUI.WindowTitle = 'Triage Desk: acme/widgets #288'"))
  assert.ok(script.includes("$prompt = Get-Content -Raw -LiteralPath 'C:\\Temp\\triage-desk\\prompt.txt'"))
  assert.ok(script.includes("& 'claude' '--prefill' $tdArg"))
  assert.ok(script.includes("& 'claude' --% --prefill %TD_PROMPT_ARG%"), 'the --% form covers prompts 5.1 cannot pass')
  assert.ok(script.includes('$LASTEXITCODE'))
  assert.ok(!script.includes('{prompt}'))
  assert.ok(!script.includes('https://github.com/'), 'the prompt text must stay out of the script')
  const opencode = buildWindowsDraftLauncherScript({
    cwd: 'C:\\repo',
    title: 't',
    agentCommand: 'opencode {prompt}',
    promptFile: 'C:\\Temp\\prompt.txt',
    draftFlag: '--prompt',
  })
  assert.ok(opencode.includes("& 'opencode' '--prompt' $tdArg"))
  const staticArgs = buildWindowsDraftLauncherScript({
    cwd: 'C:\\repo',
    title: 't',
    agentCommand: 'my-agent --model=opus {prompt}',
    promptFile: 'C:\\Temp\\prompt.txt',
    draftFlag: '--prefill',
  })
  assert.ok(staticArgs.includes("& 'my-agent' '--model=opus' '--prefill' $tdArg"))
})

check('Windows draft reads the UTF-8 prompt explicitly instead of the ANSI default', () => {
  const script = buildWindowsDraftLauncherScript({
    cwd: 'C:\\工作', title: '检查', agentCommand: 'claude {prompt}',
    promptFile: 'C:\\Temp\\prompt.txt', draftFlag: '--prefill',
  })
  assert.match(script, /Get-Content[^\n]*-Encoding UTF8/)
})

check('windows clipboard launcher runs the bare agent and prints a hint', () => {
  const script = buildWindowsClipboardLauncherScript({
    cwd: 'C:\\repo',
    title: 'Triage Desk: repo',
    bareCommand: 'my-agent --flag',
  })
  assert.ok(script.includes("Set-Location -LiteralPath 'C:\\repo'"))
  assert.ok(script.includes("& 'my-agent' '--flag'"))
  assert.ok(script.includes('Write-Host'))
  assert.ok(script.toLowerCase().includes('clipboard'))
  assert.ok(script.includes('$LASTEXITCODE'))
  assert.ok(!script.includes('Get-Content'), 'clipboard mode needs no prompt file')
  assert.ok(!script.includes('{prompt}'))
})

check('windows login launcher runs gh auth login and prints hints', () => {
  const script = buildWindowsLoginLauncherScript({
    cwd: 'C:\\workspace',
    ghCommand: 'C:\\Program Files\\GitHub CLI\\gh.exe',
  })
  assert.ok(
    script.includes(
      "& 'C:\\Program Files\\GitHub CLI\\gh.exe' 'auth' 'login' '--hostname' 'github.com' '--git-protocol' 'https' '--web'",
    ),
  )
  assert.ok(script.includes('Write-Host'))
  assert.ok(script.includes('Check connection'))
  assert.ok(script.includes('$LASTEXITCODE'))
})

check('terminal opener plan opens a macOS Terminal window without iTerm2', () => {
  const scriptPath = "/tmp/it's a launch.command"
  assert.deepEqual(openTerminalPlan('darwin', { scriptPath }), {
    argv: ['/usr/bin/open', '-a', 'Terminal', scriptPath],
    variant: 'window',
    app: 'terminal',
  })
  assert.deepEqual(openTerminalPlan('darwin', { scriptPath: '/tmp/launch.command', tab: false }), {
    argv: ['/usr/bin/open', '-a', 'Terminal', '/tmp/launch.command'],
    variant: 'window',
    app: 'terminal',
  })
})

check('terminal opener plan opens an iTerm2 tab when iTerm2 is present', () => {
  const scriptPath = "/tmp/it's a launch.command"
  const plan = openTerminalPlan('darwin', { scriptPath, iterm: true })
  assert.equal(plan.variant, 'tab')
  assert.deepEqual(plan.argv.slice(0, 2), ['/usr/bin/osascript', '-e'])
  const script = plan.argv[2]
  assert.ok(script.includes('tell application "iTerm"'), 'addresses iTerm')
  assert.ok(script.includes('create tab with default profile command'), 'creates a tab')
  assert.ok(script.includes('create window with default profile command'), 'opens a window when none exist')
  // the path is shell-quoted inside the AppleScript string: a literal single
  // quote becomes '\'' for the shell, and AppleScript then escapes the
  // backslash, so the embedded form is '\\''.
  assert.ok(script.includes("'/tmp/it'\\\\''s a launch.command'"), 'shell-quotes the path')
  // a window fallback still routes to Terminal.app (iTerm has no tab request)
  assert.deepEqual(openTerminalPlan('darwin', { scriptPath, iterm: true, tab: false }), {
    argv: ['/usr/bin/open', '-a', 'Terminal', scriptPath],
    variant: 'window',
    app: 'terminal',
  })
  assert.throws(() => buildItermTabAppleScript(''), /launcher script path/)
  assert.throws(() => buildItermTabAppleScript('/tmp/a\nb'), /launcher script path/)
})

check('focus plan raises an existing tab only when the platform can', () => {
  const title = 'Triage Desk: Review — acme/widgets #288 [Claude Code]'
  // macOS: iTerm2 only; Terminal.app has no safe lookup.
  const mac = focusTerminalPlan('darwin', { title, iterm: true })
  assert.ok(mac !== null, 'iTerm2 focus plan exists')
  assert.deepEqual(mac.argv.slice(0, 2), ['/usr/bin/osascript', '-e'])
  assert.ok(mac.argv[2].includes('name of s contains "' + title + '"'), 'matches the tab by title')
  assert.ok(mac.argv[2].includes('return matched'), 'reports whether it matched')
  assert.equal(focusTerminalPlan('darwin', { title }), null, 'Terminal.app cannot focus by title')
  // Windows: no reliable per-tab focus by title.
  assert.equal(focusTerminalPlan('win32', { title, wt: 'wt' }), null)
  // Linux: wmctrl preferred, xdotool next, else null.
  assert.deepEqual(focusTerminalPlan('linux', { title, wmctrl: '/usr/bin/wmctrl' }), {
    argv: ['/usr/bin/wmctrl', '-a', title],
  })
  const escapedTitle = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  assert.notEqual(escapedTitle, title, 'the title contains regexp metacharacters')
  assert.ok(escapedTitle.includes('\\[Claude Code\\]'), 'brackets are escaped for xdotool')
  assert.deepEqual(focusTerminalPlan('linux', { title, xdotool: '/usr/bin/xdotool' }), {
    argv: ['/usr/bin/xdotool', 'search', '--name', escapedTitle, 'windowactivate'],
  })
  assert.equal(focusTerminalPlan('linux', { title }), null, 'no raiser installed')
  assert.equal(focusTerminalPlan('darwin', { iterm: true }), null, 'no title means no focus')
})

check('terminal opener plan uses Windows Terminal tabs and a PowerShell window fallback', () => {
  const scriptPath = 'C:\\Temp\\triage-desk\\launch.ps1'
  const wtPath = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe'
  const tab = openTerminalPlan('win32', { scriptPath, title: 'Triage Desk: repo', wt: wtPath })
  assert.equal(tab.variant, 'tab')
  assert.deepEqual(tab.argv, [
    wtPath,
    '-w',
    '0',
    'new-tab',
    '--title',
    'Triage Desk: repo',
    'powershell.exe',
    '-NoExit',
    '-NoLogo',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    scriptPath,
  ])
  const window = openTerminalPlan('win32', { scriptPath, title: 'Triage Desk: repo', wt: wtPath, tab: false })
  assert.equal(window.variant, 'window')
  assert.deepEqual(window.argv.slice(0, 6), [wtPath, '-w', '-1', 'new-tab', '--title', 'Triage Desk: repo'])
  // The console fallback never goes through cmd.exe (test/windows-quoting.test.js).
  const plain = openTerminalPlan('win32', { scriptPath, title: 'Triage Desk: repo' })
  assert.equal(plain.variant, 'window')
  assert.deepEqual(plain.argv.slice(0, 4), ['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand'])
  assert.ok(Buffer.from(plain.argv[4], 'base64').toString('utf16le').endsWith(`'-File','${scriptPath}'`))
})

check('terminal opener plan covers the linux terminal emulators', () => {
  const scriptPath = '/tmp/launch.command'
  assert.deepEqual(openTerminalPlan('linux', { scriptPath, terminal: '/usr/bin/gnome-terminal' }), {
    argv: ['/usr/bin/gnome-terminal', '--tab', '--', 'sh', scriptPath],
    variant: 'tab',
  })
  assert.deepEqual(openTerminalPlan('linux', { scriptPath, terminal: '/usr/bin/gnome-terminal', shell: '/bin/bash' }), {
    argv: ['/usr/bin/gnome-terminal', '--tab', '--', '/bin/bash', scriptPath],
    variant: 'tab',
  })
  assert.deepEqual(openTerminalPlan('linux', { scriptPath, terminal: '/usr/bin/gnome-terminal', tab: false }), {
    argv: ['/usr/bin/gnome-terminal', '--window', '--', 'sh', scriptPath],
    variant: 'window',
  })
  assert.deepEqual(openTerminalPlan('linux', { scriptPath, terminal: '/usr/bin/konsole' }), {
    argv: ['/usr/bin/konsole', '--new-tab', '-e', scriptPath],
    variant: 'tab',
  })
  assert.deepEqual(openTerminalPlan('linux', { scriptPath, terminal: '/usr/bin/xfce4-terminal' }), {
    argv: ['/usr/bin/xfce4-terminal', '--tab', '-x', scriptPath],
    variant: 'tab',
  })
  assert.deepEqual(openTerminalPlan('linux', { scriptPath, terminal: '/usr/bin/xterm' }), {
    argv: ['/usr/bin/xterm', '-e', scriptPath],
    variant: 'window',
  })
  assert.throws(() => openTerminalPlan('linux', { scriptPath }), /no terminal emulator/)
  assert.throws(() => openTerminalPlan('plan9', { scriptPath }), /unsupported platform/)
})

await checkAsync('clone discovery finds configured clones and skips heavy dirs', async () => {
  const result = await scanCloneDirs([path.join(fixture, 'Playground'), missingDir])
  const repos = result.clones.map((clone) => clone.repo).sort()
  assert.deepEqual(repos, ['acme/relay', 'acme/widgets'])
  assert.equal(result.clones.find((clone) => clone.repo === 'acme/widgets').path, cloneA)
  assert.ok(result.skipped.some((entry) => entry.path === missingDir))
})

await checkAsync('fork clones match both origin and upstream repositories', async () => {
  const fork = path.join(fixture, 'fork')
  await fs.mkdir(path.join(fork, '.git'), { recursive: true })
  await fs.writeFile(path.join(fork, '.git', 'config'),
    '[remote "origin"]\n url = git@github.com:contributor/project.git\n'
    + '[remote "upstream"]\n url = https://github.com/team/project.git\n')
  const result = await scanCloneDirs([fork])
  assert.equal(matchClone(result.clones, 'contributor/project')?.path, fork)
  assert.equal(matchClone(result.clones, 'TEAM/PROJECT')?.path, fork)
})

await checkAsync('every clone root gets its own folder budget', async () => {
  const result = await scanCloneDirs([cloneA, cloneB], { limit: 1 })
  assert.equal(matchClone(result.clones, 'acme/widgets')?.path, cloneA)
  assert.equal(matchClone(result.clones, 'acme/relay')?.path, cloneB)
})

await checkAsync('clone matching is case-insensitive and ordered', async () => {
  const result = await scanCloneDirs([path.join(fixture, 'Playground')])
  assert.equal(matchClone(result.clones, 'acme/relay').path, cloneB)
  assert.equal(matchClone(result.clones, 'acme/unknown'), null)
})

await checkAsync('clone roots are discovered without hard-coded names', async () => {
  const home = path.join(fixture, 'home')
  const projectRoot = path.join(home, 'Playground')
  const directClone = path.join(home, 'direct-clone')
  await fs.mkdir(path.join(projectRoot, 'demo', '.git'), { recursive: true })
  await fs.mkdir(path.join(directClone, '.git'), { recursive: true })
  await fs.mkdir(path.join(home, '.cache', 'hidden', '.git'), { recursive: true })
  await fs.mkdir(path.join(home, 'Documents', 'nested', 'deep', 'repo', '.git'), { recursive: true })
  const roots = await discoverCloneRoots(home)
  assert.ok(roots.includes(projectRoot), 'project root with clone children')
  assert.ok(roots.includes(directClone), 'directory that is itself a clone')
  assert.ok(!roots.some((root) => root.includes('.cache')), 'hidden dirs are skipped')
  assert.ok(!roots.some((root) => root.includes('Documents')), 'deep nested clones do not promote a root')
})

/** The agent command a Windows paste launcher hands its ConPTY host (`-EncodedCommand`). */
function encodedCommand(script) {
  const payload = script.match(/-EncodedCommand ' \+ '([A-Za-z0-9+/=]+)'/)
  assert.ok(payload, script)
  return Buffer.from(payload[1], 'base64').toString('utf16le')
}

/** Fake login-shell probe output in the buildExecutableProbe format. */
function probeOutput(names, locate, commandV = locate) {
  return names.map((name) => ['__td__', name, locate(name), commandV(name)].join('\t')).join('\n') + '\n'
}

/**
 * A fake Windows disk: `stat` finds the listed paths (case-insensitively, as
 * Windows does) and fails with ENOENT for every other one; `env` stands in for
 * the environment. `realpath` follows `links` (link path → target path, or an
 * error code the lookup fails with) and returns every other path unchanged.
 */
function windowsDisk(paths = [], env = {}, links = {}) {
  const present = new Set(paths.map((file) => file.toLowerCase()))
  const targets = new Map(Object.entries(links).map(([link, target]) => [link.toLowerCase(), target]))
  return {
    env,
    stat: async (file) => {
      if (!present.has(file.toLowerCase())) throw Object.assign(new Error('ENOENT: ' + file), { code: 'ENOENT' })
      return { isDirectory: () => false, isFile: () => true, mtimeMs: Date.now() }
    },
    realpath: async (file) => {
      const target = targets.get(file.toLowerCase())
      if (target === undefined) return file
      if (/^E[A-Z]+$/.test(target)) throw Object.assign(new Error(target + ': ' + file), { code: target })
      return target
    },
  }
}

// Exercise real registered routes, replacing only OS boundaries. In particular,
// startup cleanup cannot remove real temp directories and no opener can run.
// Windows paths are looked up on windowsDisk(`disk`); every other path is a
// present directory.
async function withPlatformHost(platform, spawn, callback, config = {}, { disk = [] } = {}) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  const savedFs = {}
  const files = new Map()
  const routes = new Map()
  const windows = windowsDisk(disk)
  const fakeFs = {
    readdir: async () => [],
    stat: async (file) => /^(?:[A-Za-z]:\\|\\\\)/.test(file)
      ? windows.stat(file)
      : { isDirectory: () => true, isFile: () => false, mtimeMs: Date.now() },
    access: async () => {},
    mkdtemp: async (prefix) => prefix + 'offline-fixture',
    realpath: async (file) => file,
    writeFile: async (file, text) => { files.set(file, Buffer.from(text, 'utf8')) },
    chmod: async () => {},
    rm: async () => {},
  }
  for (const [name, replacement] of Object.entries(fakeFs)) {
    savedFs[name] = fs[name]
    fs[name] = replacement
  }
  Object.defineProperty(process, 'platform', { ...descriptor, value: platform })
  const handle = (code = 0, stdout = '', stderr = '') => ({
    done: Promise.resolve({ exitCode: code }),
    collected: {
      stdout: { readFrom: () => ({ text: stdout }) },
      stderr: { readFrom: () => ({ text: stderr }) },
    },
    terminate() { throw new Error('unexpected termination') },
  })
  const ctx = {
    logger: () => ({ info() {}, warn() {}, error() {} }),
    effect: (fn) => fn(),
    webServer: { register: (route) => { routes.set(route.path, route); return () => {} } },
    connection: { requestRejection: () => undefined },
    subprocess: {
      spawn: (spec) => spawn(spec, handle),
      resolveExecutable: async (name) => name,
    },
    tools: { register() {} },
    systemPrompt: { section() {} },
    on: () => () => {},
    get: () => undefined,
  }
  try {
    apply(ctx, {
      cwd: '/offline/工作',
      cloneDirs: ['/offline/工作'],
      repoPaths: { 'acme/widgets': '/offline/工作' },
      ...config,
    })
    const request = async (routePath, method = 'GET', body) => {
      const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
      Object.assign(req, { method, url: routePath, headers: {} })
      const res = { statusCode: 0, body: '', setHeader() {}, end(text) { this.body = text || '' } }
      await routes.get(routePath).handler(req, res)
      return { status: res.statusCode, body: JSON.parse(res.body) }
    }
    await callback({ request, files })
  } finally {
    Object.assign(fs, savedFs)
    Object.defineProperty(process, 'platform', descriptor)
  }
}

await checkAsync('host detection retains an entire quoted executable path', async () => {
  await withPlatformHost('darwin', () => { throw new Error('an absolute executable must not need a PATH probe') }, async ({ request }) => {
    const config = await request('/triage-desk/config')
    assert.equal(config.status, 200)
    assert.deepEqual(config.body.config.detectedAgents.custom, { available: true, path: '/offline/Agent Tools/claude', executable: '/offline/Agent Tools/claude', draft: false })
  }, {
    agents: [{ id: 'custom', label: 'Custom', command: '"/offline/Agent Tools/claude" {prompt}' }],
    defaultAgent: 'custom',
  })
})

await checkAsync('macOS detection reads PATH configured only in the user zshrc', async () => {
  // Real zsh, isolated HOME/ZDOTDIR: never source or alter the user's profile.
  // Linux still checks the route's subprocess contract offline. Skipped on
  // Windows: the fake darwin host would get Windows paths from node:path, and
  // smoke:routes already covers the subprocess contract there.
  if (process.platform === 'win32') {
    console.log('skip zshrc detection: a fake darwin host cannot use Windows paths')
    return
  }
  const shellHome = path.join(fixture, 'shell-home')
  const bin = path.join(shellHome, 'bin')
  await fs.mkdir(bin, { recursive: true })
  await fs.writeFile(path.join(bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  await fs.writeFile(path.join(shellHome, '.zshrc'), 'export PATH=' + shellQuote(bin) + ':$PATH\n')
  const nativeZsh = process.platform === 'darwin'
  await withPlatformHost('darwin', (spec, handle) => {
    assert.equal(loginProbeCommand(spec.argv)[0], '/bin/zsh')
    if (nativeZsh) {
      const result = spawnSyncOffTerminal(spec.argv[0], spec.argv.slice(1), {
        env: { HOME: shellHome, ZDOTDIR: shellHome, PATH: '/usr/bin:/bin', TERM: 'dumb' },
        encoding: 'utf8', timeout: 3000,
      })
      return handle(result.status, result.stdout, result.stderr)
    }
    const interactive = loginProbeCommand(spec.argv).includes('-lic')
    return handle(0, probeOutput(probedNames(spec.argv), (name) => (interactive && name === 'claude' ? bin + '/claude' : '')))
  }, async ({ request }) => {
    const config = await request('/triage-desk/config')
    assert.equal(config.status, 200)
    assert.equal(config.body.config.detectedAgents.claude.available, true)
    assert.equal(config.body.config.detectedAgents.claude.path, bin + '/claude')
    const discovered = await request('/triage-desk/agents/find', 'POST', {})
    assert.equal(discovered.status, 200)
    assert.ok(discovered.body.found.some((agent) => agent.id === 'claude' && agent.path === bin + '/claude'))
  })
})

await checkAsync('Linux launch acknowledges a long-lived emulator without killing it', async () => {
  const nativeTimeout = globalThis.setTimeout
  const oldTerminal = process.env.TERMINAL
  let terminated = 0
  let opened = 0
  // Compress command timeouts, not startup observation; no 20-second test wait.
  globalThis.setTimeout = (fn, ms, ...args) => nativeTimeout(fn, ms >= 1000 ? 10 : ms, ...args)
  process.env.TERMINAL = '/usr/bin/xterm'
  try {
    await withPlatformHost('linux', (spec, handle) => {
      if (spec.argv[0] === '/usr/bin/xterm') {
        opened += 1
        let finish
        return {
          done: new Promise((resolve) => { finish = resolve }),
          terminate() { terminated += 1; finish({ exitCode: 124 }) },
        }
      }
      if (probedNames(spec.argv)) return handle(0, probeOutput(probedNames(spec.argv), (name) => '/usr/bin/' + name))
      if (spec.argv[0] === 'wl-copy') return handle()
      throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
    }, async ({ request }) => {
      const result = await request('/triage-desk/launch', 'POST', { url: PR_URL })
      assert.equal(result.status, 200, JSON.stringify(result.body))
      await new Promise((resolve) => nativeTimeout(resolve, 25))
      assert.equal(terminated, 0, 'a healthy interactive terminal must outlive the request')
      assert.equal(opened, 1)
    })
  } finally {
    globalThis.setTimeout = nativeTimeout
    if (oldTerminal === undefined) delete process.env.TERMINAL
    else process.env.TERMINAL = oldTerminal
  }
})

await checkAsync('Linux launch reports immediate errors and retries a failed tab as a window', async () => {
  const oldTerminal = process.env.TERMINAL
  process.env.TERMINAL = '/usr/bin/gnome-terminal'
  try {
    for (const windowSucceeds of [false, true]) {
      const attempts = []
      await withPlatformHost('linux', (spec, handle) => {
        if (spec.argv[0] === '/usr/bin/gnome-terminal') {
          attempts.push(spec.argv[1])
          return handle(windowSucceeds && spec.argv[1] === '--window' ? 0 : 1, '', 'cannot open display')
        }
        if (probedNames(spec.argv)) return handle(0, probeOutput(probedNames(spec.argv), (name) => '/usr/bin/' + name))
        if (spec.argv[0] === 'wl-copy') return handle()
        throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
      }, async ({ request }) => {
        const result = await request('/triage-desk/launch', 'POST', { url: PR_URL })
        assert.equal(result.status, windowSucceeds ? 200 : 502, JSON.stringify(result.body))
        assert.deepEqual(attempts, ['--tab', '--window'])
        if (!windowSucceeds) assert.match(result.body.error.message, /cannot open display/)
      })
    }
  } finally {
    if (oldTerminal === undefined) delete process.env.TERMINAL
    else process.env.TERMINAL = oldTerminal
  }
})

await checkAsync('Windows draft, clipboard and login routes write UTF-8 BOM scripts', async () => {
  await withPlatformHost('win32', (spec, handle) => {
    if (spec.argv[0] === 'powershell.exe') return handle(0, '__td__\tclaude\tC:\\bin\\claude.exe\t\n__td__\tcodex\tC:\\bin\\codex.exe\t\n')
    if (spec.argv.includes('auth')) return handle(1, '', 'not logged in')
    if (spec.argv[0] === 'clip.exe' || spec.argv[0] === 'wt') return handle()
    throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
  }, async ({ request, files }) => {
    for (const agent of ['claude', 'codex']) {
      const result = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent })
      assert.equal(result.status, 200, JSON.stringify(result.body))
      const script = [...files.entries()].find(([file]) => file.endsWith('launch.ps1'))?.[1]
      assert.ok(script, agent + ' script was written')
      assert.equal(script.subarray(0, 3).toString('hex'), 'efbbbf', agent + ' script must identify UTF-8 to PowerShell 5.1')
      // The host normalizes the cwd for the platform it runs on.
      assert.ok(script.toString('utf8').includes(path.normalize('/offline/工作')))
    }
    const login = await request('/triage-desk/auth/login', 'POST', {})
    assert.equal(login.status, 200, JSON.stringify(login.body))
    const script = [...files.entries()].find(([file]) => file.endsWith('login.ps1'))?.[1]
    assert.ok(script, 'login script was written')
    assert.equal(script.subarray(0, 3).toString('hex'), 'efbbbf')
  })
})

await checkAsync('Windows keeps the native draft for an .exe agent only and runs every agent by its detected path', async () => {
  // ConPTY support is read from os.release(): pin it.
  const release = os.release
  // `runs` is the executable the launch must run: the detected path (issue
  // #11), or the bare name when detection could not resolve one.
  const cases = [
    { name: 'an .exe agent', path: 'C:\\bin\\claude.exe', mode: 'draft' },
    { name: 'an .exe agent under a path with spaces and a quote', path: "C:\\Program Files (x86)\\O'Neil\\claude.EXE", mode: 'draft' },
    { name: 'an .exe agent spelled with forward slashes', path: 'C:/tools/claude.exe', runs: 'C:\\tools\\claude.exe', mode: 'draft' },
    // Every Windows builder runs the path as `& '<path>'`, where a backtick or
    // `$(` is literal, so such a path is pinned too.
    { name: 'an .exe agent under a path with a backtick and $(', path: 'C:\\a`b$(c)\\claude.exe', mode: 'draft' },
    { name: 'an npm .cmd shim', path: 'C:\\npm\\claude.cmd', mode: 'paste' },
    { name: 'a .BAT file', path: 'C:\\tools\\CLAUDE.BAT', mode: 'paste' },
    { name: 'a .ps1 shim', path: 'C:\\npm\\claude.ps1', mode: 'paste' },
    { name: 'an unresolved executable', path: '', runs: 'claude', mode: 'paste' },
    { name: 'a .cmd shim without ConPTY', path: 'C:\\npm\\claude.cmd', build: '10.0.17134', mode: 'clipboard', blocked: 'windows-old' },
    { name: 'a .cmd shim with clipboard delivery', path: 'C:\\npm\\claude.cmd', mode: 'clipboard', config: { promptDelivery: 'clipboard' } },
    { name: 'a .ps1 shim with clipboard delivery', path: 'C:\\npm\\claude.ps1', mode: 'clipboard', config: { promptDelivery: 'clipboard' } },
    { name: 'an unresolved executable with clipboard delivery', path: '', runs: 'claude', mode: 'clipboard', config: { promptDelivery: 'clipboard' } },
    { name: 'an .exe agent without a draft flag', agent: 'codex', path: 'C:\\bin\\codex.exe', mode: 'paste' },
    { name: 'an .exe agent without a draft flag, clipboard delivery', agent: 'codex', path: 'C:\\bin\\codex.exe', mode: 'clipboard', config: { promptDelivery: 'clipboard' } },
    { name: 'a UNC .exe agent without a draft flag', agent: 'codex', path: '\\\\srv\\tools\\codex.exe', mode: 'paste' },
    { name: 'a detected path with a backtick', agent: 'codex', path: 'C:\\a`b\\codex.exe', mode: 'paste' },
    { name: 'a detected path with $(', agent: 'codex', path: 'C:\\a$(b)\\codex.exe', mode: 'clipboard', config: { promptDelivery: 'clipboard' } },
    // Issue #12: an .exe shim may start a .cmd, which hands the prompt to cmd.exe.
    { name: 'a Scoop .exe shim', path: 'C:\\scoop\\shims\\claude.exe', disk: ['C:\\scoop\\shims\\claude.shim'], mode: 'paste' },
  ]
  try {
    for (const { name, agent = 'claude', path: detected, runs = detected, build = '10.0.22631', mode, blocked = null, config, disk } of cases) {
      os.release = () => build
      await withPlatformHost('win32', (spec, handle) => {
        // An empty path fails the probe, so detection cannot resolve the agent.
        if (spec.argv[0] === 'powershell.exe') return detected === '' ? handle(1, '') : handle(0, probeOutput([agent], () => detected))
        if (spec.argv[0] === 'clip.exe' || spec.argv[0] === 'wt') return handle()
        throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
      }, async ({ request, files }) => {
        const settings = await request('/triage-desk/config')
        assert.equal(settings.body.config.detectedAgents[agent].draft, mode === 'draft', name + ': the client is told the same')
        assert.equal(Object.hasOwn(settings.body.config.detectedAgents[agent], 'shim'), false, name + ': the shim verdict stays on the host')
        const result = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent })
        assert.equal(result.status, 200, name + ': ' + JSON.stringify(result.body))
        assert.equal(result.body.mode, mode, name)
        assert.deepEqual(result.body.delivery, { mode, pasteBlocked: blocked, platform: 'win32' }, name)
        const script = [...files.entries()].find(([file]) => file.endsWith('launch.ps1'))?.[1].toString('utf8') || ''
        assert.equal(script.includes('--prefill'), mode === 'draft', name + ': the prompt argument is used only for a native draft')
        const invocation = '& ' + windowsQuote(runs) + windowsFlags(agent)
        if (mode === 'draft') {
          assert.ok(script.split('\n').some((line) => line.trimStart().startsWith(invocation + ' ')), name + ': the draft runs the detected .exe')
          assert.ok(!script.includes("& 'claude'"), name + ': the draft never runs the bare name')
        }
        if (mode === 'paste') {
          assert.ok(script.includes('(paste mode;'), name)
          assert.equal(encodedCommand(script), invocation, name + ': the agent runs as ' + runs)
          assert.ok(script.includes('\n  ' + invocation + '\n'), name + ': so does the fallback without the paste host')
        }
        if (mode === 'clipboard') {
          assert.ok(script.includes('(clipboard mode;'), name)
          assert.ok(script.split('\n').includes(invocation), name + ': the agent runs as ' + runs)
        }
      }, config, { disk })
    }
  } finally {
    os.release = release
  }
})

await checkAsync('Windows detection reports the drive-rooted path it checked; a leading VAR=value word is not a program', async () => {
  // `\\tools\\codex.exe` is rooted only on the current drive. fs.access
  // resolves it against the cwd's drive (path.toNamespacedPath), so detection
  // reports that resolved path and the launch pins a drive-letter path.
  const cwd = process.cwd
  process.cwd = () => 'D:\\work'
  try {
    await withPlatformHost('win32', (spec, handle) => {
      if (spec.argv[0] === 'powershell.exe') return handle(0, probeOutput(['FOO=1'], () => ''))
      if (spec.argv[0] === 'clip.exe' || spec.argv[0] === 'wt') return handle()
      throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
    }, async ({ request, files }) => {
      const detected = (await request('/triage-desk/config')).body.config.detectedAgents
      assert.deepEqual(detected.rooted, { available: true, path: 'D:\\tools\\codex.exe', executable: '\\tools\\codex.exe', draft: false })
      // PowerShell would run `FOO=1` as the program, so detection looks that up.
      assert.deepEqual(detected.prefixed, { available: false, path: null, reason: 'missing', executable: 'FOO=1', draft: false })
      const launched = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent: 'rooted' })
      assert.equal(launched.status, 200, JSON.stringify(launched.body))
      const script = [...files.entries()].find(([file]) => file.endsWith('launch.ps1'))[1].toString('utf8')
      assert.ok(script.split('\n').includes("& 'D:\\tools\\codex.exe'"), script)
      const blocked = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent: 'prefixed' })
      assert.equal(blocked.status, 400)
      assert.equal(blocked.body.error.code, 'agent-missing')
    }, {
      agents: [
        { id: 'rooted', label: 'Rooted', command: '\\tools\\codex.exe {prompt}' },
        { id: 'prefixed', label: 'Prefixed', command: 'FOO=1 codex {prompt}' },
      ],
      defaultAgent: 'rooted',
      promptDelivery: 'clipboard',
    })
  } finally {
    process.cwd = cwd
  }
})

await checkAsync('a launch builds the bare command only for paste and clipboard, failing as open-failed', async () => {
  // `--prompt {prompt}` follows the command rule, but its bare form (prompt
  // and its value-less flag removed) is empty. A failing login-shell probe
  // leaves the command unpinned (probe-failed), so nothing replaces the word.
  const agents = [
    { id: 'drafted', label: 'Drafted', command: '--prompt {prompt}', draftFlag: '--prefill' },
    { id: 'bare', label: 'Bare', command: '--prompt {prompt}' },
    // Windows quoting cannot split this command (an unclosed `'`), so
    // detection finds no program and the launch stops before any script.
    { id: 'quoted', label: 'Quoted', command: "claude --name O\\'Brien {prompt}" },
  ]
  const oldTerminal = process.env.TERMINAL
  process.env.TERMINAL = '/usr/bin/gnome-terminal'
  try {
    await withPlatformHost('linux', (spec, handle) => {
      if (probedNames(spec.argv)) return handle(1, '', 'broken rc')
      if (spec.argv[0] === '/usr/bin/gnome-terminal' || spec.argv[0] === 'wl-copy') return handle()
      throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
    }, async ({ request }) => {
      const drafted = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent: 'drafted' })
      assert.equal(drafted.status, 200, JSON.stringify(drafted.body))
      assert.equal(drafted.body.mode, 'draft', 'a draft never needs the bare form')
      const bare = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent: 'bare' })
      assert.equal(bare.status, 502, JSON.stringify(bare.body))
      assert.equal(bare.body.error.code, 'open-failed')
      assert.match(bare.body.error.message, /no executable after removing the prompt/)
    }, { agents, defaultAgent: 'drafted', promptDelivery: 'clipboard' })
  } finally {
    if (oldTerminal === undefined) delete process.env.TERMINAL
    else process.env.TERMINAL = oldTerminal
  }
  for (const promptDelivery of ['paste', 'clipboard']) {
    await withPlatformHost('win32', (spec, handle) => {
      if (spec.argv[0] === 'powershell.exe') return handle(1, '')
      if (spec.argv[0] === 'clip.exe' || spec.argv[0] === 'wt') return handle()
      throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
    }, async ({ request }) => {
      // No .exe was detected, so even the agent with a draft flag pastes or copies.
      for (const agent of ['drafted', 'bare']) {
        const result = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent })
        assert.equal(result.status, 502, promptDelivery + ' ' + agent + ': ' + JSON.stringify(result.body))
        assert.equal(result.body.error.code, 'open-failed')
        assert.match(result.body.error.message, /no executable after removing the prompt/)
      }
      const quoted = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent: 'quoted' })
      assert.equal(quoted.status, 400, JSON.stringify(quoted.body))
      assert.equal(quoted.body.error.code, 'agent-missing')
    }, { agents, defaultAgent: 'drafted', promptDelivery })
  }
})

await checkAsync('a default agent that disappears since detection falls back after the re-detection', async () => {
  // Cached as installed, gone at launch: the forced re-detection reports it
  // missing, and a "default" launch then uses the agent that is installed.
  const oldTerminal = process.env.TERMINAL
  process.env.TERMINAL = '/usr/bin/gnome-terminal'
  try {
    let probes = 0
    await withPlatformHost('linux', (spec, handle) => {
      if (probedNames(spec.argv) && spec.argv.includes('claude')) {
        probes += 1
        return handle(0, probeOutput(['claude', 'codex'], (name) => (name === 'codex' ? '/usr/bin/codex' : probes === 1 ? '/old/bin/claude' : null)))
      }
      if (['wl-copy', '/usr/bin/gnome-terminal'].includes(spec.argv[0])) return handle()
      throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
    }, async ({ request }) => {
      assert.equal((await request('/triage-desk/config')).body.config.effectiveDefaultAgent, 'claude')
      const access = fs.access
      fs.access = async (file, mode) => {
        if (file === '/old/bin/claude') throw Object.assign(new Error('ENOENT: ' + file), { code: 'ENOENT' })
        return access(file, mode)
      }
      const result = await request('/triage-desk/launch', 'POST', { url: PR_URL })
      assert.equal(result.status, 200, JSON.stringify(result.body))
      assert.equal(result.body.agent.id, 'codex', 'the launch falls back after re-detecting')
      assert.equal(probes, 2, 'one forced re-detection')
    }, {
      agents: [
        { id: 'claude', label: 'Claude Code', command: 'claude {prompt}', draftFlag: '--prefill' },
        { id: 'codex', label: 'Codex', command: 'codex {prompt}' },
      ],
      defaultAgent: 'claude',
      promptDelivery: 'clipboard',
    })
  } finally {
    if (oldTerminal === undefined) delete process.env.TERMINAL
    else process.env.TERMINAL = oldTerminal
  }
})

await checkAsync('a launch detects again once when the cached agent path is gone', async () => {
  // Detection is cached for 120 s and every launch runs the path it found, so
  // an agent moved or reinstalled meanwhile is looked up again (all platforms).
  const oldTerminal = process.env.TERMINAL
  process.env.TERMINAL = '/usr/bin/gnome-terminal'
  try {
    for (const platform of ['win32', 'linux']) {
      const windows = platform === 'win32'
      const [oldPath, newPath] = windows ? ['C:\\old\\codex.exe', 'C:\\new\\codex.exe'] : ['/old/bin/codex', '/new/bin/codex']
      // `null`: the second probe fails, so the launch runs the bare name.
      for (const fresh of [newPath, null]) {
        const name = platform + (fresh === null ? ', failed re-detection' : '')
        let probes = 0
        await withPlatformHost(platform, (spec, handle) => {
          // Linux also probes for python3 and terminals: count the agent probes.
          if (windows ? isAgentProbe(spec) : probedNames(spec.argv) && spec.argv.includes('codex')) {
            probes += 1
            const found = probes === 1 ? oldPath : fresh
            return found === null ? handle(1, '') : handle(0, probeOutput(['codex'], () => found))
          }
          if (['clip.exe', 'wt', 'wl-copy', '/usr/bin/gnome-terminal'].includes(spec.argv[0])) return handle()
          throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
        }, async ({ request, files }) => {
          const before = (await request('/triage-desk/config')).body.config.detectedAgents.codex
          assert.equal(before.path, oldPath, name)
          const access = fs.access
          fs.access = async (file, mode) => {
            if (file === oldPath) throw Object.assign(new Error('ENOENT: ' + file), { code: 'ENOENT' })
            return access(file, mode)
          }
          const script = async () => {
            const result = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent: 'codex' })
            assert.equal(result.status, 200, name + ': ' + JSON.stringify(result.body))
            const file = [...files.entries()].find(([entry]) => entry.endsWith(windows ? 'launch.ps1' : 'launch.command'))
            return file[1].toString('utf8').split('\n')
          }
          const runs = fresh === null ? 'codex' : fresh
          assert.ok((await script()).includes(windows ? '& ' + windowsQuote(runs) + windowsFlags('codex') : runs + ' ' + presetFlags('codex').join(' ')), name + ': runs ' + runs)
          assert.equal(probes, 2, name + ': one forced re-detection')
          if (fresh !== null) {
            await script()
            assert.equal(probes, 2, name + ': a path that still exists is not looked up again')
          }
        }, { promptDelivery: 'clipboard' })
      }
    }
  } finally {
    if (oldTerminal === undefined) delete process.env.TERMINAL
    else process.env.TERMINAL = oldTerminal
  }
})

await checkAsync('a Windows re-detection decides the draft with the fresh shim verdict', async () => {
  // The cached plain .exe is gone and detection now finds a Scoop shim, which
  // may start a .cmd (issue #12): the launch must not draft through it.
  const release = os.release
  os.release = () => '10.0.22631'
  const [oldPath, newPath] = ['C:\\old\\claude.exe', 'C:\\scoop\\shims\\claude.exe']
  let probes = 0
  try {
    await withPlatformHost('win32', (spec, handle) => {
      if (isAgentProbe(spec)) {
        probes += 1
        return handle(0, probeOutput(['claude'], () => (probes === 1 ? oldPath : newPath)))
      }
      if (spec.argv[0] === 'clip.exe' || spec.argv[0] === 'wt') return handle()
      throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
    }, async ({ request, files }) => {
      assert.equal((await request('/triage-desk/config')).body.config.detectedAgents.claude.draft, true, 'the cached .exe drafts')
      const access = fs.access
      fs.access = async (file, mode) => {
        if (file === oldPath) throw Object.assign(new Error('ENOENT: ' + file), { code: 'ENOENT' })
        return access(file, mode)
      }
      const result = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent: 'claude' })
      assert.equal(result.status, 200, JSON.stringify(result.body))
      assert.equal(probes, 2, 'one forced re-detection')
      assert.equal(result.body.mode, 'paste', 'the fresh shim verdict blocks the draft')
      const script = [...files.entries()].find(([file]) => file.endsWith('launch.ps1'))?.[1].toString('utf8') || ''
      assert.ok(!script.includes('--prefill'), 'no prompt argument')
      assert.equal(encodedCommand(script), '& ' + windowsQuote(newPath) + windowsFlags('claude'), 'the fresh path runs')
    }, {}, { disk: ['C:\\scoop\\shims\\claude.shim'] })
  } finally {
    os.release = release
  }
})

await checkAsync('macOS launch opens an iTerm2 tab and reuses it on re-launch', async () => {
  // The fixture fs.stat reports every directory as present, so detectIterm sees
  // iTerm2 installed and the launch takes the tab path. An absolute agent
  // command skips the login-shell probe, keeping the subprocess set to osascript.
  let openTabs = 0
  let focusProbes = 0
  let terminalActivations = 0
  let tabExists = false
  await withPlatformHost('darwin', (spec, handle) => {
    if (spec.argv[0] === '/usr/bin/osascript') {
      const script = spec.argv[2] || ''
      if (script.includes('return matched')) {
        focusProbes += 1
        // report whether a matching tab is already open
        return handle(0, tabExists ? 'true' : 'false')
      }
      if (script.includes('create tab') || script.includes('create window')) {
        openTabs += 1
        tabExists = true
        return handle(0)
      }
      throw new Error('unexpected osascript: ' + script)
    }
    if (spec.argv[0] === '/usr/bin/open' && spec.argv[1] === '-a' && spec.argv[2] === 'Terminal') {
      terminalActivations += 1
      return handle(0)
    }
    throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
  }, async ({ request }) => {
    const first = await request('/triage-desk/launch', 'POST', { url: PR_URL })
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.equal(focusProbes, 1, 'first launch probes for an existing tab')
    assert.equal(openTabs, 1, 'first launch opens a tab')
    assert.equal(terminalActivations, 0, 'iTerm2 plans activate themselves, not Terminal.app')

    const second = await request('/triage-desk/launch', 'POST', { url: PR_URL })
    assert.equal(second.status, 200, JSON.stringify(second.body))
    assert.equal(focusProbes, 2, 'second launch probes again')
    assert.equal(openTabs, 1, 're-launching the same agent+item focuses, not duplicates')

    for (const [section, url] of [['review', PR_URL], ['rereview', PR_URL + '2']]) {
      const batch = await request('/triage-desk/launch', 'POST', { scenario: 'review-all', section, urls: [url] })
      assert.equal(batch.status, 200, JSON.stringify(batch.body))
    }
    assert.equal(openTabs, 3, 'each batch delivers its own prompt even when its title matches another batch')
  }, {
    agents: [{ id: 'claude', label: 'Claude Code', command: '/offline/bin/claude {prompt}' }],
    defaultAgent: 'claude',
  })
})

/* ------------------------------------------------------------------------ */
/* Agent command rule (shared with the client editor)                        */
/* ------------------------------------------------------------------------ */

const AGENT_RULE_CASES = {
  accept: [
    'claude {prompt}',
    'opencode --prompt {prompt}',
    'aider --message={prompt}',
    'FOO=1 codex {prompt}',
    'FOO="a b" codex {prompt}',
    '/opt/x/claude --flag {prompt}',
    'npx -y @scope/agent {prompt}',
  ],
  reject: [
    '{prompt}',
    'FOO=1 {prompt}',
    'claude "{prompt}"',
    "claude '{prompt}'",
    'claude --message="{prompt}"',
    'claude {prompt} {prompt}',
    'claude {prompt}; rm -rf ~',
    'claude $(echo) {prompt}',
    'claude `x` {prompt}',
    'claude x{prompt}',
    'claude {prompt}x',
    'claude {prompt} | tee',
    'claude --m={prompt}=x',
    'claude {prompt} # x',
  ],
}

for (const command of AGENT_RULE_CASES.accept) {
  check('agent rule accepts ' + command, () => {
    assert.equal(hasSafePromptPlaceholder(command), true)
    const config = normalizeLauncherConfig({ agents: [{ id: 'case', label: 'Case', command }] })
    assert.deepEqual(config.agents.map((agent) => agent.command), [command])
    assert.deepEqual(config.invalidAgents, [])
    assert.ok(typeof bareAgentCommand(command, 'linux') === 'string')
  })
}

for (const command of AGENT_RULE_CASES.reject) {
  check('agent rule rejects ' + command, () => {
    assert.equal(hasSafePromptPlaceholder(command), false)
    const config = normalizeLauncherConfig({ agents: [{ id: 'case', label: 'Case', command }] })
    assert.deepEqual(config.invalidAgents, [{ id: 'case', label: 'Case', command, reason: 'placeholder' }])
    assert.equal(config.agents.some((agent) => agent.id === 'case'), false)
    assert.throws(() => buildDraftCommand(command, 'x', '--prefill'), /\{prompt\}/)
    assert.throws(() => bareAgentCommand(command, 'linux'), /\{prompt\}/)
  })
}

check('saved agents that break the rule are reported, valid ones kept', () => {
  const mixed = normalizeLauncherConfig({
    agents: [
      { id: 'old', label: 'Old quoted', command: 'claude "{prompt}"' },
      { id: 'fine', label: 'Fine', command: 'codex {prompt}' },
    ],
    defaultAgent: 'old',
  })
  assert.deepEqual(mixed.agents.map((agent) => agent.id), ['fine'])
  assert.equal(mixed.defaultAgent, DSH_TARGET)
  assert.deepEqual(mixed.invalidAgents, [{ id: 'old', label: 'Old quoted', command: 'claude "{prompt}"', reason: 'placeholder' }])
  const allInvalid = normalizeLauncherConfig({ agents: [{ id: 'old', label: 'Old', command: "claude '{prompt}'" }] })
  assert.deepEqual(allInvalid.agents.map((agent) => agent.id), AGENT_PRESETS.map((agent) => agent.id), 'presets fallback')
  assert.equal(allInvalid.invalidAgents.length, 1, 'the fallback still reports the rejected agent')
})

check('--flag={prompt} stays one literal argument in real /bin/sh', () => {
  const prompt = '$(printf INJECTED) `printf BACKTICK` "double" single\'quote \\ ${HOME} ; | &'
  const template = 'printf "<%s>\\n" --message={prompt} tail'
  const command = buildDraftCommand(template, prompt, '--prefill')
  assert.ok(command.startsWith('printf "<%s>\\n" --prefill --message=\''), command)
  // The Windows form of --flag={prompt} is checked by 'Windows draft passes
  // --flag= and the prompt as one expression argument'.
  withPosixShell('running the --flag= command', () => {
    const result = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, '<--prefill>\n<--message=' + prompt + '>\n<tail>\n', command)
  })
})

check('clipboard mode drops the whole --flag={prompt} word', () => {
  assert.equal(bareAgentCommand('aider --message={prompt}', 'linux'), 'aider')
  assert.equal(bareAgentCommand('aider -m={prompt} --yes', 'win32'), 'aider --yes')
})

check('Windows draft passes --flag= and the prompt as one expression argument', () => {
  const script = buildWindowsDraftLauncherScript({
    cwd: 'C:\\work', title: 't', agentCommand: 'aider --model=x --message={prompt}', promptFile: 'C:\\p.txt', draftFlag: '--prefill',
  })
  assert.ok(script.includes("& 'aider' '--model=x' '--prefill' ('--message=' + $tdArg)"), script)
  assert.ok(script.includes("& 'aider' --% --model=x --prefill %TD_PROMPT_ARG%"), script)
  assert.ok(script.includes("$env:TD_PROMPT_ARG = '--message=' + '\"'"), script)
  // PS 5.1 does not escape embedded quotes for native commands: the script does.
  const escape = "$prompt = $prompt -replace '(\\\\*)\"', '$1$1\\\"'"
  assert.ok(script.includes(escape + "\n$tdArg = '--message=' + $prompt\nif (Test-TdQuoted $tdArg) {"), script)
  assert.ok(script.indexOf(escape) > script.indexOf('Get-Content'))
})

check('the detected executable is pinned without breaking the rule', () => {
  // POSIX pinning; pass the platform so the check means the same on a Windows runner.
  for (const platform of ['linux', 'darwin']) {
    const pin = (command, detected) => withAgentExecutable(command, detected, platform)
    assert.equal(pin('claude {prompt}', '/opt/x/claude'), '/opt/x/claude {prompt}')
    assert.equal(pin('FOO="a b" claude --x {prompt}', '/opt/a b/claude'), 'FOO="a b" \'/opt/a b/claude\' --x {prompt}')
    assert.equal(pin('/usr/local/bin/claude {prompt}', '/opt/x/claude'), '/usr/local/bin/claude {prompt}')
    assert.equal(pin('claude {prompt}', 'relative/claude'), 'claude {prompt}')
    assert.equal(pin('claude {prompt}', '/opt/$(x)/claude'), 'claude {prompt}', 'never pin into a rejected command')
  }
})

check('Windows pins the detected executable as a double-quoted absolute path, or keeps the command', () => {
  const pin = (command, detected) => withAgentExecutable(command, detected, 'win32')
  assert.equal(pin('claude {prompt}', 'C:\\bin\\claude.exe'), '"C:\\bin\\claude.exe" {prompt}')
  assert.equal(pin('claude --x {prompt}', 'C:\\npm\\claude.cmd'), '"C:\\npm\\claude.cmd" --x {prompt}', 'a .cmd shim')
  assert.equal(pin('claude {prompt} --yes', 'C:\\npm\\claude.ps1'), '"C:\\npm\\claude.ps1" {prompt} --yes', 'a .ps1 shim')
  assert.equal(pin('C:\\old\\claude --x {prompt}', 'C:\\new\\claude.exe'), '"C:\\new\\claude.exe" --x {prompt}', 'an explicit path is pinned too')
  assert.equal(pin("claude {prompt}", "\\\\srv\\O'Neil (x86)\\claude.exe"), "\"\\\\srv\\O'Neil (x86)\\claude.exe\" {prompt}", 'a UNC path')
  assert.equal(pin('claude {prompt}', 'C:/tools/claude.exe'), '"C:\\tools\\claude.exe" {prompt}', 'forward slashes are normalized')
  assert.equal(pin('claude {prompt}', ' C:\\bin\\claude.exe '), '"C:\\bin\\claude.exe" {prompt}', 'surrounding blanks are trimmed')
  assert.equal(pin('claude {prompt}', 'bin\\claude.exe'), 'claude {prompt}', 'a relative path')
  assert.equal(pin('claude {prompt}', '\\bin\\claude.exe'), 'claude {prompt}', 'a path rooted only on the current drive')
  assert.equal(pin('claude {prompt}', 'C:claude.exe'), 'claude {prompt}', 'a drive-relative path')
  assert.equal(pin('claude {prompt}', '/opt/claude.exe'), 'claude {prompt}', 'not a Windows absolute path')
  assert.equal(pin('claude {prompt}', ''), 'claude {prompt}', 'no path')
  assert.equal(pin('claude {prompt}', 'C:\\bin\n\\claude.exe'), 'claude {prompt}', 'a path with a line break')
  // The builders run the first word as a PowerShell literal, so the command
  // rule's expansion checks do not apply to the pinned path.
  for (const detected of ["C:\\a$'b\\claude.exe", 'C:\\a`b\\claude.exe', 'C:\\a$(b)\\claude.exe']) {
    const pinned = pin('claude {prompt} --x', detected)
    assert.equal(pinned, '"' + detected + '" {prompt} --x', detected)
    assert.equal(bareAgentCommand(pinned, 'win32'), '"' + detected + '" --x', detected)
  }
  // The first word skips only the expansion and operator checks: `{prompt}`
  // in it still counts, so the prompt can never become the program.
  for (const command of ['a{prompt} {prompt}', '{prompt} {prompt}', '"C:\\{prompt}\\claude.exe" {prompt}', '{prompt} --x']) {
    assert.throws(() => bareAgentCommand(command, 'win32'), /exactly one \{prompt\}/, command)
  }
  assert.equal(pin('claude {prompt}', 'C:\\{prompt}\\claude.exe'), 'claude {prompt}', 'a path containing {prompt} is not pinned')
  // A path ending in `\\` keeps it: the backslash is doubled before the quote.
  const trailing = bareAgentCommand(pin('claude {prompt}', 'C:\\tools\\'), 'win32')
  assert.ok(buildWindowsClipboardLauncherScript({ cwd: 'C:\\w', title: 't', bareCommand: trailing }).includes("\n& 'C:\\tools\\'\n"))
})

check('a Windows draft checks and pins one normalized executable path', () => {
  const draft = (command, detected) => draftCommandForStatus({ command, draftFlag: '--prefill' }, { available: true, path: detected, shim: false }, 'win32')
  assert.equal(draft('"C:/tools/claude.exe" {prompt}', 'C:/tools/claude.exe'), '"C:\\tools\\claude.exe" {prompt}', 'forward slashes become the backslash path')
  assert.equal(draft('claude {prompt}', '//srv/share/claude.exe'), '"\\\\srv\\share\\claude.exe" {prompt}', 'a forward-slash UNC path')
  assert.equal(draft('"C:\\bin\\claude.exe " {prompt}', 'C:\\bin\\claude.exe '), '"C:\\bin\\claude.exe" {prompt}', 'a trailing space is trimmed for the check and the pin')
  assert.equal(draft('claude {prompt}', ' C:\\bin\\claude.cmd '), null, 'a trimmed .cmd is still not drafted')
  assert.equal(draft('claude {prompt}', 'C:\\bin\\claude.exe\\..\\claude.cmd'), null, 'the check sees the normalized name')
  assert.equal(draft('claude {prompt}', '\\bin\\claude.exe'), null, 'a path rooted only on the current drive')
  assert.equal(draft('claude {prompt}', '/bin/claude.exe'), null, 'a forward-slash path rooted only on the current drive')
  assert.equal(draft('claude {prompt}', 'C:claude.exe'), null, 'a drive-relative path')
  assert.equal(draft('claude {prompt}', '   '), null, 'no path')
})

await checkAsync('a Windows .exe in a known shim layout loses the native draft', async () => {
  // `files` are on the fake disk: a bare name sits beside `exe`, a full path where it says.
  const at = (exe, files = [], env = {}, links = {}) => [
    exe,
    windowsDisk(files.map((name) => (path.win32.isAbsolute(name) ? name : path.win32.join(path.win32.dirname(exe), name))), env, links),
  ]
  const scoop = 'C:\\Users\\me\\scoop\\shims\\'
  const winget = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\'
  const cases = [
    ['a plain .exe', false, ...at('C:\\bin\\claude.exe')],
    ['a Scoop shim', true, ...at(scoop + 'claude.exe', ['claude.shim'])],
    ['a bun shim', true, ...at('C:\\Users\\me\\.bun\\bin\\claude.exe', ['claude.bunx'])],
    ['a Volta shim', true, ...at('C:\\Program Files\\Volta\\npx.exe', ['volta-shim.exe'])],
    ['a mise shim', true, ...at('C:\\Users\\me\\AppData\\Local\\mise\\shims\\claude.exe', ['.mode'])],
    ['a proto shim', true, ...at('C:\\Users\\me\\.proto\\shims\\claude.exe', ['registry.json'])],
    ['a Chocolatey shim', true, ...at('D:\\choco\\bin\\claude.exe', [], { ChocolateyInstall: 'D:\\choco\\' })],
    ['a Chocolatey shim in another case, found through ProgramData', true, ...at('c:\\programdata\\Chocolatey\\BIN\\claude.exe', [], { ProgramData: 'C:\\ProgramData' })],
    // Issue #12 review: the host env may lack ChocolateyInstall.
    ['a Chocolatey shim found by choco.exe beside it', true, ...at('E:\\tools\\chocolatey\\bin\\claude.exe', ['choco.exe'])],
    ['a Chocolatey shim in the legacy C:\\Chocolatey\\bin', true, ...at('C:\\Chocolatey\\bin\\claude.exe')],
    ['a Chocolatey shim in the legacy folder on the system drive', true, ...at('D:\\Chocolatey\\bin\\claude.exe', [], { SystemDrive: 'D:' })],
    // Links: the markers beside the link and beside its target both count.
    ['a symlink to a Scoop shim', true, ...at('C:\\bin\\claude.exe', [scoop + 'claude.shim'], {}, { 'C:\\bin\\claude.exe': scoop + 'claude.exe' })],
    ['a symlink to a shim of another name', true, ...at('C:\\bin\\claude.exe', [scoop + 'claude-code.shim'], {}, { 'C:\\bin\\claude.exe': scoop + 'claude-code.exe' })],
    ['a symlink to a Chocolatey shim', true, ...at('C:\\bin\\claude.exe', [], { ProgramData: 'C:\\ProgramData' }, { 'C:\\bin\\claude.exe': 'C:\\ProgramData\\chocolatey\\bin\\claude.exe' })],
    ['a mise symlink shim (the target is mise.exe)', true, ...at('C:\\mise\\shims\\claude.exe', ['.mode'], {}, { 'C:\\mise\\shims\\claude.exe': 'C:\\mise\\bin\\mise.exe' })],
    ['a winget Links symlink to the program', false, ...at(winget + 'Links\\claude.exe', [], {}, { [winget + 'Links\\claude.exe']: winget + 'Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe\\claude.exe' })],
    ['a link to something other than an .exe', true, ...at('C:\\bin\\claude.exe', [], {}, { 'C:\\bin\\claude.exe': 'C:\\bin\\claude.cmd' })],
    ['a path realpath cannot find', false, ...at('C:\\bin\\claude.exe', [], {}, { 'C:\\bin\\claude.exe': 'ENOENT' })],
    ['a link realpath cannot read', true, ...at('C:\\bin\\claude.exe', [], {}, { 'C:\\bin\\claude.exe': 'EPERM' })],
  ]
  for (const [name, expected, executable, io] of cases) {
    assert.equal(await isWindowsShim(executable, io), expected, name)
  }
  // A marker that cannot be checked (not missing) counts as a shim.
  const denied = { ...windowsDisk(), stat: async () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }) } }
  assert.equal(await isWindowsShim('C:\\bin\\claude.exe', denied), true, 'an unreadable folder')

  const agent = { command: 'claude {prompt}', draftFlag: '--prefill' }
  const found = (file, shim) => ({ available: true, path: file, executable: 'claude', shim })
  assert.equal(draftCommandForStatus(agent, found('C:\\bin\\claude.exe', true), 'win32'), null, 'a shim gets no draft')
  assert.equal(draftCommandForStatus(agent, found('C:\\bin\\claude.exe', false), 'win32'), '"C:\\bin\\claude.exe" {prompt}', 'a plain .exe keeps it')
  assert.equal(draftCommandForStatus(agent, found('/usr/bin/claude', true), 'linux'), '/usr/bin/claude {prompt}', 'POSIX ignores Windows shims')
  assert.equal(draftCommandForStatus(agent, { available: false, path: null, reason: 'missing' }, 'win32'), null, 'no executable')
  assert.equal(draftCommandForStatus(agent, { available: true, path: 'C:\\bin\\claude.exe', executable: 'claude' }, 'win32'), null, 'no shim verdict: no draft (fails closed)')
})

check('POSIX launchers add the agent directory to PATH only when missing', () => {
  const script = buildClipboardLauncherScript({ cwd: '/tmp', title: 't', bareCommand: 'agent', binDir: "/opt/it's dir", platform: 'linux' })
  const guard = script.split('\n').find((line) => line.startsWith('case '))
  assert.ok(guard, script)
  assert.ok(script.indexOf(guard) < script.indexOf('\nagent\n'))
  // Windows launchers do not touch PATH.
  withPosixShell('running the PATH guard', () => {
    for (const [PATH, expected] of [
      ['/usr/bin:/bin', "/opt/it's dir:/usr/bin:/bin"],
      ["/x:/opt/it's dir:/usr/bin", "/x:/opt/it's dir:/usr/bin"],
      ['', "/opt/it's dir"],
    ]) {
      const result = spawnSync('/bin/sh', ['-c', guard + '\nprintf "%s" "$PATH"'], { env: { PATH }, encoding: 'utf8' })
      assert.equal(result.stdout, expected, PATH)
    }
  })
  assert.equal(buildDraftLauncherScript({ cwd: '/tmp', title: 't', command: 'x' }).includes('case '), false, 'no binDir, no PATH line')
})

/* ------------------------------------------------------------------------ */
/* Agent detection probe                                                     */
/* ------------------------------------------------------------------------ */

check('probe answers: only absolute paths launch; aliases and functions are reported', () => {
  const cases = [
    [{ located: '/usr/bin/claude', commandV: '/usr/bin/claude' }, { path: '/usr/bin/claude' }],
    [{ located: '', commandV: 'alias claude=/opt/x/claude' }, { path: '/opt/x/claude', via: 'alias' }],
    [{ located: '', commandV: "alias claude='/opt/x/claude'" }, { path: '/opt/x/claude', via: 'alias' }],
    [{ located: '/usr/bin/claude', commandV: "alias claude='claude --verbose'" }, { path: '/usr/bin/claude' }],
    [{ located: '', commandV: "alias claude='/opt/sp ace/claude'" }, { path: null, reason: 'alias' }],
    [{ located: '', commandV: "alias claude='noglob claude'" }, { path: null, reason: 'alias' }],
    [{ located: '', commandV: 'claude' }, { path: null, reason: 'function' }],
    [{ located: '', commandV: '' }, { path: null, reason: 'missing' }],
    [{ located: '', commandV: '/usr/local/bin/claude' }, { path: '/usr/local/bin/claude' }],
  ]
  for (const [answer, expected] of cases) assert.deepEqual(classifyProbeAnswer(answer, 'darwin'), expected, JSON.stringify(answer))
  assert.deepEqual(classifyProbeAnswer({ located: 'C:\\bin\\claude.exe', commandV: '' }, 'win32'), { path: 'C:\\bin\\claude.exe' })
  const parsed = parseExecutableProbe('noise\twith tab\n__td__\tclaude\t/usr/bin/claude\t/usr/bin/claude\n__td__\tfn\t\tfn\n')
  assert.deepEqual([...parsed.keys()], ['claude', 'fn'])
  assert.deepEqual(buildExecutableProbe('/bin/zsh', ['a']).slice(0, 3), ['/bin/zsh', '+m', '-lic'])
  assert.deepEqual(buildExecutableProbe('/bin/bash', ['a']).slice(0, 3), ['/bin/bash', '+m', '-lic'])
  assert.deepEqual(buildExecutableProbe('/bin/dash', ['a']).slice(0, 2), ['/bin/dash', '-lc'])
  assert.deepEqual(buildExecutableProbe('/bin/dash', ['a']).slice(3), ['triage-desk', 'a'])
})

await checkAsync('the probe classifies aliases, functions and rc noise in real shells', async () => {
  // Real shells with an isolated HOME/ZDOTDIR; stdin is closed as in the host.
  const home = path.join(fixture, 'probe-home')
  await fs.mkdir(path.join(home, 'bin'), { recursive: true })
  await fs.mkdir(path.join(home, 'opt'), { recursive: true })
  for (const file of ['bin/real', 'opt/aliased']) {
    await fs.writeFile(path.join(home, file), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  }
  const rc = [
    "echo 'rc noise\twith a tab'",
    'export PATH=' + shellQuote(path.join(home, 'bin')) + ':$PATH',
    'alias aliased=' + shellQuote(path.join(home, 'opt', 'aliased')),
    "alias complex='real --verbose'",
    'fn() { :; }',
    "alias printf='echo HIJACKED'",
    "alias command='echo HIJACKED'",
    '',
  ].join('\n')
  await fs.writeFile(path.join(home, '.zshrc'), rc)
  // Debian/Ubuntu layout: the login profile sources ~/.bashrc, which returns
  // early for non-interactive shells before the PATH and alias lines.
  await fs.writeFile(path.join(home, '.bash_profile'), '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n')
  await fs.writeFile(path.join(home, '.bashrc'), 'case $- in *i*) ;; *) return;; esac\n' + rc + "alias type='echo HIJACKED'\n")
  const names = ['real', 'aliased', 'complex', 'fn', 'missing']
  for (const shell of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    try {
      await fs.access(shell)
    } catch {
      continue
    }
    const argv = buildExecutableProbe(shell, names)
    const result = spawnSyncOffTerminal(argv[0], argv.slice(1), {
      env: { HOME: home, ZDOTDIR: home, PATH: '/usr/bin:/bin', TERM: 'dumb' },
      encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
    })
    assert.equal(result.status, 0, shell + ': ' + result.stderr)
    const verdicts = Object.fromEntries([...parseExecutableProbe(result.stdout)].map(([name, answer]) => [name, classifyProbeAnswer(answer, 'darwin')]))
    assert.deepEqual(Object.keys(verdicts), names, shell)
    assert.equal(verdicts.missing.reason, 'missing', shell)
    if (shell === '/bin/sh') continue // POSIX sh -lc reads no rc file used here
    assert.equal(verdicts.real.path, path.join(home, 'bin', 'real'), shell)
    assert.deepEqual(verdicts.aliased, { path: path.join(home, 'opt', 'aliased'), via: 'alias' }, shell)
    assert.deepEqual(verdicts.complex, { path: null, reason: 'alias' }, shell)
    assert.deepEqual(verdicts.fn, { path: null, reason: 'function' }, shell)
  }
})

await checkAsync('agent detection from a host in a terminal: a bash or zsh stuck in its rc file neither takes the terminal nor stays behind', async () => {
  const python = process.platform === 'win32' ? null : pythonWithPty()
  if (python === null) {
    console.log('skip agent detection in a terminal: no Python with pty')
    return
  }
  const oldShell = process.env.SHELL
  try {
    for (const [name, shell, rc] of probeShells()) {
      const home = await fs.mkdtemp(path.join(fixture, 'pty-probe-'))
      for (const [file, text] of Object.entries(rc('echo $$ > "$HOME/probe.pid"\nwhile :; do :; done\n'))) await fs.writeFile(path.join(home, file), text)
      process.env.SHELL = shell
      let reported
      const ctx = {
        subprocess: {
          // The host stops a probe 3 s in, past the probe's own 1 s limit; the stop itself is the pty host's.
          spawn: (spec) => {
            const done = runInPtyHost(python, spec.argv, { stopAfterMs: 3000, env: { PATH: process.env.PATH, HOME: home, ZDOTDIR: home, TERM: 'dumb' } })
              .then((result) => { reported = result; return { exitCode: result.code } })
            return { stdout: null, stderr: null, done, terminate() {}, collected: { stdout: { readFrom: () => ({ text: reported ? reported.stdout : '' }) } } }
          },
        },
      }
      const { ok } = await createProcesses({ ctx, settings: { cwd: home }, platform: process.platform }).locateExecutables(['sh'], 1000)
      assert.equal(ok, false, name + ': a stuck probe answers nothing')
      assert.equal(reported.foreground, true, name + ': the host keeps the terminal')
      assert.ok(reported.ms < 2500, `${name}: stopped at the probe's own limit (${reported.ms} ms)`)
      assert.deepEqual(await leftoverProcesses(home, ['probe.pid']), [], name + ': no probe process is left running')
    }
  } finally {
    if (oldShell === undefined) delete process.env.SHELL
    else process.env.SHELL = oldShell
  }
})

await checkAsync('a host that stops the probe runner (SIGTERM) stops a stuck probe with it', async () => {
  const bash = process.platform === 'win32' ? null : which('bash')
  if (bash === null) {
    console.log('skip the stopped probe runner: no bash or no POSIX shell')
    return
  }
  const home = await fs.mkdtemp(path.join(fixture, 'stopped-probe-'))
  await fs.writeFile(path.join(home, '.bash_profile'), 'echo $$ > "$HOME/probe.pid"\nwhile :; do :; done\n')
  const { argv } = loginProbe([bash, '+m', '-lic', 'true'], 30_000)
  // In a session of its own, as `spawnSyncOffTerminal` runs one: without setsid(1) (macOS), an interactive bash would take the terminal.
  const runner = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: home }, detached: true })
  runner.stdout.resume()
  runner.stderr.resume()
  const closed = new Promise((resolve) => runner.on('close', resolve))
  for (let tries = 0; tries < 50 && !(await fs.access(path.join(home, 'probe.pid')).then(() => true, () => false)); tries += 1) await new Promise((resolve) => setTimeout(resolve, 100))
  runner.kill('SIGTERM')
  const outcome = await Promise.race([closed.then(() => 'closed'), new Promise((resolve) => setTimeout(() => resolve('held'), 5000))])
  assert.equal(outcome, 'closed', 'the runner ends on SIGTERM and nothing keeps its output open')
  assert.deepEqual(await leftoverProcesses(home, ['probe.pid']), [], 'no probe process is left running')
})

await checkAsync('detection reports aliases/functions and launch pins the detected binary', async () => {
  const oldTerminal = process.env.TERMINAL
  process.env.TERMINAL = '/usr/bin/xterm'
  try {
    await withPlatformHost('linux', (spec, handle) => {
      if (probedNames(spec.argv)) {
        return handle(0, probeOutput(probedNames(spec.argv), () => '', (name) => ({
          claude: 'alias claude=/home/me/.nvm/versions/node/v22/bin/claude',
          codex: 'codex',
          gemini: "alias gemini='gemini --yolo'",
        })[name] || ''))
      }
      if (spec.argv[0] === '/usr/bin/xterm') {
        assert.deepEqual(spec.stdio.stderr, { maxBytes: 16 * 1024 }, 'a bounded collector, never an unread pipe')
        return { done: new Promise(() => {}), terminate() {} }
      }
      if (spec.argv[0] === 'wl-copy') return handle()
      throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
    }, async ({ request, files }) => {
      const config = await request('/triage-desk/config')
      const detected = config.body.config.detectedAgents
      assert.deepEqual(detected.claude, { available: true, path: '/home/me/.nvm/versions/node/v22/bin/claude', executable: 'claude', draft: true })
      assert.deepEqual(detected.codex, { available: false, path: null, reason: 'function', executable: 'codex', draft: false })
      assert.deepEqual(detected.gemini, { available: false, path: null, reason: 'alias', executable: 'gemini', draft: false })
      assert.deepEqual(config.body.config.invalidAgents, [])
      const blocked = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent: 'codex' })
      assert.equal(blocked.status, 400)
      assert.equal(blocked.body.error.code, 'agent-missing')
      assert.equal(blocked.body.error.reason, 'function')
      assert.match(blocked.body.error.message, /shell function/)
      const launched = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent: 'claude' })
      assert.equal(launched.status, 200, JSON.stringify(launched.body))
      const script = [...files.entries()].find(([file]) => file.endsWith('launch.command'))[1].toString('utf8')
      assert.ok(script.includes("/home/me/.nvm/versions/node/v22/bin/claude --dangerously-skip-permissions --prefill '"), script)
      assert.ok(script.includes("case \":$PATH:\" in *:'/home/me/.nvm/versions/node/v22/bin':*)"), script)
    })
  } finally {
    if (oldTerminal === undefined) delete process.env.TERMINAL
    else process.env.TERMINAL = oldTerminal
  }
})

await checkAsync('a bash login shell is probed interactively and its job-control noise is tolerated', async () => {
  const oldShell = process.env.SHELL
  process.env.SHELL = '/bin/bash'
  const probes = []
  try {
    await withPlatformHost('linux', (spec, handle) => {
      if (probedNames(spec.argv)) {
        probes.push({ shell: loginProbeCommand(spec.argv).slice(0, 3), names: probedNames(spec.argv) })
        assert.equal(spec.stdio.stdin, 'ignore')
        return handle(0, 'rc noise\n' + probeOutput(probedNames(spec.argv), (name) => '/home/me/.nvm/bin/' + name),
          'bash: cannot set terminal process group (1): Inappropriate ioctl for device\nbash: no job control in this shell\n')
      }
      throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
    }, async ({ request }) => {
      const config = await request('/triage-desk/config')
      assert.deepEqual(config.body.config.detectedAgents.claude, { available: true, path: '/home/me/.nvm/bin/claude', executable: 'claude', draft: true })
    })
    // Settings costs two login-shell probes: the agents, and one shared lookup
    // of the machine tools (terminal emulators and python3 for the paste wrapper).
    assert.equal(probes.length, 2, JSON.stringify(probes))
    for (const probe of probes) assert.deepEqual(probe.shell, ['/bin/bash', '+m', '-lic'])
    const tools = probes.find((probe) => probe.names.includes('python3'))
    assert.ok(tools && tools.names.includes('ghostty') && tools.names.includes('gnome-terminal'), JSON.stringify(probes))
  } finally {
    if (oldShell === undefined) delete process.env.SHELL
    else process.env.SHELL = oldShell
  }
})

await checkAsync('saved invalid agents reach publicConfig and explain a pinned scenario', async () => {
  await withPlatformHost('darwin', (spec, handle) => {
    if (probedNames(spec.argv)) return handle(0, probeOutput(probedNames(spec.argv), (name) => '/usr/bin/' + name))
    throw new Error('unexpected subprocess: ' + spec.argv.join(' '))
  }, async ({ request }) => {
    const config = await request('/triage-desk/config')
    assert.deepEqual(config.body.config.invalidAgents, [
      { id: 'legacy', label: 'Legacy', command: 'claude --message="{prompt}"', reason: 'placeholder' },
    ])
    assert.deepEqual(config.body.config.agents.map((agent) => agent.id), ['codex'])
    const launch = await request('/triage-desk/launch', 'POST', { url: PR_URL, agent: 'legacy' })
    assert.equal(launch.status, 400)
    assert.equal(launch.body.error.code, 'unknown-agent')
    assert.deepEqual([launch.body.error.label, launch.body.error.reason], ['Legacy', 'placeholder'])
    assert.match(launch.body.error.message, /disabled because/)
  }, {
    agents: [
      { id: 'legacy', label: 'Legacy', command: 'claude --message="{prompt}"' },
      { id: 'codex', label: 'Codex', command: 'codex {prompt}' },
    ],
  })
})

/* ------------------------------------------------------------------------ */
/* Clone search                                                              */
/* ------------------------------------------------------------------------ */

check('ssh config aliases resolve only to GitHub hostnames', () => {
  const aliases = parseSshConfigHosts([
    '# work account',
    'Host github-work gh-alt',
    '  HostName github.com',
    '  IdentityFile ~/.ssh/work',
    'Host=gh443',
    '  hostname = "ssh.github.com"',
    'Host gh-token',
    '  HostName %h.example.com',
    'Host *.corp github-*',
    '  HostName github.com',
    'Host gitlab-work',
    '  HostName gitlab.com',
    'Host first-wins',
    '  HostName gitlab.com',
    'Host first-wins',
    '  HostName github.com',
    'Match host matched',
    '  HostName github.com',
  ].join('\n'))
  assert.deepEqual(Object.fromEntries(aliases), {
    'github-work': 'github.com',
    'gh-alt': 'github.com',
    gh443: 'ssh.github.com',
  })
  assert.equal(remoteToRepo('git@github-work:acme/x.git', aliases)?.slug, 'acme/x')
  assert.equal(remoteToRepo('GitHub-Work:acme/x', aliases)?.slug, 'acme/x', 'scp-like without a user')
  assert.equal(remoteToRepo('ssh://git@gh443:443/acme/y.git', aliases)?.slug, 'acme/y')
  assert.equal(remoteToRepo('git@github-work:acme/x.git'), null, 'no alias map, no guess')
  assert.equal(remoteToRepo('git@gitlab-work:acme/x.git', aliases), null)
  assert.equal(remoteToRepo('https://github-work/acme/x.git', aliases), null, 'aliases are SSH-only')
  assert.equal(remoteToRepo('git@ssh.github.com:acme/z.git')?.slug, 'acme/z')
  assert.equal(remoteToRepo('https://github.com/acme/w.git')?.slug, 'acme/w')
})

check('the picked clone maps upstream, then origin, then the first GitHub remote', () => {
  const remotes = [
    { name: 'mine', url: 'git@github.com:me/x.git' },
    { name: 'origin', url: 'git@github.com:fork/x.git' },
    { name: 'upstream', url: 'https://github.com/acme/x.git' },
  ]
  assert.equal(chooseCloneRepo(remotes), 'acme/x')
  assert.equal(chooseCloneRepo(remotes.slice(0, 2)), 'fork/x')
  assert.equal(chooseCloneRepo([{ name: 'gl', url: 'git@gitlab.com:a/b.git' }, remotes[0]]), 'me/x')
  assert.equal(chooseCloneRepo([{ name: 'upstream', url: 'git@gitlab.com:a/b.git' }, remotes[1]]), 'fork/x')
  assert.equal(chooseCloneRepo([{ name: 'origin', url: 'git@work:a/b.git' }], new Map([['work', 'github.com']])), 'a/b')
  assert.equal(chooseCloneRepo([]), null)
})

check('manual clone paths match repositories case-insensitively', () => {
  const paths = { 'Acme/App': '/a', 'acme/app': '/b', 'other/x': '/c' }
  assert.equal(lookupRepoPath(paths, 'acme/app'), '/b', 'exact case wins')
  assert.equal(lookupRepoPath(paths, 'ACME/APP'), '/a')
  assert.equal(lookupRepoPath(paths, 'Other/X'), '/c')
  assert.equal(lookupRepoPath(paths, 'none/x'), '')
})

await checkAsync('a manual clone path matches the repository case-insensitively at launch', async () => {
  await withPlatformHost('darwin', (spec, handle) => {
    if (probedNames(spec.argv)) return handle(0, probeOutput(probedNames(spec.argv), (name) => '/usr/bin/' + name))
    return handle()
  }, async ({ request }) => {
    const result = await request('/triage-desk/launch', 'POST', { url: 'https://github.com/ACME/app/pull/1', agent: 'codex' })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.body.cwd, path.normalize('/offline/acme-app'))
    assert.equal(result.body.cwdMode, 'clone')
  }, { repoPaths: { 'acme/App': '/offline/acme-app' } })
})

await checkAsync('clone scans follow symlinked directories without looping', async () => {
  // A standard Windows account without Developer Mode cannot create symlinks
  // (EPERM): that is an environment limit, so the check is skipped there.
  if (!(await canSymlink(fixture))) {
    console.log('skip symlink scan: this account cannot create symlinks')
    return
  }
  const root = path.join(fixture, 'links')
  const outside = path.join(fixture, 'outside-tree', 'linked-repo')
  await fs.mkdir(path.join(root, 'nested'), { recursive: true })
  await fs.mkdir(path.join(outside, '.git'), { recursive: true })
  await fs.writeFile(path.join(outside, '.git', 'config'), '[remote "origin"]\n\turl = git@github-work:acme/linked.git\n')
  await fs.symlink(path.dirname(outside), path.join(root, 'nested', 'to-outside'))
  await fs.symlink(root, path.join(root, 'nested', 'loop'))
  await fs.symlink(path.join(root, 'nested'), path.join(root, 'nested-again'))
  const result = await scanCloneDirs([root], { sshHosts: new Map([['github-work', 'github.com']]) })
  assert.deepEqual(result.clones, [{ repo: 'acme/linked', path: path.join(root, 'nested', 'to-outside', 'linked-repo') }])
  assert.ok(result.visited <= 5, 'every real directory is visited once: ' + result.visited)
  const home = path.join(fixture, 'link-home')
  await fs.mkdir(home, { recursive: true })
  await fs.symlink(path.dirname(outside), path.join(home, 'Projects'))
  assert.deepEqual(await discoverCloneRoots(home), [path.join(home, 'Projects')])
})

await checkAsync('auto clone roots keep existing defaults beside discovered roots', async () => {
  // Real filesystem under a fake HOME: ~/Documents/GitHub is two levels down,
  // where home discovery cannot see it, and ~/.ssh/config maps an alias.
  const home = path.join(fixture, 'auto-home')
  const nestedDefault = path.join(home, 'Documents', 'GitHub', 'org', 'deep')
  const discovered = path.join(home, 'Playground', 'tool')
  await fs.mkdir(path.join(nestedDefault, '.git'), { recursive: true })
  await fs.mkdir(path.join(discovered, '.git'), { recursive: true })
  await fs.mkdir(path.join(home, '.ssh'), { recursive: true })
  await fs.writeFile(path.join(home, '.ssh', 'config'), 'Host github-work\n  HostName github.com\n')
  await fs.writeFile(path.join(nestedDefault, '.git', 'config'), '[remote "origin"]\n\turl = git@github-work:acme/deep.git\n')
  await fs.writeFile(path.join(discovered, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/tool.git\n')
  const routes = new Map()
  await withHome(home, async () => {
    apply({
      logger: () => ({ info() {}, warn() {}, error() {} }),
      effect: (fn) => fn(),
      webServer: { register: (route) => { routes.set(route.path, route); return () => {} } },
      connection: { requestRejection: () => undefined },
      subprocess: { spawn: () => { throw new Error('no subprocess expected') }, resolveExecutable: async (name) => name },
      tools: { register() {} },
      systemPrompt: { section() {} },
      on: () => () => {},
      get: () => undefined,
    }, { cwd: home })
    const req = Readable.from([])
    Object.assign(req, { method: 'GET', url: '/triage-desk/clones', headers: {} })
    const res = { statusCode: 0, body: '', setHeader() {}, end(text) { this.body = text || '' } }
    await routes.get('/triage-desk/clones').handler(req, res)
    const payload = JSON.parse(res.body)
    assert.equal(res.statusCode, 200, res.body)
    const dirs = payload.dirs.map((dir) => dir.path)
    assert.ok(dirs.includes(path.join(home, 'Documents', 'GitHub')), JSON.stringify(dirs))
    assert.ok(dirs.includes(path.join(home, 'Playground')), JSON.stringify(dirs))
    assert.equal(dirs.some((dir) => dir.endsWith(path.sep + 'Projects')), false, 'missing defaults are not scanned')
    const repos = payload.clones.map((clone) => clone.repo).sort()
    assert.deepEqual(repos, ['acme/deep', 'acme/tool'])
  })
})

/* ------------------------------------------------------------------------ */
/* Windows Terminal title                                                    */
/* ------------------------------------------------------------------------ */

check('Windows Terminal arguments escape the ; command separator', () => {
  const scriptPath = 'C:\\Temp\\a;b\\launch.ps1'
  for (const tab of [true, false]) {
    const plan = openTerminalPlan('win32', { scriptPath, title: 'Fix; then \\; review', wt: 'wt', tab })
    const title = plan.argv[plan.argv.indexOf('--title') + 1]
    assert.equal(title, 'Fix\\; then \\\\; review')
    assert.equal(plan.argv[plan.argv.length - 1], 'C:\\Temp\\a\\;b\\launch.ps1')
    // Mirror wt: split on /^;|[^\\];/ per argument, then AddArg turns \; into ;.
    for (const arg of plan.argv.slice(1)) assert.equal(/^;|[^\\];/.test(arg), false, arg)
    assert.equal(title.split('\\;').join(';'), 'Fix; then \\; review')
  }
  const plain = openTerminalPlan('win32', { scriptPath: 'C:\\x;y.ps1', title: 'a;b' })
  assert.equal(Buffer.from(plain.argv[4], 'base64').toString('utf16le').includes('\\;'), false, 'the PowerShell window has no wt parsing')
})

check('terminal choices are validated against every platform catalog', () => {
  assert.deepEqual(TERMINAL_CATALOG.darwin.map((entry) => entry.id), ['terminal', 'iterm', 'ghostty'])
  assert.ok(TERMINAL_CATALOG.linux.some((entry) => entry.id === 'ghostty'))
  assert.deepEqual(TERMINAL_CATALOG.win32.map((entry) => entry.id), ['windows-terminal', 'console'])
  assert.equal(normalizeTerminalChoice(' Ghostty '), 'ghostty')
  assert.equal(normalizeTerminalChoice('hyper'), 'auto')
  assert.equal(normalizeTerminalChoice(undefined), 'auto')
  const config = normalizeLauncherConfig({})
  assert.equal(config.terminal, 'auto')
  assert.equal(config.promptDelivery, 'paste', 'typing prompts in is the default')
  assert.equal(normalizeLauncherConfig({ promptDelivery: 'clipboard' }).promptDelivery, 'clipboard')
  assert.equal(normalizeLauncherConfig({ promptDelivery: 'fax' }).promptDelivery, 'paste')
})

check('Ghostty opens a tab, falls back to a window, and is focused by tab title', () => {
  const scriptPath = "/tmp/it's here/launch.command"
  assert.deepEqual(openTerminalPlan('darwin', { scriptPath, app: 'ghostty' }), {
    argv: ['/usr/bin/osascript', '-e', buildGhosttyTabAppleScript(scriptPath)],
    variant: 'tab',
    app: 'ghostty',
  })
  assert.ok(buildGhosttyTabAppleScript(scriptPath).includes(`set command of launchConfig to "'/tmp/it'\\\\''s here/launch.command'"`),
    'the path is shell-quoted, then escaped as an AppleScript string')
  assert.deepEqual(openTerminalPlan('darwin', { scriptPath, app: 'ghostty', tab: false }).argv,
    ['/usr/bin/open', '-na', 'Ghostty', '--args', '-e', scriptPath])
  assert.deepEqual(openTerminalPlan('darwin', { scriptPath, app: 'terminal' }).argv, ['/usr/bin/open', '-a', 'Terminal', scriptPath])
  assert.equal(openTerminalPlan('darwin', { scriptPath, iterm: true }).variant, 'tab', 'the older iterm flag still selects iTerm2')
  const focus = focusTerminalPlan('darwin', { title: 'Triage Desk: "x" [Codex]', app: 'ghostty' })
  assert.ok(focus.argv[2].includes('if not matched and name of t contains "Triage Desk: \\"x\\" [Codex]" then'))
  assert.equal(focusTerminalPlan('darwin', { title: 't', app: 'terminal' }), null)
  assert.deepEqual(openTerminalPlan('linux', { scriptPath, terminal: '/usr/bin/ghostty' }).argv, ['/usr/bin/ghostty', '-e', scriptPath])
  assert.deepEqual(openTerminalPlan('win32', { scriptPath: 'C:\\t\\launch.ps1', wt: '' }).argv.slice(0, 4), ['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand'],
    'the PowerShell window choice skips Windows Terminal')
})

check('paste prompts lose control characters but keep newlines and tabs', () => {
  assert.equal(sanitizePastePrompt('a\r\nb\rc\x1b[201~d\te\u0007\u009b'), 'a\nb\nc[201~d\te')
  for (const text of ['Trust this folder?', 'Do you trust the contents of this project?', 'a project you created or one you trust?']) {
    assert.ok(new RegExp(PASTE_TRUST_PATTERN.replace('(?i)', ''), 'i').test(text), text)
  }
  assert.ok(!new RegExp(PASTE_TRUST_PATTERN.replace('(?i)', ''), 'i').test('Trusted Types policy updated'))
})

check('paste launcher scripts run the wrapper on POSIX and the ConPTY host on Windows', () => {
  const posix = buildPasteLauncherScript({
    cwd: "/home/me/it's a clone",
    title: 'Triage Desk: x [Codex]',
    bareCommand: '/usr/bin/codex --model=gpt-5',
    python: '/usr/bin/python3',
    wrapperFile: '/tmp/td/paste-wrapper.py',
    promptFile: '/tmp/td/prompt.txt',
    binDir: '/usr/bin',
    platform: 'linux',
  })
  assert.ok(posix.startsWith('#!/bin/sh\n'))
  assert.ok(posix.includes("\n'/usr/bin/python3' -I '/tmp/td/paste-wrapper.py' '/tmp/td/prompt.txt' '/bin/sh' -c '/usr/bin/codex --model=gpt-5'\n"), posix)
  assert.ok(posix.includes("rm -f -- '/tmp/td/paste-wrapper.py'"))
  assert.ok(posix.includes('exec "${SHELL:-/bin/sh}" -i'), 'a shell stays after the agent exits')
  assert.throws(() => buildPasteLauncherScript({ cwd: '/w', title: 't', bareCommand: 'codex', python: 'python3', wrapperFile: '/w.py', promptFile: '/p' }), /python must be absolute/)
  const windows = buildWindowsPasteLauncherScript({
    cwd: 'C:\\Users\\O\'Brien\\repo',
    title: 'Triage Desk: x [Codex]',
    bareCommand: 'codex --model=gpt-5',
    wrapperFile: 'C:\\Temp\\td\\paste-host.cs',
    promptFile: 'C:\\Temp\\td\\prompt.txt',
  })
  assert.equal(encodedCommand(windows), "& 'codex' '--model=gpt-5'")
  assert.ok(windows.includes('[TriageDesk.PasteHost]::Run($tdCommand, $tdPrompt, (Get-Location).ProviderPath)'))
  assert.ok(windows.includes("if (-not $tdPasted) {\n  & 'codex' '--model=gpt-5'\n}"), 'a failed host runs the agent directly')
  assert.ok(windows.includes("Set-Location -LiteralPath 'C:\\Users\\O''Brien\\repo'"))
})

await fs.rm(fixture, { recursive: true, force: true })

const failed = checks.filter((entry) => entry.ok === false)
console.log(`\n${checks.length - failed.length}/${checks.length} launcher checks passed`)
if (failed.length > 0) {
  console.error(failed.map((entry) => entry.name).join(', '))
  process.exitCode = 1
} else {
  console.log('launcher smoke OK')
}
