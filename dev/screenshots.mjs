/**
 * Renders the README screenshots in `docs/screenshots/` from the fixtures in
 * this file: the real client bundle runs with React in headless Chrome, and
 * every route it calls is answered from these fixtures in the page itself, so
 * no host, network or account is involved. People, organizations,
 * repositories, the SSH host and folders are invented.
 *
 * Run explicitly with `npm run screenshots` (not part of `npm run check`).
 * `CHROME` names the Chrome or Chromium binary when none is found on PATH;
 * `CHROME_NO_SANDBOX=1` starts it without its sandbox where the OS refuses
 * one (it only opens the local pages this script writes). Pass shot names
 * (`inbox reviews connections`) to render only those.
 */
/* global WebSocket */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildScenarioPrompt, defaultScenarios, scenarioTitle, SSH_AGENTS } from '../launcher.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const outDir = path.join(root, 'docs', 'screenshots')
const WIDTH = 960
const SCALE = 2

/* ------------------------------------------------------------------ fixtures */

const github = (repo, number, kind = 'pull') => ({
  id: repo + '#' + number, forge: 'github', repo, number, kind,
  url: 'https://github.com/' + repo + (kind === 'issue' ? '/issues/' : '/pull/') + number,
})
const gitcode = (repo, number, kind = 'pull') => ({
  id: 'gitcode:' + (kind === 'issue' ? 'issue' : 'pr') + ':' + repo + '#' + number, forge: 'gitcode', repo, number, kind,
  url: 'https://gitcode.com/' + repo + (kind === 'issue' ? '/issues/' : '/merge_requests/') + number,
})
const sources = {
  acme: { forge: 'github', kind: 'org', login: 'acme' },
  lumen: { forge: 'gitcode', kind: 'org', login: 'lumen' },
}
const green = { state: 'success', total: 3, failing: [] }
// `minutesAgo`: the row's activity, that many minutes before the page loads.
const row = (base, source, title, author, reason, minutesAgo, extra = {}) => ({
  ...base, source, title, author: { login: author, isBot: false }, reason, minutesAgo,
  checks: green, approved: false, mergeBlockers: ['approvals'], labels: [], assignees: [], ...extra,
})

const sections = {
  review: [
    row(github('acme/web-console', 412), sources.acme, 'Add keyboard shortcuts to the command palette', 'jules-m', 'review-requested', 120),
    row(gitcode('lumen/edge-runtime', 88), sources.lumen, 'Cache compiled filters between requests', 'chen-wei', 'review-requested', 35,
      { checks: { state: 'pending', total: 2, failing: [] } }),
  ],
  rereview: [
    row(gitcode('lumen/edge-runtime', 81), sources.lumen, 'Stream worker logs to the dashboard', 'li-na', 'changes-after-my-review', 240,
      { rereviewCause: 'new-head' }),
    row(github('acme/api-gateway', 205), sources.acme, 'Retry idempotent upstream calls once', 'sam-k', 're-review-requested', 26 * 60,
      { rereviewCause: 're-requested', approved: true, mergeBlockers: [], approvedBy: [{ login: 'rio-t', isBot: false }] }),
  ],
  feedback: [
    row(github('acme/design-tokens', 17), sources.acme, 'Split the color tokens per theme', 'alex-dev', 'review-feedback', 45),
    row(gitcode('lumen/docs-site', 23), sources.lumen, 'Document the plugin manifest fields', 'alex-gc', 'changes-requested', 180,
      { mergeBlockers: ['changes-requested'] }),
  ],
  merge: [
    row(gitcode('lumen/cli', 57), sources.lumen, 'Add --json output to the status command', 'alex-gc', 'ready-to-merge', 6 * 60,
      { approved: true, mergeBlockers: [] }),
    row(github('acme/web-console', 398), sources.acme, 'Upgrade the chart library to v5', 'alex-dev', 'ready-to-merge', 9 * 60,
      { approved: true, mergeBlockers: [] }),
  ],
  respond: [
    row(gitcode('lumen/edge-runtime', 74, 'issue'), sources.lumen, 'Config reload drops open connections', 'chen-wei', 'mentioned', 90,
      { checks: null }),
  ],
  ci: [
    row(github('acme/web-console', 401), sources.acme, 'Lazy-load the settings page', 'alex-dev', 'checks-failing', 150,
      { checks: { state: 'failure', total: 3, failing: [{ name: 'e2e', url: 'https://example.com/run/1' }] } }),
  ],
  issues: [],
}

const snapshot = {
  ok: true,
  status: 'ok',
  minutesAgo: 6,
  sources: Object.values(sources),
  user: { login: 'alex-dev' },
  orgs: ['acme'],
  settings: { refreshSeconds: 1200, requireGreenChecks: true, includeBotReviews: false, sourcesAuto: false },
  warnings: [],
  counts: Object.fromEntries(Object.entries(sections).map(([id, items]) => [id, items.length])),
  sections: Object.entries(sections).map(([id, items]) => ({ id, items: items.map((item) => ({ ...item, section: id })) })),
  meta: {
    rateLimit: { remaining: 4812 },
    forges: {
      github: { label: 'GitHub', outcome: 'complete', user: { login: 'alex-dev' }, rateLimit: { remaining: 4812 } },
      gitcode: { label: 'GitCode', outcome: 'complete', user: { login: 'alex-gc' }, rateLimit: { remaining: 1950 } },
    },
  },
}

const agents = [
  { id: 'claude', label: 'Claude Code', command: '', draftFlag: '--prefill' },
  { id: 'codex', label: 'Codex', command: '' },
]
const scenarios = defaultScenarios()
// The feedback group's draft, rendered by the host's own prompt builder.
const replyScenario = scenarios.find(({ id }) => id === 'reply-mentions')
if (!replyScenario) throw new Error('no reply-mentions scenario in defaultScenarios()')
const feedbackItems = sections.feedback.map((item) => ({ ...item, section: 'feedback' }))
const feedbackDraft = buildScenarioPrompt(replyScenario, { items: feedbackItems, section: 'feedback' })
const config = {
  orgs: ['acme'], includePersonal: false, refreshSeconds: 1200, requireGreenChecks: true, includeBotReviews: false,
  forges: {
    github: { orgs: ['acme'], includePersonal: false, sourcesAuto: false },
    gitcode: { orgs: ['lumen'], includePersonal: false, sourcesAuto: false },
  },
  agents, defaultAgent: 'claude', detectedAgents: { claude: { available: true }, codex: { available: true } },
  scenarios, defaultScenario: '', scenarioDefaults: scenarios,
  limits: { scenarios: 30, scenarioTemplate: 4000, prompt: 16000 },
  editable: true, cloneDirsDefault: ['~/Projects'], cloneDirs: ['~/code/acme'],
  supportsPrompt: true, supportsEditablePrompt: true, supportsTerminalTarget: true, supportsAgentDiscovery: true,
  supportsRunOn: true, supportsForgeSettings: true, supportsForgeRepoKeys: true, supportsGitcodeConnection: true,
  launchForges: ['github', 'gitcode'],
  platform: 'darwin',
  terminal: 'ghostty', promptDelivery: 'paste', promptPaste: { available: true },
  terminals: {
    platform: 'darwin', auto: 'terminal', autoLabel: 'Terminal',
    options: [
      { id: 'terminal', label: 'Terminal', tabs: false, available: true },
      { id: 'iterm', label: 'iTerm2', tabs: true, available: false },
      { id: 'ghostty', label: 'Ghostty', tabs: true, available: true },
    ],
  },
  sshServers: [{ alias: 'devbox', agent: 'claude', folders: ['~/code'], alternatives: [] }],
  sshHosts: ['devbox'], sshAgents: SSH_AGENTS,
}
const routes = {
  '/triage-desk/snapshot': snapshot,
  '/triage-desk/config': { ok: true, config, saveError: null },
  '/triage-desk/auth': { ok: true, auth: { available: true, authenticated: true, login: 'alex-dev', scopes: ['repo'], install: null } },
  '/triage-desk/connections/gitcode': {
    ok: true,
    connection: {
      state: 'connected', login: 'alex-gc', host: 'gitcode.com', selfHosted: false,
      source: { variable: 'GITCODE_TOKEN', where: 'shell' },
      orgs: [{ path: 'lumen', name: 'Lumen' }, { path: 'quartz-labs', name: 'Quartz Labs' }],
      expiresAt: null, permission: null, retryAt: null, message: null,
    },
  },
  '/triage-desk/clones': { ok: true, clones: [] },
  '/triage-desk/prompt': {
    ok: true, prompt: feedbackDraft.prompt, trimmed: feedbackDraft.trimmed, count: feedbackItems.length,
    scenario: { id: replyScenario.id, label: scenarioTitle(replyScenario) },
  },
  // The SSH host check of `devbox`: five agents, and a GitCode token there.
  '/triage-desk/ssh/check': {
    ok: true, agents: SSH_AGENTS.slice(0, 5), credentials: { gitcode: { label: 'GitCode', state: 'present' } },
  },
}

/*
 * Each shot: the steps the page takes once the inbox has loaded, and what is
 * captured. Elements are named as [selector, text the element starts with].
 * A step clicks an element (`['click', selector, text]`) or picks `value` in
 * the select inside one (`['choose', selector, text, value]`). The capture
 * spans the `box` element's width and `margin` on each side, from `above`
 * over `top` to `below` under `bottom`; `top` and `bottom` default to `box`,
 * and `above` and `below` to `margin`.
 */
const settings = ['click', '[aria-label="Settings"]']
const shots = {
  inbox: { steps: [], clip: { box: ['.adx-col'], margin: 0 } },
  reviews: { steps: [['click', '.adx-chip', 'Reviews']], clip: { box: ['.adx-col'], margin: 0 } },
  connections: {
    steps: [settings, ['click', 'summary', 'GitCode (AtomGit)']],
    clip: { top: ['.adx-settings-heading'], box: ['details.adx-advanced', 'GitCode (AtomGit)'], margin: 24, below: 2 },
  },
  'group-prompt': {
    steps: [
      ['click', '[data-section="feedback"] [aria-label="Open a draft for this group"]'],
      ['choose', '.adx-draft label', 'Agent', 'codex'],
    ],
    clip: { box: ['.adx-launch-menu'], margin: 0 },
  },
  'ssh-agents': {
    steps: [settings, ['choose', '.adx-run-on', 'Run on', 'devbox']],
    clip: {
      top: ['summary', 'Agents'], box: ['details.adx-advanced', 'Agents'], bottom: ['.adx-form-note', 'A GitCode token'],
      margin: 24, above: 16, below: 12,
    },
  },
  'launch-environments': {
    steps: [settings, ['click', 'summary', 'Launch environments']],
    clip: {
      top: ['summary', 'Launch environments'], box: ['details.adx-advanced', 'Launch environments'], bottom: ['#adx-clone-dirs'],
      margin: 24, above: 16, below: 12,
    },
  },
}

/* ------------------------------------------------------------------ page */

const THEME = `
  :root {
    --dsw-alias-bg-base: #18181b; --dsw-alias-bg-layer-1: #202024; --dsw-alias-bg-layer-2: #26262b;
    --dsw-alias-bg-module-platform: #26262b; --dsw-alias-bg-elevated: #232327; --dsw-alias-bg-skeleton: #26262b;
    --dsw-alias-label-primary: #f2f2f3; --dsw-alias-label-secondary: #a3a3a9; --dsw-alias-label-tertiary: #8b8b92;
    --dsw-alias-label-caption: #7d7d84; --dsw-alias-label-primary-foreground: #18181b;
    --dsw-alias-border-l1: #2c2c31; --dsw-alias-border-l2: #2f2f35; --dsw-alias-border-l3: #3a3a41;
    --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.06); --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.1);
    --dsw-alias-brand-primary: #7aa2f7; --dsw-alias-state-business-primary: #7aa2f7;
    --dsw-alias-state-success-primary: #57c785; --dsw-alias-state-warn-primary: #e5a645;
    --dsw-alias-state-error-primary: #ef6a6a; --dsw-alias-state-idle-primary: #8e8e95;
    --dsw-alias-button-primary-fill: #f2f2f3; --dsw-alias-button-primary-hover: #ffffff;
    --dsw-radius-md: 10px; --dsw-radius-sm: 8px; --dsw-radius-xs: 6px; --dsw-specific-sidebar-fill: #1d1d21;
  }
  html, body { margin: 0; background: var(--dsw-alias-bg-base); }
  body { font-family: Inter, "SF Pro Text", "Helvetica Neue", "Nimbus Sans", Arial, sans-serif; -webkit-font-smoothing: antialiased; }
  /* The whole page in one capture: no inner scroll area. */
  .adx-root { height: auto !important; overflow: visible !important; }
  .adx-scroll { overflow: visible !important; }
`

// The CommonJS builds React ships, loaded by a minimal require in the page.
const MODULES = {
  react: 'react/cjs/react.production.js',
  'react-dom': 'react-dom/cjs/react-dom.production.js',
  'react-dom/client': 'react-dom/cjs/react-dom-client.production.js',
  scheduler: 'scheduler/cjs/scheduler.production.js',
}

/** The page of one shot; `</` in inlined sources is escaped so no script ends early. */
function pageHtml(shot) {
  const inline = (text) => text.replace(/<\//g, '<\\/')
  const modules = Object.entries(MODULES).map(([name, file]) =>
    JSON.stringify(name) + ': function (module, exports, require) {\n' + fs.readFileSync(path.join(root, 'node_modules', file), 'utf8') + '\n}').join(',\n')
  const client = fs.readFileSync(path.join(root, 'client.js'), 'utf8')
  return `<!doctype html>
<html lang="en" data-platform="linux"><head><meta charset="utf-8"><style>${THEME}</style></head>
<body data-ds-dark-theme><div id="root"></div>
<script>
window.process = { env: { NODE_ENV: 'production' } }
const MODULES = {${inline(modules)}}
const loaded = {}
function require(name) {
  if (!loaded[name]) { loaded[name] = { exports: {} }; MODULES[name](loaded[name], loaded[name].exports, require) }
  return loaded[name].exports
}
const ROUTES = ${inline(JSON.stringify(routes))}
const SHOT = ${inline(JSON.stringify(shot))}
const startedAt = Date.now()
// Fixture times are minutes before the page loaded.
const at = (minutes) => new Date(startedAt - minutes * 60000).toISOString()
for (const section of ROUTES['/triage-desk/snapshot'].sections) {
  for (const item of section.items) item.updatedAt = item.createdAt = at(item.minutesAgo)
}
ROUTES['/triage-desk/snapshot'].generatedAt = at(ROUTES['/triage-desk/snapshot'].minutesAgo)
window.unexpected = []
window.fetch = async (url) => {
  const payload = ROUTES[String(url).split('?')[0]]
  if (payload === undefined) window.unexpected.push(String(url))
  return new Response(JSON.stringify(payload || { ok: false }), { status: payload ? 200 : 404, headers: { 'content-type': 'application/json' } })
}
const registrations = []
window.__ModuleLoader__ = { load: (registration) => registrations.push(registration) }
</script>
<script>${inline(client)}</script>
<script>
const React = require('react')
const dictionaries = {}
const slots = []
registrations[0].factory(require).apply({
  effect: (callback) => callback(),
  slots: { inject: (_key, callback) => callback(), register: (options, component) => { slots.push({ options, component }); return () => {} } },
  locale: { register: (_ns, lang, dictionary) => { dictionaries[lang] = dictionary; return () => {} }, bind: () => (key) => key },
  get: (name) => (name === 'uiWorkspace' ? { startSession: () => {} } : undefined),
})
const t = (key, params) => (dictionaries.en[key] ?? key).replace(/\\{(\\w+)\\}/g, (whole, name) => (params && name in params ? String(params[name]) : whole))
const page = slots.find((slot) => slot.options.name === 'main')
const { store } = page.options.inject()
require('react-dom/client').createRoot(document.getElementById('root')).render(React.createElement(page.component, { store, t }))

const settle = () => new Promise((resolve) => setTimeout(resolve, 300))
const find = (selector, text) => [...document.querySelectorAll(selector)].find((node) => text === undefined || node.textContent.trim().startsWith(text))
const need = (selector, text) => {
  const node = find(selector, text)
  if (!node) throw new Error('not found: ' + selector + ' ' + (text || ''))
  return node
}
window.shoot = async () => {
  for (let i = 0; i < 50 && !document.querySelector('.adx-row'); i += 1) await settle()
  if (!document.querySelector('.adx-row')) throw new Error('the inbox rendered no rows: ' + document.body.innerText.slice(0, 300))
  for (const [action, selector, text, value] of SHOT.steps) {
    const node = need(selector, text)
    if (action === 'click') node.click()
    else {
      // React reads a select's new value from its change event.
      const select = node.querySelector('select')
      if (!select) throw new Error('no select in: ' + selector + ' ' + (text || ''))
      select.value = value
      if (select.value !== value) throw new Error('no option ' + value + ' in: ' + selector + ' ' + (text || ''))
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await settle()
  }
  await settle()
  if (window.unexpected.length > 0) throw new Error('unexpected requests: ' + window.unexpected.join(', '))
  const { box, top = box, bottom = box, margin, above = margin, below = margin } = SHOT.clip
  const area = need(...box).getBoundingClientRect()
  return {
    left: area.left - margin, right: area.right + margin,
    top: need(...top).getBoundingClientRect().top - above, bottom: need(...bottom).getBoundingClientRect().bottom + below,
  }
}
</script>
</body></html>`
}

/* ------------------------------------------------------------------ Chrome */

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome', 'chrome-headless-shell']
  for (const name of process.platform === 'win32' ? [] : names) {
    const found = (spawnSync('sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' }).stdout || '').trim()
    if (found) return found
  }
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  if (fs.existsSync(mac)) return mac
  throw new Error('no Chrome or Chromium found: set CHROME to its binary')
}

/**
 * Starts headless Chrome and answers a DevTools Protocol `send(method,
 * params, sessionId)`; Chrome is stopped again when it doesn't come up.
 */
async function startChrome(profile) {
  const args = ['--headless', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--hide-scrollbars',
    '--force-color-profile=srgb', ...(process.env.CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), 'about:blank']
  const child = spawn(findChrome(), args, { stdio: ['ignore', 'ignore', 'pipe'] })
  let socket
  try {
    const endpoint = await new Promise((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => reject(new Error('Chrome did not start within 30 s:\n' + output.slice(-800))), 30_000)
      child.stderr.on('data', (chunk) => {
        output += chunk
        const match = output.match(/DevTools listening on (ws:\/\/\S+)/)
        if (match) {
          clearTimeout(timer)
          resolve(match[1])
        }
      })
      child.on('error', reject)
      child.on('exit', (code) => reject(new Error('Chrome exited (' + code + '):\n' + output.slice(-800)
        + (/sandbox/i.test(output) ? '\nIf the OS refuses Chrome\'s sandbox, run with CHROME_NO_SANDBOX=1.' : ''))))
    })
    socket = new WebSocket(endpoint)
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('no DevTools connection')) })
  } catch (error) {
    child.kill()
    throw error
  }
  let next = 0
  const waiting = new Map()
  const events = []
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data)
    const pending = waiting.get(message.id)
    if (pending === undefined) {
      for (const listener of [...events]) listener(message)
      return
    }
    waiting.delete(message.id)
    if (message.error) pending.reject(new Error(message.error.message))
    else pending.resolve(message.result)
  }
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    next += 1
    waiting.set(next, { resolve, reject })
    socket.send(JSON.stringify({ id: next, method, params, sessionId }))
  })
  const once = (method, sessionId) => new Promise((resolve) => {
    const listener = (message) => {
      if (message.method === method && message.sessionId === sessionId) {
        events.splice(events.indexOf(listener), 1)
        resolve(message.params)
      }
    }
    events.push(listener)
  })
  const close = () => { socket.close(); child.kill() }
  return { send, once, close }
}

/* ------------------------------------------------------------------ main */

const wanted = process.argv.slice(2)
for (const name of wanted) if (!(name in shots)) throw new Error('unknown shot: ' + name + ' (' + Object.keys(shots).join(', ') + ')')
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-desk-shots-'))
let chrome
try {
  chrome = await startChrome(path.join(work, 'profile'))
  for (const [name, shot] of Object.entries(shots)) {
    if (wanted.length > 0 && !wanted.includes(name)) continue
    const file = path.join(work, name + '.html')
    fs.writeFileSync(file, pageHtml(shot))
    const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true })
    await chrome.send('Page.enable', {}, sessionId)
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 900, deviceScaleFactor: SCALE, mobile: false }, sessionId)
    const loaded = chrome.once('Page.loadEventFired', sessionId)
    await chrome.send('Page.navigate', { url: pathToFileURL(file).href }, sessionId)
    await loaded
    const result = await chrome.send('Runtime.evaluate', { expression: 'window.shoot()', awaitPromise: true, returnByValue: true }, sessionId)
    if (result.exceptionDetails) throw new Error(name + ': ' + (result.exceptionDetails.exception?.description || result.exceptionDetails.text))
    // Whole device pixels inside the area, so no edge blends in what lies beyond it.
    const edges = Object.fromEntries(Object.entries(result.result.value).map(([edge, at]) =>
      [edge, Math[edge === 'left' || edge === 'top' ? 'ceil' : 'floor'](at * SCALE) / SCALE]))
    const clip = { x: edges.left, y: edges.top, width: edges.right - edges.left, height: edges.bottom - edges.top, scale: 1 }
    const { data } = await chrome.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true }, sessionId)
    fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(data, 'base64'))
    console.log('%s.png: %dx%d CSS px at %dx', name, Math.round(clip.width), Math.round(clip.height), SCALE)
    await chrome.send('Target.closeTarget', { targetId })
  }
} finally {
  chrome?.close()
  fs.rmSync(work, { recursive: true, force: true })
}
