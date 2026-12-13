/**
 * Triage Desk — Host half.
 *
 * Collects a triage snapshot of GitHub, through the signed-in `gh` CLI, and of
 * GitCode, through its API with the user's token, serves it to the plugin's
 * Client half over the exact routes `/triage-desk/snapshot` and
 * `/triage-desk/config`, exposes the snapshot to the agent as the
 * `triage_desk` tool, and opens a visible Terminal window with a coding agent
 * for a chosen row through `/triage-desk/launch`.
 *
 * Nothing user-specific is baked in: the organization is auto-detected from the
 * signed-in account until the user sets one in the panel's settings form, the
 * agent list and clone directories live in the row config, and local clones are
 * discovered from the configured base directories.
 *
 * No `@deepseek-ai/*` imports: a linked local bundle cannot resolve them, so
 * everything goes through Cordis context services and Node builtins.
 */

import { promises as fs } from 'node:fs'
import os from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { SECTION_IDS } from './classify.js'
import { systemClock } from './forges/contract.js'
import { githubForge } from './forges/github/index.js'
import { checkGitcodeConnection } from './forges/gitcode/connection.js'
import { lookupGitcodeCredential } from './forges/gitcode/credential.js'
import { createFetchTransport } from './forges/gitcode/http.js'
import { GITCODE_SECTIONS, createGitcodeAccount, gitcodeForge } from './forges/gitcode/index.js'
import { normalizeSettings, REFRESH_SECONDS } from './settings.js'
import {
  DEFAULT_CLONE_DIRS,
  FORGE_LAUNCH,
  MAX_AGENTS,
  MAX_CLONE_DIRS,
  MAX_RENDERED_PROMPT,
  MAX_REPO_PATHS,
  MAX_SCENARIO_TEMPLATE,
  MAX_SCENARIOS,
  chooseCloneRepo,
  expandHome,
  normalizeLauncherConfig,
  readSshHostAliases,
  sshRepositoryScan,
  configuredSshHosts,
  SSH_ALIAS,
  parseRepoKey,
  scenarioTitle,
} from './launcher.js'
import { createAgents, probeRemoteHost } from './host/agents.js'
import { createClones } from './host/clones.js'
import { mergeSavedConfig, publicConfig, sanitizePatch } from './host/config.js'
import { BadRequest, LaunchError, errorMessage, launchErrorStatus } from './host/errors.js'
import { createGh } from './host/gh.js'
import { CONFIG_BODY_LIMIT, readJsonBody, readLaunchBody, readFindCommands, sendJson, jsonResponse } from './host/http.js'
import { createLaunch } from './host/launch.js'
import { createProcesses, loginShellFor } from './host/processes.js'
import { createSnapshotStore } from './host/snapshot.js'
import { formatToolText } from './host/tool-text.js'

export { createSnapshotCache, hasTransientWarnings, shouldCacheSnapshot } from './host/snapshot-cache.js'

const SNAPSHOT_PATH = '/triage-desk/snapshot'
const CONFIG_PATH = '/triage-desk/config'
const LAUNCH_PATH = '/triage-desk/launch'
const PROMPT_PATH = '/triage-desk/prompt'
/** The forges agents launch from, as the tool names them ("GitHub or GitCode"). */
const LAUNCH_LABELS = FORGE_LAUNCH.map((forge) => forge.label).join(' or ')
const AGENTS_FIND_PATH = '/triage-desk/agents/find'
const CLONES_PATH = '/triage-desk/clones'
const GITCODE_CONNECTION_PATH = '/triage-desk/connections/gitcode'

export const name = 'triage-desk'
export const inject = ['webServer', 'connection', 'subprocess', 'tools', 'systemPrompt']

/* -------------------------------------------------------------------------- */
/* Plugin                                                                     */
/* -------------------------------------------------------------------------- */

export function apply(ctx, config = {}) {
  const platform = process.platform
  const log = ctx.logger('triage-desk')
  /**
   * Logging that never throws. A request that awaited a host service (e.g.
   * configEditor.edit, which settles only after the loader applied the saved
   * config, or restarted this plugin when it could not) may finish in a
   * disposed context, where ctx-bound services throw; a log line must never
   * turn a completed operation into a reported failure.
   */
  const safeLog = (level, ...args) => {
    try {
      log[level](...args)
    } catch {
      // the context that owned this logger is gone
    }
  }
  let lastSaveError = null

  /*
   * The GitCode account outlives settings saves: its credential (looked up
   * at start and by Settings' "Check again", never saved), its request
   * budget and its connection state. The lookup runs the login-shell or
   * PowerShell probe through the current wiring's process runner.
   */
  const gitcodeTransport = createFetchTransport()
  const gitcodeAccount = createGitcodeAccount({
    clock: systemClock,
    lookup: () => lookupGitcodeCredential({
      env: process.env,
      platform,
      runProcess: (argv, options) => host.runProcess(argv, options),
      readFile: (file) => fs.readFile(file, 'utf8'),
      homedir: os.homedir(),
      shell: loginShellFor(platform),
    }),
  })
  const checkGitcode = (refresh) => checkGitcodeConnection({ account: gitcodeAccount, transport: gitcodeTransport, clock: systemClock, refresh })

  /* ------------------------------------------------------------------ wiring */

  /**
   * The part over `settings`: processes, gh discovery and the snapshot store
   * over the forges. `previous` is the part it replaces: a forge whose inputs
   * are unchanged keeps its adapter and cached read there (a save that only
   * changes the shared rules re-classifies without a request), and its
   * snapshot stays the stale fallback until the new store has built one.
   */
  const wireGithub = (settings, previous) => {
    // gh's block: resolveGh rewrites its ghCommand, which the adapter reads.
    const github = settings.forges.github
    const processes = createProcesses({ ctx, settings: github, platform })
    const gh = createGh({ settings: github, platform, findExecutable: processes.findExecutable, runProcess: processes.runProcess })
    // The service is looked up per call, so a call from a disposed context
    // fails like one (a transient snapshot) instead of using a stale service.
    const transport = { spawn: (spec) => ctx.subprocess.spawn(spec) }
    const forges = [
      githubForge({ settings, transport, clock: systemClock, prepare: gh.resolveGh }),
      gitcodeForge({ settings, transport: gitcodeTransport, clock: systemClock, account: gitcodeAccount }),
    ]
    const snapshots = createSnapshotStore({ forges, settings, log: safeLog, previous })
    return { settings, ...processes, ...gh, ...snapshots }
  }

  /**
   * Everything that depends on the saved config: the normalized settings and
   * the `host/` factories over them, merged into one object (their exports do
   * not overlap). `previous` is the wiring a save replaces: a part whose
   * inputs are unchanged is kept with its caches, so a save that leaves the
   * GitHub settings alone keeps the cached snapshot and spends no quota.
   */
  const wire = (raw, previous) => {
    const settings = normalizeSettings(raw)
    const launcherSettings = normalizeLauncherConfig(raw)
    if (launcherSettings.invalidAgents.length > 0) {
      safeLog(
        'warn',
        'ignoring %d saved agent(s) whose command breaks the prompt rule: %s',
        launcherSettings.invalidAgents.length,
        launcherSettings.invalidAgents.map((agent) => agent.id).join(', '),
      )
    }
    // Cloned before resolveGh rewrites GitHub's ghCommand, so the next save
    // compares saved values with saved values.
    const inputs = { settings: structuredClone(settings), launcherSettings }
    const same = (pick) => previous !== undefined && isDeepStrictEqual(pick(previous.inputs), pick(inputs))
    const keepGithub = same((input) => input.settings)
    const github = keepGithub ? previous.parts.github : wireGithub(settings, previous === undefined ? undefined : previous.parts.github)
    const agents =
      keepGithub && same((input) => input.launcherSettings.agents)
        ? previous.parts.agents
        : createAgents({
            launcherSettings,
            platform,
            locateExecutables: github.locateExecutables,
            isExecutableFile: github.isExecutableFile,
          })
    const clones =
      keepGithub && same((input) => [input.launcherSettings.cloneDirs, input.launcherSettings.repoPaths])
        ? previous.parts.clones
        : createClones({ ctx, settings: github.settings.forges.github, launcherSettings })
    const launch = createLaunch({
      launcherSettings,
      platform,
      log: safeLog,
      findSnapshotEntry: github.findSnapshotEntry,
      runProcess: github.runProcess,
      copyToClipboard: github.copyToClipboard,
      openTerminal: github.openTerminal,
      detectPasteSupport: github.detectPasteSupport,
      detectAgents: agents.detectAgents,
      isExecutableFile: github.isExecutableFile,
      resolveClone: clones.resolveClone,
      workspaceDirectory: clones.workspaceDirectory,
    })
    if (previous !== undefined && !keepGithub) previous.cache.retire()
    return { inputs, parts: { github, agents, clones }, launcherSettings, ...github, ...agents, ...clones, ...launch }
  }
  let host = wire(config)
  // The first token lookup starts now; a build plans GitCode once it ends (its forge's `ready`).
  void gitcodeAccount.ready()

  /**
   * Saved settings are applied to this running instance. Restarting it would
   * unregister the `triage_desk` tool and the routes until the plugin is back,
   * and an agent calling the tool meanwhile gets `unknown tool "triage_desk"`.
   * configEditor.edit ends in the loader's `fiber.update(config, true)`, which
   * runs only this fiber's `internal/update` listeners, as
   * `(resolvedConfig, next)`, in a waterfall around the restart; a listener
   * that returns without calling `next()` keeps the instance. Verified against
   * the cordis DSH bundles (@deepseek-ai/cordis 4.1.0: `src/fiber.ts`
   * Fiber.update(), the per-fiber hook in `src/events.ts`). A config that
   * cannot be wired falls back to the restart, which reports the failure
   * through the fiber. Routes and the tool take the wiring once per request, so a request
   * in flight finishes on the wiring it started with.
   */
  ctx.on('internal/update', (nextConfig, next) => {
    try {
      host = wire(nextConfig, host)
    } catch (error) {
      safeLog('warn', 'saved settings could not be applied live, restarting: %s', errorMessage(error))
      return next()
    }
    safeLog('info', 'settings applied without a restart')
  })

  /* ------------------------------------------------------------------ routes */

  const configEntry = () => {
    try {
      return ctx.fiber && ctx.fiber.entry ? ctx.fiber.entry : null
    } catch {
      return null
    }
  }

  const configEditor = () => {
    try {
      const editor = ctx.get('configEditor')
      return editor !== undefined && editor !== null ? editor : null
    } catch {
      return null
    }
  }

  const editable = () => {
    const editor = configEditor()
    const entry = configEntry()
    if (editor === null || entry === null) return false
    try {
      return typeof editor.entries === 'function' && editor.entries().includes(entry)
    } catch {
      return false
    }
  }

  /**
   * The status refusing a route request, or undefined to serve it. DSH 0.2.3
   * and later admit a request in the web server before the route runs and pass
   * its Peer; 0.2.2 passes none for an HTTP request, so the route asks
   * `connection` itself. Either way only a Peer serves the request: any other
   * argument or answer is refused.
   */
  const rejectionOf = (request, peer) => {
    if (peer?.principal !== undefined) return undefined
    const admission = ctx.connection.admit(request)
    return admission.peer === undefined ? admission.rejection ?? 403 : undefined
  }

  /**
   * Registers an exact host route. Every route gets the same connection fence
   * and a 405 with an `allow` header for other methods before `handler` runs.
   * `handler(req, res, wiring)` gets the wiring current when the request
   * started and reads nothing else from `host`.
   */
  const route = (routePath, methods, label, handler) =>
    ctx.effect(
      () =>
        ctx.webServer.register({
          kind: 'exact',
          path: routePath,
          handler: async (req, res, peer) => {
            const rejection = rejectionOf(req, peer)
            if (rejection !== undefined) {
              res.statusCode = rejection
              res.end()
              return
            }
            if (!methods.includes(req.method)) {
              res.statusCode = 405
              res.setHeader('allow', methods.join(', '))
              res.end()
              return
            }
            await handler(req, res, host)
          },
        }),
      label,
    )

  /** A LaunchError as a JSON error response; `data` adds its structured fields. */
  const sendLaunchError = (res, error, fallbackStatus, { data = true } = {}) => {
    sendJson(res, launchErrorStatus(error.code, fallbackStatus), {
      ok: false,
      error: { code: error.code, message: error.message, ...(data ? error.data : {}) },
    })
  }

  /** Picker failures: a LaunchError keeps its code, anything else is `pick-failed`. */
  const sendPickError = (res, error) => {
    const code = error instanceof LaunchError ? error.code : 'pick-failed'
    sendJson(res, launchErrorStatus(code, 500), { ok: false, error: { code, message: errorMessage(error) } })
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: SNAPSHOT_PATH,
        resource: async (request, peer) => {
          const { cache, settings } = host
          const rejection = rejectionOf({ headers: request.headers }, peer)
          if (rejection !== undefined) return new Response(null, { status: rejection })
          let force = false
          try {
            force = new URL(request.url).searchParams.get('refresh') === '1'
          } catch {
            force = false
          }
          try {
            return jsonResponse(200, await cache.read(force))
          } catch (error) {
            safeLog('warn', 'snapshot route failed: %s', errorMessage(error))
            return jsonResponse(200, {
              ok: false,
              status: 'error',
              generatedAt: new Date().toISOString(),
              sources: [],
              orgs: settings.forges.github.orgs,
              org: '',
              user: null,
              counts: { total: 0 },
              sections: [],
              warnings: [],
              error: { code: 'internal', message: 'snapshot build failed' },
            })
          }
        },
      }),
    'triage-desk: GET /triage-desk/snapshot',
  )

  const saveConfig = async (patch) => {
    const editor = configEditor()
    const entry = configEntry()
    if (editor === null || entry === null) {
      throw new Error('configuration cannot be saved in this profile')
    }
    await editor.edit(entry, (current) => mergeSavedConfig(current, patch))
    lastSaveError = null
  }

  route(CONFIG_PATH, ['GET', 'POST'], 'triage-desk: GET/POST /triage-desk/config', async (
    req,
    res,
    { settings, launcherSettings, lastSnapshot, detectAgents, detectTerminals, detectPasteSupport },
  ) => {
    if (req.method === 'GET') {
      // Agents, terminals and paste support are independent probes of this
      // machine; each failure only leaves its part of the response empty.
      const [detected, terminals, promptPaste, sshHosts] = await Promise.all([
        detectAgents().catch((error) => {
          safeLog('warn', 'agent detection failed: %s', errorMessage(error))
          return {}
        }),
        detectTerminals().catch((error) => {
          safeLog('warn', 'terminal detection failed: %s', errorMessage(error))
          return null
        }),
        detectPasteSupport().catch((error) => {
          safeLog('warn', 'paste support check failed: %s', errorMessage(error))
          return null
        }),
        configuredSshHosts().catch(() => []),
      ])
      const snapshot = lastSnapshot()
      const runtime = {
        sources: snapshot !== null && Array.isArray(snapshot.sources) ? snapshot.sources : [],
        editable: editable(),
      }
      sendJson(res, 200, {
        ok: true,
        config: publicConfig(settings, runtime, launcherSettings, detected, { terminals, promptPaste, platform, sshHosts }),
        saveError: lastSaveError,
        limits: {
          refreshSeconds: REFRESH_SECONDS,
          agents: MAX_AGENTS,
          cloneDirs: MAX_CLONE_DIRS,
          repoPaths: MAX_REPO_PATHS,
          scenarios: MAX_SCENARIOS,
          scenarioTemplate: MAX_SCENARIO_TEMPLATE,
          prompt: MAX_RENDERED_PROMPT,
        },
      })
      return
    }
    let patch
    try {
      patch = sanitizePatch(await readJsonBody(req, CONFIG_BODY_LIMIT), launcherSettings)
    } catch (error) {
      // An agent that fails validation names itself so the client can flag
      // its row: { code: 'invalid-agent', agent, message }.
      const detail = error instanceof BadRequest && error.data !== null ? error.data : { code: 'invalid-config' }
      sendJson(res, 400, { ok: false, error: { ...detail, message: error.message } })
      return
    }
    if (!editable()) {
      sendJson(res, 409, {
        ok: false,
        error: { code: 'not-editable', message: 'configuration cannot be saved in this profile' },
      })
      return
    }
    // Answer only once edit() settled, i.e. the `internal/update` listener applied the config.
    let failure = null
    try {
      await saveConfig(patch)
    } catch (error) {
      failure = errorMessage(error)
    }
    if (failure === null) {
      sendJson(res, 200, { ok: true, saved: patch })
      return
    }
    lastSaveError = { message: failure, at: new Date().toISOString() }
    safeLog('warn', 'settings save failed: %s', failure)
    sendJson(res, 500, { ok: false, error: { code: 'save-failed', message: failure } })
  })

  route(LAUNCH_PATH, ['POST'], 'triage-desk: POST /triage-desk/launch', async (req, res, { launchForItem }) => {
    let body
    try {
      body = await readLaunchBody(req, MAX_RENDERED_PROMPT)
    } catch (error) {
      sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: error.message } })
      return
    }
    try {
      const result = await launchForItem(body)
      sendJson(res, 200, result)
    } catch (error) {
      if (error instanceof LaunchError) {
        sendLaunchError(res, error, 400)
        return
      }
      safeLog('warn', 'launch failed: %s', errorMessage(error))
      sendJson(res, 500, { ok: false, error: { code: 'internal', message: 'the terminal could not be opened' } })
    }
  })

  route(PROMPT_PATH, ['POST'], 'triage-desk: POST /triage-desk/prompt', async (req, res, { renderScenarioPrompt }) => {
    let body
    try {
      body = await readJsonBody(req)
    } catch (error) {
      sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: error.message } })
      return
    }
    try {
      const rendered = renderScenarioPrompt(body)
      sendJson(res, 200, {
        ok: true,
        prompt: rendered.prompt,
        scenario: { id: rendered.scenario.id, label: scenarioTitle(rendered.scenario) },
        count: rendered.count,
        trimmed: rendered.trimmed,
      })
    } catch (error) {
      if (error instanceof LaunchError) {
        sendLaunchError(res, error, 400)
        return
      }
      safeLog('warn', 'prompt failed: %s', errorMessage(error))
      sendJson(res, 500, { ok: false, error: { code: 'internal', message: 'the prompt could not be rendered' } })
    }
  })

  route(AGENTS_FIND_PATH, ['POST'], 'triage-desk: POST /triage-desk/agents/find', async (req, res, { discoverAgents }) => {
    // Optional body { commands }: found agents sharing an executable with
    // one of these (already configured) commands are left out.
    let commands
    try {
      commands = await readFindCommands(req)
    } catch (error) {
      // Any other failure (a body that breaks off: a socket error) is answered
      // too, never left to reject the handler; its cause is logged, not sent.
      let message = error.message
      if (!(error instanceof BadRequest)) {
        safeLog('warn', 'agent discovery request could not be read: %s', errorMessage(error))
        message = 'the request body could not be read'
      }
      sendJson(res, 400, { ok: false, error: { code: 'bad-request', message } })
      return
    }
    try {
      const result = await discoverAgents(commands)
      sendJson(res, 200, { ok: true, found: result.found, checked: result.checked })
    } catch (error) {
      if (error instanceof LaunchError) {
        sendLaunchError(res, error, 500, { data: false })
        return
      }
      safeLog('warn', 'agent discovery failed: %s', errorMessage(error))
      sendJson(res, 500, { ok: false, error: { code: 'scan-failed', message: 'agent discovery failed' } })
    }
  })

  route('/triage-desk/ssh/check', ['POST'], 'triage-desk: check SSH host', async (req, res, { runProcess }) => {
    let body
    try { body = await readJsonBody(req) } catch (error) {
      return sendJson(res, 400, { ok: false, error: { message: error.message } })
    }
    if (typeof body?.alias !== 'string' || !SSH_ALIAS.test(body.alias)) {
      return sendJson(res, 400, { ok: false, error: { message: 'Enter a literal SSH host alias' } })
    }
    // `forges`: the forges whose credential the client wants checked (those in use);
    // `credentials` says whether the host has each, never a value.
    const wanted = Array.isArray(body.forges) ? FORGE_LAUNCH.filter((forge) => body.forges.includes(forge.id)) : []
    try {
      const { agents, credentials } = await probeRemoteHost(body.alias, runProcess, wanted)
      sendJson(res, 200, { ok: true, agents, credentials })
    } catch (error) {
      sendJson(res, 502, { ok: false, error: { message: errorMessage(error).slice(0, 500) } })
    }
  })

  route(CLONES_PATH, ['GET'], 'triage-desk: GET /triage-desk/clones', async (req, res, { launcherSettings, scanLocalClones, runProcess }) => {
    const query = new URL(req.url, 'http://127.0.0.1').searchParams
    const force = query.get('refresh') === '1'
    try {
      if (query.has('sshAlias')) {
        const server = launcherSettings.sshServers.find((entry) => entry.alias === query.get('sshAlias'))
        if (!server) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-destination', message: 'choose a saved SSH destination' } })
          return
        }
        const result = await runProcess(sshRepositoryScan(server), { timeoutMs: 30_000 })
        if (result.code !== 0 || result.timedOut) throw new Error('remote repository scan failed')
        const clones = []
        // `<repository key>\t<path>` per working copy and remote (ssh-repositories.sh).
        for (const line of new Set(result.stdout.split('\n'))) {
          const [repo, path] = line.split('\t')
          if (parseRepoKey(repo) !== null && path?.startsWith('/')) clones.push({ repo, path })
        }
        sendJson(res, 200, { ok: true, clones })
        return
      }
      const scan = await scanLocalClones(force)
      const roots = Array.isArray(scan.roots) ? scan.roots : []
      const dirs = roots.map((dir) => {
        const expanded = expandHome(dir)
        const missing = scan.skipped.some((entry) => entry.path === expanded)
        return { path: expanded, exists: !missing }
      })
      sendJson(res, 200, {
        ok: true,
        dirs,
        defaultDirs: DEFAULT_CLONE_DIRS,
        clones: scan.clones,
        skipped: scan.skipped,
        scanned: scan.visited,
        overrides: launcherSettings.repoPaths,
      })
    } catch (error) {
      safeLog('warn', 'clone scan failed: %s', errorMessage(error))
      sendJson(res, 500, { ok: false, error: { code: 'scan-failed', message: 'clone scan failed' } })
    }
  })

  route('/triage-desk/pick-directory', ['POST'], 'triage-desk: POST /triage-desk/pick-directory', async (req, res, { pickDirectoryPath }) => {
    try {
      const selected = await pickDirectoryPath()
      sendJson(res, 200, { ok: true, path: selected })
    } catch (error) {
      sendPickError(res, error)
    }
  })

  route('/triage-desk/pick-clone', ['POST'], 'triage-desk: POST /triage-desk/pick-clone', async (
    req,
    res,
    { pickDirectoryPath, isDirectory, resolveGit, runProcess },
  ) => {
    try {
      const selected = await pickDirectoryPath()
      if (selected === null) {
        sendJson(res, 200, { ok: true, path: null, repo: null })
        return
      }
      if (!(await isDirectory(selected))) {
        throw new LaunchError('bad-path', 'the selected path is not a directory')
      }
      const git = await resolveGit()
      // Every remote, not only origin: `git config --get-regexp` prints
      // `remote.<name>.url <url>` per line in config order (verified with
      // git 2.56; `--local` reads the repository config, including a
      // linked worktree's common config). chooseCloneRepo prefers
      // upstream, then origin, then the first remote of a known forge, and
      // answers its repository key.
      const listed = await runProcess(
        [git, '-C', selected, 'config', '--local', '--get-regexp', '^remote\\..*\\.url$'],
        { cwd: selected, timeoutMs: 8000 },
      )
      const remotes = []
      if (listed.code === 0) {
        for (const line of listed.stdout.split('\n')) {
          const match = line.trim().match(/^remote\.(.+)\.url\s+(.+)$/)
          if (match) remotes.push({ name: match[1], url: match[2].trim() })
        }
      }
      const repo = chooseCloneRepo(remotes, await readSshHostAliases())
      if (repo === null) {
        throw new LaunchError('not-a-github-clone', 'the selected folder has no remote of a known forge')
      }
      sendJson(res, 200, { ok: true, path: selected, repo })
    } catch (error) {
      sendPickError(res, error)
    }
  })

  /*
   * GitCode's connection card: GET answers the last known state (checking
   * once when there is none), POST ("Check again") looks the token up again
   * and checks it. Neither answer carries the token, only where it came from.
   * `sections` are the ones the adapter fills (`capabilities.sections`),
   * which the card lists.
   */
  route(GITCODE_CONNECTION_PATH, ['GET', 'POST'], 'triage-desk: GET/POST /triage-desk/connections/gitcode', async (req, res) => {
    try {
      await gitcodeAccount.ready()
      const known = req.method === 'GET' ? gitcodeAccount.status() : null
      sendJson(res, 200, { ok: true, connection: known || await checkGitcode(req.method === 'POST'), sections: GITCODE_SECTIONS })
    } catch (error) {
      safeLog('warn', 'GitCode connection check failed: %s', errorMessage(error))
      sendJson(res, 500, { ok: false, error: { code: 'check-failed', message: 'the GitCode connection could not be checked' } })
    }
  })

  route('/triage-desk/auth', ['GET'], 'triage-desk: GET /triage-desk/auth', async (req, res, { readGhAuth }) => {
    try {
      sendJson(res, 200, { ok: true, auth: await readGhAuth() })
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: { code: 'auth-check-failed', message: errorMessage(error) },
      })
    }
  })

  route('/triage-desk/auth/login', ['POST'], 'triage-desk: POST /triage-desk/auth/login', async (req, res, { readGhAuth, openLoginTerminal }) => {
    try {
      const auth = await readGhAuth()
      if (auth.available === false) {
        sendJson(res, 400, {
          ok: false,
          error: {
            code: 'gh-missing',
            message: 'GitHub CLI (gh) is not installed. Install it with "brew install gh" or from https://cli.github.com/.',
            install: auth.install,
          },
        })
        return
      }
      if (auth.authenticated === true) {
        sendJson(res, 200, { ok: true, already: true, auth })
        return
      }
      await openLoginTerminal(auth.path)
      sendJson(res, 200, { ok: true, already: false, auth })
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: { code: 'login-failed', message: errorMessage(error) },
      })
    }
  })

  ctx.tools.register({
    name: 'triage_desk',
    description:
      "Read the user's attention inbox across personal repositories and organizations on GitHub and, when "
      + 'connected, GitCode: pull requests waiting for their review or re-review, their own pull '
      + 'requests that are ready to merge, pull requests and mentions needing an answer, failing CI, issues '
      + 'assigned to them, and freshly opened unassigned issues in their GitHub repositories. Call this before answering '
      + 'questions like "what needs my attention", "what should I review", "can I merge", or '
      + '"what is waiting on me". '
      + `Use action "launch" when explicitly asked to open a terminal or coding agent for a ${LAUNCH_LABELS} pull request or issue. `
      + 'Use target "terminal" for a plain interactive shell. For a coding agent, omit target and optionally provide its agent id. '
      + 'Both open in the local working copy when available, otherwise in the workspace.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['report', 'launch'],
          description: 'What to do: build the triage report (default) or open a terminal for one URL.',
        },
        url: { type: 'string', description: `Required with action "launch": the ${LAUNCH_LABELS} pull request or issue URL.` },
        target: { type: 'string', enum: ['terminal'], description: 'Set for a plain terminal without a coding agent.' },
        agent: {
          type: 'string',
          description: 'Optional with action "launch": the configured agent id; the default agent is used otherwise.',
        },
        refresh: { type: 'boolean', description: 'Bypass the cache and rebuild the snapshot now.' },
        sections: {
          type: 'array',
          items: { type: 'string', enum: SECTION_IDS },
          description: 'Limit the report to these sections.',
        },
      },
      additionalProperties: false,
    },
    timeoutMs: 60_000,
    output: {
      schema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          generatedAt: { type: 'string' },
          counts: { type: 'object' },
          launched: { type: 'object' },
        },
        required: ['text'],
        additionalProperties: true,
      },
      render: (_args, value) => [
        { type: 'text', text: value && typeof value.text === 'string' ? value.text : JSON.stringify(value) },
      ],
    },
    async execute(args, exec) {
      const { launchForItem, cache } = host
      const input = args !== null && typeof args === 'object' ? args : {}
      const signal = exec !== null && exec !== undefined && exec.signal !== undefined ? exec.signal : undefined
      if (input.action !== undefined && input.action !== 'report' && input.action !== 'launch') {
        throw new Error('action must be "report" or "launch"')
      }
      if (input.action === 'launch') {
        if (typeof input.url !== 'string' || input.url.trim() === '') {
          throw new Error('url is required when action is "launch"')
        }
        if (input.agent !== undefined && typeof input.agent !== 'string') {
          throw new Error('agent must be a string')
        }
        try {
          // launchForItem reads the row context from the cached snapshot itself.
          const result = await launchForItem({ url: input.url, agent: input.agent, target: input.target }, signal)
          if (result.mode === 'shell') {
            return { text: `Opened ${result.terminal?.label || 'terminal'} at ${result.cwd} for ${result.repo}.`, launched: result }
          }
          const where = `Opened ${result.agent.label}${result.terminal ? ' in ' + result.terminal.label : ''} at ${result.cwd} for ${result.repo}`
          const prefix =
            result.mode === 'draft'
              ? `${where}; the prompt is pre-filled in the agent and has not been sent.`
              : result.mode === 'paste'
                ? `${where}; the prompt is typed into the agent's input box and has not been sent.`
                : `${where}; the prompt is on the clipboard and has not been sent.`
          return {
            text:
              prefix +
              (result.cloneMissing
                ? ` No local clone of ${result.repo} was found, so the workspace was used instead.`
                : ''),
            launched: result,
          }
        } catch (error) {
          if (error instanceof LaunchError) throw new Error(`${error.code}: ${error.message}`)
          throw error
        }
      }
      if (input.refresh !== undefined && typeof input.refresh !== 'boolean') {
        throw new Error('refresh must be a boolean')
      }
      if (input.sections !== undefined && !Array.isArray(input.sections)) {
        throw new Error('sections must be an array of section ids')
      }
      const snapshot = await cache.read(input.refresh === true, exec && exec.signal)
      const wanted = Array.isArray(input.sections) ? new Set(input.sections) : null
      return {
        text: formatToolText(snapshot, wanted),
        generatedAt: snapshot.generatedAt || null,
        counts: snapshot.counts || {},
        status: snapshot.status,
      }
    },
  })

  ctx.systemPrompt.section({
    name: 'triage-desk',
    order: 4000,
    text:
      'The user has the Triage Desk plugin: an attention inbox across personal and organization sources on GitHub '
      + 'and, when connected, GitCode (AtomGit). When they ask what needs their attention on GitHub or GitCode, '
      + 'what to review or re-review, or what they can merge, call '
      + 'triage_desk before answering and summarize the result in their language. '
      + 'When they explicitly ask to open a terminal or an agent on a pull request or issue, call triage_desk with '
      + 'action "launch" and that URL. Set target "terminal" for a plain shell. Never launch on your own initiative.',
  })

  // Clean launcher scratch directories left by previous launches.
  void host.cleanupStaleTempDirs()

  const github = host.settings.forges.github
  safeLog(
    'info',
    'ready (organizations: %s; personal: %s)',
    github.orgs.length > 0 ? github.orgs.join(', ') : 'auto-detect all',
    github.includePersonal ? 'on' : 'off',
  )
}
