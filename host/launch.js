/**
 * Triage Desk — launch glue: scenario and agent resolution, prompt rendering,
 * launcher scripts in per-launch temp directories, and the GitHub login
 * terminal.
 */

import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  AGENT_COMMAND_RULE,
  SCENARIO_SECTION_IDS,
  MAX_RENDERED_PROMPT,
  bareAgentCommand,
  buildSshScripts,
  buildSshShellScripts,
  buildShellLauncherScript,
  buildWindowsShellLauncherScript,
  SSH_AGENTS,
  SSH_ALIAS,
  configuredSshHosts,
  buildClipboardLauncherScript,
  buildDraftCommand,
  buildDraftLauncherScript,
  buildLoginLauncherScript,
  buildPasteLauncherScript,
  buildScenarioPrompt,
  buildWindowsClipboardLauncherScript,
  buildWindowsDraftLauncherScript,
  buildWindowsLoginLauncherScript,
  buildWindowsPasteLauncherScript,
  draftCommandForStatus,
  DSH_TARGET,
  effectiveDefaultAgent,
  PASTE_WRAPPER_CS,
  PASTE_WRAPPER_PY,
  FORGE_LAUNCH,
  GITHUB,
  forgeLaunch,
  parseForgeUrl,
  repoKey,
  sameRepoKey,
  sanitizePastePrompt,
  scenarioTitle,
  withAgentExecutable,
} from '../launcher.js'
import { probeRemoteAgents } from './agents.js'
import { LaunchError } from './errors.js'

export function createLaunch({
  launcherSettings,
  platform,
  log: safeLog,
  findSnapshotEntry,
  runProcess,
  copyToClipboard,
  openTerminal,
  detectPasteSupport,
  detectAgents,
  isExecutableFile,
  resolveClone,
  workspaceDirectory,
  forges = FORGE_LAUNCH,
}) {
  /**
   * Writes a generated launcher script. PowerShell 5.1 reads BOM-less scripts
   * as ANSI, corrupting Unicode paths/titles, so every .ps1 gets a UTF-8 BOM.
   * Verified: https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_character_encoding?view=powershell-5.1
   * POSIX scripts are written executable for the owner only.
   */
  const writeLauncherScript = async (file, script) => {
    if (platform === 'win32') {
      await fs.writeFile(file, '\uFEFF' + script, 'utf8')
      return
    }
    await fs.writeFile(file, script, { mode: 0o700 })
    await fs.chmod(file, 0o700).catch(() => undefined)
  }

  /** Removes old triage-desk temp directories left by previous launches. */
  const cleanupStaleTempDirs = async () => {
    try {
      const entries = await fs.readdir(os.tmpdir(), { withFileTypes: true })
      const cutoff = Date.now() - 24 * 60 * 60 * 1000
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith('triage-desk-')) continue
        const full = path.join(os.tmpdir(), entry.name)
        try {
          const stat = await fs.stat(full)
          if (stat.mtimeMs < cutoff) await fs.rm(full, { recursive: true, force: true })
        } catch {
          // a concurrent launch may already have removed it
        }
      }
    } catch {
      // /tmp is best-effort
    }
  }

  /**
   * The link of `url` and the snapshot row it belongs to (`null` when none).
   * A row names its forge (none: GitHub's), and only that forge parses its
   * URL; a bare URL is parsed by the forge whose hosts it names. A listed row
   * whose link its forge doesn't parse (a self-hosted GitCode's, `GC_HOST`)
   * gets a `refusal` that says so; a launch of that row throws it.
   */
  const lookupLink = (url, section) => {
    const entry = (section ? findSnapshotEntry(url, section) : null) ?? findSnapshotEntry(url)
    const link = parseForgeUrl(url, forges, entry === null ? undefined : entry.item.forge || GITHUB)
    let refusal = null
    if (link === null && entry !== null) {
      const label = forgeLaunch(entry.item.forge || GITHUB, forges)?.label ?? entry.item.forge
      let host = url
      // As the snapshot's `unsupportedHost` names it: with a port other than the default.
      try { host = new URL(url).host } catch { /* not a URL: named as given */ }
      refusal = new LaunchError('unsupported-host', `launching from ${label} on ${host} is not supported yet`, { forge: label, host })
    }
    return { link, entry, refusal }
  }

  const resolveScenario = (body, context) => {
    const requested = typeof body.scenario === 'string' ? body.scenario.trim() : ''
    if (requested !== '') {
      const scenario = launcherSettings.scenarios.find((entry) => entry.id === requested)
      if (scenario === undefined) throw new LaunchError('bad-scenario', `the scenario "${requested}" is not configured`, { scenario: requested })
      return scenario
    }
    const scope = Array.isArray(body.urls) ? 'section' : 'item'
    const item = context?.item
    // The kind the snapshot cached, else the one the forge reads from the link.
    const kind = item?.kind || context?.link.kind || ''
    const section = body.section || item?.section || (kind === 'issue' ? 'issues' : kind === 'pull' ? 'review' : '')
    const available = launcherSettings.scenarios.filter((entry) => entry.enabled && entry.scope === scope &&
      entry.sections.includes(section) && (entry.id !== 'triage-issue' || kind === 'issue' || section === 'issues'))
    // Templates are ordered in Settings. Reply and triage share the respond
    // section; an issue gets triage unless an applicable default overrides it.
    const triage = kind === 'issue' && available.find(({ id }) => id === 'triage-issue')
    return available.find(({ id }) => id === launcherSettings.defaultScenario) ||
      available.find(({ id }) => !triage || id !== 'reply-thread') ||
      { id: '', label: 'Draft', scope, prompt: scope === 'item' ? 'Work on {url}' : 'Work on these items:\n{links}', agent: 'default' }

  }

  // `detected` decides what "default" means: see effectiveDefaultAgent. An
  // agent named by the request or pinned by the scenario is used as is.
  const resolveLauncherAgent = (body, scenario, detected) => {
    let wantedAgent =
      typeof body.agent === 'string' && body.agent.trim() !== '' ? body.agent.trim().toLowerCase() : ''
    if (wantedAgent === '') {
      wantedAgent = scenario.agent === 'default'
        ? effectiveDefaultAgent(launcherSettings.defaultAgent, launcherSettings.agents, detected)
        : scenario.agent
    }
    if (wantedAgent === DSH_TARGET) {
      throw new LaunchError(
        'agent-missing',
        'the default opens a new DSH chat, which only the Triage panel can do, and no coding agent is installed; choose an agent in Settings',
        { agent: DSH_TARGET },
      )
    }
    const agent = launcherSettings.agents.find((entry) => entry.id === wantedAgent)
    if (agent === undefined) {
      const invalid = launcherSettings.invalidAgents.find((entry) => entry.id === wantedAgent)
      if (invalid !== undefined) {
        throw new LaunchError(
          'unknown-agent',
          `the agent "${invalid.label}" is disabled because its ${AGENT_COMMAND_RULE}; fix it in Settings`,
          { agent: invalid.id, label: invalid.label, reason: invalid.reason },
        )
      }
      throw new LaunchError('unknown-agent', `the agent "${wantedAgent}" is not configured`, { agent: wantedAgent, reason: 'not-configured' })
    }
    return agent
  }

  const ITEM_FIELDS = ['number', 'title', 'headRefName', 'kind', 'ref', 'author', 'reason']

  /**
   * Item context for a row launch, `{ item, link }`, or null when no forge
   * parses the URL: snapshot fields when cached, body fields win.
   */
  const itemLaunchContext = (body, url) => {
    const { link, entry: snapshotEntry, refusal } = lookupLink(url)
    if (refusal !== null) throw refusal
    if (link === null) return null
    // The number reaches the terminal title, so a request may name digits only.
    const number = Number.isSafeInteger(body.number) && body.number >= 0 ? String(body.number) : body.number
    if (number != null && number !== '' && !(typeof number === 'string' && /^\d+$/.test(number))) {
      throw new LaunchError('bad-number', 'the item number must be a whole number of digits')
    }
    const item = { url, forge: link.forge }
    if (snapshotEntry !== null) {
      item.section = snapshotEntry.section
      for (const key of ITEM_FIELDS) {
        if (snapshotEntry.item[key] !== undefined) item[key] = snapshotEntry.item[key]
      }
    }
    for (const key of ITEM_FIELDS) {
      if (body[key] !== undefined && body[key] !== null && body[key] !== '') item[key] = body[key]
    }
    const wantedSection = typeof body.section === 'string' ? body.section.trim() : ''
    if (SCENARIO_SECTION_IDS.includes(wantedSection)) item.section = wantedSection
    return { item, link }
  }

  /** Item context for a section launch; invalid and duplicate URLs are dropped. */
  const sectionLaunchItems = (section, urls) => {
    const items = []
    const seen = new Set()
    for (const raw of urls) {
      if (typeof raw !== 'string') continue
      const url = raw.trim()
      if (url === '' || seen.has(url)) continue
      const { link, entry, refusal } = lookupLink(url, section)
      // A listed row its forge can't launch (a self-hosted GitCode's) is refused, never dropped unseen.
      if (refusal !== null) throw refusal
      if (link === null) continue
      seen.add(url)
      const item = { url, section, forge: link.forge, repo: repoKey(link.forge, link.slug) }
      if (entry !== null) {
        // A moved PR keeps its descriptive fields. Its reason belongs to its new group.
        for (const key of ITEM_FIELDS) {
          if (key !== 'reason' || entry.section === section) item[key] = entry.item[key]
        }
      }
      items.push(item)
    }
    return items
  }

  // Where the agent runs commands: an SSH host and macOS/Linux run a POSIX
  // shell, a local Windows launch PowerShell 5.1.
  const shellFor = (body) => (platform === 'win32' && body.sshAlias === undefined ? 'powershell' : 'posix')

  /**
   * The lines a launcher script runs before the agent or shell for the forges
   * of a launch (`ForgeLaunch.launchEnvironment`, each forge once), such as
   * GitCode's credential lookup on the machine the agent runs on: the SSH
   * host the body names, else this computer, in that machine's shell.
   */
  const forgeEnvironment = (forgeIds, body) => {
    const target = { shell: shellFor(body), where: body.sshAlias ?? 'this computer' }
    return [...new Set(forgeIds)].flatMap((id) => {
      const forge = forgeLaunch(id, forges)
      return forge !== null && typeof forge.launchEnvironment === 'function' ? forge.launchEnvironment(target) : []
    })
  }
  /** The forges of a rendered launch: its row's, or those of the group's rows its prompt includes. */
  const renderedForges = (rendered) => (rendered.scope === 'item' ? [rendered.item.forge]
    : rendered.items.slice(0, rendered.trimmed?.shown ?? rendered.items.length).map((item) => item.forge))

  const renderPrompt = (scenario, context) => {
    try {
      return buildScenarioPrompt(scenario, { ...context, forges })
    } catch (error) {
      // `no-items-fit`: the template leaves no room for even one item.
      throw new LaunchError('bad-prompt', String((error && error.message) || error), error?.code === 'no-items-fit' ? { reason: error.code } : undefined)
    }
  }

  /**
   * Resolves the scenario and renders its prompt without launching anything.
   * `repo` is the repository key (`repoKey`) when the items share one, else ''.
   */
  const renderScenarioPrompt = (body) => {
    const url = typeof body.url === 'string' ? body.url.trim() : ''
    const context = url === '' ? null : itemLaunchContext(body, url)
    const scenario = resolveScenario(body, context)
    const shell = shellFor(body)
    if (scenario.scope === 'section') {
      const section = typeof body.section === 'string' ? body.section.trim() : ''
      if (!SCENARIO_SECTION_IDS.includes(section)) {
        throw new LaunchError('bad-scenario', 'a section scenario needs a valid section')
      }
      if (!Array.isArray(body.urls)) throw new LaunchError('bad-scenario', 'a section scenario needs a list of URLs')
      const items = sectionLaunchItems(section, body.urls)
      if (items.length === 0) throw new LaunchError('bad-url', 'no pull request or issue URLs of a known forge were provided')
      const built = renderPrompt(scenario, { items, section, shell })
      const included = items.slice(0, built.trimmed?.shown ?? items.length)
      const repo = included.every((item) => sameRepoKey(item.repo, items[0].repo)) ? items[0].repo : ''
      return { scenario, scope: 'section', items, repo, prompt: built.prompt, trimmed: built.trimmed, count: items.length }
    }
    if (context === null) throw new LaunchError('bad-url', 'the row has no URL of a known forge')
    const { item, link } = context
    const built = renderPrompt(scenario, { item, shell })
    return { scenario, scope: 'item', repo: repoKey(link.forge, link.slug), item, prompt: built.prompt, trimmed: null, count: 1 }
  }

  const resolveSshServer = async (alias) => {
    if (typeof alias !== 'string' || !SSH_ALIAS.test(alias)) throw new LaunchError('bad-destination', 'choose a named SSH host')
    let server = launcherSettings.sshServers.find((entry) => entry.alias === alias)
    if (!server) {
      if (!(await configuredSshHosts()).includes(alias)) throw new LaunchError('bad-destination', 'choose a saved destination or a named OpenSSH host')
      server = { alias, folders: [] }
    }
    return server
  }

  // Both shell and agent launches use the same SSH transport and terminal selection.
  const openScript = async ({ title, script, stage, signal }) => {
    void cleanupStaleTempDirs()
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'triage-desk-'))
    try {
      const file = path.join(dir, platform === 'win32' ? 'launch.ps1' : 'launch.command')
      if (stage !== undefined) await fs.writeFile(path.join(dir, 'stage.sh'), stage, { mode: 0o600 })
      await writeLauncherScript(file, script)
      if (signal?.aborted) throw new LaunchError('aborted', 'the launch was cancelled')
      const opened = await openTerminal(file, title, signal, launcherSettings.terminal, false)
      return opened?.terminal || null
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
      throw error instanceof LaunchError ? error : new LaunchError('open-failed', error.message)
    }
  }

  const launchSsh = async (alias, rendered, signal, requestedAgent) => {
    const server = await resolveSshServer(alias)
    const preferred = requestedAgent || server.agent
    const agent = preferred ? SSH_AGENTS.find((entry) => entry.id === preferred)
      : (await probeRemoteAgents(server.alias, runProcess))[0]
    if (!agent) throw new LaunchError('unknown-agent', 'choose a supported SSH agent', { reason: 'ssh' })
    const title = `SSH ${server.alias} · ${agent.label} · ${scenarioTitle(rendered.scenario)}`
    // The SSH host runs a POSIX shell and resolves its own credential.
    const environment = forgeEnvironment(renderedForges(rendered), { sshAlias: server.alias })
    const { stage, local, mode } = buildSshScripts({ ...server, agent: agent.id }, rendered.prompt, platform, rendered.repo, forges, environment)
    const terminal = await openScript({ title, script: local, stage, signal })
    return {
      ok: true, sshAlias: alias, cwd: null, cwdMode: 'ssh', agent,
      scenario: { id: rendered.scenario.id, label: scenarioTitle(rendered.scenario) },
      count: rendered.count, trimmed: rendered.trimmed, terminal, mode,
    }
  }

  const launchShell = async (body, signal) => {
    const urls = Array.isArray(body.urls) ? body.urls : [body.url]
    const looked = urls.map((url) => (typeof url === 'string' ? lookupLink(url.trim()) : null))
    const refused = looked.find((entry) => entry?.refusal)
    if (refused) throw refused.refusal
    const links = looked.map((entry) => entry?.link ?? null)
    if (!links.length || links.includes(null)) throw new LaunchError('bad-url', 'choose a pull request or issue of a known forge')
    const keys = links.map((link) => repoKey(link.forge, link.slug))
    const repo = keys.every((key) => sameRepoKey(key, keys[0])) ? keys[0] : ''
    const title = 'Triage Desk: ' + (repo || 'Terminal')
    const linkForges = links.map((link) => link.forge)
    if (body.sshAlias !== undefined) {
      const server = await resolveSshServer(body.sshAlias)
      const environment = forgeEnvironment(linkForges, { sshAlias: server.alias })
      const { local, stage } = buildSshShellScripts(server, platform, repo, forges, environment)
      const terminal = await openScript({ title: title + ' · ' + server.alias, script: local, stage, signal })
      return { ok: true, mode: 'shell', sshAlias: server.alias, cwdMode: 'ssh', terminal, repo }
    }
    const { cwd, cloneMissing } = repo ? await resolveClone(repo) : { cwd: await workspaceDirectory(), cloneMissing: false }
    const environment = forgeEnvironment(linkForges, body)
    const script = platform === 'win32' ? buildWindowsShellLauncherScript({ cwd, environment }) : buildShellLauncherScript({ cwd, platform, environment })
    const terminal = await openScript({ title, script, signal })
    return { ok: true, mode: 'shell', cwd, cwdMode: repo && !cloneMissing ? 'clone' : 'workspace', cloneMissing, terminal, repo }
  }

  const launchForItem = async (input, signal) => {
    const body = input !== null && typeof input === 'object' ? input : {}
    if (body.target === 'terminal') return launchShell(body, signal)
    const rendered = renderScenarioPrompt(body)
    if (body.draft !== undefined) {
      if (typeof body.draft !== 'string' || !body.draft.trim() || body.draft.includes('\0') ||
        Array.from(body.draft).length > MAX_RENDERED_PROMPT) throw new LaunchError('bad-prompt', 'Invalid draft length or content', { reason: 'draft' })
      rendered.prompt = body.draft
    }
    if (body.sshAlias !== undefined) return launchSsh(body.sshAlias, rendered, signal, body.agent)
    const scenario = rendered.scenario
    const cached = await detectAgents()
    let agent = resolveLauncherAgent(body, scenario, cached)
    let status = cached[agent.id]
    // Detection is cached and the launch runs the path it found: when that
    // path is gone (the agent was moved or reinstalled), detect once more,
    // and resolve again so a "default" launch can fall back to another agent.
    if (status !== undefined && status.available === true && typeof status.path === 'string'
      && !(await isExecutableFile(status.path))) {
      const fresh = await detectAgents(true)
      agent = resolveLauncherAgent(body, scenario, fresh)
      status = fresh[agent.id]
    }
    if (status !== undefined && status.available === false) {
      const why = {
        alias: 'is only a shell alias, which the launch shell does not have; point the command at the executable',
        function: 'is only a shell function or builtin, which the launch shell does not have; point the command at the executable',
        'not-executable': 'is not an executable file',
      }[status.reason] || 'is not installed or not on PATH'
      throw new LaunchError('agent-missing', `the agent "${agent.label}" ${why}`, {
        agent: agent.id,
        label: agent.label,
        ...(status.reason ? { reason: status.reason } : {}),
      })
    }
    // Run exactly the program detection found (withAgentExecutable); on
    // macOS/Linux also put its directory on PATH for `#!/usr/bin/env node` shims.
    const detectedPath = status !== undefined && status.available === true && typeof status.path === 'string'
      ? status.path
      : ''
    const launchCommand = withAgentExecutable(agent.command, detectedPath, platform)
    // Only paste and clipboard launches run the agent bare; called inside the
    // try below, so a command without a bare form fails as open-failed.
    const bareCommand = () => bareAgentCommand(launchCommand, platform)
    const binDir = platform !== 'win32' && detectedPath !== '' ? path.dirname(detectedPath) : undefined
    const { count, trimmed, prompt } = rendered
    const repo = rendered.repo
    let clonePath = ''
    let cloneMissing = false
    let windowTitle = ''
    if (rendered.scope === 'item') {
      ;({ cwd: clonePath, cloneMissing } = await resolveClone(repo))
      const number = rendered.item.number
      const suffix = number === undefined || number === null || String(number).trim() === '' ? '' : ` #${number}`
      // The agent label makes each item+agent tab distinct, so focus-or-reuse
      // keys on it: codex and claude on the same PR are separate tabs, and
      // re-launching the same agent focuses its own tab instead of duplicating.
      windowTitle = `Triage Desk: ${scenarioTitle(scenario)} — ${repo}${suffix} [${agent.label}]`
    } else {
      if (repo) {
        ;({ cwd: clonePath, cloneMissing } = await resolveClone(repo))
      } else {
        clonePath = await workspaceDirectory()
      }
      windowTitle = `Triage Desk: ${scenarioTitle(scenario)} (${count}) [${agent.label}]`
    }
    // A multi-repo section launch runs in the workspace, as does a missing clone.
    const cwdMode = repo !== '' && !cloneMissing ? 'clone' : 'workspace'
    if (signal !== undefined && signal.aborted === true) {
      throw new LaunchError('aborted', 'the launch was cancelled')
    }
    // Native draft support (Claude Code --prefill) opens the agent with the
    // prompt already in its composer. Other agents get it typed into their
    // input box by the paste wrapper when it can run here, else via the
    // clipboard; `delivery.pasteBlocked` says why paste was not used.
    // draftCommandForStatus decides when the draft may be used (Windows: an
    // .exe that is not a known shim).
    const windows = platform === 'win32'
    const draftCommand = draftCommandForStatus(agent, status, platform)
    let mode = 'clipboard'
    let pasteBlocked = null
    let python = null
    if (draftCommand !== null) {
      mode = 'draft'
    } else if (launcherSettings.promptDelivery === 'paste') {
      const support = await detectPasteSupport().catch(() => ({ available: false, reason: 'python-missing', python: null }))
      if (support.available) {
        mode = 'paste'
        python = support.python
      } else {
        pasteBlocked = support.reason
      }
    }
    // Best effort and never throws; this launch's own directory is too new to qualify.
    void cleanupStaleTempDirs()
    const environment = forgeEnvironment(renderedForges(rendered), body)
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'triage-desk-'))
    let opened
    try {
      if (mode === 'clipboard') {
        await copyToClipboard(prompt)
      } else {
        // Keep the prompt on the clipboard too: it is the fallback when an
        // older agent build lacks the draft flag or the paste cannot be typed.
        await copyToClipboard(prompt).catch(() => undefined)
      }
      const launcherFile = path.join(tempDir, windows ? 'launch.ps1' : 'launch.command')
      let script
      if (mode === 'paste') {
        const promptFile = path.join(tempDir, 'prompt.txt')
        const wrapperFile = path.join(tempDir, windows ? 'paste-host.cs' : 'paste-wrapper.py')
        await fs.writeFile(promptFile, sanitizePastePrompt(prompt), 'utf8')
        await fs.writeFile(wrapperFile, windows ? PASTE_WRAPPER_CS : PASTE_WRAPPER_PY, 'utf8')
        script = windows
          ? buildWindowsPasteLauncherScript({ cwd: clonePath, title: windowTitle, bareCommand: bareCommand(), wrapperFile, promptFile, environment })
          : buildPasteLauncherScript({
              cwd: clonePath,
              title: windowTitle,
              bareCommand: bareCommand(),
              python,
              wrapperFile,
              promptFile,
              binDir,
              platform,
              environment,
            })
      } else if (windows && mode === 'draft') {
        const promptFile = path.join(tempDir, 'prompt.txt')
        await fs.writeFile(promptFile, prompt, 'utf8')
        script = buildWindowsDraftLauncherScript({
          cwd: clonePath,
          title: windowTitle,
          agentCommand: draftCommand,
          promptFile,
          draftFlag: agent.draftFlag,
          environment,
        })
      } else if (windows) {
        script = buildWindowsClipboardLauncherScript({ cwd: clonePath, title: windowTitle, bareCommand: bareCommand(), environment })
      } else if (mode === 'draft') {
        const command = buildDraftCommand(draftCommand, prompt, agent.draftFlag)
        script = buildDraftLauncherScript({ cwd: clonePath, title: windowTitle, command, binDir, platform, environment })
      } else {
        script = buildClipboardLauncherScript({
          cwd: clonePath,
          title: windowTitle,
          bareCommand: bareCommand(),
          binDir,
          platform,
          environment,
        })
      }
      await writeLauncherScript(launcherFile, script)
      if (signal !== undefined && signal.aborted === true) throw new LaunchError('aborted', 'the launch was cancelled')
      // Focusing a previous tab does not deliver the text from the editor.
      const reuse = body.draft === undefined && rendered.scope === 'item'
      opened = await openTerminal(launcherFile, windowTitle, signal, launcherSettings.terminal, reuse)
      // iTerm2 and Ghostty plans run `activate` in their own AppleScript, so
      // only nudge Terminal.app forward when the launcher actually used it;
      // `open -a Terminal` with no file would otherwise pop an empty window.
      if (platform === 'darwin' && opened?.terminal?.id === 'terminal') {
        // Terminal can start without being brought to the current Space;
        // activate the already-running app (no new window is created). It
        // runs in the host cwd: the launcher may already have removed tempDir.
        await runProcess(['/usr/bin/open', '-a', 'Terminal'], { timeoutMs: 5000, signal }).catch(
          () => undefined,
        )
      }
    } catch (error) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
      if (error instanceof LaunchError) throw error
      throw new LaunchError('open-failed', String((error && error.message) || error))
    }
    safeLog('info', 'launched %s (%s) for %s in %s (%s)', agent.id, scenario.id, repo || 'multiple repos', clonePath, mode)
    return {
      ok: true,
      mode,
      agent: { id: agent.id, label: agent.label },
      scenario: { id: scenario.id, label: scenarioTitle(scenario) },
      repo,
      cwd: clonePath,
      cloneMissing,
      cwdMode,
      count,
      trimmed,
      // Which terminal opened (`fallback` when the chosen one is not installed)
      // and, for clipboard mode, why the prompt was not typed in.
      terminal: opened?.terminal || null,
      delivery: { mode, pasteBlocked, platform },
      launchedAt: new Date().toISOString(),
    }
  }

  const openLoginTerminal = async (gh) => {
    const cwd = await workspaceDirectory()
    const windows = platform === 'win32'
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'triage-desk-login-'))
    const launcherFile = path.join(tempDir, windows ? 'login.ps1' : 'login.command')
    try {
      const script = windows
        ? buildWindowsLoginLauncherScript({ cwd, ghCommand: gh })
        : buildLoginLauncherScript({ cwd, ghCommand: gh, platform })
      await writeLauncherScript(launcherFile, script)
      const opened = await openTerminal(launcherFile, 'Triage Desk: GitHub login', undefined, launcherSettings.terminal)
      if (platform === 'darwin' && opened?.terminal?.id === 'terminal') {
        await runProcess(['/usr/bin/open', '-a', 'Terminal'], { timeoutMs: 5000 }).catch(
          () => undefined,
        )
      }
    } catch (error) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    return tempDir
  }

  return { cleanupStaleTempDirs, renderScenarioPrompt, launchForItem, openLoginTerminal }
}
