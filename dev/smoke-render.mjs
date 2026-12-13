/**
 * Render smoke test for the client half: loads the bundle with real React,
 * renders the registered Page against a deterministic snapshot, and fails if
 * rendering throws or the expected sections/rows are missing.
 *
 * Run with `npm run smoke:render`. This catches client components that read
 * props/state they no longer receive, which the fake-loader smoke cannot see.
 * Not shipped in the npm package.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { snapshot } from './fixtures/snapshot.mjs'
import { defaultScenarios, SCENARIO_SECTION_LABELS } from '../launcher.js'
import { GITCODE_SECTIONS } from '../forges/gitcode/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const registry = []
globalThis.window = {
  __ModuleLoader__: {
    load: (registration) => registry.push(registration),
  },
}

const source = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')
const requireFromClient = (name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
}
new Function('window', 'require', source)(globalThis.window, requireFromClient)

const registration = registry[0]
assert.ok(registration && typeof registration.factory === 'function', 'client bundle must register a factory')
const plugin = registration.factory(requireFromClient)
assert.equal(typeof plugin.apply, 'function')

const registrations = []
/** The client's EN and ZH dictionaries, as it registers them. */
const dictionaries = {}
const fakeCtx = {
  effect: (callback) => {
    const disposer = callback()
    return typeof disposer === 'function' ? disposer : () => {}
  },
  slots: {
    inject: (_key, callback) => {
      const disposer = callback()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    register: (options, component) => {
      registrations.push({ options, component })
      return () => {}
    },
  },
  locale: {
    register: (_ns, lang, dictionary) => {
      dictionaries[lang] = dictionary
      return () => {}
    },
    bind: () => (key) => key,
  },
  get: (name) => (name === 'uiWorkspace' ? { startSession: () => {} } : undefined),
}
plugin.apply(fakeCtx)

const pageRegistration = registrations.find((entry) => entry.options.name === 'main' && entry.options.key === 'triage-desk')
assert.ok(pageRegistration, 'main page slot must be registered')
assert.equal(typeof pageRegistration.component, 'function')

const state = {
  status: 'ready',
  refreshing: false,
  data: snapshot,
  error: null,
  filter: 'all',
  sourceFilter: 'all',
  collapsed: {},
  copied: null,
  copiedList: 0,
  loadedAt: Date.now(),
  view: 'list',
  openMenu: null,
  config: {
    orgs: [],
    sources: snapshot.sources,
    cloneDirsDefault: ['~/Projects'],
    agents: [
      { id: 'claude', label: 'Claude Code', command: 'claude {prompt}', draftFlag: '--prefill' },
      { id: 'codex', label: 'Codex', command: 'codex {prompt}' },
    ],
    defaultAgent: 'claude',
    detectedAgents: { claude: { available: true }, codex: { available: true } },
    scenarios: [
      {
        id: 'link',
        label: '',
        scope: 'item',
        sections: ['review', 'rereview', 'merge', 'respond', 'ci', 'issues'],
        prompt: '{url}',
        agent: 'default',
        enabled: true,
      },
      {
        id: 'review-pr',
        label: '',
        scope: 'item',
        sections: ['review'],
        prompt: 'Review the pull request {url}.',
        agent: 'default',
        enabled: true,
      },
      {
        id: 'review-all',
        label: '',
        scope: 'section',
        sections: ['review', 'rereview'],
        prompt: 'Review every pull request listed below.\n\n{links}',
        agent: 'default',
        enabled: true,
      },
    ],
    defaultScenario: 'link',
    supportsPrompt: true,
    supportsAgentDiscovery: true,
    scenarioDefaults: [
      {
        id: 'link',
        label: '',
        scope: 'item',
        sections: ['review', 'rereview', 'merge', 'respond', 'ci', 'issues'],
        prompt: '{url}',
        agent: 'default',
        enabled: true,
      },
    ],
    limits: { scenarios: 30, scenarioTemplate: 4000, prompt: 16000 },
    editable: true,
  },
  configStatus: 'ready',
  configError: null,
  saveError: null,
  auth: { available: true, authenticated: true, login: 'tester', scopes: ['repo'], install: null },
  authStatus: 'ready',
  authError: null,
  loginStatus: 'idle',
  loginError: null,
  pollSeconds: 1200,
  toast: null,
}
const store = {
  get: () => state,
  set: () => {},
  subscribe: () => () => {},
  load: () => Promise.resolve(),
  loadConfig: () => Promise.resolve(),
  loadAuth: () => Promise.resolve(),
  loginGithub: () => Promise.resolve(),
  showToast: () => {},
  dispose: () => {},
}

const t = (key, params) => params?.line === undefined ? key : key + ':' + params.line
// The hook runner also shows interpolated values (relative ages, counts).
const harnessT = (key, params) => (params ? key + ':' + Object.values(params).join(',') : key)
/** A `t` over the client's real dictionary of `lang`, `{name}` filled from params; a missing key is the key. */
const dictionaryT = (lang) => (key, params) => {
  const text = dictionaries[lang][key]
  return text === undefined ? key : text.replace(/\{(\w+)\}/g, (whole, name) => (params && name in params ? String(params[name]) : whole))
}
const html = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(html.includes('adx-root'), 'page root should render')
assert.ok(html.includes('Review requested PR'), 'review row should render')
assert.ok(html.includes('Re-review needed PR'), 'rereview row should render')
assert.ok(html.includes('Merge-ready PR'), 'merge row should render')
assert.ok(html.includes('New unassigned issue'), 'issue row should render')
assert.ok(html.includes('adx-section'), 'sections should render')
assert.ok(html.includes('adx-section-launch'), 'section scenario trigger should render')
assert.ok(html.includes('launch.sectionTitle'), 'section trigger should carry its accessible label')
{
  // Header controls follow a row's order: terminal, snooze, then the chevron in the copy column.
  const head = html.slice(html.indexOf('<div class="adx-section-head"'), html.indexOf('</div>', html.indexOf('<div class="adx-section-head"')) + 6)
  const order = ['launch.sectionTitle', 'snooze.section', 'page.collapse'].map((label) => head.indexOf('aria-label="' + label))
  assert.ok(order.every((index) => index !== -1), 'the header renders terminal, snooze and chevron: ' + order)
  assert.ok(order[0] < order[1] && order[1] < order[2], 'header order is terminal, snooze, chevron')
  const row = html.slice(html.indexOf('<li class="adx-row"'), html.indexOf('</li>', html.indexOf('<li class="adx-row"')))
  const rowOrder = ['launch.title', 'snooze.button', 'page.copy'].map((label) => row.indexOf('aria-label="' + label))
  assert.ok(rowOrder[0] < rowOrder[1] && rowOrder[1] < rowOrder[2], 'row order is terminal, snooze, copy: ' + rowOrder)
}

state.openMenu = 'section:review'
const withMenu = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(withMenu.includes('adx-launch-menu'), 'section scenario menu should render when open')
assert.ok(withMenu.includes('<div class="adx-section-head" data-menu-open="true">'), 'the section header owning the open menu is lifted')
assert.ok(withMenu.includes('launch.reviewOne'), 'the review action counts only its own group in All')
assert.ok(withMenu.includes('adx-launch-agent-select'), 'section menu should let you pick the agent')
assert.ok(withMenu.includes('launch.dshTarget'), 'section menu should offer the DSH target')

state.openMenu = 'review:pull:1'
const rowMenu = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(rowMenu.includes('launch.scenarios'), 'row menu should group scenarios')
assert.ok(rowMenu.includes('review-pr'), 'row menu should list the applicable item scenario')
assert.ok(rowMenu.includes('adx-launch-agent-select'), 'row menu should let you pick the agent')
assert.ok(rowMenu.includes('launch.dshTarget'), 'row menu should offer the DSH target')
state.config.detectedAgents = { claude: { available: true }, codex: { available: false, path: null, reason: 'alias' } }
const aliasMenu = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(aliasMenu.includes('launch.agentShellAlias'), 'an alias-only agent explains why it cannot launch')
assert.ok(!aliasMenu.includes('launch.notInstalled'), 'an alias is not reported as missing')
state.config.detectedAgents = { claude: { available: true }, codex: { available: true } }

const count = (text, needle) => text.split(needle).length - 1
state.openMenu = 'respond:pull:4'
state.copied = 'respond:pull:4'
const duplicateRow = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.equal(count(duplicateRow, 'href="https://github.com/tester/example/pull/4"'), 2, 'the fixture lists one PR in two sections')
assert.equal(count(duplicateRow, 'class="adx-launch-menu"'), 1, 'a PR listed in two sections opens one menu, not two')
assert.equal(count(duplicateRow, 'data-menu-open="true"'), 1, 'only the row owning the open menu is lifted above its siblings')
assert.ok(/<li class="adx-row"[^>]*data-menu-open="true"[^>]*>(?:(?!<li ).)*class="adx-launch-menu"/s.test(duplicateRow),
  'the lifted row is the one that renders the menu')
assert.equal(count(duplicateRow, 'aria-label="page.copied"'), 1, 'the copied tick belongs to one row only')
state.copied = null

state.openMenu = null
state.view = 'settings'
const settingsHtml = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(!settingsHtml.includes('settings.sshServers') && !settingsHtml.includes('settings.byTask'), 'older hosts only offer supported launcher settings')
assert.ok(settingsHtml.includes('adx-scenarios'), 'settings should render the scenario editor')
assert.ok(settingsHtml.includes('settings.scenarios'), 'settings should group scenarios')
assert.ok(settingsHtml.includes('settings.agentAdd'), 'settings should render the agent editor')
assert.ok(settingsHtml.includes('settings.agentFind'), 'settings should offer the agent scan when the host supports it')
assert.ok(settingsHtml.includes('adx-scenario'), 'each scenario should render as a compact card')
assert.ok(settingsHtml.includes('review-pr'), 'the scenario list should render the configured scenarios')
assert.ok(settingsHtml.includes('claude {prompt}'), 'the agent editor should render the configured commands')

assert.ok(!settingsHtml.includes('settings.agentsUnusable'), 'no unusable-agents warning without host-reported agents')
state.config.invalidAgents = []
assert.ok(!renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store })).includes('settings.agentsUnusable'),
  'an empty invalidAgents list renders no warning')
state.config.invalidAgents = [{ id: 'legacy', label: 'Legacy agent', command: 'legacy "{prompt}"', reason: 'placeholder' }]
const settingsWithUnusable = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(settingsWithUnusable.includes('settings.agentsUnusable'), 'saved agents the host cannot use are reported')
assert.ok(settingsWithUnusable.includes('settings.agentsUnusableHint'))
assert.ok(settingsWithUnusable.includes('value="Legacy agent"') && settingsWithUnusable.includes('value="legacy &quot;{prompt}&quot;"'),
  'each unusable agent is an editable row with its label and command')
assert.ok(settingsWithUnusable.includes('data-invalid="true"') && settingsWithUnusable.includes('settings.agentUnusableRow'),
  'the unusable row is flagged inline')
delete state.config.invalidAgents

state.config.supportsAgentDiscovery = false
const settingsWithoutScan = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(!settingsWithoutScan.includes('settings.agentFind'), 'a stale host must hide the Find agents button')
state.config.supportsAgentDiscovery = true

state.view = 'list'
state.data = {
  ...snapshot,
  status: 'stale',
  warnings: [{ code: 'partial', message: 'old coverage warning' }, { code: 'network', message: 'refresh failed, showing the previous snapshot: offline' }],
  meta: { ...snapshot.meta, lastError: { code: 'network', message: 'gh: connection refused' } },
}
const staleHtml = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(staleHtml.includes('gh: connection refused'), 'the stale banner shows the current failure from meta.lastError')
assert.ok(!staleHtml.includes('old coverage warning'), 'the stale banner does not show an older warning')
state.data = { ...state.data, meta: { ...snapshot.meta } }
const staleFallback = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(staleFallback.includes('refresh failed, showing the previous snapshot: offline'), 'without lastError the latest warning is shown')
state.data = snapshot

// Coverage limits get their own quiet notice; only failures make the
// "couldn't be loaded" banner, one line per problem.
const limit = (code, source, params) => ({ code, kind: 'limit', source, params, message: code + ' message' })
state.data = {
  ...snapshot,
  status: 'ok',
  sources: [...snapshot.sources, { kind: 'org', login: 'llvm', label: 'llvm', large: true }],
  warnings: [
    limit('source-degraded', 'llvm', { max: 50 }),
    limit('branch-scan-narrowed', 'llvm', { login: 'tester', scanned: 1, total: 1 }),
    limit('truncated-history', null, {}),
  ],
}
const limitsHtml = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(limitsHtml.includes('adx-limits-details') && limitsHtml.includes('limits.title') && limitsHtml.includes('limits.leadLarge'), 'limits get their own notice')
assert.ok(limitsHtml.includes('limit.sourceDegraded') && limitsHtml.includes('limit.branchNarrowedOne') && limitsHtml.includes('limit.history'))
assert.ok(limitsHtml.includes('<details') && !limitsHtml.includes('<details open'), 'the limits list starts collapsed')
assert.ok(limitsHtml.includes('REFERENCE.md#large-sources'), 'the notice links the explanation')
assert.ok(!limitsHtml.includes('page.partial') && !limitsHtml.includes('source-degraded message'), 'limits are not shown as failures or raw messages')
state.data = { ...snapshot, status: 'partial', warnings: [limit('branch-scan-narrowed', 'llvm', { login: 'tester', scanned: 0, total: 2 })] }
const failedNarrow = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(failedNarrow.includes('limit.branchNarrowedSome') && !failedNarrow.includes('limit.branchNarrowedNone'),
  'repositories that failed to load are not "no repositories"')
state.data = {
  ...snapshot,
  status: 'ok',
  sources: [{ kind: 'org', login: 'llvm', label: 'llvm', large: true }, { kind: 'org', login: 'acme', label: 'acme', large: false }],
  warnings: [limit('prs-truncated', 'acme', { list: 'authored', read: 100, total: 140 })],
}
const unlistedLarge = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(!unlistedLarge.includes('limits.leadLarge') && unlistedLarge.includes('limits.lead'),
  'a large source with no limit in this refresh is not named in the lead')
state.data = { ...snapshot, status: 'partial', warnings: [limit('repos-truncated', 'acme', { scanned: 300, total: 900 })] }
assert.ok(!renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store })).includes('page.partial'),
  'no failure banner without a failure to list')
state.data = {
  ...snapshot,
  status: 'ok',
  warnings: [limit('prs-truncated', 'a-very-long-organization-login', { list: 'authored', read: 100, total: 140 }), limit('repos-truncated', 'acme', { scanned: 300, total: 900 })],
}
const tagged = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(tagged.includes('data-tone="info"') && tagged.includes('adx-limits'), 'the limits notice keeps its tone and class')
assert.ok(tagged.includes('title="a-very-long-organization-login"') && tagged.includes('adx-pill-text'), 'a long source tag ellipsizes and has a tooltip')
state.data = { ...snapshot, status: 'ok', warnings: [limit('orgs-truncated', null, { max: 10 })] }
const orgsHtml = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(orgsHtml.includes('limits.titleGeneral') && orgsHtml.includes('limit.orgsTruncated'), 'the organization cap is a limit')
assert.ok(!orgsHtml.includes('limits.lead'), 'the organization cap is not called a recency cut')
state.data = { ...snapshot, status: 'ok', warnings: [limit('prs-truncated', 'acme', { list: 'authored', read: 100, total: 140 })] }
assert.ok(renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store })).includes('limits.lead'),
  'a list cut to its most recent part says so')
state.data = {
  ...snapshot,
  status: 'ok',
  warnings: [limit('source-degraded', 'llvm', { max: 50 }), limit('truncated-history', null, {}), limit('prs-truncated', 'acme', { list: 'authored', read: 100, total: 140 })],
}
const grouped = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(grouped.indexOf('limit.prsTruncated') < grouped.indexOf('limit.history'), 'limits are grouped by source, general ones last')
state.data = { ...snapshot, status: 'ok', warnings: [limit('truncated-history', null, {})] }
assert.ok(!renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store })).includes('adx-limits'),
  'old history on long pull requests alone is no notice')
state.data = {
  ...snapshot,
  status: 'partial',
  warnings: [
    { code: 'source-unavailable', message: 'org:acme: pull request search failed: HTTP 500' },
    { code: 'search-unavailable', message: 'acme: issue search failed: HTTP 500' },
    limit('prs-truncated', 'llvm', { list: 'reviewRequested', read: 50, total: 900 }),
  ],
}
const partialHtml = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(partialHtml.includes('page.partial'), 'failures keep the warning banner')
assert.ok(partialHtml.includes('<li>org:acme: pull request search failed: HTTP 500</li><li>acme: issue search failed: HTTP 500</li>'), 'one line per problem')
assert.ok(!partialHtml.includes('; acme'), 'problems are not glued with semicolons')
assert.ok(partialHtml.includes('limit.prsTruncated') && !partialHtml.includes('prs-truncated message'), 'limits stay out of the failure banner')
state.data = snapshot

// Windows draws select lists from the option styles: they must use the theme.
// The stylesheet is injected into document.head, so check the client source.
assert.ok(/\.adx-select option, \.adx-select optgroup \{\s*background-color: var\(--dsw-alias-bg-elevated/.test(source),
  'select options take the theme surface, not the white default')
assert.ok(source.includes('body[data-ds-dark-theme] .adx-root { color-scheme: dark; }'), 'native controls follow the DSH dark theme')

// An older host (no defaultTarget) would reject "dsh" on save: no DSH option.
{
  const view = state.view
  state.view = 'settings'
  const olderHost = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
  assert.ok(!olderHost.includes('<option value="dsh"'), 'Settings offers DSH only to a host that saves it')
  state.view = view
}

// A saved default agent that is not installed: the launch menu preselects the
// host's effective default, and Settings keeps the saved one with a hint.
{
  const saved = { ...state.config }
  state.config = {
    ...state.config,
    defaultAgent: 'claude',
    defaultTarget: 'dsh',
    effectiveDefaultAgent: 'codex',
    detectedAgents: { claude: { available: false, reason: 'missing' }, codex: { available: true } },
  }
  state.openMenu = 'review:pull:1'
  const menu = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
  assert.ok(/<option value="dsh" selected="">/.test(menu), 'a default that cannot start opens a DSH chat')
  state.config = { ...state.config, supportsPrompt: false }
  const noDsh = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
  assert.ok(/<option value="codex" selected="">/.test(noDsh), 'without the DSH target, the installed agent')
  state.openMenu = null
  state.view = 'settings'
  const noDshSettings = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
  assert.ok(!noDshSettings.includes('<option value="dsh">'), 'Settings does not offer a DSH target the panel cannot open')
  state.config = { ...state.config, defaultAgent: 'dsh', defaultTarget: 'dsh' }
  const savedDsh = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
  assert.ok(/<option value="dsh" selected="">/.test(savedDsh), 'a saved DSH default is still shown')
  assert.ok(savedDsh.includes('settings.defaultDshUnavailable'), 'and Settings says what launches use instead')
  state.config = { ...state.config, defaultAgent: 'claude', supportsPrompt: true }
  state.view = 'list'
  state.openMenu = 'review:pull:1'
  state.openMenu = null
  state.view = 'settings'
  const settings = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
  assert.ok(settings.includes('settings.defaultAgentFallback'), 'Settings explains what launches open instead')
  assert.ok(/<option value="claude" data-missing="true" selected="">/.test(settings), 'Settings keeps the saved choice, marked missing')
  assert.ok(settings.includes('<option value="dsh">launch.dshTarget</option>'), 'DSH can be chosen as the default')
  state.config = { ...state.config, defaultAgent: 'dsh', defaultTarget: 'dsh' }
  state.view = 'list'
  state.openMenu = 'review:pull:1'
  assert.ok(/<option value="dsh" selected="">/.test(renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))),
    'a DSH default preselects DSH')
  state.openMenu = null
  state.config = saved
}

state.openMenu = 'review:pull:1'
state.config.supportsPrompt = false
const menuWithoutDsh = renderToStaticMarkup(React.createElement(pageRegistration.component, { t, store }))
assert.ok(!menuWithoutDsh.includes('launch.dshTarget'), 'a stale host must hide the DSH target')
state.config.supportsPrompt = true
state.openMenu = null

/** React.memo's default comparison: same keys, each value Object.is-equal. */
function shallowEqualProps(previous, next) {
  const keys = Object.keys(previous)
  if (keys.length !== Object.keys(next).length) return false
  return keys.every((key) => Object.prototype.hasOwnProperty.call(next, key) && Object.is(previous[key], next[key]))
}

// A stateful hook runner exercises the registered Page/Settings event handlers
// and effects against the real store. It honours React.memo comparators (a
// memoized subtree is reused unless its own state changed), runs layout effects
// before passive ones, and attaches object refs to minimal fake elements
// (contains/focus/querySelector/getBoundingClientRect) so document-level menu
// handlers can be driven deterministically. React DOM scheduling is not
// simulated; the real-React SSR checks above cover rendering compatibility.
function settingsHarness({
  agents = state.config.agents, invalidAgents, scenarios, snapshotPayload = null, clock = null, layout = {}, configExtra = {},
  storage, withPanel = false, clipboard, workspace = fakeCtx.get('uiWorkspace'), prompt = 'rendered', trimmed = null,
  terminal = { id: 'iterm', label: 'iTerm2', fallback: false }, t = harnessT,
} = {}) {
  const instances = new Map()
  let current
  let hookIndex
  let dirty = true
  let tree
  let root
  let effects = []
  let layoutEffects = []
  const elements = new Map()
  const nodeKeys = new WeakMap()
  const documentListeners = new Map()
  let focused = null
  const hook = (initialize) => {
    const index = hookIndex++
    if (!current.hooks[index]) current.hooks[index] = initialize()
    return current.hooks[index]
  }
  const effectHook = (queue) => (callback, dependencies) => {
    const entry = hook(() => ({}))
    if (!entry.dependencies || dependencies.some((value, i) => !Object.is(value, entry.dependencies[i]))) {
      entry.dependencies = dependencies
      queue().push(() => { entry.cleanup?.(); entry.cleanup = callback() })
    }
  }
  let hookIds = 0
  const hooks = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    // Without a comparator React compares props shallowly with Object.is.
    memo: (component, compare) => ({ memo: true, component, compare: compare || shallowEqualProps }),
    useState(initial) {
      const owner = current
      const entry = hook(() => ({ value: typeof initial === 'function' ? initial() : initial }))
      return [entry.value, (update) => {
        const value = typeof update === 'function' ? update(entry.value) : update
        if (!Object.is(value, entry.value)) { entry.value = value; owner.pending = true; dirty = true }
      }]
    },
    useRef(initial) { return hook(() => ({ current: initial })) },
    useId() { return hook(() => ({ id: ':h' + String(++hookIds) + ':' })).id },
    useMemo(factory, dependencies) {
      const entry = hook(() => ({}))
      if (!entry.dependencies || dependencies.some((value, i) => !Object.is(value, entry.dependencies[i]))) {
        entry.dependencies = dependencies
        entry.value = factory()
      }
      return entry.value
    },
    useEffect: effectHook(() => effects),
    useLayoutEffect: effectHook(() => layoutEffects),
  }
  const elementFor = (key) => {
    if (!elements.has(key)) {
      elements.set(key, {
        key,
        node: null,
        contains: (target) => Boolean(target) && (target.key === key || String(target.key).startsWith(key + '/')),
        focus() { focused = key },
        select() { host.selectedText = this.node.props.value },
        getBoundingClientRect() {
          const className = String(this.node?.props?.className || '')
          if (className.includes('adx-launch-menu')) return { top: 0, bottom: layout.menuHeight ?? 120, height: layout.menuHeight ?? 120 }
          return { top: (layout.triggerBottom ?? 100) - 20, bottom: layout.triggerBottom ?? 100, height: 20 }
        },
        querySelector(selector) {
          assert.ok(selector === '[role="menuitem"]' || selector === 'select')
          const match = flatten(this.node?.props?.children).find((child) => selector === 'select' ? child?.type === 'select' : child?.props?.role === 'menuitem')
          return match ? elementFor(nodeKeys.get(match)) : null
        },
      })
    }
    return elements.get(key)
  }
  function render() {
    for (let pass = 0; pass < 50; pass++) {
      dirty = false
      effects = []
      layoutEffects = []
      const visited = new Set()
      const instanceFor = (key, type) => {
        let instance = instances.get(key)
        if (instance && instance.type !== type) {
          for (const entry of instance.hooks) entry.cleanup?.()
          instances.delete(key)
          instance = null
        }
        if (!instance) {
          instance = { type, hooks: [] }
          instances.set(key, instance)
        }
        visited.add(key)
        return instance
      }
      const visit = (node, key) => {
        if (Array.isArray(node)) return node.map((child, i) => visit(child, key + '/' + (child?.props?.key ?? i)))
        if (node === null || typeof node !== 'object') return node
        if (node.type?.memo) {
          const instance = instanceFor(key, node.type)
          // Own (or descendant) state updates re-render the subtree, as in React;
          // otherwise the comparator decides, so a missing prop compare is caught.
          const pendingInside = [...instances].some(([inner, entry]) => inner.startsWith(key + '/') && entry.pending)
          if (instance.memoProps && !pendingInside && node.type.compare(instance.memoProps, node.props)) {
            // Reuse the previous subtree; keep its descendant instances alive.
            for (const descendant of instances.keys()) if (descendant.startsWith(key + '/')) visited.add(descendant)
            return instance.memoTree
          }
          instance.memoProps = node.props
          instance.memoTree = visit({ type: node.type.component, props: node.props }, key + '/memo')
          return instance.memoTree
        }
        if (typeof node.type === 'function') {
          current = instanceFor(key, node.type)
          current.pending = false
          hookIndex = 0
          return visit(node.type(node.props), key + '/render')
        }
        const element = { ...node, props: { ...node.props, children: visit(node.props.children, key + '/children') } }
        nodeKeys.set(element, key)
        if (element.props.ref && typeof element.props.ref === 'object') {
          const fake = elementFor(key)
          fake.node = element
          element.props.ref.current = fake
        }
        return element
      }
      tree = visit(root, 'root')
      for (const [key, instance] of instances) {
        if (visited.has(key)) continue
        for (const entry of instance.hooks) entry.cleanup?.()
        instances.delete(key)
      }
      for (const effect of layoutEffects) effect()
      for (const effect of effects) effect()
      if (!dirty) return
    }
    throw new Error('settings hook runner did not settle')
  }
  const flatten = (node) => {
    if (Array.isArray(node)) return node.flatMap(flatten)
    if (node === null || node === undefined || node === false) return []
    return typeof node === 'object' ? [node, ...flatten(node.props.children)] : [node]
  }
  const slots = []
  const disposers = []
  const pending = []
  const pendingDiscoveries = []
  const pendingPickers = []
  const launches = []
  const timers = new Map()
  let timerId = 0
  const config = {
    ...state.config,
    agents,
    scenarios: scenarios ?? (snapshotPayload === null
      ? state.config.scenarios.filter((scenario) => scenario.id === 'link')
      : state.config.scenarios),
    ...(invalidAgents === undefined ? {} : { invalidAgents }),
    refreshSeconds: 1200,
    ...configExtra,
  }
  // `host.snapshot` replaces the served snapshot for later loads. Snapshot
  // reads are counted; `holdSnapshots` parks them in `pendingSnapshots` until
  // released, and `failSnapshots` answers that many of them with a 404.
  // `holdLaunches` parks launch answers in `pendingLaunches` the same way.
  const host = {
    saveError: null, unavailable: false, configReads: 0, snapshot: null,
    snapshotReads: 0, holdSnapshots: false, failSnapshots: 0, pendingSnapshots: [],
    holdLaunches: false, pendingLaunches: [],
  }
  const response = (status, payload) => ({ status, ok: status >= 200 && status < 300, json: async () => payload })
  const document = {
    visibilityState: 'visible',
    // Styles are outside this harness; report them as installed.
    querySelector: () => ({}),
    // Listeners keep their capture flag: dispatch runs capture listeners
    // first and stops at stopPropagation(), as a browser does for document.
    addEventListener(type, callback, options) {
      if (!documentListeners.has(type)) documentListeners.set(type, new Map())
      documentListeners.get(type).set(callback, options === true || Boolean(options && options.capture))
    },
    removeEventListener(type, callback) { documentListeners.get(type)?.delete(callback) },
  }
  const sandbox = {
    console,
    document,
    URL,
    navigator: { clipboard },
    innerHeight: layout.innerHeight ?? 800,
    ...(storage === undefined ? {} : { localStorage: storage }),
    ...(clock === null ? {} : { Date: class extends Date { static now() { return clock.now } } }),
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id },
    clearTimeout(id) { timers.delete(id) },
    fetch(url, options) {
      if (url === '/triage-desk/pick-directory' || url === '/triage-desk/pick-clone') {
        return new Promise((resolve, reject) => pendingPickers.push({ resolve, reject, url }))
      }
      if (url === '/triage-desk/ssh/check') {
        const checked = JSON.parse(options.body)
        ;(host.probed ??= []).push(checked.alias)
        ;(host.probedForges ??= []).push(checked.forges)
        // `host.sshCredentials`: a credential state per forge, answered for the forges the request names.
        const credentials = host.sshCredentials && Object.fromEntries(Object.entries(host.sshCredentials)
          .filter(([id]) => (checked.forges || []).includes(id)).map(([id, state]) => [id, { label: id === 'gitcode' ? 'GitCode' : id, state }]))
        return Promise.resolve(host.sshError ? response(502, { error: { message: host.sshError } }) :
          response(200, { ok: true, agents: host.sshAgents ?? [{ id: 'claude', label: 'Claude Code' }], ...(credentials ? { credentials } : {}) }))
      }
      if (url === '/triage-desk/clones?refresh=1&sshAlias=old') {
        return Promise.resolve(response(200, { ok: true, clones: [{ repo: 'acme/widgets', path: '/original/fork' }] }))
      }
      if (url === '/triage-desk/agents/find') {
        return new Promise((resolve, reject) => pendingDiscoveries.push({ resolve, reject, body: JSON.parse(options.body) }))
      }
      if (url === '/triage-desk/launch' || url === '/triage-desk/prompt') {
        const body = JSON.parse(options.body)
        launches.push({ url, body })
        // `host.launchError`: the error both routes answer instead.
        if (host.launchError) return Promise.resolve(response(400, { ok: false, error: host.launchError }))
        const answer = response(200, url === '/triage-desk/launch'
          ? {
              ok: true,
              mode: body.target === 'terminal' ? 'shell' : 'draft',
              cwd: '/work',
              count: trimmed?.shown ?? (body.urls ? body.urls.length : 1),
              trimmed,
              sshAlias: body.sshAlias,
              agent: { id: 'claude', label: 'Claude Code' },
              terminal,
              delivery: { mode: 'draft', pasteBlocked: null, platform: 'darwin' },
            }
          : { ok: true, prompt, trimmed, scenario: { id: body.scenario || 'review-pr' } })
        if (host.holdLaunches && url === '/triage-desk/launch') return new Promise((resolve) => host.pendingLaunches.push(() => resolve(answer)))
        return Promise.resolve(answer)
      }
      if (url === '/triage-desk/config' && options.method === 'POST') {
        return new Promise((resolve, reject) => pending.push({ resolve, reject, body: JSON.parse(options.body) }))
      }
      if (url === '/triage-desk/config') host.configReads += 1
      if (url === '/triage-desk/config' && host.unavailable) return Promise.reject(new Error('restarting'))
      if (url === '/triage-desk/config') return Promise.resolve(response(200, { config, saveError: host.saveError }))
      if (url === '/triage-desk/auth') return Promise.resolve(host.authError ? response(503, { error: { message: host.authError } }) : response(200, { auth: state.auth }))
      if (url === '/triage-desk/connections/gitcode') {
        // GitCode's card: `host.gitcode` is the state GET answers, `host.gitcodeChecked`
        // the one Check again finds; `host.gitcodeFails` answers a 500.
        (host.gitcodeCalls ??= []).push(options?.method || 'GET')
        if (host.gitcodeFails) return Promise.resolve(response(500, { ok: false, error: { message: 'check failed' } }))
        const connection = options?.method === 'POST' ? host.gitcodeChecked ?? host.gitcode : host.gitcode
        if (options?.method === 'POST') host.gitcode = connection
        // `host.gitcodeSections` stands in for the adapter's sections; null leaves them out, as an older host does.
        const sections = host.gitcodeSections === undefined ? GITCODE_SECTIONS : host.gitcodeSections
        return Promise.resolve(response(200, { ok: true, connection, ...(sections === null ? {} : { sections }) }))
      }
      if (url.split('?')[0] === '/triage-desk/snapshot') {
        host.snapshotReads += 1
        if (url.includes('refresh=1')) host.snapshotRefreshes = (host.snapshotRefreshes || 0) + 1
        // Like the host, the default snapshot reports the saved refresh setting
        // as of when the read started.
        const served = host.snapshot ?? snapshotPayload ?? { sections: [], settings: { refreshSeconds: config.refreshSeconds } }
        const failed = host.failSnapshots > 0
        if (failed) host.failSnapshots -= 1
        const answer = failed ? response(404, null) : response(200, served)
        if (host.holdSnapshots) return new Promise((resolve) => host.pendingSnapshots.push(() => resolve(answer)))
        return Promise.resolve(answer)
      }
      throw new Error('unexpected request: ' + url)
    },
  }
  sandbox.window = {
    ...sandbox,
    __ModuleLoader__: {
      load(registration) {
        registration.factory((name) => {
          assert.equal(name, 'react')
          return hooks
        }).apply({
          ...fakeCtx,
          get: (name) => name === 'uiWorkspace' ? workspace : undefined,
          effect(callback) { disposers.push(callback()) },
          slots: {
            inject: (_key, callback) => callback(),
            register(options, component) { slots.push({ options, component }); return () => {} },
          },
        })
      },
    },
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  const page = slots.find((slot) => slot.options.name === 'main')
  const { store } = page.options.inject()
  root = hooks.createElement(page.component, { store, t })
  if (withPanel) {
    const panel = slots.find((slot) => slot.options.name === 'sidebar.panellist')
    root = hooks.createElement('div', null, root, hooks.createElement(panel.component, { store }))
  }
  render()
  const target = (node) => (node === null ? { key: 'outside' } : elementFor(nodeKeys.get(node)))
  const event = (node, extra = {}) => ({ preventDefault() {}, stopPropagation() {}, target: target(node), ...extra })
  return {
    store, pending, pendingDiscoveries, pendingPickers, launches, timers, host,
    nodes: () => flatten(tree),
    text: () => flatten(tree).filter((node) => typeof node === 'string').join(' '),
    focused: () => focused,
    keyOf: (node) => nodeKeys.get(node),
    async flush() { await new Promise((resolve) => setImmediate(resolve)); render() },
    change(node, value) { node.props.onChange({ target: { value } }); render() },
    click(node, extra) { assert.ok(node, 'expected an interactive control'); assert.ok(!node.props.disabled); node.props.onClick(event(node, extra)); render() },
    // Document-level events reach the listeners the menu effects registered.
    dispatch(type, node, extra) {
      const entries = [...(documentListeners.get(type) || new Map())]
      let stopped = false
      const shared = { ...event(node, extra), stopPropagation() { stopped = true } }
      for (const [listener] of [...entries.filter(([, capture]) => capture), ...entries.filter(([, capture]) => !capture)]) {
        if (stopped) break
        listener(shared)
      }
      render()
    },
    listeners: (type) => documentListeners.get(type)?.size || 0,
    async fire(delay) {
      const entry = [...timers].find(([, timer]) => timer.delay === delay)
      assert.ok(entry, 'expected a pending ' + delay + ' ms timer')
      timers.delete(entry[0])
      entry[1].callback()
      await new Promise((resolve) => setImmediate(resolve))
      render()
    },
    reply(status, payload) {
      const request = pending.shift()
      // A 200 means the (fake) host persisted and normalized the patch.
      if (status === 200) {
        const { forges, ...fields } = request.body
        Object.assign(config, fields, request.body.agents ? { invalidAgents: [] } : {})
        // Like the host: a sent forge block replaces that forge's block, and
        // GitHub's also sets the top-level fields.
        if (forges !== undefined) {
          config.forges = { ...config.forges, ...forges }
          Object.assign(config, forges.github)
        }
      }
      request.resolve(response(status, payload))
    },
    dispose() {
      root = null
      render()
      for (const disposer of disposers.reverse()) disposer?.()
      assert.equal(timers.size, 0, 'unmount and plugin disposal clear all timers')
    },
  }
}

const flattenTree = (node) => {
  if (Array.isArray(node)) return node.flatMap(flattenTree)
  if (node === null || node === undefined || node === false) return []
  return typeof node === 'object' ? [node, ...flattenTree(node.props.children)] : [node]
}
/** The status shown in a Connections card's header (`connectionStatus`). */
const statusOf = (summary) => flattenTree(summary.props.children).find((node) => node?.props?.className === 'adx-conn-status')

async function editSettings(harness) {
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  const organization = harness.nodes().find((node) => node.props?.placeholder === 'settings.orgsPlaceholder')
  harness.change(organization, 'edited-org')
  const refresh = harness.nodes().find((node) => node.type === 'select' && node.props.value === '1200')
  harness.change(refresh, '60')
  const save = harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save'))
  harness.click(save)
  assert.equal(harness.pending.length, 1, 'clicking Save sends one real store request')
  assert.deepEqual(harness.pending[0].body.orgs, ['edited-org'])
  assert.ok(!('forges' in harness.pending[0].body), 'a host without supportsForgeSettings never receives forges')
  assert.ok(!('agents' in harness.pending[0].body), 'the agent list is not saved unless edited')
  assert.ok(harness.text().includes('settings.saving'), 'pending persistence shows Saving')
  assert.ok(!harness.text().includes('settings.saved'), 'pending persistence must never show Saved')
  assert.ok(!harness.text().includes('settings.done'), 'pending persistence must not mark the form clean')
  assert.equal(harness.store.get().config.orgs.length, 0, 'pending writes leave confirmed config unchanged')
  assert.equal(harness.store.get().pollSeconds, 1200, 'pending writes do not change polling cadence')
}

{
  const harness = settingsHarness()
  await editSettings(harness)
  harness.reply(200, { ok: true })
  await harness.flush()
  assert.ok(harness.text().includes('settings.saved'), 'confirmed persistence shows Saved')
  assert.ok(harness.text().includes('settings.done'), 'confirmed persistence marks the form clean')
  assert.equal(harness.store.get().config.orgs[0], 'edited-org')
  assert.equal(harness.store.get().pollSeconds, 60, 'confirmed refresh setting updates polling immediately')
  assert.ok([...harness.timers.values()].some((timer) => timer.delay === 60_000), 'confirmed refresh setting schedules its new timer')
  assert.ok(![...harness.timers.values()].some((timer) => timer.delay === 1_200_000), 'confirmed refresh setting cancels its old timer')
  harness.dispose()
}

{
  // A host that advertises supportsForgeSettings gets GitHub's block under
  // forges.github instead of the top-level fields; the form reads that block.
  const harness = settingsHarness({ configExtra: {
    orgs: ['old-top-level'],
    includePersonal: true,
    supportsForgeSettings: true,
    forges: { github: { orgs: ['acme'], includePersonal: false, sourcesAuto: false } },
  } })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  const organization = harness.nodes().find((node) => node.props?.placeholder === 'settings.orgsPlaceholder')
  assert.equal(organization.props.value, 'acme', 'the form reads forges.github')
  harness.change(organization, 'edited-org, my-org')
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save')))
  assert.equal(harness.pending.length, 1)
  const body = harness.pending[0].body
  assert.deepEqual(body.forges, { github: { orgs: ['edited-org', 'my-org'], includePersonal: false } })
  assert.ok(!('orgs' in body) && !('includePersonal' in body), 'GitHub\'s fields are not also sent top-level')
  assert.equal(body.refreshSeconds, 1200, 'the shared rules stay top-level')
  harness.reply(200, { ok: true })
  await harness.flush()
  assert.ok(harness.text().includes('settings.saved'))
  const config = harness.store.get().config
  assert.deepEqual(config.forges.github.orgs, ['edited-org', 'my-org'], 'the confirmed config has the saved block')
  harness.dispose()
}

{
  // A confirmed save reads the snapshot once, without forcing a GitHub scan.
  const harness = settingsHarness()
  await editSettings(harness)
  const reads = harness.host.snapshotReads
  harness.reply(200, { ok: true })
  await harness.flush()
  assert.equal(harness.host.snapshotReads, reads + 1, 'a confirmed save reads the snapshot right away')
  assert.equal(harness.store.get().status, 'ready')
  harness.dispose()
}

{
  // A read in flight at save time started under the old settings: the store
  // reads again once it settles, and only that read sets the poll cadence.
  const harness = settingsHarness()
  await editSettings(harness)
  harness.host.holdSnapshots = true
  void harness.store.load(false)
  const reads = harness.host.snapshotReads
  harness.reply(200, { ok: true })
  await harness.flush()
  assert.equal(harness.host.snapshotReads, reads, 'the post-save read joins the read already in flight')
  assert.equal(harness.host.pendingSnapshots.length, 1)
  harness.host.holdSnapshots = false
  harness.host.pendingSnapshots.shift()()
  await harness.flush()
  assert.equal(harness.host.snapshotReads, reads + 1, 'the pre-save read is followed by a read for the saved settings')
  assert.equal(harness.store.get().status, 'ready')
  assert.equal(harness.store.get().data.settings.refreshSeconds, 60, 'the panel shows the snapshot for the saved settings')
  assert.equal(harness.store.get().pollSeconds, 60)
  harness.dispose()
}

for (const recovers of [true, false]) {
  // A save that fell back to a restart: the first read can 404 before the
  // restarted plugin registered its routes again. It retries once, quietly.
  const label = recovers ? 'retry succeeds' : 'retry fails'
  const harness = settingsHarness()
  await editSettings(harness)
  harness.host.failSnapshots = recovers ? 1 : 2
  const reads = harness.host.snapshotReads
  harness.reply(200, { ok: true })
  await harness.flush()
  assert.equal(harness.host.snapshotReads, reads + 1, label + ': the save reads the snapshot right away')
  assert.notEqual(harness.store.get().status, 'error', label + ': the first failed read after a save is not shown')
  await harness.fire(1500)
  assert.equal(harness.host.snapshotReads, reads + 2, label + ': the failed post-save read is retried once')
  if (recovers) assert.equal(harness.store.get().status, 'ready', label)
  else {
    assert.equal(harness.store.get().status, 'error', label + ': a second failure is shown')
    assert.ok(![...harness.timers.values()].some((timer) => timer.delay === 1500), label + ': no further quick retry')
  }
  harness.dispose()
}

{
  const harness = settingsHarness()
  await editSettings(harness)
  const organization = () => harness.nodes().find((node) => node.props?.placeholder === 'settings.orgsPlaceholder')
  harness.change(organization(), 'newer-unsaved-org')
  harness.reply(200, { ok: true })
  await harness.flush()
  assert.equal(organization().props.value, 'newer-unsaved-org', 'edits made during persistence remain in the form')
  assert.equal(harness.store.get().config.orgs[0], 'edited-org', 'only the submitted edit is confirmed')
  assert.ok(!harness.text().includes('settings.saved'), 'newer unsaved edits must not be described as Saved')
  const saveNewer = harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save'))
  assert.ok(saveNewer && !saveNewer.props.disabled, 'newer edits retain an enabled Save action')
  harness.click(saveNewer)
  assert.deepEqual(harness.pending[0].body.orgs, ['newer-unsaved-org'])
  harness.reply(200, { ok: true })
  await harness.flush()
  assert.ok(harness.text().includes('settings.saved'), 'saving the newer edit confirms the current form')
  assert.equal(harness.store.get().config.orgs[0], 'newer-unsaved-org')
  harness.dispose()
}

for (const failure of ['host', 'network', 'accepted-save-error']) {
  const harness = settingsHarness()
  await editSettings(harness)
  if (failure === 'network') harness.pending.shift().reject(new Error('connection lost'))
  else if (failure === 'accepted-save-error') {
    // An older host answers 202 before writing; its restarted config reports the failed write.
    harness.reply(202, { ok: true, restarting: true })
    await harness.flush()
    harness.host.saveError = { code: 'save-failed', message: 'disk full' }
    await harness.fire(5000)
    harness.host.saveError = null
  } else harness.reply(500, { ok: false, error: { code: 'save-failed', message: 'disk full' } })
  await harness.flush()
  assert.ok(!harness.text().includes('settings.saved'), failure + ': unconfirmed persistence must not show Saved')
  assert.ok(harness.text().includes('settings.error'), failure + ': failure remains visible')
  assert.equal(harness.nodes().find((node) => node.props?.placeholder === 'settings.orgsPlaceholder').props.value, 'edited-org', 'failed writes preserve form edits')
  const retry = harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save'))
  assert.ok(retry && !retry.props.disabled, 'failed writes leave a dirty, retryable form')
  assert.equal(harness.store.get().config.orgs.length, 0, 'failed writes leave confirmed config unchanged')
  harness.click(retry)
  harness.reply(200, { ok: true })
  await harness.flush()
  assert.ok(harness.text().includes('settings.saved'), 'a successful retry can show Saved')
  harness.dispose()
}

for (const readBack of ['first', 'retry']) {
  // 202 + ok:true from an older running host: pending notice, then read back.
  const harness = settingsHarness()
  await editSettings(harness)
  harness.reply(202, { ok: true, restarting: true })
  await harness.flush()
  assert.ok(harness.text().includes('settings.applying'), readBack + ': an accepted save shows the applying notice')
  assert.ok(!harness.text().includes('settings.saved'), readBack + ': an accepted save is not yet Saved')
  assert.ok(!harness.text().includes('settings.error'), readBack + ': an accepted save is not a failure')
  const saveButton = () => harness.nodes().find((node) => node.type === 'button' && node.props.className === 'adx-btn adx-btn--primary')
  assert.ok(saveButton().props.disabled, readBack + ': Save stays disabled while applying')
  if (readBack === 'retry') {
    harness.host.unavailable = true
    await harness.fire(5000)
    harness.host.unavailable = false
    assert.ok(harness.text().includes('settings.applying'), 'a read during the restart is retried, still applying')
  }
  await harness.fire(5000)
  assert.ok(harness.text().includes('settings.saved'), readBack + ': the read-back config confirms the save')
  assert.ok(harness.text().includes('settings.done'), readBack + ': the confirmed form is clean')
  assert.ok(!harness.text().includes('settings.applying'))
  harness.dispose()
}

{
  // Leaving dirty settings asks first: Back, Cancel and the header gear share the guard.
  const harness = settingsHarness()
  await harness.flush()
  const gear = () => harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings')
  const button = (label) => harness.nodes().find((node) => node.type === 'button' && node.props.children.includes(label))
  const back = () => harness.nodes().find((node) => node.type === 'button' && node.props.className?.includes('adx-form-head--button'))
  const organization = () => harness.nodes().find((node) => node.props?.placeholder === 'settings.orgsPlaceholder')
  harness.click(gear())
  await harness.flush()
  harness.click(gear())
  assert.equal(harness.store.get().view, 'list', 'a clean form leaves through the gear without asking')
  harness.click(gear())
  await harness.flush()
  harness.change(organization(), 'unsaved-org')
  for (const leave of [gear, back, () => button('settings.cancel')]) {
    harness.click(leave())
    assert.equal(harness.store.get().view, 'settings', 'dirty settings are not left silently')
    assert.ok(harness.text().includes('settings.discardTitle'), 'the discard confirmation is visible')
    assert.ok(harness.nodes().some((node) => node.props?.className === 'adx-leave-confirm' && node.props.role === 'alert'))
    assert.ok(button('settings.discard') && button('settings.keepEditing'))
    harness.click(button('settings.keepEditing'))
    assert.ok(!harness.text().includes('settings.discardTitle'), 'Keep editing hides the confirmation')
    assert.equal(organization().props.value, 'unsaved-org', 'Keep editing preserves the edits')
  }
  harness.click(back())
  harness.change(organization(), '')
  assert.ok(!harness.text().includes('settings.discardTitle'), 'a form that becomes clean drops the confirmation')
  harness.click(back())
  assert.equal(harness.store.get().view, 'list', 'reverting the edit makes leaving direct again')
  harness.click(gear())
  await harness.flush()
  harness.change(organization(), 'unsaved-org')
  harness.click(gear())
  harness.click(button('settings.discard'))
  assert.equal(harness.store.get().view, 'list', 'Discard leaves the settings')
  harness.click(gear())
  await harness.flush()
  assert.equal(organization().props.value, '', 'discarded edits do not come back')
  assert.ok(!harness.text().includes('settings.discardTitle'))
  harness.dispose()
}

{
  // The host checks agent commands on save: an `invalid-agent` answer flags
  // the named row; an older host's plain 400 is a general error.
  const harness = settingsHarness()
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  const names = () => harness.nodes().filter((node) => node.props?.['aria-label'] === 'settings.agentName' && node.type === 'input')
  const commands = () => harness.nodes().filter((node) => node.props?.['aria-label'] === 'settings.agentCommand')
  const flagged = () => harness.nodes().filter((node) => node.props?.className === 'adx-agent-row')
    .map((node) => node.props['data-invalid'])
  const save = () => harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save'))
  const message = 'agent "claude" command must contain {prompt} once, unquoted'

  harness.change(names()[0], '')
  harness.click(save())
  assert.equal(harness.pending.length, 0, 'a nameless agent is still caught before a request')
  assert.ok(harness.text().includes('settings.invalidAgent:claude'), 'the client error names the agent by id')
  assert.deepEqual(flagged(), ['true', 'false'], 'the nameless row is marked')
  harness.change(names()[0], 'Claude Code')
  assert.deepEqual(flagged(), ['false', 'false'], 'editing the marked row clears it')

  harness.change(commands()[0], 'claude "{prompt}"')
  harness.click(save())
  assert.equal(harness.pending.length, 1, 'the command rule is left to the host')
  assert.equal(harness.pending[0].body.agents[0].command, 'claude "{prompt}"')
  harness.reply(400, { ok: false, error: { code: 'invalid-agent', agent: 'claude', message } })
  await harness.flush()
  assert.ok(harness.text().includes('settings.invalidAgentCommand:Claude Code'), 'the rule is explained in the UI language, naming the agent')
  assert.ok(!harness.text().includes(message), 'the host English text is not shown for a named agent')
  assert.deepEqual(flagged(), ['true', 'false'], 'only the agent the host named is flagged')
  assert.ok(harness.text().includes('settings.agentInvalidRow'), 'the flagged row explains itself')
  assert.ok(!harness.text().includes('settings.saved'))
  harness.change(commands()[0], 'claude "{prompt}" --x')
  assert.deepEqual(flagged(), ['false', 'false'], 'editing the flagged row clears it')

  harness.click(save())
  harness.reply(400, { ok: false, error: { code: 'invalid-config', message } })
  await harness.flush()
  assert.ok(harness.text().includes('settings.error: ' + message), 'an older host error is shown as a general error')
  assert.deepEqual(flagged(), ['false', 'false'], 'an older host error flags no row')

  harness.change(commands()[0], 'aider --message={prompt}')
  harness.click(save())
  assert.equal(harness.pending[0].body.agents[0].command, 'aider --message={prompt}')
  harness.reply(200, { ok: true })
  await harness.flush()
  assert.ok(harness.text().includes('settings.saved'))
  harness.dispose()
}

{
  // An upgraded profile: a saved agent the host now rejects (and omits from
  // config.agents) with a scenario pinned to it.
  const linkScenario = state.config.scenarios[0]
  const pinnedScenario = { ...state.config.scenarios[1], label: 'Pinned review', agent: 'my-claude' }
  const harness = settingsHarness({
    agents: [{ id: 'claude', label: 'Claude Code', command: 'claude {prompt}' }],
    invalidAgents: [{ id: 'my-claude', label: 'My Claude', command: 'claude -p "{prompt}"', reason: 'placeholder' }],
    scenarios: [linkScenario, pinnedScenario],
  })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  const names = () => harness.nodes().filter((node) => node.props?.['aria-label'] === 'settings.agentName' && node.type === 'input')
  const commands = () => harness.nodes().filter((node) => node.props?.['aria-label'] === 'settings.agentCommand')
  const rows = () => harness.nodes().filter((node) => node.props?.className === 'adx-agent-row')
  const button = (label) => harness.nodes().find((node) => node.type === 'button' && node.props.children.includes(label))
  assert.deepEqual(names().map((node) => node.props.value), ['Claude Code', 'My Claude'], 'the rejected agent is an editable row')
  assert.equal(commands()[1].props.value, 'claude -p "{prompt}"')
  assert.deepEqual(rows().map((node) => node.props['data-invalid']), ['false', 'true'], 'only the rejected agent is flagged')
  assert.equal(commands()[1].props['aria-invalid'], 'true')
  assert.ok(harness.text().includes('settings.agentUnusableRow'), 'the flagged row explains itself')
  assert.ok(harness.text().includes('settings.agentsUnusable:1'), 'the editor warns about rejected agents')
  // The pinned scenario keeps its agent instead of showing Default.
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.className === 'adx-scenario-toggle'
    && flattenTree(node.props.children).includes('Pinned review')))
  const scenarioAgent = () => harness.nodes().find((node) => node.type === 'select'
    && flattenTree(node.props.children).some((child) => child?.props?.value === 'default'))
  assert.equal(scenarioAgent().props.value, 'my-claude', 'the pinned scenario selects the rejected agent, not Default')
  assert.ok(flattenTree(scenarioAgent().props.children).some((child) => child?.props?.value === 'my-claude' && flattenTree(child.props.children).includes('My Claude')))
  harness.change(harness.nodes().find((node) => node.props?.placeholder === 'settings.orgsPlaceholder'), 'other-edit')
  harness.click(button('settings.save'))
  assert.equal(harness.pending.length, 1, 'an unfixed rejected agent is sent; the host rejects it')
  harness.reply(400, { ok: false, error: { code: 'invalid-agent', agent: 'my-claude', message: 'agent "my-claude" is invalid' } })
  await harness.flush()
  assert.ok(harness.text().includes('settings.invalidAgentCommand:My Claude'), 'the save error explains the rule for the named agent')
  assert.deepEqual(rows().map((node) => node.props['data-invalid']), ['false', 'true'], 'the rejected row stays flagged')
  assert.ok(!harness.text().includes('settings.saved'))
  harness.change(commands()[1], 'claude -p {prompt}')
  assert.equal(rows()[1].props['data-invalid'], 'false', 'a fixed command clears the flag')
  assert.ok(!harness.text().includes('settings.agentsUnusable'), 'the warning clears once every row is usable')
  const readsBefore = harness.host.configReads
  harness.click(button('settings.save'))
  assert.equal(harness.pending.length, 1, 'a fixed command lets the save proceed')
  assert.deepEqual(harness.pending[0].body.agents.map((agent) => [agent.id, agent.command]),
    [['claude', 'claude {prompt}'], ['my-claude', 'claude -p {prompt}']], 'the fixed agent keeps its id')
  assert.ok(harness.pending[0].body.agents.every((agent) => Object.keys(agent).join() === 'id,label,command'), 'row flags are not sent')
  assert.equal(harness.pending[0].body.scenarios[1].agent, 'my-claude', 'the scenario stays pinned to it')
  harness.reply(200, { ok: true })
  await harness.flush()
  assert.ok(harness.text().includes('settings.saved'))
  assert.equal(harness.host.configReads, readsBefore + 1, 'a confirmed 200 save reads the config back')
  assert.deepEqual(harness.store.get().config.invalidAgents, [], 'the re-read config carries fresh invalidAgents')
  harness.dispose()
}

{
  // A scenario pinned to an agent missing from the form shows it explicitly.
  const harness = settingsHarness({
    agents: [{ id: 'claude', label: 'Claude Code', command: 'claude {prompt}' }],
    scenarios: [state.config.scenarios[0], { ...state.config.scenarios[1], label: 'Orphan', agent: 'gone' }],
  })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.className === 'adx-scenario-toggle'
    && flattenTree(node.props.children).includes('Orphan')))
  const select = harness.nodes().find((node) => node.type === 'select'
    && flattenTree(node.props.children).some((child) => child?.props?.value === 'default'))
  assert.equal(select.props.value, 'gone', 'an unknown pinned agent stays selected')
  assert.ok(flattenTree(select.props.children).includes('settings.scenarioAgentUnknown:gone'), 'it is labelled as unknown')
  harness.change(harness.nodes().find((node) => node.props?.placeholder === 'settings.orgsPlaceholder'), 'dirty')
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save')))
  assert.equal(harness.pending.length, 0, 'an unknown pinned agent blocks saving')
  assert.ok(harness.text().includes('settings.invalidScenarioAgent:Orphan,gone'), 'the error names the scenario and the agent')
  harness.dispose()
}

{
  // Relative times advance with the Page minute tick through memoized Section/Row.
  const generated = Date.parse(snapshot.generatedAt)
  const clock = { now: generated + 5 * 60_000 }
  // A pull request is in one category: counted wins over optional or snoozed
  // when the same id is also listed elsewhere.
  {
    const review = snapshot.sections.find((entry) => entry.id === 'review')
    const respond = snapshot.sections.find((entry) => entry.id === 'respond')
    const both = { ...review.items[0], id: 'pull:77', number: 77, optional: true }
    const sections = snapshot.sections.map((entry) =>
      entry.id === 'review' ? { ...entry, items: [both] }
        : entry.id === 'respond' ? { ...entry, items: [...respond.items, { ...both, section: 'respond', optional: undefined }] }
          : entry)
    const counter = settingsHarness({ snapshotPayload: { ...snapshot, sections } })
    await counter.flush()
    const tip = counter.nodes().find((node) => node.props?.role === 'tooltip')
    const tipText = flattenTree(tip.props.children).filter((node) => typeof node === 'string').join(' ')
    assert.ok(!tipText.includes('count.optional'), 'a counted pull request is not also "not counted": ' + tipText)
    counter.dispose()
  }

  // The header count explains itself: the fixture has 5 actionable items, one
  // pull request in two sections, and one new issue left out.
  {
    const counter = settingsHarness({ snapshotPayload: snapshot })
    await counter.flush()
    const total = counter.nodes().find((node) => node.props?.className === 'adx-total')
    const tip = counter.nodes().find((node) => node.props?.role === 'tooltip')
    assert.ok(total && tip, 'the count has a tooltip')
    assert.equal(total.props.tabIndex, 0, 'the count is reachable by keyboard')
    assert.equal(total.props['aria-describedby'], tip.props.id, 'the tooltip describes the count')
    const tipText = flattenTree(tip.props.children).filter((node) => typeof node === 'string').join(' ')
    assert.ok(tipText.includes('count.title:5'), tipText)
    assert.ok(tipText.includes('count.once'), 'a pull request in two sections is explained')
    assert.ok(tipText.includes('count.excluded:count.issuesOne:1'), tipText)
    const wrap = () => counter.nodes().find((node) => node.props?.className === 'adx-total-wrap')
    const count = () => counter.nodes().find((node) => node.props?.className === 'adx-total')
    let stopped = 0
    count().props.onFocus()
    count().props.onKeyDown({ key: 'Escape', stopPropagation: () => { stopped += 1 } })
    await counter.flush()
    assert.equal(wrap().props['data-dismissed'], 'true', 'Escape hides the tooltip')
    assert.equal(stopped, 1, 'the Escape that hides the tooltip does not also leave Select mode')
    count().props.onKeyDown({ key: 'Escape', stopPropagation: () => { stopped += 1 } })
    assert.equal(stopped, 1, 'a later Escape passes through once the tooltip is hidden')
    wrap().props.onMouseLeave()
    await counter.flush()
    assert.equal(wrap().props['data-dismissed'], 'true', 'the pointer leaving keeps a focused count dismissed')
    count().props.onBlur()
    await counter.flush()
    assert.equal(wrap().props['data-dismissed'], 'false', 'leaving the count re-arms it')
    counter.dispose()
  }

  const harness = settingsHarness({ snapshotPayload: snapshot, clock })
  await harness.flush()
  const ages = () => harness.text().match(/time\.minutes:\d+/g) || []
  assert.ok(harness.text().includes('page.updatedAgo:time.minutes:5'), 'header age starts at 5 minutes')
  assert.ok(ages().length > 2 && ages().every((age) => age === 'time.minutes:5'), 'row ages start at 5 minutes')
  clock.now += 2 * 60_000
  await harness.fire(60_000)
  assert.ok(harness.text().includes('page.updatedAgo:time.minutes:7'), 'the header age re-renders on the minute tick')
  assert.ok(ages().every((age) => age === 'time.minutes:7'), 'memoized rows re-render their ages on the tick')
  assert.ok([...harness.timers.values()].some((timer) => timer.delay === 60_000), 'the ticker re-arms itself')
  harness.dispose()
}

{
  // Row and section launch menus: trigger toggling, outside/inside presses,
  // Escape focus return and the row menu's upward flip, driven through the
  // document listeners the real effects register.
  for (const [triggerBottom, flip] of [[100, 'false'], [780, 'true']]) {
    const harness = settingsHarness({ snapshotPayload: snapshot, layout: { innerHeight: 800, menuHeight: 200, triggerBottom } })
    await harness.flush()
    const rowTrigger = () => harness.nodes().find((node) => node.type === 'button' && node.props['aria-label'] === 'launch.title')
    const menu = () => harness.nodes().find((node) => node.props?.className === 'adx-launch-menu')
    harness.click(rowTrigger())
    assert.equal(harness.store.get().openMenu, 'review:pull:1', 'the row trigger opens its menu')
    assert.equal(menu().props['data-flip'], flip, 'the row menu flips upward only without room below')
    assert.equal(harness.listeners('mousedown'), 1, 'one open menu listens for outside presses')
    const firstItem = harness.nodes().find((node) => node.props?.role === 'menuitem')
    assert.equal(harness.focused(), harness.keyOf(firstItem), 'opening focuses the first menu item')
    // A real click on the open trigger is mousedown (ignored by the outside
    // handler) followed by the trigger's own toggle.
    harness.dispatch('mousedown', rowTrigger())
    assert.equal(harness.store.get().openMenu, 'review:pull:1', 'pressing the trigger does not close via the document handler')
    harness.click(rowTrigger())
    assert.equal(harness.store.get().openMenu, null, 'the trigger click toggles the menu closed')
    assert.equal(harness.listeners('mousedown'), 0, 'closing removes the document listeners')
    harness.click(rowTrigger())
    harness.dispatch('mousedown', firstItem)
    assert.equal(harness.store.get().openMenu, 'review:pull:1', 'presses inside the menu keep it open')
    harness.dispatch('mousedown', null)
    assert.equal(harness.store.get().openMenu, null, 'an outside press closes the menu')
    harness.click(rowTrigger())
    harness.dispatch('keydown', null, { key: 'Enter' })
    assert.equal(harness.store.get().openMenu, 'review:pull:1', 'other keys keep the menu open')
    harness.dispatch('keydown', null, { key: 'Escape' })
    assert.equal(harness.store.get().openMenu, null, 'Escape closes the row menu')
    assert.equal(harness.focused(), harness.keyOf(rowTrigger()), 'Escape returns focus to the row trigger')

    const sectionTrigger = () => harness.nodes().find((node) => node.type === 'button' && node.props['aria-label'] === 'launch.sectionTitle')
    harness.click(sectionTrigger())
    assert.equal(harness.store.get().openMenu, 'section:review', 'the section trigger opens its menu')
    harness.dispatch('mousedown', sectionTrigger())
    assert.equal(harness.store.get().openMenu, 'section:review', 'pressing the section trigger is left to its toggle')
    harness.click(sectionTrigger())
    assert.equal(harness.store.get().openMenu, null, 'the section trigger toggles its menu closed')
    harness.click(sectionTrigger())
    harness.dispatch('keydown', null, { key: 'Escape' })
    assert.equal(harness.store.get().openMenu, null, 'Escape closes the section menu')
    assert.equal(harness.focused(), harness.keyOf(sectionTrigger()), 'Escape returns focus to the section trigger')
    harness.click(sectionTrigger())
    harness.click(rowTrigger())
    assert.equal(harness.store.get().openMenu, 'review:pull:1', 'opening a row menu replaces the section menu')
    assert.equal(harness.listeners('mousedown'), 1, 'only the open menu keeps a document listener')
    harness.dispose()
    assert.equal(harness.listeners('mousedown') + harness.listeners('keydown'), 0, 'unmount removes menu listeners')
  }
}

{
  const harness = settingsHarness()
  await harness.flush()
  const button = (label) => harness.nodes().find((node) => node.type === 'button' && node.props.children.includes(label))
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  harness.click(button('settings.agentFind'))
  assert.equal(harness.pendingDiscoveries.length, 1, 'Find agents starts one real discovery request')
  assert.deepEqual(harness.pendingDiscoveries[0].body, { commands: ['claude {prompt}', 'codex {prompt}'] },
    'the scan sends the form commands for the host to exclude')
  const agentNames = () => harness.nodes().filter((node) => node.props?.['aria-label'] === 'settings.agentName')
  harness.change(agentNames()[0], 'My edited Claude')
  const remove = harness.nodes().filter((node) => node.props?.['aria-label'] === 'settings.agentRemove')
  harness.click(remove[1])
  harness.click(button('settings.agentAdd'))
  harness.change(agentNames()[1], 'My local agent')
  const commands = () => harness.nodes().filter((node) => node.props?.['aria-label'] === 'settings.agentCommand')
  harness.change(commands()[1], 'aider {prompt}')
  harness.change(commands()[0], 'my-claude {prompt}')
  // An older host ignores the commands and returns every installed agent.
  harness.pendingDiscoveries.shift().resolve({
    status: 200, ok: true, json: async () => ({ ok: true, found: [
      { id: 'claude', label: 'Claude Code', command: 'claude {prompt}' },
      { id: 'codex', label: 'Codex', command: 'codex {prompt}' },
      { id: 'claude-alias', label: 'Claude alias', command: 'claude {prompt}' },
      { id: 'aider', label: 'Aider', command: 'aider {prompt}' },
      { id: 'gemini', label: 'Gemini', command: 'gemini {prompt}' },
    ] }),
  })
  await harness.flush()
  assert.deepEqual(agentNames().map((node) => node.props.value), ['My edited Claude', 'My local agent', 'Gemini'],
    'discovery merges into current edits, preserves removals/additions, and deduplicates current commands')
  harness.click(button('settings.save'))
  assert.equal(harness.pending.length, 1, 'merged discovery leaves a valid, saveable form')
  assert.deepEqual(harness.pending[0].body.agents.map((agent) => agent.label), ['My edited Claude', 'My local agent', 'Gemini'])
  assert.deepEqual(harness.pending[0].body.agents.map((agent) => agent.command), ['my-claude {prompt}', 'aider {prompt}', 'gemini {prompt}'],
    'saving preserves edited commands without rediscovering their previous executables')
  harness.reply(200, { ok: true })
  await harness.flush()
  harness.dispose()
}

for (const host of ['current', 'older']) {
  // The current host parses executables, excludes the sent commands' ones and
  // reports `executable`; the client then only drops entries sharing an
  // executable. An older host has neither: exact command strings and the
  // program word are compared (a quoted path with spaces is not split right
  // by that heuristic, so a respelled path can still be added).
  const current = '"/tmp/agent dir/claude" {prompt}'
  const harness = settingsHarness({ agents: [{ id: 'claude', label: 'Existing', command: current }] })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.agentFind')))
  const request = harness.pendingDiscoveries.shift()
  assert.deepEqual(request.body.commands, [current])
  const found = host === 'current'
    ? [
        { id: 'gemini', label: 'Gemini', command: 'gemini {prompt}', executable: 'gemini' },
        { id: 'gemini-alt', label: 'Gemini again', command: 'gemini --x {prompt}', executable: 'gemini' },
        { id: 'codex', label: 'Codex', command: 'codex {prompt}', executable: 'codex' },
      ]
    : [
        { id: 'same', label: 'Same command', command: current },
        { id: 'alias', label: 'Respelled', command: '/tmp/agent\\ dir/claude {prompt}' },
        { id: 'codex', label: 'Codex', command: 'codex {prompt}' },
      ]
  request.resolve({ status: 200, ok: true, json: async () => ({ ok: true, found }) })
  await harness.flush()
  assert.deepEqual(harness.nodes().filter((node) => node.props?.['aria-label'] === 'settings.agentName').map((node) => node.props.value),
    host === 'current' ? ['Existing', 'Gemini', 'Codex'] : ['Existing', 'Respelled', 'Codex'],
    host + ' host: discovery deduplication')
  harness.dispose()
}

{
  // An older host returns `claude {prompt}` although `claude --model opus
  // {prompt}` is configured: the program word matches, so no second row.
  const harness = settingsHarness({ agents: [{ id: 'mine', label: 'Opus Claude', command: 'claude --model opus {prompt}' }] })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.agentFind')))
  const request = harness.pendingDiscoveries.shift()
  request.resolve({ status: 200, ok: true, json: async () => ({ ok: true, found: [
    { id: 'claude', label: 'Claude Code', command: 'claude {prompt}' },
    { id: 'codex', label: 'Codex', command: 'FOO=1 codex {prompt}' },
  ] }) })
  await harness.flush()
  assert.deepEqual(harness.nodes().filter((node) => node.props?.['aria-label'] === 'settings.agentName').map((node) => node.props.value),
    ['Opus Claude', 'Codex'], 'an older host cannot add a second row for an already configured program')
  harness.dispose()
}

for (const platform of ['win32', 'darwin']) {
  // The program word follows the host's agentExecutable: Windows runs a
  // leading VAR=value word as the program (PowerShell has no such prefix), so
  // `FOO=1 codex` does not configure codex there and discovery may add it.
  const harness = settingsHarness({
    agents: [{ id: 'mine', label: 'Prefixed Codex', command: 'FOO=1 codex {prompt}' }],
    configExtra: { platform },
  })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.agentFind')))
  harness.pendingDiscoveries.shift().resolve({ status: 200, ok: true, json: async () => ({ ok: true, found: [
    { id: 'codex', label: 'Codex', command: 'codex {prompt}' },
  ] }) })
  await harness.flush()
  assert.deepEqual(harness.nodes().filter((node) => node.props?.['aria-label'] === 'settings.agentName').map((node) => node.props.value),
    platform === 'win32' ? ['Prefixed Codex', 'Codex'] : ['Prefixed Codex'], platform + ': the program word of a VAR=value command')
  harness.dispose()
}

for (const labels of [{ sections: { review: 'awaiting my review', rereview: 're-review after changes' }, reasons: { 'review-requested': 'my review requested' } }, undefined]) {
  // The preview uses the host's prompt labels (`config.labels`); an older host
  // has none and the preview shows the codes.
  const harness = settingsHarness({
    scenarios: [state.config.scenarios[0], state.config.scenarios[2]],
    configExtra: labels === undefined ? {} : { labels },
  })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.className === 'adx-scenario-toggle'
    && flattenTree(node.props.children).includes('review-all')))
  const preview = flattenTree(harness.nodes().find((node) => node.type === 'pre').props.children).join('')
  if (labels === undefined) {
    assert.ok(preview.includes('Items: 1 · sections: review ·'), 'an older host previews section codes')
    assert.ok(preview.includes('reason: review-requested'), 'an older host previews reason codes')
  } else {
    assert.ok(preview.includes('Items: 1 · sections: awaiting my review ·'), 'host section labels are previewed')
    assert.ok(preview.includes('reason: my review requested'), 'host reason labels are previewed')
    assert.ok(!preview.includes('changes-after-my-review'), 'the sample represents one group')
  }
  harness.dispose()
}

const sshDraftConfig = { supportsEditablePrompt: true, sshServers: [{ alias: 'build', agent: 'claude' }], sshAgents: [{ id: 'claude', label: 'Claude Code' }] }

for (const [edited, early] of [[false, false], [true, false], [false, true]]) {
  // On Windows the host renders a local draft for PowerShell and an SSH draft
  // for a POSIX shell: choosing an SSH host renders an unedited draft again
  // for it, also when the local draft was still loading. An edited draft is
  // the user's text and is kept.
  const harness = settingsHarness({ snapshotPayload: snapshot, prompt: 'Review this pull request', configExtra: { ...sshDraftConfig, platform: 'win32' } })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'launch.title'))
  const field = (name, tag) => flattenTree(harness.nodes().find((node) => node.type === 'label' &&
    node.props.children.includes(name)).props.children).find((node) => node.type === tag)
  const prompts = () => harness.launches.filter((request) => request.url === '/triage-desk/prompt')
  if (early) harness.change(field('launch.machine', 'select'), 'build')
  await harness.flush()
  assert.equal(prompts()[0].body.sshAlias, undefined, 'a local draft names no SSH host')
  if (edited) harness.change(field('launch.prompt', 'textarea'), 'My own words')
  if (!early) harness.change(field('launch.machine', 'select'), 'build')
  await harness.flush()
  if (edited) {
    assert.equal(prompts().length, 1, 'an edited draft is not rendered again')
    assert.equal(field('launch.prompt', 'textarea').props.value, 'My own words')
  } else {
    assert.equal(prompts().length, 2, 'the draft is rendered again for the SSH host')
    assert.equal(prompts()[1].body.sshAlias, 'build')
    assert.equal(field('launch.prompt', 'textarea').props.value, 'Review this pull request')
  }
  harness.dispose()
}

{
  const harness = settingsHarness({ snapshotPayload: snapshot, prompt: 'Review this pull request', configExtra: sshDraftConfig })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'launch.title'))
  await harness.flush()
  const field = (name, tag) => flattenTree(harness.nodes().find((node) => node.type === 'label' &&
    node.props.children.includes(name)).props.children).find((node) => node.type === tag)
  assert.equal(field('launch.prompt', 'textarea').props.value, 'Review this pull request')
  harness.change(field('launch.prompt', 'textarea'), 'Review only the schema migration')
  const original = snapshot.sections[0].items[0]
  harness.host.snapshot = { ...snapshot, sections: snapshot.sections.slice(1).map((section) => section.id === 'rereview'
    ? { ...section, items: [...section.items, { ...original, section: section.id }] } : section) }
  await harness.store.load(true)
  await harness.flush()
  assert.equal(field('launch.prompt', 'textarea').props.value, 'Review only the schema migration')
  harness.change(field('launch.machine', 'select'), 'build')
  await harness.flush()
  assert.equal(field('launch.prompt', 'textarea').props.value, 'Review only the schema migration')
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('launch.open')))
  await harness.flush()
  const request = harness.launches.at(-1)
  assert.equal(request.url, '/triage-desk/launch')
  assert.equal(request.body.sshAlias, 'build')
  assert.equal(request.body.agent, 'claude')
  assert.equal(request.body.draft, 'Review only the schema migration')
  assert.equal(request.body.url, original.url)
  assert.equal(request.body.section, 'review')
  harness.dispose()
}

{
  // Open on an SSH host behaves like a local launch: the menu shows its busy
  // head while the host opens the terminal, closes with a toast on success,
  // and stays open with the error when the launch fails.
  const harness = settingsHarness({ snapshotPayload: snapshot, prompt: 'Review this pull request', configExtra: sshDraftConfig })
  await harness.flush()
  const trigger = () => harness.nodes().find((node) => node.props?.['aria-label'] === 'launch.title')
  const head = () => harness.nodes().find((node) => node.props?.className === 'adx-launch-menu-head')
  const openButton = () => harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('launch.open'))
  harness.click(trigger())
  await harness.flush()
  harness.change(labeledControl(harness, 'launch.machine', 'select'), 'build')
  await harness.flush()
  harness.host.holdLaunches = true
  harness.click(openButton())
  await harness.flush()
  assert.equal(harness.launches.at(-1).body.sshAlias, 'build')
  assert.deepEqual(flattenTree(head().props.children), ['launch.opening'], 'an SSH launch shows the busy head while it runs')
  assert.equal(openButton().props.disabled, true, 'Open is disabled while the SSH launch runs')
  harness.host.pendingLaunches.shift()()
  harness.host.holdLaunches = false
  await harness.flush()
  assert.equal(harness.store.get().openMenu, null, 'a successful SSH launch closes the menu')
  assert.ok(harness.store.get().toast, 'a successful SSH launch shows its toast')
  harness.click(trigger())
  await harness.flush()
  harness.change(labeledControl(harness, 'launch.machine', 'select'), 'build')
  await harness.flush()
  harness.host.launchError = { code: 'open-failed', message: 'no terminal emulator found' }
  harness.click(openButton())
  await harness.flush()
  assert.equal(harness.store.get().openMenu, 'review:pull:1', 'a failed SSH launch keeps the menu open')
  const alert = harness.nodes().find((node) => node.props?.className === 'adx-launch-error')
  assert.ok(alert && flattenTree(alert.props.children).includes('launch.failed'), 'a failed SSH launch shows its error')
  assert.deepEqual(flattenTree(head().props.children), ['launch.openWith'], 'a failed SSH launch leaves the busy state')
  harness.dispose()
}

{
  // A section can still open a generic editable draft after its templates are removed.
  const harness = settingsHarness({ snapshotPayload: snapshot, scenarios: [], configExtra: { supportsEditablePrompt: true } })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'launch.sectionTitle'))
  await harness.flush()
  assert.equal(harness.launches[0].body.urls.length, 1)
  assert.ok(harness.nodes().some((node) => node.type === 'textarea' && !node.props.disabled))
  assert.ok(harness.text().includes('(1)'))
  harness.dispose()
}

{
  const harness = settingsHarness({ snapshotPayload: snapshot, configExtra: { supportsEditablePrompt: true } })
  const openGroup = () => harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'launch.sectionTitle'))
  await harness.flush()
  openGroup()
  await harness.flush()
  const prompt = () => harness.nodes().find((node) => node.type === 'textarea')
  const original = harness.launches[0].body.urls
  harness.change(prompt(), 'Review the original group')
  const added = { ...snapshot.sections[1].items[0], section: 'review', reason: 'review-requested' }
  harness.host.snapshot = { ...snapshot, sections: snapshot.sections.map((section) => section.id === 'review'
    ? { ...section, items: [...section.items, added] } : section) }
  await harness.store.load(true)
  await harness.flush()
  assert.equal(prompt().props.value, 'Review the original group')
  assert.ok(harness.text().includes('(1)'), 'the open draft still targets one item')
  assert.equal(harness.launches.length, 1)
  const agent = harness.nodes().find((node) => node.type === 'label' && node.props.children.includes('launch.agent'))
  harness.change(flattenTree(agent.props.children).find((node) => node.type === 'select'), state.config.agents[0].id)
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('launch.open')))
  await harness.flush()
  const launched = harness.launches.at(-1)
  assert.equal(launched.url, '/triage-desk/launch')
  assert.deepEqual(launched.body.urls, original)
  assert.equal(launched.body.draft, 'Review the original group')
  openGroup()
  await harness.flush()
  assert.deepEqual(harness.launches.at(-1).body.urls, [...original, added.url])
  harness.dispose()
}

function labeledControl(harness, label, type = 'select') {
  const field = harness.nodes().find((node) => node.type === 'label' && node.props.children.includes(label))
  return flattenTree(field?.props.children || []).find((node) => node.type === type)
}

const runOnConfig = { supportsRunOn: true, supportsTaskDefault: true, defaultScenario: '', supportsEditablePrompt: true, supportsSshRepositoryFolders: true,
  sshServers: [{ alias: 'builder', agent: 'codex', folders: [], alternatives: [] }],
  sshHosts: ['builder', 'BUILDER', 'staging'], sshAgents: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }] }

{
  const harness = settingsHarness({ snapshotPayload: snapshot, configExtra: runOnConfig })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'launch.title'))
  await harness.flush()
  const machine = labeledControl(harness, 'launch.machine')
  assert.deepEqual(flattenTree(machine.props.children).filter((node) => node.type === 'option').map((node) => node.props.value),
    ['', 'builder', 'BUILDER', 'staging'])
  assert.equal(harness.host.probed, undefined)
  harness.host.sshError = 'Connection refused'
  harness.change(machine, 'builder')
  await harness.flush()
  assert.equal(labeledControl(harness, 'launch.agent').props.value, 'codex', 'a failed batch check keeps the saved SSH choice')
  harness.change(labeledControl(harness, 'launch.prompt', 'textarea'), 'Preserve this edit')
  harness.change(machine, 'staging')
  await harness.flush()
  assert.ok(harness.text().includes('Connection refused'))
  assert.ok(flattenTree(labeledControl(harness, 'launch.agent').props.children).some((node) => node.props?.value === 'codex'),
    'an interactive-only host permits a manual agent choice')
  assert.equal(labeledControl(harness, 'launch.agent').props.value, '')
  harness.host.sshError = ''
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('launch.retry')))
  await harness.flush()
  const agent = labeledControl(harness, 'launch.agent')
  harness.change(agent, 'claude')
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('launch.open')))
  await harness.flush()
  assert.deepEqual(harness.host.probed, ['builder', 'staging', 'staging'])
  assert.equal(harness.launches.at(-1).body.sshAlias, 'staging')
  assert.equal(harness.launches.at(-1).body.draft, 'Preserve this edit')
  harness.dispose()
}

for (const machine of ['', 'staging']) {
  const harness = settingsHarness({ snapshotPayload: snapshot, configExtra: { ...runOnConfig, supportsTerminalTarget: true } })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'launch.title'))
  await harness.flush()
  harness.host.sshAgents = []
  if (machine) {
    harness.change(labeledControl(harness, 'launch.machine'), machine)
    await harness.flush()
  }
  const picker = () => labeledControl(harness, 'launch.agent')
  const terminal = flattenTree(picker().props.children).find((node) => node.type === 'option' && node.props.children.includes('launch.terminalTarget'))
  assert.ok(terminal, 'offer a terminal regardless of installed agents')
  if (!machine) {
    harness.change(labeledControl(harness, 'launch.prompt', 'textarea'), 'Keep this draft')
    harness.change(picker(), terminal.props.value)
    harness.change(picker(), 'claude')
    assert.equal(labeledControl(harness, 'launch.prompt', 'textarea').props.value, 'Keep this draft')
  }
  harness.change(picker(), terminal.props.value)
  assert.equal(labeledControl(harness, 'launch.prompt', 'textarea'), undefined)
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('launch.open')))
  await harness.flush()
  const body = harness.launches.at(-1).body
  assert.equal(body.target, 'terminal')
  assert.equal(body.sshAlias, machine || undefined)
  assert.equal(body.agent, undefined)
  assert.equal(body.draft, undefined)
  harness.dispose()
}

{
  const harness = settingsHarness({ configExtra: runOnConfig })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  const text = harness.text()
  const groups = harness.nodes().filter((node) => node.type === 'details')
  const github = groups.find((group) => group.props.children[0]?.props.children.includes('settings.githubTitle'))
  assert.ok(github, 'GitHub has its own connection card')
  assert.equal(github.props.open, false, 'connected accounts start collapsed')
  // What every forge shares sits outside the cards, open, so it is found with the
  // GitHub card collapsed and by someone who uses only GitCode.
  const inboxGroup = groups.find((group) => group.props.children[0]?.props.children.includes('settings.inboxSection'))
  assert.ok(inboxGroup && inboxGroup.props.open, 'the shared inbox settings are their own open section')
  for (const key of ['settings.refresh', 'settings.green', 'settings.bots']) {
    assert.ok(flattenTree(inboxGroup.props.children).includes(key), key + ' is an inbox setting')
    assert.ok(!flattenTree(github.props.children).includes(key), key + ' is not GitHub\'s')
  }
  assert.ok(text.indexOf('settings.gitcodeTitle') < text.indexOf('settings.inboxSection'), 'the inbox settings follow the connection cards')
  harness.click(github.props.children[0])
  assert.ok(harness.nodes().some((node) => node.type === 'details' && node.props.open &&
    node.props.children[0]?.props.children.includes('settings.githubTitle')))
  const fields = flattenTree(github.props.children)
  for (const key of ['settings.orgs', 'settings.personal']) {
    assert.ok(fields.includes(key), key + ' stays in GitHub')
  }
  assert.ok(text.indexOf('settings.bots') < text.indexOf('settings.agentsSection'))
  harness.host.authError = 'Host timeout'
  await harness.store.loadAuth(true)
  await harness.flush()
  const authSummary = () => harness.nodes().find((node) => node.type === 'summary' && node.props.children.includes('settings.githubTitle'))
  harness.click(authSummary())
  assert.ok(flattenTree(authSummary().props.children).includes('settings.githubAuthError:Host timeout'))
  assert.ok(!flattenTree(authSummary().props.children).includes('settings.githubConnected:tester'))
  harness.host.authError = ''
  await harness.store.loadAuth(true)
  await harness.flush()
  // The header shows the status the same way GitCode's card does: a toned dot and the account.
  const githubBadge = statusOf(authSummary())
  assert.equal(githubBadge.props['data-tone'], 'ok')
  assert.ok(flattenTree(githubBadge.props.children).includes('settings.githubConnected:tester'))
  {
    // gh signed in but its output named no account: plain "Connected", never a stray "@".
    const saved = state.auth
    state.auth = { ...saved, login: null }
    await harness.store.loadAuth(true)
    await harness.flush()
    const badge = statusOf(authSummary())
    assert.ok(flattenTree(badge.props.children).includes('settings.githubConnectedNoLogin'))
    assert.equal(badge.props['data-tone'], 'ok')
    state.auth = saved
    await harness.store.loadAuth(true)
    await harness.flush()
  }
  const pick = () => labeledControl(harness, 'launch.machine')
  harness.change(labeledControl(harness, 'settings.foldersOn'), 'staging')
  harness.change(labeledControl(harness, 'settings.ssh.folders', 'textarea'), '~/projects')
  harness.host.sshError = 'Authentication requires a terminal'
  harness.change(pick(), 'staging')
  await harness.flush()
  assert.equal(labeledControl(harness, 'settings.defaultAgent').props.value, '', 'folder edits do not assign an agent')
  assert.equal(labeledControl(harness, 'settings.defaultAgent').props.disabled, false)
  harness.host.sshError = ''
  harness.change(pick(), 'builder')
  await harness.flush()
  assert.equal(labeledControl(harness, 'settings.defaultAgent').props.value, 'codex', 'retain a missing preferred agent')
  harness.host.sshAgents = []
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.scanAgain')))
  await harness.flush()
  const missingDefault = labeledControl(harness, 'settings.defaultAgent')
  assert.equal(missingDefault.props.disabled, false, 'the saved preference can be cleared after an empty scan')
  harness.change(missingDefault, '')
  delete harness.host.sshAgents
  harness.change(pick(), 'staging')
  await harness.flush()
  assert.ok(harness.text().includes('settings.scenarios'))
  assert.ok(!harness.text().includes('settings.manageAgents'))
  harness.change(labeledControl(harness, 'settings.defaultAgent'), 'claude')
  harness.change(pick(), '')
  assert.ok(harness.text().includes('settings.manageAgents'))
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save')))
  assert.deepEqual(harness.pending[0].body.sshServers.map(({ alias, agent }) => [alias, agent]),
    [['builder', ''], ['staging', 'claude']])
  assert.equal(harness.pending[0].body.defaultAgent, state.config.defaultAgent)
  harness.dispose()
}

{
  const savedHost = { alias: 'Prod', agent: 'codex', alternatives: ['claude'], folders: ['~/projects', '/work'] }
  const otherHost = { alias: 'unrelated', agent: '', alternatives: [], folders: ['/srv'] }
  const harness = settingsHarness({ configExtra: { ...runOnConfig,
    sshServers: [savedHost, otherHost], sshHosts: ['prod', 'Prod', 'unrelated'] } })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  const button = (label) => harness.nodes().find((node) => node.type === 'button' && node.props.children.includes(label))
  const alias = () => labeledControl(harness, 'settings.ssh.alias', 'input')
  harness.change(labeledControl(harness, 'settings.foldersOn'), 'Prod')
  harness.change(labeledControl(harness, 'launch.machine'), 'Prod')
  harness.click(button('settings.renameHost'))
  harness.change(alias(), 'unrelated')
  assert.equal(button('settings.applyRename').props.disabled, true, 'another saved host cannot be overwritten')
  harness.change(alias(), 'prod')
  harness.click(button('settings.applyRename'))
  await harness.flush()
  assert.equal(labeledControl(harness, 'launch.machine').props.value, 'prod')
  assert.equal(labeledControl(harness, 'settings.foldersOn').props.value, 'prod')
  assert.equal(labeledControl(harness, 'settings.ssh.folders', 'textarea').props.value, '~/projects\n/work')
  assert.deepEqual(harness.host.probed, ['Prod', 'prod'])
  harness.click(button('settings.save'))
  assert.deepEqual(harness.pending[0].body.sshServers, [{ ...savedHost, alias: 'prod' }, otherHost])
  harness.dispose()
}

{
  const template = { ...state.config.scenarios[1], label: 'Pinned template', agent: 'claude' }
  const harness = settingsHarness({ configExtra: runOnConfig, scenarios: [template] })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.className === 'adx-scenario-toggle'))
  assert.ok(harness.text().includes('settings.localOverride:Claude Code'))
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.useMachineDefault')))
  assert.ok(!harness.text().includes('settings.localOverride'))
  assert.ok(!harness.nodes().some((node) => node.type === 'label' && flattenTree(node.props.children).includes('settings.scenarioAgent')))
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save')))
  assert.equal(harness.pending[0].body.scenarios[0].agent, 'default')
  harness.dispose()
}

function scenarioPicker(harness) {
  return harness.nodes().find((node) => node.type === 'select' && node.props.className === 'adx-select'
    && flattenTree(node.props.children).some((child) => child.type === 'option'))
}
function menuAction(harness, label) {
  return harness.nodes().find((node) => node.props?.role === 'menuitem' && node.props.children.includes(label))
}

{
  const { feedback: feedbackLabel, ...legacySections } = SCENARIO_SECTION_LABELS
  for (const advertisedSections of [legacySections, undefined, { ...legacySections, feedback: feedbackLabel }]) {
    const supportsFeedback = Boolean(advertisedSections?.feedback)
    const hostSections = advertisedSections || legacySections
    const scenarios = defaultScenarios().map((scenario) => ({
      ...scenario,
      sections: scenario.sections.filter((section) => Object.hasOwn(hostSections, section)),
    })).filter((scenario) => scenario.sections.length > 0)
    const harness = settingsHarness({ scenarios, configExtra: {
      labels: advertisedSections && { sections: advertisedSections },
      scenarioDefaults: scenarios, defaultScenario: '',
    } })
    await harness.flush()
    harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
    await harness.flush()
    harness.change(harness.nodes().find((node) => node.props?.placeholder === 'settings.orgsPlaceholder'), 'edited-org')
    harness.click(harness.nodes().find((node) => node.props?.className === 'adx-scenario-toggle'
      && flattenTree(node.props.children).includes('review-pr')))
    const button = (label) => harness.nodes().find((node) => node.type === 'button' && node.props.children.includes(label))
    assert.ok(button('section.review'), 'the scenario editor offers the existing Review binding')
    const feedback = button('section.feedback')
    assert.equal(Boolean(feedback), supportsFeedback, 'Feedback requires an advertised host binding')
    if (supportsFeedback) harness.click(feedback)
    harness.click(button('settings.save'))
    assert.deepEqual(harness.pending[0].body.orgs, ['edited-org'])
    const savedScenarios = harness.pending[0].body.scenarios
    assert.ok(savedScenarios.every((scenario) => scenario.sections.every((section) => Object.hasOwn(hostSections, section))),
      'the settings save only sends bindings accepted by this host')
    assert.deepEqual(savedScenarios.find((scenario) => scenario.id === 'review-pr').sections,
      supportsFeedback ? ['review', 'feedback'] : ['review'])
    harness.reply(200, { ok: true })
    await harness.flush()
    assert.ok(harness.text().includes('settings.saved'))
    harness.dispose()
  }
}

{
  const harness = settingsHarness({ agents: [], configExtra: { defaultAgent: 'dsh', defaultScenario: '',
    supportsSshRepositoryFolders: true, supportsTaskDefault: true, sshServers: [{ alias: 'old', cwd: '/original', agent: 'claude' }],
    sshAgents: [{ id: 'claude', label: 'Claude' }, { id: 'codex', label: 'Codex' }] } })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  const action = (label) => harness.nodes().find((node) => node.type === 'button' && node.props.children.includes(label))
  const fields = (label, type) => harness.nodes().filter((node) => node.type === 'label' && node.props.children.includes(label))
    .map((node) => flattenTree(node.props.children).find((child) => child.type === type))
  assert.ok(harness.text().includes('settings.byTask'))
  assert.equal(harness.nodes().find((node) => node.props?.id === 'adx-default-scenario').props.value, '')
  assert.equal(fields('settings.ssh.folders', 'textarea')[0].props.value, '/original')
  harness.click(harness.nodes().filter((node) => node.type === 'button' && node.props.children.includes('settings.scan')).at(-1))
  await harness.flush()
  assert.ok(harness.text().includes('acme/widgets'))
  assert.ok(harness.text().includes('/original/fork'))
  harness.click(action('settings.sshAdd'))
  harness.click(action('settings.sshRemove'))
  harness.change(fields('settings.ssh.alias', 'input')[0], 'build')
  harness.change(fields('settings.ssh.folders', 'textarea')[0], '/work one\n/another')
  harness.change(fields('launch.agent', 'select')[0], 'codex')
  fields('Claude', 'input')[0].props.onChange({ target: { checked: true } })
  await harness.flush()
  harness.click(action('settings.sshAdd'))
  harness.change(fields('settings.ssh.alias', 'input')[1], 'test')
  harness.change(fields('settings.ssh.folders', 'textarea')[1], '/work two')
  harness.click(action('settings.save'))
  assert.equal(harness.pending[0].body.defaultScenario, '')
  assert.deepEqual(harness.pending[0].body.sshServers, [
    { alias: 'build', folders: ['/work one', '/another'], alternatives: ['claude'], agent: 'codex' },
    { alias: 'test', folders: ['/work two'], alternatives: [], agent: 'claude' },
  ])
  harness.dispose()
}

{
  // An assigned issue can appear as a mention in Needs your action. A PR in
  // that same section cannot use the saved issue-triage default.
  const mentioned = { ...snapshot.sections.at(-1).items[0], section: 'respond', reason: 'mentioned', assignees: ['tester'] }
  const sections = snapshot.sections.map((entry) => entry.id === 'respond' ? { ...entry, items: [...entry.items, mentioned] } : entry)
  for (const saved of ['', 'triage-issue']) {
    const harness = settingsHarness({ snapshotPayload: { ...snapshot, sections }, scenarios: defaultScenarios(), configExtra: { defaultScenario: saved } })
    await harness.flush()
    const triggers = () => flattenTree(harness.nodes().find((node) => node.props?.['data-section'] === 'respond').props.children)
      .filter((node) => node.props?.['aria-label'] === 'launch.title')
    harness.click(triggers()[0])
    assert.equal(scenarioPicker(harness).props.value, 'reply-thread')
    assert.ok(!scenarioPicker(harness).props.children.flat().some((node) => node.props.value === 'triage-issue'))
    harness.click(triggers()[1])
    assert.equal(scenarioPicker(harness).props.value, 'triage-issue')
    harness.dispose()
  }
}

{
  const assigned = { ...snapshot.sections.at(-1).items[0], section: 'respond', reason: 'assigned-to-you' }
  const sections = snapshot.sections.map((entry) => entry.id === 'respond' ? { ...entry, items: [assigned] } : entry)
  const url = snapshot.sections[0].items[0].url
  const prompt = 'Custom instructions\n\n' + url
  const writes = []
  const harness = settingsHarness({
    snapshotPayload: { ...snapshot, sections }, scenarios: defaultScenarios(),
    configExtra: { defaultScenario: '' }, agents: [], workspace: null, prompt,
    clipboard: { writeText: async (value) => { writes.push(value) } },
  })
  await harness.flush()
  for (const [section, expected] of [['review', 'review-pr'], ['rereview', 'rereview-pr'],
    ['respond', 'triage-issue'], ['issues', 'triage-issue']]) {
    const panel = harness.nodes().find((node) => node.props?.['data-section'] === section)
    harness.click(flattenTree(panel.props.children).find((node) => node.props?.['aria-label'] === 'launch.title'))
    assert.equal(scenarioPicker(harness).props.value, expected)
    assert.equal(menuAction(harness, 'launch.prepare').props.disabled, true)
    harness.click(menuAction(harness, 'launch.copyPrompt'))
    await harness.flush()
    assert.equal(harness.launches.at(-1).url, '/triage-desk/prompt')
    assert.equal(harness.launches.at(-1).body.scenario, expected)
    assert.equal(harness.store.get().toast.text, 'launch.promptCopied')
    assert.equal(writes.at(-1), prompt)
    harness.dispatch('keydown', null, { key: 'Escape' })
  }
  harness.dispose()

  const fallback = settingsHarness({ snapshotPayload: snapshot, prompt,
    clipboard: { writeText: async () => { throw new Error('denied') } } })
  await fallback.flush()
  fallback.click(fallback.nodes().find((node) => node.props?.['aria-label'] === 'launch.sectionTitle'))
  fallback.click(menuAction(fallback, 'launch.copyPrompt'))
  await fallback.flush()
  assert.equal(fallback.host.selectedText, prompt)
  assert.equal(fallback.focused(), fallback.keyOf(fallback.nodes().find((node) => node.type === 'textarea')))
  fallback.click(menuAction(fallback, 'launch.prepare'))
  await fallback.flush()
  assert.deepEqual(fallback.launches.map((call) => call.url), ['/triage-desk/prompt', '/triage-desk/launch'])
  assert.deepEqual(fallback.launches[0].body, fallback.launches[1].body)
  assert.deepEqual(fallback.launches[0].body.urls, [url], 'copy and prepare include only the first-review group')
  fallback.dispose()
}

{
  const servers = [{ alias: 'first', cwd: '/work/one', agent: 'claude' }, { alias: 'second', cwd: '/work/two', agent: 'codex' }]
  const harness = settingsHarness({ snapshotPayload: snapshot, agents: [], workspace: null,
    configExtra: { sshServers: servers, sshAgents: [{ id: 'codex', label: 'Codex' }], defaultAgent: 'dsh' } })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'launch.title'))
  const picker = harness.nodes().find((node) => node.props?.className?.includes('adx-launch-agent-select'))
  harness.change(picker, 'ssh:second')
  harness.change(scenarioPicker(harness), 'review-pr')
  assert.ok(harness.text().includes('/work/two'))
  harness.click(menuAction(harness, 'launch.prepare'))
  await harness.flush()
  assert.equal(harness.launches[0].body.sshAlias, 'second')
  assert.equal(harness.launches[0].body.scenario, 'review-pr')
  assert.equal(harness.store.get().openMenu, null, 'a successful SSH launch closes the menu, as a local one does')
  assert.equal(harness.store.get().toast.text, 'launch.sshConnecting:second,Claude Code')
  harness.dispose()
}

for (const trimmed of [null, { shown: 1, total: 2 }]) {
  const sections = snapshot.sections.map((section) => {
    if (section.id !== 'review') return section
    const item = section.items[0]
    return { ...section, items: [item, { ...item, id: 'pull:99', url: 'https://github.com/tester/example/pull/99' }] }
  })
  const harness = settingsHarness({
    snapshotPayload: { ...snapshot, sections }, trimmed,
    terminal: { id: 'terminal', label: 'Terminal', fallback: true },
    configExtra: { sshServers: [{ alias: 'build', folders: ['/work'], agent: 'claude' }] },
  })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'launch.sectionTitle'))
  harness.change(harness.nodes().find((node) => node.props?.className?.includes('adx-launch-agent-select')), 'ssh:build')
  harness.click(menuAction(harness, 'launch.prepare'))
  await harness.flush()
  assert.equal(harness.launches[0].body.urls.length, 2)
  assert.equal(harness.store.get().openMenu, null, 'a successful SSH launch closes the section menu')
  assert.equal(harness.store.get().toast.text,
    'launch.sshConnecting:build,Claude Code' + 'launch.terminalFallback' + (trimmed ? 'launch.trimmed:1,2' : ''),
    'SSH confirmation names the destination, flags the terminal fallback and keeps the trimmed count')
  harness.dispose()
}

{
  // Row and section launches through the menus: request bodies and toasts.
  {
    // DSH default (a new profile): a scenario pinned to Codex still runs Codex
    // when the picker is untouched; an unpinned one opens a DSH chat; Settings
    // saves with the DSH default.
    const pinned = { id: 'codex-review', label: 'Codex review', scope: 'item', sections: ['review', 'rereview', 'merge', 'respond', 'ci', 'issues'], prompt: '{url}', agent: 'codex', enabled: true }
    const harness = settingsHarness({
      snapshotPayload: snapshot,
      scenarios: [state.config.scenarios[0], pinned],
      configExtra: { defaultAgent: 'dsh', defaultTarget: 'dsh', effectiveDefaultAgent: 'claude' },
    })
    await harness.flush()
    const rowTrigger = () => harness.nodes().filter((node) => node.type === 'button' && node.props['aria-label'] === 'launch.title')[1]
    harness.click(rowTrigger())
    harness.change(scenarioPicker(harness), 'codex-review')
    harness.click(menuAction(harness, 'launch.prepare'))
    await harness.flush()
    assert.equal(harness.launches[0].url, '/triage-desk/launch', 'a pinned scenario is not overridden by the implicit DSH default')
    assert.equal(harness.launches[0].body.agent, 'codex')
    harness.click(rowTrigger())
    harness.click(menuAction(harness, 'launch.prepare'))
    await harness.flush()
    assert.equal(harness.launches[1].url, '/triage-desk/prompt', 'an unpinned scenario opens the DSH default')
    harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
    await harness.flush()
    harness.change(harness.nodes().find((node) => node.props?.placeholder === 'settings.orgsPlaceholder'), 'edited-org')
    harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save')))
    assert.equal(harness.pending.length, 1, 'a profile with the DSH default can save Settings')
    assert.equal(harness.pending[0].body.defaultAgent, 'dsh')
    harness.dispose()
  }

  const sections = snapshot.sections.map((section) => section.id !== 'rereview' ? section
    : { ...section, items: [{ ...section.items[0], rereviewCause: 'author-reply' }] })
  const harness = settingsHarness({ snapshotPayload: { ...snapshot, sections } })
  await harness.flush()
  const picker = () => harness.nodes().find((node) => node.type === 'select' && node.props.className?.includes('adx-launch-agent-select'))
  const rowTrigger = () => harness.nodes().filter((node) => node.type === 'button' && node.props['aria-label'] === 'launch.title')[1]
  harness.click(rowTrigger())
  assert.equal(harness.store.get().openMenu, 'rereview:pull:2')
  assert.equal(picker().props.value, 'claude', 'the default agent is preselected')
  harness.click(menuAction(harness, 'launch.prepare'))
  await harness.flush()
  assert.equal(harness.launches.length, 1)
  assert.equal(harness.launches[0].url, '/triage-desk/launch')
  assert.equal(harness.launches[0].body.reason, 'author-replied', 'a terminal launch sends the author-replied reason')
  assert.equal(harness.launches[0].body.agent, undefined,
    'an untouched picker sends no agent: the host resolves the default with fresh detection')
  assert.equal(harness.store.get().openMenu, null, 'a successful launch closes the menu')
  assert.equal(harness.store.get().toast.text, 'launch.draft:Claude Code,iTerm2,/work,⌘V')
  harness.click(rowTrigger())
  harness.change(picker(), 'dsh')
  harness.click(menuAction(harness, 'launch.prepare'))
  await harness.flush()
  assert.equal(harness.launches[1].url, '/triage-desk/prompt')
  assert.equal(harness.launches[1].body.reason, 'author-replied', 'a DSH draft sends the author-replied reason')
  assert.equal(harness.store.get().toast.text, 'launch.dshDraft')
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props['aria-label'] === 'launch.sectionTitle'))
  harness.click(menuAction(harness, 'launch.prepare'))
  await harness.flush()
  assert.deepEqual(harness.launches[2].body, {
    scenario: 'review-all', section: 'review',
    urls: ['https://github.com/tester/example/pull/1'],
  }, 'the review action sends only the visible first review')
  assert.equal(harness.store.get().toast.text, 'launch.draft:Claude Code,iTerm2,/work,⌘V')
  harness.dispose()
}

{
  // Terminal choice and prompt delivery: Settings shows this platform's
  // terminals (uninstalled ones disabled), the delivery cards with a warning
  // when typing prompts in is not possible, saves both, and the launch menu
  // says where the agent opens and how it gets the prompt.
  const configExtra = {
    platform: 'linux',
    terminal: 'auto',
    promptDelivery: 'paste',
    terminals: {
      platform: 'linux',
      auto: 'gnome-terminal',
      autoLabel: 'GNOME Terminal',
      options: [
        { id: 'gnome-terminal', label: 'GNOME Terminal', tabs: true, available: true },
        { id: 'ghostty', label: 'Ghostty', tabs: false, available: true },
        { id: 'kitty', label: 'kitty', tabs: false, available: false },
      ],
    },
    promptPaste: { available: true, reason: null },
  }
  const linkOnly = state.config.scenarios.filter((scenario) => scenario.id === 'link')
  const harness = settingsHarness({ snapshotPayload: snapshot, scenarios: linkOnly, configExtra })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  const terminalSelect = () => harness.nodes().find((node) => node.type === 'select' && node.props.id === 'adx-terminal')
  const options = flattenTree(terminalSelect().props.children).filter((node) => node?.type === 'option')
  assert.deepEqual(options.map((node) => node.props.value), ['auto', 'gnome-terminal', 'ghostty', 'kitty'])
  assert.equal(flattenTree(options[0].props.children).join(''), 'settings.terminalAuto:GNOME Terminal')
  assert.equal(options[3].props.disabled, true, 'an uninstalled terminal cannot be picked')
  assert.ok(harness.text().includes('settings.terminalTabs:GNOME Terminal'), 'automatic explains tabs')
  harness.change(terminalSelect(), 'ghostty')
  assert.ok(harness.text().includes('settings.terminalWindows:Ghostty'), 'Ghostty on Linux opens windows')
  const card = (value) => harness.nodes().find((node) => node.props?.role === 'radio' && node.props['data-value'] === value)
  assert.equal(card('paste').props['aria-checked'], 'true', 'typing into the agent is the default')
  assert.ok(harness.text().includes('settings.deliveryClipboardHint:Ctrl+Shift+V'), 'the Linux paste keys are shown')
  harness.click(card('clipboard'))
  assert.equal(card('clipboard').props['aria-checked'], 'true')
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save')))
  assert.equal(harness.pending.length, 1)
  assert.equal(harness.pending[0].body.terminal, 'ghostty')
  assert.equal(harness.pending[0].body.promptDelivery, 'clipboard')
  harness.dispose()

  // Without a usable Python the paste card warns, and a codex launch says clipboard.
  const blocked = settingsHarness({
    snapshotPayload: snapshot,
    configExtra: { ...configExtra, platform: 'darwin', promptPaste: { available: false, reason: 'python-clt' } },
  })
  await blocked.flush()
  blocked.click(blocked.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await blocked.flush()
  assert.ok(blocked.text().includes('settings.pasteUnavailable.python-clt'), 'the missing-tools warning is shown')
  blocked.dispose()

  const menu = settingsHarness({ snapshotPayload: snapshot, configExtra })
  await menu.flush()
  menu.click(menu.nodes().filter((node) => node.type === 'button' && node.props['aria-label'] === 'launch.title')[0])
  assert.ok(menu.text().includes('launch.via.draft:GNOME Terminal'), 'Claude Code opens with its native draft')
  const picker = menu.nodes().find((node) => node.type === 'select' && node.props.className?.includes('adx-launch-agent-select'))
  menu.change(picker, 'codex')
  assert.ok(menu.text().includes('launch.via.paste:GNOME Terminal'), 'Codex gets the prompt typed in')
  menu.dispose()

  // The host's `detectedAgents[id].draft` decides when present (above it is
  // absent and the draft flag decides): `false` for a Windows `.cmd` shim.
  // Absent on Windows (no host verdict, e.g. a failed probe) means no draft.
  for (const [name, claude, via] of [
    ['draft: true', { available: true, path: 'C:\\bin\\claude.exe', executable: 'claude', draft: true }, 'draft'],
    ['draft: false', { available: true, path: 'C:\\npm\\claude.cmd', executable: 'claude', draft: false }, 'paste'],
    ['draft absent', { available: null, path: null, reason: 'probe-failed', executable: 'claude' }, 'paste'],
  ]) {
    const windowsMenu = settingsHarness({
      snapshotPayload: snapshot,
      configExtra: { ...configExtra, platform: 'win32', detectedAgents: { claude } },
    })
    await windowsMenu.flush()
    windowsMenu.click(windowsMenu.nodes().filter((node) => node.type === 'button' && node.props['aria-label'] === 'launch.title')[0])
    assert.ok(windowsMenu.text().includes('launch.via.' + via + ':GNOME Terminal'), name + ' → ' + via)
    windowsMenu.dispose()
  }
}

/* -------------------------------------------- attention badge, counts, snooze */

const tester = { kind: 'user', login: 'tester' }
const acme = { kind: 'org', login: 'acme' }
const pull = (section, number, extra = {}) => ({
  id: 'acme/app#' + number, kind: 'pull', section, source: tester, repo: 'acme/app', number, title: 'PR ' + number,
  url: 'https://github.com/acme/app/pull/' + number, author: { login: 'octo' }, updatedAt: '2026-01-01T09:00:00.000Z',
  reason: 'review-requested', checks: { state: 'success', total: 0, failing: [] }, ...extra,
})
const branchItem = {
  ...pull('ci', 0), id: 'tester@acme/app@main', kind: 'branch', number: undefined, ref: 'main', title: 'main',
  url: 'https://github.com/acme/app/commits/main', commit: 'c1',
}
const inbox = (overrides = {}) => ({
  ok: true, status: 'ok', generatedAt: '2026-01-01T10:00:00.000Z', sources: [tester, acme],
  settings: { refreshSeconds: 1200 }, warnings: [], meta: {},
  sections: [
    { id: 'review', items: overrides.review ?? [pull('review', 1), pull('review', 2, { optional: true }), pull('review', 3, { source: acme })] },
    { id: 'rereview', items: overrides.rereview ?? [] },
    { id: 'feedback', items: overrides.feedback ?? [] },
    { id: 'merge', items: overrides.merge ?? [pull('merge', 5, { source: acme })] },
    { id: 'respond', items: overrides.respond ?? [pull('respond', 4)] },
    { id: 'ci', items: overrides.ci ?? [pull('ci', 4), branchItem] },
    { id: 'issues', items: [{ ...pull('issues', 9), id: 'acme/app#9', kind: 'issue', url: 'https://github.com/acme/app/issues/9' }] },
  ],
  ...(overrides.status ? { status: overrides.status } : {}),
})
{
  const branch = { ...branchItem, defaultBranch: true, checks: { state: 'failure', total: 1, failing: [{ name: 'test' }] } }
  const snapshotPayload = inbox({ ci: [{ ...branch, reason: 'scheduled-run-failed' }] })
  for (const [lang, label] of [['en', 'scheduled run failed'], ['zh', '定时运行失败']]) {
    const harness = settingsHarness({ snapshotPayload, t: dictionaryT(lang) })
    await harness.flush()
    assert.ok(harness.text().includes(label), lang + ' names the scheduled run on the CI row')
  }
}

// GitCode next to GitHub: its group and the viewer's GitCode account as
// sources, a row in cann/ops-nn (a pull request, or an issue, which reads no
// checks), and an inbox naming both forges.
const cann = { forge: 'gitcode', kind: 'org', login: 'cann' }
const gitcodeMe = { forge: 'gitcode', kind: 'user', login: 'gc-user' }
const gitcodeRow = (section, number, { kind = 'pull', ...extra } = {}) => {
  const base = pull(section, number)
  const [prefix, path, checks] = kind === 'issue' ? ['issue', 'issues/', null] : ['pr', 'merge_requests/', base.checks]
  return {
    ...base, kind, forge: 'gitcode', source: cann, repo: 'cann/ops-nn', id: 'gitcode:' + prefix + ':cann/ops-nn#' + number,
    url: 'https://gitcode.com/cann/ops-nn/' + path + number, checks, ...extra,
  }
}
const forgesMeta = (gitcode = 'complete', github = 'complete') => ({ forges: { github: { label: 'GitHub', outcome: github }, gitcode: { label: 'GitCode', outcome: gitcode } } })
/** `inbox(overrides)` with GitCode's sources after GitHub's and both forges' outcomes; `extra` replaces any field. */
const mixedInbox = (overrides, extra = {}) => ({ ...inbox(overrides), sources: [tester, acme, gitcodeMe, cann], meta: forgesMeta(), ...extra })
const memoryStorage = (initial = {}) => {
  const data = { ...initial }
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value) },
    removeItem: (key) => { delete data[key] },
  }
}
const fixAll = { id: 'fix-all', label: 'Fix all', scope: 'section', sections: ['respond', 'ci'], prompt: '{links}', agent: 'default', enabled: true }
function inboxView(harness) {
  const nodes = harness.nodes()
  const chip = (label) => {
    const node = nodes.find((entry) => entry.props?.className === 'adx-chip' && flattenTree(entry.props.children).includes(label))
    return node ? flattenTree(node.props.children).find((child) => child?.props?.className === 'adx-chip-count').props.children[0] : null
  }
  const textOf = (className) => {
    const node = nodes.find((entry) => entry.props?.className === className)
    return node ? flattenTree(node.props.children).join('') : null
  }
  return {
    badge: textOf('adx-badge'),
    badgeHint: nodes.find((entry) => entry.props?.className === 'adx-icon-wrap' && 'title' in entry.props)?.props.title,
    total: textOf('adx-total'),
    all: chip('page.filterAll'),
    chip: (id) => chip('section.' + id),
    rows: nodes.filter((node) => node.props?.className === 'adx-row')
      .map((row) => flattenTree(row.props.children).find((child) => child?.props?.className === 'adx-row-title').props.children[0]),
    snoozedRows: nodes.filter((node) => node.props?.className === 'adx-row' && node.props['data-snoozed'] === 'true').length,
    snoozedChip: nodes.find((node) => node.props?.className === 'adx-chip adx-chip--snoozed'),
    snoozedChipCount: (() => {
      const node = nodes.find((entry) => entry.props?.className === 'adx-chip adx-chip--snoozed')
      return node ? flattenTree(node.props.children).find((child) => child?.props?.className === 'adx-chip-count').props.children[0] : null
    })(),
    toast: nodes.find((node) => node.props?.className === 'adx-toast'),
  }
}
const rowButton = (harness, title, label, nth = 0) => {
  const row = harness.nodes().filter((node) => node.props?.className === 'adx-row'
    && flattenTree(node.props.children).includes(title))[nth]
  return flattenTree(row.props.children).find((node) => node.type === 'button' && node.props['aria-label'] === label)
}

{
  const harness = settingsHarness({ snapshotPayload: inbox({
    rereview: [pull('rereview', 8, { reason: 're-review-requested' }), pull('rereview', 9, { optional: true })],
    feedback: [pull('feedback', 4, { reason: 'changes-requested' }), pull('feedback', 6, { draft: true, reason: 'review-feedback' })],
    respond: [pull('respond', 7, { reason: 'conflict' })],
  }), scenarios: defaultScenarios(), configExtra: { defaultScenario: '' }, withPanel: true })
  await harness.flush()
  const chip = (id) => harness.nodes().find((node) => node.props?.className === 'adx-chip'
    && flattenTree(node.props.children).includes('section.' + id))
  assert.equal(inboxView(harness).chip('reviews'), '7')
  harness.click(chip('reviews'))
  assert.deepEqual(inboxView(harness).rows, ['PR 1', 'PR 2', 'PR 3', 'PR 8', 'PR 9', 'PR 4', 'PR 6'])
  assert.equal(inboxView(harness).total, '8', 'feedback and CI on PR 4 count once')
  harness.click(rowButton(harness, 'PR 8', 'launch.title'))
  assert.equal(scenarioPicker(harness).props.value, 'rereview-pr')
  harness.click(menuAction(harness, 'launch.prepare'))
  await harness.flush()
  assert.equal(harness.launches[0].body.scenario, 'rereview-pr')
  assert.equal(harness.launches[0].body.reason, 're-review-requested')
  harness.click(chip('feedback'))
  assert.deepEqual(inboxView(harness).rows, ['PR 4', 'PR 6'])
  assert.ok(harness.nodes().some((node) => node.type === 'a' && node.props.href.endsWith('/4/files')
    && node.props.children.includes('action.addressChanges')))
  const feedbackLinks = harness.nodes().filter((node) => node.type === 'a' && node.props.href.includes('/pull/6'))
  assert.deepEqual(feedbackLinks.map((node) => node.props.href), ['https://github.com/acme/app/pull/6'])
  assert.ok(rowButton(harness, 'PR 6', 'launch.title'), 'ordinary feedback still offers an agent draft')
  harness.click(rowButton(harness, 'PR 4', 'snooze.button'))
  harness.click(harness.nodes().find((node) => node.props?.['data-choice'] === 'activity'))
  assert.deepEqual(inboxView(harness).rows, ['PR 6'])
  assert.equal(inboxView(harness).chip('reviews'), '6')
  assert.equal(inboxView(harness).total, '7', 'one snooze hides feedback and CI together')
  harness.dispose()
}

{
  // Badge: actionable items once each, optional review requests left out;
  // every list count follows the source filter and the search.
  const harness = settingsHarness({ snapshotPayload: inbox(), withPanel: true })
  await harness.flush()
  let view = inboxView(harness)
  assert.equal(view.badge, '5', 'the badge counts #1, #3, #4 (respond + ci once), #5 and the branch; not the optional #2 or issues')
  assert.equal(view.total, '5', 'the header total matches the badge')
  assert.equal(view.badgeHint, undefined, 'the sidebar badge adds no tooltip next to DSH\'s own panel tooltip')
  assert.ok(harness.nodes().some((node) => node.type === 'path' && node.props.d === 'M9 7H15V9H9L10 8Z'),
    'the sidebar shows the Triage Desk mark (the selected row of the prompt queue)')
  assert.equal(view.all, '8', 'All counts the rows the list shows')
  assert.equal(view.chip('reviews'), '3')
  assert.equal(view.chip('ci'), '2')
  harness.store.set({ sourceFilter: 'github:org:acme' })
  await harness.flush()
  view = inboxView(harness)
  assert.deepEqual(view.rows, ['PR 3', 'PR 5'])
  assert.equal(view.all, '2', 'the All chip follows the source filter')
  assert.equal(view.chip('reviews'), '1', 'section chips follow the source filter')
  assert.equal(view.chip('respond'), null, 'a section without rows for the source has no chip')
  assert.equal(view.total, '2', 'the header total follows the source filter')
  assert.equal(view.badge, '5', 'the sidebar badge stays global')
  harness.store.set({ sourceFilter: 'all' })
  await harness.flush()
  harness.change(harness.nodes().find((node) => node.props?.type === 'search'), 'PR 4')
  view = inboxView(harness)
  assert.deepEqual(view.rows, ['PR 4', 'PR 4'])
  assert.equal(view.all, '2', 'chip counts follow the search')
  assert.equal(view.chip('respond'), '1')
  assert.equal(view.chip('reviews'), null)
  harness.dispose()
}

// Wednesday 7 January 2026, 15:30 local time: "tomorrow" is Thursday 09:00,
// "next week" is Monday 12 January 09:00.
const snoozeNow = new Date(2026, 0, 7, 15, 30).getTime()
const localTime = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
const tomorrowAt = new Date(2026, 0, 8, 9, 0).getTime()
const mondayAt = new Date(2026, 0, 12, 9, 0).getTime()
const snoozeChoice = (harness, title, choice, nth = 0) => {
  harness.click(rowButton(harness, title, 'snooze.button', nth))
  harness.click(harness.nodes().find((node) => node.props?.role === 'menuitem' && node.props['data-choice'] === choice))
}
const sectionMenuItem = (harness, sectionId, label) => {
  const section = harness.nodes().find((node) => node.props?.['data-section'] === sectionId)
  harness.click(flattenTree(section.props.children).find((node) => node.type === 'button' && node.props['aria-label'] === 'launch.sectionTitle'))
  assert.ok(flattenTree(scenarioPicker(harness).props.children).some((child) => typeof child === 'string' && child.startsWith(label)))
  return menuAction(harness, 'launch.prepare')
}
const itemLabel = (harness) => flattenTree(scenarioPicker(harness).props.children).find((child) => typeof child === 'string' && child.startsWith('Fix all'))

{
  // The snooze popover behaves like the launch menu.
  for (const [triggerBottom, flip] of [[100, 'false'], [780, 'true']]) {
    const harness = settingsHarness({
      snapshotPayload: inbox(), clock: { now: snoozeNow }, layout: { innerHeight: 800, menuHeight: 200, triggerBottom },
    })
    await harness.flush()
    const trigger = () => rowButton(harness, 'PR 4', 'snooze.button')
    harness.click(trigger())
    assert.equal(harness.store.get().openMenu, 'snooze:respond:acme/app#4', 'the clock opens the snooze menu of that row')
    const menu = harness.nodes().find((node) => node.props?.role === 'menu')
    assert.equal(menu.props['aria-label'], 'snooze.menu')
    assert.equal(menu.props['data-flip'], flip, 'the snooze menu flips upward only without room below')
    assert.equal(trigger().props['aria-expanded'], 'true')
    const row = harness.nodes().find((node) => node.props?.className === 'adx-row' && node.props['data-menu-open'] === 'true')
    assert.ok(flattenTree(row.props.children).includes('PR 4'), 'the row with the open snooze menu is lifted')
    const items = harness.nodes().filter((node) => node.props?.role === 'menuitem')
    assert.deepEqual(items.map((node) => node.props['data-choice']), ['activity', 'tomorrow', 'next-week'], 'until new activity comes first')
    assert.equal(harness.focused(), harness.keyOf(items[0]), 'opening focuses the first choice')
    const texts = items.map((node) => flattenTree(node.props.children).filter((child) => typeof child === 'string'))
    assert.deepEqual(texts[0], ['snooze.activity', 'snooze.activityHint'])
    assert.deepEqual(texts[1], ['snooze.tomorrowOption', 'snooze.tomorrow:' + localTime(tomorrowAt)], 'tomorrow shows its local time')
    assert.deepEqual(texts[2], ['snooze.nextWeekOption',
      'snooze.on:' + new Date(mondayAt).toLocaleDateString(undefined, { weekday: 'short' }) + ',' + localTime(mondayAt)],
    'next week shows Monday and its local time')
    assert.ok(harness.text().includes('snooze.note'), 'the menu says new activity returns items sooner')
    harness.dispatch('mousedown', trigger())
    assert.equal(harness.store.get().openMenu, 'snooze:respond:acme/app#4', 'pressing the trigger is left to its toggle')
    harness.dispatch('keydown', null, { key: 'Escape' })
    assert.equal(harness.store.get().openMenu, null, 'Escape closes the snooze menu')
    assert.equal(harness.focused(), harness.keyOf(trigger()), 'Escape returns focus to the clock')
    harness.click(trigger())
    harness.dispatch('mousedown', null)
    assert.equal(harness.store.get().openMenu, null, 'an outside press closes the snooze menu')
    harness.click(trigger())
    harness.click(trigger())
    assert.equal(harness.store.get().openMenu, null, 'the clock toggles its menu closed')
    assert.equal(harness.listeners('mousedown'), 0)
    harness.dispose()
  }
}

{
  // Snoozing: id-level hiding, Undo, timed snoozes ending on time and early on
  // new activity, the Snoozed view, section launches and pruning.
  const storage = memoryStorage()
  const stored = () => JSON.parse(storage.data['triage-desk:snoozed:v2'] || '{}')
  const clock = { now: snoozeNow }
  const harness = settingsHarness({
    snapshotPayload: inbox(), withPanel: true, storage, clock, scenarios: [state.config.scenarios[0], fixAll],
  })
  await harness.flush()
  assert.equal(inboxView(harness).snoozedChip, undefined, 'no Snoozed chip without snoozed items')

  snoozeChoice(harness, 'PR 4', 'activity')
  let view = inboxView(harness)
  assert.equal(harness.store.get().openMenu, null, 'picking a choice closes the menu')
  assert.ok(!view.rows.includes('PR 4'), 'a snoozed item leaves every section it was listed in')
  assert.equal(view.badge, '4', 'a snoozed item leaves the badge')
  assert.equal(view.all, '6')
  assert.deepEqual(stored(), { 'acme/app#4': { fingerprint: '2026-01-01T09:00:00.000Z', until: null, at: new Date(snoozeNow).toISOString(), forge: 'github' } },
    'v2 entries keep the fingerprint, the end, the snooze time and the item\'s forge (GitHub without one)')
  assert.equal(view.toast.props.role, 'status')
  assert.deepEqual(flattenTree(view.toast.props.children).filter((child) => typeof child === 'string'), ['snooze.toastActivity', 'snooze.undo'],
    'the toast names the snooze and offers Undo')
  assert.ok([...harness.timers.values()].some((timer) => timer.delay === 6000), 'a toast with an action stays 6 s')
  harness.click(flattenTree(view.toast.props.children).find((node) => node.type === 'button'))
  view = inboxView(harness)
  assert.ok(view.rows.includes('PR 4'), 'Undo brings the item back')
  assert.deepEqual(stored(), {}, 'Undo restores the previous (absent) entry')
  assert.equal(view.toast, undefined, 'Undo closes the toast')
  assert.ok(![...harness.timers.values()].some((timer) => timer.delay === 6000), 'Undo cancels the toast timer')

  snoozeChoice(harness, 'PR 4', 'activity')
  const fixAllItem = sectionMenuItem(harness, 'ci', 'Fix all')
  assert.equal(itemLabel(harness), 'Fix all (1)', 'the section action leaves out snoozed items')
  harness.click(fixAllItem)
  await harness.flush()
  assert.deepEqual(harness.launches.at(-1).body.urls, ['https://github.com/acme/app/commits/main'], 'a section launch never includes snoozed items')
  harness.store.unsnooze('acme/app#4')
  await harness.flush()

  // Timed snooze: shown in the Snoozed view with its return time, ends on time.
  harness.click(harness.nodes().find((node) => node.props?.className === 'adx-chip' && flattenTree(node.props.children).includes('section.ci')))
  snoozeChoice(harness, 'PR 4', 'tomorrow')
  view = inboxView(harness)
  assert.equal(flattenTree(view.toast.props.children).find((child) => typeof child === 'string'),
    'snooze.toastUntil:snooze.tomorrow:' + localTime(tomorrowAt), 'the toast names the return time')
  assert.equal(stored()['acme/app#4'].until, new Date(tomorrowAt).toISOString())
  assert.ok([...harness.timers.values()].some((timer) => timer.delay === tomorrowAt - snoozeNow), 'the store waits for the snooze end')
  assert.equal(view.snoozedChipCount, '1')
  assert.equal(view.snoozedChip.props['aria-pressed'], 'false')
  harness.click(view.snoozedChip)
  view = inboxView(harness)
  assert.equal(harness.store.get().filter, 'snoozed')
  assert.equal(view.snoozedChip.props['aria-pressed'], 'true', 'the Snoozed chip is a toggle')
  assert.deepEqual(view.rows, ['PR 4', 'PR 4'], 'the Snoozed view lists only snoozed items, grouped by section')
  assert.equal(view.snoozedRows, 2, 'snoozed rows are muted')
  assert.equal(view.all, '6', 'other counts still exclude snoozed items')
  assert.ok(harness.text().includes('snooze.returnsAt:snooze.tomorrow:' + localTime(tomorrowAt)), 'rows say when they return')
  assert.equal(rowButton(harness, 'PR 4', 'snooze.button'), undefined, 'Unsnooze replaces the clock')
  sectionMenuItem(harness, 'ci', 'Fix all')
  assert.equal(itemLabel(harness), 'Fix all (0)', 'section launches never take snoozed rows')
  harness.dispatch('keydown', null, { key: 'Escape' })
  harness.click(rowButton(harness, 'PR 4', 'snooze.unsnooze'))
  assert.equal(harness.store.get().filter, 'ci', 'unsnoozing the last item returns to the previous filter')
  assert.equal(inboxView(harness).snoozedChip, undefined)
  assert.deepEqual(stored(), {})
  assert.ok(![...harness.timers.values()].some((timer) => timer.delay === tomorrowAt - snoozeNow), 'no snooze end is pending')
  harness.click(harness.nodes().find((node) => node.props?.className === 'adx-chip' && flattenTree(node.props.children).includes('page.filterAll')))

  snoozeChoice(harness, 'PR 1', 'tomorrow')
  harness.click(inboxView(harness).snoozedChip)
  assert.ok(harness.text().includes('snooze.returnsAt:snooze.tomorrow:'))
  clock.now = tomorrowAt - 60_000
  await harness.fire(60_000)
  assert.ok(harness.text().includes('snooze.returnsAt:snooze.today:' + localTime(tomorrowAt)), 'the return label follows the minute tick')
  clock.now = tomorrowAt
  await harness.fire(tomorrowAt - snoozeNow)
  view = inboxView(harness)
  assert.equal(view.badge, '5', 'a timed snooze returns to the badge on time, without a refresh')
  assert.equal(harness.store.get().filter, 'all', 'the Snoozed view closes when nothing is snoozed any more')
  assert.ok(view.rows.includes('PR 1'))
  assert.deepEqual(stored(), {}, 'an expired snooze is pruned')

  // A timed snooze also ends on new activity; plain ones too.
  snoozeChoice(harness, 'main', 'next-week')
  snoozeChoice(harness, 'PR 4', 'activity')
  assert.equal(inboxView(harness).badge, '3')
  harness.host.snapshot = inbox({ status: 'partial', respond: [pull('respond', 4, { updatedAt: '2026-01-08T10:00:00.000Z' })],
    ci: [pull('ci', 4, { updatedAt: '2026-01-08T10:00:00.000Z' }), { ...branchItem, commit: 'c2' }] })
  await harness.store.load(false)
  await harness.flush()
  view = inboxView(harness)
  assert.deepEqual(view.rows.filter((title) => title === 'PR 4' || title === 'branch.title:main'), ['PR 4', 'PR 4', 'branch.title:main'],
    'new activity (updatedAt, branch commit) ends timed and activity snoozes')
  assert.deepEqual(stored(), {}, 'changed items are pruned from any snapshot')

  snoozeChoice(harness, 'PR 1', 'activity')
  harness.host.snapshot = inbox({ status: 'partial', review: [pull('review', 3, { source: acme })] })
  await harness.store.load(false)
  await harness.flush()
  assert.deepEqual(Object.keys(stored()), ['acme/app#1'], 'a partial snapshot never prunes missing items')
  harness.host.snapshot = inbox({ status: 'stale', review: [] })
  await harness.store.load(false)
  await harness.flush()
  assert.deepEqual(Object.keys(stored()), ['acme/app#1'], 'a stale snapshot never prunes missing items')
  harness.host.snapshot = inbox({ review: [pull('review', 3, { source: acme })] })
  await harness.store.load(false)
  await harness.flush()
  assert.deepEqual(stored(), {}, 'an ok snapshot prunes snoozes of items that are gone')
  harness.dispose()
}

{
  // The Snoozed chip count follows the source filter and the search.
  const harness = settingsHarness({ snapshotPayload: inbox(), clock: { now: snoozeNow } })
  await harness.flush()
  snoozeChoice(harness, 'PR 1', 'activity')
  snoozeChoice(harness, 'PR 3', 'next-week')
  assert.equal(inboxView(harness).snoozedChipCount, '2')
  harness.store.set({ sourceFilter: 'github:org:acme' })
  await harness.flush()
  assert.equal(inboxView(harness).snoozedChipCount, '1', 'the Snoozed count follows the source filter')
  harness.store.set({ sourceFilter: 'all' })
  await harness.flush()
  harness.change(harness.nodes().find((node) => node.props?.type === 'search'), 'PR 1')
  assert.equal(inboxView(harness).snoozedChipCount, '1', 'the Snoozed count follows the search')
  harness.change(harness.nodes().find((node) => node.props?.type === 'search'), 'nothing')
  assert.equal(inboxView(harness).snoozedChip, undefined, 'no chip when the search leaves no snoozed item')
  harness.change(harness.nodes().find((node) => node.props?.type === 'search'), '')
  harness.click(inboxView(harness).snoozedChip)
  for (const filter of ['all', 'review', 'merge', 'ci']) {
    harness.store.set({ filter })
    await harness.flush()
    assert.equal(inboxView(harness).snoozedRows, 0, 'normal views never show snoozed rows: ' + filter)
  }
  harness.dispose()
}

{
  // Stored v2 snoozes survive a reload; an expired one does not apply and is pruned.
  const v2 = memoryStorage({ 'triage-desk:snoozed:v2': JSON.stringify({
    'acme/app#5': { fingerprint: '2026-01-01T09:00:00.000Z', until: new Date(tomorrowAt).toISOString(), at: '' },
    'acme/app#1': { fingerprint: '2026-01-01T09:00:00.000Z', until: new Date(snoozeNow - 1).toISOString(), at: '' },
    'acme/app#3': { fingerprint: 7 },
  }) })
  const reloaded = settingsHarness({ snapshotPayload: inbox(), withPanel: true, storage: v2, clock: { now: snoozeNow } })
  await reloaded.flush()
  assert.ok(!inboxView(reloaded).rows.includes('PR 5'), 'a pending timed snooze applies after a reload')
  assert.ok(inboxView(reloaded).rows.includes('PR 1'), 'an expired snooze does not hide the item')
  assert.ok(inboxView(reloaded).rows.includes('PR 3'), 'a malformed entry is ignored')
  assert.deepEqual(Object.keys(JSON.parse(v2.data['triage-desk:snoozed:v2'])), ['acme/app#5'], 'the expired entry is pruned')
  reloaded.dispose()

  {
    // A timed snooze that ends while the panel is open returns the item to
    // the sidebar badge on its next render, even with no store data change.
    const clock = { now: snoozeNow }
    const soon = memoryStorage({ 'triage-desk:snoozed:v2': JSON.stringify({
      'acme/app#5': { fingerprint: '2026-01-01T09:00:00.000Z', until: new Date(snoozeNow + 60_000).toISOString(), at: '' },
    }) })
    const ticking = settingsHarness({ snapshotPayload: inbox(), withPanel: true, storage: soon, clock })
    await ticking.flush()
    const before = Number(inboxView(ticking).badge)
    clock.now += 3 * 60_000
    ticking.store.set({ toast: null, copied: 'x' })
    await ticking.flush()
    assert.equal(Number(inboxView(ticking).badge), before + 1, 'the expired snooze counts again in the badge')
    ticking.dispose()
  }

  for (const broken of [
    { getItem() { throw new Error('SecurityError') }, setItem() { throw new Error('QuotaExceededError') } },
    { getItem: () => '{not json', setItem() { throw new Error('QuotaExceededError') }, removeItem() {} },
    undefined,
  ]) {
    const harness = settingsHarness({ snapshotPayload: inbox(), withPanel: true, storage: broken, clock: { now: snoozeNow } })
    await harness.flush()
    snoozeChoice(harness, 'PR 1', 'activity')
    assert.ok(!inboxView(harness).rows.includes('PR 1'), 'snoozing works without usable storage')
    assert.equal(inboxView(harness).badge, '4')
    harness.dispose()
  }
}

/* ----------------------------------------------------- bulk snooze, selection */

const rowNodes = (harness, title) => harness.nodes().filter((node) => node.props?.className === 'adx-row'
  && flattenTree(node.props.children).includes(title))
/** A row's pills as `[tone, text]`, in order. */
const rowPills = (harness, title) => flattenTree(rowNodes(harness, title)[0].props.children)
  .filter((node) => node?.props?.className === 'adx-pill')
  .map((node) => [node.props['data-tone'], flattenTree(node.props.children).filter((part) => typeof part === 'string').join('')])
const checkbox = (harness, title, nth = 0) => flattenTree(rowNodes(harness, title)[nth].props.children)
  .find((node) => node.props?.role === 'checkbox')
const selectedTitles = (harness) => harness.nodes().filter((node) => node.props?.className === 'adx-row' && node.props['data-selected'] === 'true')
  .map((row) => flattenTree(row.props.children).find((child) => child?.props?.className === 'adx-row-title').props.children[0])
const selectionBar = (harness) => harness.nodes().find((node) => node.props?.className === 'adx-selection-bar')
const barButton = (harness, label) => flattenTree(selectionBar(harness).props.children)
  .find((node) => node.type === 'button' && flattenTree(node.props.children).includes(label))
const sectionButton = (harness, sectionId, labelPrefix) => {
  const section = harness.nodes().find((node) => node.props?.['data-section'] === sectionId)
  return section ? flattenTree(section.props.children)
    .find((node) => node.type === 'button' && String(node.props['aria-label'] || '').startsWith(labelPrefix)) : undefined
}
const pickChoice = (harness, choice) => harness.click(harness.nodes().find((node) => node.props?.role === 'menuitem' && node.props['data-choice'] === choice))
const toastText = (harness) => {
  const toast = harness.nodes().find((node) => node.props?.className === 'adx-toast')
  return toast ? flattenTree(toast.props.children).find((child) => typeof child === 'string') : null
}
const undo = (harness) => harness.click(flattenTree(harness.nodes().find((node) => node.props?.className === 'adx-toast').props.children)
  .find((node) => node.type === 'button'))

{
  // Section snooze: the section's visible rows under the source filter and
  // search, one toast and one Undo; the Snoozed view unsnoozes a section.
  const storage = memoryStorage()
  const stored = () => JSON.parse(storage.data['triage-desk:snoozed:v2'] || '{}')
  const harness = settingsHarness({ snapshotPayload: inbox(), withPanel: true, storage, clock: { now: snoozeNow } })
  await harness.flush()
  harness.store.set({ sourceFilter: 'github:user:tester' })
  await harness.flush()
  const trigger = sectionButton(harness, 'review', 'snooze.section')
  assert.equal(trigger.props['aria-label'], 'snooze.section:2', 'the section button counts the visible rows (PR 1, PR 2)')
  harness.click(trigger)
  assert.equal(harness.store.get().openMenu, 'snooze-section:review')
  const menu = harness.nodes().find((node) => node.props?.role === 'menu')
  assert.equal(menu.props['aria-label'], 'snooze.menuMany:2', 'the same popover, titled with the count')
  assert.equal(harness.focused(), harness.keyOf(harness.nodes().find((node) => node.props?.role === 'menuitem')), 'first choice focused')
  assert.equal(harness.nodes().find((node) => node.props?.className === 'adx-section-head' && node.props['data-menu-open'] === 'true') !== undefined, true,
    'the section head with the open popover is lifted')
  pickChoice(harness, 'tomorrow')
  assert.deepEqual(Object.keys(stored()).sort(), ['acme/app#1', 'acme/app#2'], 'only the visible rows of the section are snoozed')
  assert.equal(stored()['acme/app#1'].until, new Date(tomorrowAt).toISOString())
  assert.equal(toastText(harness), 'snooze.toastManyUntil:2,snooze.tomorrow:' + localTime(tomorrowAt), 'one toast for the bulk snooze')
  assert.equal(sectionButton(harness, 'review', 'snooze.section'), undefined, 'a section without visible rows has no button')
  undo(harness)
  assert.deepEqual(stored(), {}, 'one Undo restores every entry')

  harness.store.set({ sourceFilter: 'all' })
  await harness.flush()
  harness.change(harness.nodes().find((node) => node.props?.type === 'search'), 'PR 4')
  harness.click(sectionButton(harness, 'respond', 'snooze.section:1'))
  assert.equal(harness.nodes().find((node) => node.props?.role === 'menu').props['aria-label'], 'snooze.menu', 'one row: the plain title')
  pickChoice(harness, 'activity')
  assert.deepEqual(Object.keys(stored()), ['acme/app#4'], 'the search narrows the section snooze')
  assert.equal(toastText(harness), 'snooze.toastActivity')
  harness.change(harness.nodes().find((node) => node.props?.type === 'search'), '')

  harness.click(sectionButton(harness, 'review', 'snooze.section:3'))
  pickChoice(harness, 'activity')
  const before = stored()
  assert.deepEqual(Object.keys(before).sort(), ['acme/app#1', 'acme/app#2', 'acme/app#3', 'acme/app#4'])
  harness.click(inboxView(harness).snoozedChip)
  assert.equal(sectionButton(harness, 'review', 'snooze.section'), undefined, 'the Snoozed view has no section snooze')
  const unsnoozeAll = sectionButton(harness, 'review', 'snooze.unsnoozeAll')
  assert.equal(unsnoozeAll.props['aria-label'], 'snooze.unsnoozeAll:3')
  harness.click(unsnoozeAll)
  assert.deepEqual(Object.keys(stored()), ['acme/app#4'], 'Unsnooze all acts on that section only')
  assert.equal(toastText(harness), 'snooze.toastUnsnoozedMany:3')
  undo(harness)
  assert.deepEqual(stored(), before, 'Undo restores the exact previous entries')
  harness.dispose()
}

const selectToggle = (harness) => harness.nodes().find((node) => node.type === 'button' && String(node.props.className).includes('adx-select-toggle'))
const headerCheckbox = (harness, sectionId) => {
  const section = harness.nodes().find((node) => node.props?.['data-section'] === sectionId)
  return flattenTree(section.props.children).find((node) => node.props?.role === 'checkbox' && String(node.props['aria-label']).startsWith('select.section'))
}
const barText = (harness) => flattenTree(selectionBar(harness).props.children.find((child) => child?.props?.className === 'adx-selection-count').props.children).join('')
const allRows = (harness) => harness.nodes().filter((node) => node.props?.className === 'adx-row')

{
  const copied = []
  const prepared = []
  const prompt = '- PR 8, reason: new commits since my review\n- PR 10, reason: author replied to me'
  const harness = settingsHarness({
    snapshotPayload: inbox({
      review: [
        null, pull('review', 1), pull('review', 1), undefined,
        pull('review', 2, { optional: true }), pull('review', 3, { source: acme }),
      ],
      rereview: [
        pull('rereview', 8, { rereviewCause: 'new-head', reason: 'changes-after-my-review' }),
        pull('rereview', 10, { rereviewCause: 'author-reply', reason: 'author-replied', approved: true }),
        pull('rereview', 9, { optional: true, approved: true, approvedBy: [{ login: 'review-app', bot: true }] }),
      ],
      feedback: [pull('feedback', 6)],
    }),
    prompt,
    clipboard: { writeText: async (text) => { copied.push(text) } },
    workspace: { startSession: (_id, draft) => { prepared.push(draft.prompt) } },
    scenarios: defaultScenarios(),
    configExtra: { defaultTarget: 'dsh', defaultScenario: '' },
  })
  await harness.flush()
  const draft = async (group, label, numbers) => {
    const action = sectionMenuItem(harness, group, label)
    assert.ok(action, group + ' menu offers ' + label)
    harness.click(action)
    await harness.flush()
    assert.equal(harness.launches.at(-1).url, '/triage-desk/prompt')
    assert.equal(harness.launches.at(-1).body.section, group)
    assert.deepEqual(harness.launches.at(-1).body.urls, numbers.map((n) => 'https://github.com/acme/app/pull/' + n))
  }
  assert.ok(flattenTree(rowNodes(harness, 'PR 2')[0].props.children).includes('meta.optionalReview'))
  const pr9 = flattenTree(rowNodes(harness, 'PR 9')[0].props.children)
  const approvedText = pr9.find((node) => typeof node === 'string' && node.startsWith('meta.approvedBy'))
  assert.ok(approvedText && approvedText.includes('meta.approverBot') && approvedText.includes('review-app'), 'a bot approver is named and tagged: ' + approvedText)
  assert.ok(!pr9.includes('meta.approvedByOthers'), 'named approvers replace the generic label')
  assert.ok(flattenTree(rowNodes(harness, 'PR 10')[0].props.children).includes('meta.approvedByOthers'), 'no approvedBy keeps the generic label')
  harness.click(rowButton(harness, 'PR 8', 'launch.title'))
  assert.equal(scenarioPicker(harness).props.value, 'rereview-pr')
  harness.click(menuAction(harness, 'launch.prepare'))
  await harness.flush()
  assert.equal(harness.launches.at(-1).body.reason, 'changes-after-my-review')
  await draft('review', 'launch.review:2', [1, 3])
  await draft('rereview', 'launch.rereview:2', [8, 10])
  const prepare = harness.launches.at(-1)
  assert.equal(prepare.body.scenario, 'review-all')
  sectionMenuItem(harness, 'rereview', 'launch.rereview:2')
  harness.click(menuAction(harness, 'launch.copyPrompt'))
  await harness.flush()
  assert.deepEqual(harness.launches.at(-1), prepare, 'both re-review actions request the same group draft')
  assert.equal(copied.at(-1), prepared.at(-1))
  assert.equal(copied.at(-1), prompt)
  harness.dispatch('keydown', null, { key: 'Escape' })
  await draft('feedback', 'launch.replyFeedbackOne:1', [6])
  harness.store.set({ sourceFilter: 'github:user:tester' })
  await harness.flush()
  await draft('review', 'launch.reviewOne:1', [1])
  harness.change(harness.nodes().find((node) => node.props?.type === 'search'), 'PR 2')
  assert.equal(sectionMenuItem(harness, 'review', 'launch.review:0').props.disabled, true)
  harness.click(selectToggle(harness))
  harness.click(checkbox(harness, 'PR 2'))
  await draft('review', 'launch.reviewOne:1', [2])
  harness.dispose()
}

for (const target of ['dsh', 'claude']) {
  const harness = settingsHarness({
    snapshotPayload: inbox(), scenarios: defaultScenarios(), configExtra: { defaultTarget: target },
    trimmed: { shown: 1, total: 2 },
  })
  await harness.flush()
  harness.click(sectionMenuItem(harness, 'review', 'launch.review:2'))
  await harness.flush()
  const toast = harness.store.get().toast.text
  assert.ok(toast.endsWith('launch.trimmed:1,2'), target + ' reports how many items reached the draft')
  assert.ok(!toast.includes('launch.countSuffix'), 'a trimmed draft shows a single count')
  harness.dispose()
}

{
  // Select mode: explicit entry, a checkbox column before the glyph, rows that
  // select instead of navigating, section tri-state, Select all, Escape order.
  const harness = settingsHarness({ snapshotPayload: inbox(), withPanel: true, clock: { now: snoozeNow } })
  await harness.flush()
  assert.equal(harness.nodes().filter((node) => node.props?.role === 'checkbox').length, 0, 'no checkbox outside Select mode')
  assert.ok(allRows(harness).every((row) => flattenTree(row.props.children).some((node) => node.props?.className === 'adx-row-glyph')),
    'rows keep their type glyph')
  assert.ok(allRows(harness).every((row) => row.props.onClick === undefined), 'rows do not select outside Select mode')
  assert.equal(selectionBar(harness), undefined)
  assert.equal(selectToggle(harness).props['aria-pressed'], 'false')
  assert.ok(flattenTree(selectToggle(harness).props.children).includes('select.enter'))

  harness.click(selectToggle(harness))
  assert.equal(selectToggle(harness).props['aria-pressed'], 'true')
  const row1 = () => rowNodes(harness, 'PR 1')[0]
  const rowChildren = flattenTree(row1().props.children)
  assert.ok(rowChildren.findIndex((node) => node.props?.className === 'adx-row-select')
    < rowChildren.findIndex((node) => node.props?.className === 'adx-row-glyph'), 'the checkbox column comes before the glyph')
  assert.equal(checkbox(harness, 'PR 1').props['aria-label'], 'select.row:PR 1', 'the checkbox names its row')
  assert.equal(checkbox(harness, 'PR 1').props['aria-checked'], 'false')
  const title = rowChildren.find((node) => node.props?.className === 'adx-row-title')
  assert.equal(title.type, 'span', 'the title is not a link in Select mode')
  assert.equal(title.props.href, undefined)
  for (const label of ['launch.title', 'snooze.button', 'page.copy', 'launch.sectionTitle']) {
    assert.equal(harness.nodes().find((node) => node.type === 'button' && node.props['aria-label'] === label), undefined, 'hidden in Select mode: ' + label)
  }
  assert.equal(sectionButton(harness, 'review', 'snooze.section'), undefined, 'no section snooze in Select mode')
  assert.ok(sectionButton(harness, 'review', 'page.collapse'), 'the chevron stays')
  assert.equal(headerCheckbox(harness, 'review').props['aria-label'], 'select.section:section.review')
  assert.equal(headerCheckbox(harness, 'review').props['aria-checked'], 'false')
  assert.equal(barText(harness), 'select.hint', 'the bar is shown with a hint before anything is selected')
  assert.ok(barButton(harness, 'select.done'))
  assert.equal(barButton(harness, 'snooze.button'), undefined)

  harness.click(row1())
  assert.deepEqual(selectedTitles(harness), ['PR 1'], 'a row click selects')
  assert.equal(checkbox(harness, 'PR 1').props['aria-checked'], 'true')
  assert.equal(headerCheckbox(harness, 'review').props['aria-checked'], 'mixed', 'the header is indeterminate')
  assert.equal(barText(harness), 'select.count:1')
  harness.click(rowNodes(harness, 'PR 3')[0], { shiftKey: true })
  assert.deepEqual(selectedTitles(harness), ['PR 1', 'PR 2', 'PR 3'], 'Shift+click selects the range in visible order')
  assert.equal(headerCheckbox(harness, 'review').props['aria-checked'], 'true')
  harness.click(headerCheckbox(harness, 'review'))
  assert.deepEqual(selectedTitles(harness), [], 'the checked header clears its section')
  harness.click(headerCheckbox(harness, 'review'))
  assert.deepEqual(selectedTitles(harness), ['PR 1', 'PR 2', 'PR 3'], 'the header selects its whole section')
  harness.click(checkbox(harness, 'PR 4', 1))
  assert.deepEqual(selectedTitles(harness), ['PR 1', 'PR 2', 'PR 3', 'PR 4', 'PR 4'], 'a PR in two sections is one selection')
  assert.equal(barText(harness), 'select.count:4', 'the bar counts items, not rows')
  harness.click(barButton(harness, 'select.all'))
  assert.equal(barText(harness), 'select.count:7', 'Select all takes every visible item across sections')
  harness.click(barButton(harness, 'select.none'))
  assert.equal(barText(harness), 'select.hint')

  harness.click(row1())
  harness.change(harness.nodes().find((node) => node.props?.type === 'search'), 'PR')
  assert.deepEqual(Object.keys(harness.store.get().selected), [], 'a search change clears the selection')
  assert.equal(harness.store.get().selectMode, true, '... and keeps Select mode')
  harness.click(row1())
  harness.store.set({ sourceFilter: 'github:user:tester' })
  await harness.flush()
  assert.deepEqual(Object.keys(harness.store.get().selected), [], 'a source change clears the selection')
  harness.store.set({ sourceFilter: 'all' })
  harness.change(harness.nodes().find((node) => node.props?.type === 'search'), '')
  await harness.flush()

  harness.click(row1())
  harness.click(rowNodes(harness, 'PR 3')[0])
  harness.host.snapshot = inbox({ review: [pull('review', 3, { source: acme })] })
  await harness.store.load(false)
  await harness.flush()
  assert.deepEqual(selectedTitles(harness), ['PR 3'], 'a refresh keeps the ids it still shows')
  harness.click(barButton(harness, 'snooze.button'))
  harness.dispatch('keydown', null, { key: 'Escape' })
  assert.equal(harness.store.get().openMenu, null, 'Escape closes the bar popover first')
  assert.equal(harness.store.get().selectMode, true)
  assert.deepEqual(selectedTitles(harness), ['PR 3'])
  // Escape with the pointer over the count closes its hint, not Select mode.
  const countWrap = () => harness.nodes().find((node) => node.props?.className === 'adx-total-wrap')
  countWrap().props.onMouseEnter()
  await harness.flush()
  harness.dispatch('keydown', null, { key: 'Escape' })
  assert.equal(countWrap().props['data-dismissed'], 'true', 'Escape hides the hovered hint')
  assert.equal(harness.store.get().selectMode, true, 'the hint Escape does not leave Select mode')
  countWrap().props.onMouseLeave()
  await harness.flush()
  harness.dispatch('keydown', null, { key: 'Escape' })
  assert.equal(harness.store.get().selectMode, false, 'Escape then leaves Select mode')
  assert.equal(harness.nodes().filter((node) => node.props?.role === 'checkbox').length, 0)
  assert.equal(selectionBar(harness), undefined)
  assert.equal(harness.listeners('keydown'), 0, 'no Escape listener outside Select mode')

  harness.click(selectToggle(harness))
  harness.click(barButton(harness, 'select.done'))
  assert.equal(harness.store.get().selectMode, false, 'Done leaves Select mode')
  harness.click(selectToggle(harness))
  harness.click(selectToggle(harness))
  assert.equal(harness.store.get().selectMode, false, 'the pressed Select button leaves the mode too')
  harness.dispose()
}

{
  // Bulk actions from the bar end Select mode with one Undo; the Snoozed view unsnoozes.
  const storage = memoryStorage()
  const stored = () => JSON.parse(storage.data['triage-desk:snoozed:v2'] || '{}')
  const harness = settingsHarness({ snapshotPayload: inbox(), withPanel: true, storage, clock: { now: snoozeNow } })
  await harness.flush()
  harness.click(selectToggle(harness))
  harness.click(rowNodes(harness, 'PR 1')[0])
  harness.click(rowNodes(harness, 'PR 3')[0])
  harness.click(rowNodes(harness, 'PR 5')[0])
  harness.click(barButton(harness, 'snooze.button'))
  const menu = harness.nodes().find((node) => node.props?.role === 'menu')
  assert.equal(menu.props['aria-label'], 'snooze.menuMany:3')
  assert.equal(menu.props['data-flip'], 'true', 'the bar popover opens upward')
  pickChoice(harness, 'next-week')
  assert.deepEqual(Object.keys(stored()).sort(), ['acme/app#1', 'acme/app#3', 'acme/app#5'])
  assert.equal(stored()['acme/app#5'].until, new Date(mondayAt).toISOString())
  assert.equal(harness.store.get().selectMode, false, 'a bulk snooze ends Select mode')
  assert.equal(selectionBar(harness), undefined)
  assert.equal(inboxView(harness).badge, '2')
  assert.ok(toastText(harness).startsWith('snooze.toastManyUntil:3,'))
  undo(harness)
  assert.deepEqual(stored(), {}, 'one Undo restores all three')
  assert.equal(inboxView(harness).badge, '5')

  harness.click(selectToggle(harness))
  harness.click(rowNodes(harness, 'PR 1')[0])
  harness.click(rowNodes(harness, 'PR 3')[0])
  harness.click(barButton(harness, 'snooze.button'))
  pickChoice(harness, 'activity')
  assert.equal(toastText(harness), 'snooze.toastManyActivity:2')
  harness.click(inboxView(harness).snoozedChip)
  harness.click(selectToggle(harness))
  assert.equal(barText(harness), 'select.hintUnsnooze', 'the Snoozed view hint')
  assert.equal(barButton(harness, 'select.all'), undefined, 'nothing selected: only the hint and Done')
  harness.click(rowNodes(harness, 'PR 1')[0])
  harness.click(barButton(harness, 'select.all'))
  assert.equal(barText(harness), 'select.count:2')
  assert.equal(barButton(harness, 'snooze.button'), undefined, 'the Snoozed view bar does not snooze')
  harness.click(barButton(harness, 'snooze.unsnooze'))
  assert.deepEqual(stored(), {}, 'the bar unsnoozes the selection')
  assert.equal(harness.store.get().selectMode, false, 'a bulk unsnooze ends Select mode')
  assert.equal(toastText(harness), 'snooze.toastUnsnoozedMany:2')
  assert.equal(harness.store.get().filter, 'all', 'the empty Snoozed view closes')
  harness.dispose()
}

{
  const harness = settingsHarness({ configExtra: { repoPaths: { 'owner/old': '/old-clone' } } })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  const buttons = (key) => harness.nodes().filter((node) => node.type === 'button' && node.props.children.includes(key))
  const click = (key, index = 0) => harness.click(buttons(key)[index])
  const inputs = (placeholder) => harness.nodes().filter((node) => node.type === 'input' && node.props.placeholder === placeholder)
  const repo = () => inputs('owner/repo')
  const folder = () => inputs('~/Projects/repo')
  const pickerReply = async (payload) => {
    harness.pendingPickers.shift().resolve({ status: 200, ok: true, json: async () => ({ ok: true, ...payload }) })
    await harness.flush()
  }
  assert.ok(harness.text().includes('settings.repoPaths (1)'), 'the disclosure counts existing overrides')
  assert.equal(repo()[0].props.value, 'owner/old')
  assert.equal(folder()[0].props.value, '/old-clone')

  const roots = () => harness.nodes().find((node) => node.props?.id === 'adx-clone-dirs')
  click('settings.pickFolder')
  harness.change(roots(), '/edited-root\n/picked-root')
  await pickerReply({ path: '/picked-root' })
  assert.equal(roots().props.value, '/edited-root\n/picked-root')

  click('settings.addRepoPath')
  click('settings.pickFolder', 2)
  assert.equal(harness.pendingPickers[0].url, '/triage-desk/pick-clone')
  harness.change(repo()[1], 'owner/typed')
  await pickerReply({ repo: 'owner/detected', path: '/picked=clone' })
  assert.equal(repo()[1].props.value, 'owner/typed', 'respect edits while the picker is open')
  assert.equal(folder()[1].props.value, '/picked=clone')

  for (const duplicate of ['owner/old', 'Owner/OLD']) {
    harness.change(repo()[1], duplicate)
    click('settings.save')
    assert.equal(harness.pending.length, 0, 'reject duplicate repository ' + duplicate)
    assert.ok(harness.text().includes('settings.duplicateRepoPath:2'))
  }
  harness.change(repo()[1], '')
  click('settings.save')
  assert.equal(harness.pending.length, 0, 'incomplete pairs cannot be saved')
  click('settings.pickFolder', 2)
  await pickerReply({ repo: 'owner/detected', path: '/picked=clone' })
  assert.equal(repo()[1].props.value, 'owner/detected')
  click('settings.pickFolder', 1)
  assert.equal(harness.pendingPickers[0].url, '/triage-desk/pick-directory')
  click('settings.removeRepoPath')
  await pickerReply({ path: '/obsolete' })
  click('settings.save')
  assert.deepEqual(harness.pending[0].body.repoPaths, { 'owner/detected': '/picked=clone' })
  assert.deepEqual(harness.pending[0].body.cloneDirs, ['/edited-root', '/picked-root'])
  harness.reply(200, { ok: true })
  await harness.flush()
  harness.dispose()
}

{
  const harness = settingsHarness({ configExtra: { repoPaths: { 'Owner/Repo': '/one', 'owner/repo': '/two' } } })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  harness.change(harness.nodes().find((node) => node.props?.id === 'adx-clone-dirs'), '/new-root')
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save')))
  assert.deepEqual(harness.pending[0].body.cloneDirs, ['/new-root'])
  assert.equal(Object.hasOwn(harness.pending[0].body, 'repoPaths'), false, 'unrelated edits preserve legacy overrides')
  harness.reply(200, { ok: true })
  await harness.flush()
  harness.dispose()
}

for (const supportsForgeRepoKeys of [false, true]) {
  // A forge-prefixed repository key goes only to a host that advertises it:
  // an older host's key check rejects `:` and the save would fail.
  const harness = settingsHarness({ configExtra: { repoPaths: {}, ...(supportsForgeRepoKeys ? { supportsForgeRepoKeys } : {}) } })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.addRepoPath')))
  const inputs = (placeholder) => harness.nodes().filter((node) => node.type === 'input' && node.props.placeholder === placeholder)
  harness.change(inputs('~/Projects/repo')[0], '/clones/app')
  const save = () => harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save')))
  // The host checks a prefixed key's forge and slug; the form only its shape.
  for (const invalid of ['fake:app', 'fake:group/ app', 'acme/']) {
    harness.change(inputs('owner/repo')[0], invalid)
    save()
    assert.equal(harness.pending.length, 0, 'reject ' + invalid)
  }
  harness.change(inputs('owner/repo')[0], 'fake:group/sub/app')
  save()
  if (!supportsForgeRepoKeys) {
    assert.equal(harness.pending.length, 0, 'an older host never receives a prefixed key')
    assert.ok(harness.text().includes('settings.invalidRepoPaths:1'))
  } else {
    assert.deepEqual(harness.pending[0].body.repoPaths, { 'fake:group/sub/app': '/clones/app' })
    // A forge the host does not know: its answer is shown, and the form stays dirty.
    const message = 'invalid repository key "fake:group/sub/app"'
    harness.reply(400, { ok: false, error: { code: 'invalid-config', message } })
    await harness.flush()
    assert.ok(harness.text().includes('settings.error: ' + message))
    assert.equal(inputs('owner/repo')[0].props.value, 'fake:group/sub/app', 'the typed key is kept for correction')
  }
  harness.dispose()
}

{
  // Two forges: the same login is two source chips, a pull request and an
  // issue with the same number are two rows, and snoozes are pruned per forge.
  const fakeAcme = { forge: 'fake', kind: 'org', login: 'acme' }
  const fakeRow = (section, kind, number) => ({
    ...pull(section, number), forge: 'fake', source: fakeAcme, kind, repo: 'group/sub/app',
    id: 'fake:' + (kind === 'pull' ? 'pr' : 'issue') + ':group/sub/app#' + number,
    title: (kind === 'pull' ? 'Fake PR ' : 'Fake issue ') + number,
    url: 'https://forge.example/group/sub/app/' + (kind === 'pull' ? 'pulls/' : 'issues/') + number,
  })
  const twoForges = ({ status = 'ok', fake = 'complete', github = 'complete', forges = true, review, respond } = {}) => ({
    ...inbox({
      review: review ?? [pull('review', 1), fakeRow('review', 'pull', 3)],
      respond: respond ?? [pull('respond', 4), fakeRow('respond', 'issue', 3)],
    }),
    status,
    sources: [tester, acme, fakeAcme],
    meta: forges ? { forges: { github: { label: 'GitHub', outcome: github }, fake: { label: 'Fake', outcome: fake } } } : {},
  })
  const storage = memoryStorage()
  const stored = () => JSON.parse(storage.data['triage-desk:snoozed:v2'] || '{}')
  const harness = settingsHarness({ snapshotPayload: twoForges(), withPanel: true, storage, clock: { now: snoozeNow } })
  await harness.flush()
  const sourceChips = () => {
    const group = harness.nodes().find((node) => node.props?.className === 'adx-filters adx-filters--sources')
    return flattenTree(group.props.children).filter((node) => node.type === 'button')
  }
  const chipText = (node) => flattenTree(node.props.children).join('')
  assert.deepEqual(sourceChips().map(chipText),
    ['filter.allSources', 'source.onForge:GitHub,source.personalOf:tester', 'source.onForge:GitHub,acme', 'source.onForge:Fake,acme'],
    'sources of two forges name their forge')
  harness.click(sourceChips()[3])
  assert.equal(harness.store.get().sourceFilter, 'fake:org:acme')
  assert.deepEqual(inboxView(harness).rows, ['Fake PR 3', 'Fake issue 3'], 'the fake forge\'s acme, nested repository included')
  harness.click(sourceChips()[2])
  assert.equal(harness.store.get().sourceFilter, 'github:org:acme')
  assert.deepEqual(inboxView(harness).rows, ['PR 5'], 'GitHub\'s acme only')
  harness.click(sourceChips()[0])
  const tags = harness.nodes().filter((node) => node.props?.className === 'adx-meta-source').map((node) => flattenTree(node.props.children).join(''))
  assert.ok(tags.includes('source.onForge:Fake,acme') && tags.includes('source.onForge:GitHub,acme') && !tags.includes('acme'),
    'row source tags name their forge')
  const acmeLimit = (forge) => ({ ...limit('repos-truncated', 'acme', { scanned: 1, total: 2 }), forge })
  harness.host.snapshot = { ...twoForges(), warnings: [acmeLimit('github'), acmeLimit('fake')] }
  await harness.store.load(false)
  await harness.flush()
  assert.ok(harness.text().includes('limits.title:source.onForge:GitHub,acme, source.onForge:Fake,acme'),
    'the limits notice keeps the same login on two forges apart')
  harness.host.snapshot = twoForges()
  await harness.store.load(false)
  await harness.flush()

  // A group spanning forges is one request: the host renders one prompt with a
  // heading per forge. A row sends its own URL; the host knows its forge.
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props['aria-label'] === 'launch.sectionTitle'))
  harness.click(menuAction(harness, 'launch.prepare'))
  await harness.flush()
  assert.deepEqual(harness.launches.at(-1).body.urls,
    ['https://github.com/acme/app/pull/1', 'https://forge.example/group/sub/app/pulls/3'], 'a mixed group sends both forges\' rows')
  assert.equal(harness.launches.at(-1).body.section, 'review')
  harness.store.set({ openMenu: null })
  await harness.flush()

  let view = inboxView(harness)
  assert.ok(view.rows.includes('Fake PR 3') && view.rows.includes('Fake issue 3'), 'a PR and an issue with one number are two rows')
  const badge = Number(view.badge)
  harness.store.set({ selectMode: true })
  await harness.flush()
  harness.click(rowNodes(harness, 'Fake PR 3')[0])
  assert.deepEqual(selectedTitles(harness), ['Fake PR 3'], 'selecting the PR leaves the issue with its number unselected')
  harness.store.set({ selectMode: false, selected: {} })
  await harness.flush()
  snoozeChoice(harness, 'Fake PR 3', 'activity')
  view = inboxView(harness)
  assert.ok(!view.rows.includes('Fake PR 3') && view.rows.includes('Fake issue 3'), 'snoozing the PR leaves the issue')
  assert.equal(Number(view.badge), badge - 1, 'each is counted once')
  assert.equal(stored()['fake:pr:group/sub/app#3'].forge, 'fake', 'a snooze names its item\'s forge')
  snoozeChoice(harness, 'PR 1', 'activity')
  assert.equal(stored()['acme/app#1'].forge, 'github')

  const load = async (payload) => {
    harness.host.snapshot = payload
    await harness.store.load(false)
    await harness.flush()
    return Object.keys(stored()).sort()
  }
  const gone = { review: [], respond: [pull('respond', 4)] }
  assert.deepEqual(await load(twoForges({ ...gone, status: 'partial', fake: 'skipped', github: 'incomplete' })),
    ['acme/app#1', 'fake:pr:group/sub/app#3'], 'an incomplete or skipped forge prunes nothing')
  assert.deepEqual(await load(twoForges({ ...gone, status: 'partial', forges: false })),
    ['acme/app#1', 'fake:pr:group/sub/app#3'], 'an older host without per-forge outcomes keeps the ok-only rule')
  assert.deepEqual(await load(twoForges({ ...gone, status: 'partial', fake: 'failed' })),
    ['fake:pr:group/sub/app#3'], 'a complete GitHub prunes its missing items even when the snapshot is partial; the failed forge keeps its snoozes')
  assert.deepEqual(await load(twoForges({ ...gone, status: 'ok', fake: 'incomplete' })), ['fake:pr:group/sub/app#3'])
  assert.deepEqual(await load(twoForges({ ...gone, status: 'ok' })), [], 'a complete forge prunes its missing items')
  harness.dispose()
}

{
  // A snooze saved before the upgrade has no forge: it is GitHub's, still
  // hides the same item, and is pruned only by a complete GitHub.
  const storage = memoryStorage({ 'triage-desk:snoozed:v2': JSON.stringify({
    'acme/app#1': { fingerprint: '2026-01-01T09:00:00.000Z', until: null, at: '' },
  }) })
  const forges = (github) => ({ github: { label: 'GitHub', outcome: github }, fake: { label: 'Fake', outcome: 'complete' } })
  const harness = settingsHarness({ snapshotPayload: { ...inbox(), meta: { forges: forges('complete') } }, withPanel: true, storage, clock: { now: snoozeNow } })
  await harness.flush()
  assert.ok(!inboxView(harness).rows.includes('PR 1'), 'an old snooze still hides its GitHub item')
  harness.host.snapshot = { ...inbox({ status: 'partial', review: [] }), meta: { forges: forges('incomplete') } }
  await harness.store.load(false)
  await harness.flush()
  assert.deepEqual(Object.keys(JSON.parse(storage.data['triage-desk:snoozed:v2'])), ['acme/app#1'], 'kept while GitHub is incomplete')
  harness.host.snapshot = { ...inbox({ status: 'partial', review: [] }), meta: { forges: forges('complete') } }
  await harness.store.load(false)
  await harness.flush()
  assert.deepEqual(JSON.parse(storage.data['triage-desk:snoozed:v2']), {}, 'pruned once GitHub is complete')
  harness.dispose()
}


/* ---------------------------------------------------------- GitCode */

const gitcodeState = (state, extra = {}) => ({
  state, source: state === 'no-token' ? null : { variable: 'GITCODE_TOKEN', where: 'shell' }, host: 'gitcode.com', selfHosted: false,
  login: null, orgs: null, expiresAt: null, permission: null, retryAt: null, message: null, ...extra,
})
const gitcodeConfig = { ...runOnConfig, supportsForgeSettings: true, supportsGitcodeConnection: true, launchForges: ['github'],
  forges: { github: { orgs: [], includePersonal: true, sourcesAuto: true }, gitcode: { orgs: [], includePersonal: true, sourcesAuto: true } } }
const summaryOf = (harness, title) => harness.nodes().find((node) => node.type === 'summary' && flattenTree(node.props.children).includes(title))
const detailsOf = (harness, title) => harness.nodes().find((node) => node.type === 'details' && node.props.children[0] === summaryOf(harness, title))
/** The hint text under the Settings field whose control has `id`. */
const fieldHint = (harness, id) => {
  const field = harness.nodes().find((node) => node.props?.className === 'adx-field'
    && flattenTree(node.props.children).some((child) => child?.props?.htmlFor === id))
  return flattenTree(flattenTree(field.props.children).find((child) => child?.props?.className === 'adx-field-hint').props.children).join('')
}
const GITCODE_TOKEN_PAGE = 'https://atomgit.com/setting/token-classic'
/** Opens Settings; `t` is the harness's dictionary when it reads real strings. */
const openSettings = async (harness, t = (key) => key) => {
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === t('page.settings')))
  await harness.flush()
  await harness.flush()
}

{
  // Someone who uses only GitCode: a missing gh is "not set up", in the neutral
  // tone GitCode has without a token, and the GitHub card stays collapsed once
  // GitCode is connected. With neither connected it is open, with how to sign in.
  const saved = state.auth
  state.auth = { available: false, authenticated: false, login: null, scopes: [], install: null }
  // The inbox says GitCode is read before the card has loaded its own state, so the GitHub card never opens and shuts.
  const gitcodeOnly = mixedInbox({}, { meta: { forges: { github: { label: 'GitHub', outcome: 'skipped' }, gitcode: { label: 'GitCode', outcome: 'complete' } } } })
  for (const [gitcode, payload, open] of [
    [gitcodeState('connected', { login: 'gc-user', orgs: [] }), inbox(), false],
    [gitcodeState('no-token'), gitcodeOnly, false],
    [gitcodeState('no-token'), inbox(), true],
  ]) {
    const harness = settingsHarness({ snapshotPayload: payload, configExtra: gitcodeConfig })
    harness.host.gitcode = gitcode
    await openSettings(harness)
    await harness.flush()
    assert.equal(detailsOf(harness, 'settings.githubTitle').props.open, open, 'GitHub not set up, GitCode ' + gitcode.state + (payload === gitcodeOnly ? ', read by the inbox' : ''))
    const badge = statusOf(summaryOf(harness, 'settings.githubTitle'))
    assert.equal(badge.props['data-tone'], 'neutral', 'not set up is no error')
    assert.ok(flattenTree(badge.props.children).includes('settings.githubGhMissing'))
    assert.ok(detailsOf(harness, 'settings.inboxSection').props.open, 'the inbox settings need no GitHub')
    harness.dispose()
  }
  state.auth = saved
}

{
  // A GitHub-only user: the inbox is unchanged, and Settings shows only a
  // collapsed GitCode line under a Connections heading.
  const copied = []
  const linkOnly = state.config.scenarios.filter((scenario) => scenario.id === 'link')
  const harness = settingsHarness({ snapshotPayload: inbox(), scenarios: linkOnly, configExtra: gitcodeConfig, clipboard: { writeText: async (text) => { copied.push(text) } } })
  harness.host.gitcode = gitcodeState('no-token')
  await harness.flush()
  assert.equal(harness.nodes().filter((node) => node.props?.className === 'adx-forge-mark').length, 0, 'no forge mark with one forge')
  assert.ok(!harness.text().includes('source.personalOf'), 'the personal source keeps its short name')
  await openSettings(harness)
  const text = harness.text()
  assert.ok(text.includes('settings.connections'))
  assert.ok(text.indexOf('settings.connections') < text.indexOf('settings.githubTitle'), 'the heading sits above the GitHub card')
  const card = detailsOf(harness, 'settings.gitcodeTitle')
  assert.equal(card.props.open, false, 'collapsed while no token is found')
  assert.ok(flattenTree(summaryOf(harness, 'settings.gitcodeTitle').props.children).includes('settings.gitcodeStatus.no-token'))
  for (const key of ['settings.gitcodeIntro', 'settings.gitcodeStepToken', 'settings.gitcodeDetails']) {
    assert.ok(!text.includes(key), key + ' stays folded away')
  }
  assert.ok(text.indexOf('settings.githubTitle') < text.indexOf('settings.gitcodeTitle') && text.indexOf('settings.gitcodeTitle') < text.indexOf('settings.inboxSection') &&
    text.indexOf('settings.bots') < text.indexOf('settings.agentsSection'), 'the connection cards, then the shared inbox settings, then agents')
  assert.deepEqual(harness.host.gitcodeCalls, ['GET'], 'the card reads the known state once')

  // Expanded: one line on what GitCode adds, three numbered steps (the token
  // page and its permissions, the shell profile line, Check again), and the
  // rest folded under the details.
  harness.click(summaryOf(harness, 'settings.gitcodeTitle'))
  const opened = harness.text()
  assert.ok(opened.includes('settings.gitcodeIntro'))
  const steps = harness.nodes().find((node) => node.type === 'ol' && node.props.className === 'adx-steps')
  assert.ok(steps, 'the setup is a numbered list')
  const [tokenStep, envStep, checkStep] = flattenTree(steps.props.children).filter((node) => node?.type === 'li')
  const tokenText = flattenTree(tokenStep.props.children)
  assert.ok(tokenText.includes('settings.gitcodeStepToken'))
  const tokenLink = tokenText.find((node) => node?.type === 'a')
  assert.equal(tokenLink.props.href, GITCODE_TOKEN_PAGE)
  assert.equal(tokenLink.props.target, '_blank')
  assert.ok(flattenTree(tokenLink.props.children).includes('settings.gitcodeOpenTokenPage'))
  // Step 1 names the token page's sections and items as its English UI does, Action (CI runs) included.
  assert.ok(tokenText.includes('settings.gitcodeStepPermissions:Users; Organizations; Repositories → PR, Issue, Notes, Action'), 'step 1 names the permissions')
  assert.ok(flattenTree(envStep.props.children).includes('settings.gitcodeStepEnv'))
  assert.ok(flattenTree(envStep.props.children).includes('export GITCODE_TOKEN=<token>'))
  assert.ok(flattenTree(checkStep.props.children).some((node) => node?.type === 'button' && flattenTree(node.props.children).includes('settings.gitcodeCheck')), 'Check again is the last step')
  const more = detailsOf(harness, 'settings.gitcodeDetails')
  assert.ok(more, 'the other ways to connect are in a details element')
  assert.ok(!more.props.open, 'and folded by default')
  const moreText = flattenTree(more.props.children)
  assert.ok(moreText.includes('settings.gitcodeDetails'))
  assert.ok(moreText.includes('settings.gitcodeSetupGc:gc auth login'))
  for (const key of ['settings.gitcodeSetupOrder', 'settings.gitcodeTokenHelp', 'settings.gitcodeSectionsTitle', 'settings.gitcodeAgents']) {
    assert.ok(moreText.includes(key), key + ' is in the details')
  }
  // The section list is the host's: the sections GitCode's adapter fills.
  assert.deepEqual(moreText.filter((node) => typeof node === 'string' && node.startsWith('settings.gitcodeSectionLine:')),
    GITCODE_SECTIONS.map((id) => 'settings.gitcodeSectionLine:section.' + id + ',settings.gitcodeSection.' + id))
  const button = (label) => harness.nodes().find((node) => node.type === 'button' && flattenTree(node.props.children).includes(label))
  harness.click(button('settings.gitcodeCopy'))
  await harness.flush()
  assert.ok(button('settings.gitcodeCopied'), 'the command was copied')
  assert.deepEqual(copied, ['export GITCODE_TOKEN=<token>'])
  harness.host.gitcodeChecked = gitcodeState('connected', { login: 'gc-user', orgs: [{ path: 'cann', name: 'CANN' }, { path: 'openHiTLS', name: 'openHiTLS' }] })
  const reads = harness.host.snapshotReads
  harness.click(button('settings.gitcodeCheck'))
  await harness.flush()
  await harness.flush()
  assert.deepEqual(harness.host.gitcodeCalls, ['GET', 'POST'])
  assert.ok(harness.host.snapshotReads > reads, 'a connection found by Check again reloads the inbox')
  assert.ok(!harness.host.snapshotRefreshes, 'with a plain read: GitHub is not refreshed')
  const connected = harness.text()
  // Connected: the status names the account, the steps are gone, one line says where the token is from.
  assert.ok(flattenTree(summaryOf(harness, 'settings.gitcodeTitle').props.children).includes('settings.gitcodeConnected:gc-user'))
  assert.ok(!harness.nodes().some((node) => node.type === 'ol' && node.props.className === 'adx-steps'), 'no steps once connected')
  assert.ok(!connected.includes('settings.gitcodeIntro'))
  assert.ok(connected.includes('settings.gitcodeSource:settings.gitcodeWhere.shell:GITCODE_TOKEN'))
  assert.ok(connected.includes('CANN (cann)') && connected.includes('openHiTLS'))

  // The organization filter and the personal toggle are saved as GitCode's block.
  const orgBox = harness.nodes().find((node) => node.type === 'label' && flattenTree(node.props.children).includes('CANN (cann)'))
  flattenTree(orgBox.props.children).find((node) => node.type === 'input').props.onChange({ target: { checked: true } })
  await harness.flush()
  const personal = harness.nodes().find((node) => node.props?.role === 'switch' && node.props['aria-label'] === 'settings.gitcodePersonal')
  harness.click(personal)
  harness.click(button('settings.save'))
  assert.deepEqual(harness.pending.at(-1).body.forges.gitcode, { orgs: ['cann'], includePersonal: false })
  assert.deepEqual(harness.pending.at(-1).body.forges.github, { orgs: [], includePersonal: true })
  harness.dispose()
}

{
  // On Windows the setup names setx and `gitcode auth login`: `gc` is PowerShell's Get-Content alias.
  const harness = settingsHarness({ snapshotPayload: inbox(), configExtra: { ...gitcodeConfig, platform: 'win32' } })
  harness.host.gitcode = gitcodeState('no-token')
  await openSettings(harness)
  harness.click(summaryOf(harness, 'settings.gitcodeTitle'))
  const text = harness.text()
  assert.ok(text.includes('setx GITCODE_TOKEN "<token>"') && text.includes('settings.gitcodeStepEnvWindows'))
  assert.ok(text.includes('settings.gitcodeSetupGc:gitcode auth login'), 'the Windows name of the gc CLI')
  harness.dispose()
}

{
  // An older host without the capability: no Connections heading, no GitCode
  // card, no request to its route and no gitcode block in a save.
  const harness = settingsHarness({ snapshotPayload: inbox(), scenarios: state.config.scenarios.filter((scenario) => scenario.id === 'link'),
    configExtra: { ...runOnConfig, supportsForgeSettings: true } })
  await openSettings(harness)
  const text = harness.text()
  assert.ok(!text.includes('settings.connections') && !text.includes('settings.gitcodeTitle'))
  assert.equal(harness.host.gitcodeCalls, undefined)
  harness.click(harness.nodes().find((node) => node.props?.role === 'switch' && node.props['aria-label'] === 'settings.personal'))
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('settings.save')))
  assert.deepEqual(Object.keys(harness.pending.at(-1).body.forges), ['github'])
  harness.dispose()
}

{
  // Every connection state: the header's status (text and tone), whether
  // the card opens, and what the open card says in its own words.
  // A missing permission is named as the token page's section and item, as in step 1.
  const readOnly = (name, scope) => 'settings.gitcodePermissionReadOnly:' + name + ',' + scope
  const missing = (name) => 'settings.gitcodeStatus.forbiddenNamed:' + name
  const cases = [
    [gitcodeState('no-token'), 'settings.gitcodeStatus.no-token', 'neutral', 'settings.gitcodeIntro'],
    [gitcodeState('connected', { login: 'gc-user', orgs: [] }), 'settings.gitcodeConnected:gc-user', 'ok', 'settings.gitcodeOrgsNone'],
    [gitcodeState('rejected'), 'settings.gitcodeStatus.rejected', 'error', 'settings.gitcodeRejected:settings.gitcodeWhere.shell:GITCODE_TOKEN'],
    [gitcodeState('forbidden', { login: 'gc-user', permission: 'read_pr' }), missing('Repositories → PR'), 'error', 'settings.gitcodeForbidden:' + readOnly('Repositories → PR', 'read_pr')],
    [gitcodeState('rate-limited', { retryAt: '2026-01-01T10:30:00.000Z' }), 'settings.gitcodeStatus.rate-limited', 'warning', 'settings.gitcodeRateLimited:'],
    [gitcodeState('unreachable', { message: 'GitCode could not be reached (ENOTFOUND)' }), 'settings.gitcodeStatus.unreachable', 'error', 'settings.gitcodeUnreachable'],
    [gitcodeState('error', { message: 'GitCode answered HTTP 502' }), 'settings.gitcodeStatus.error', 'error', 'settings.gitcodeError:GitCode answered HTTP 502'],
    // A token about to expire says so in the header's tone, the card being collapsed.
    [gitcodeState('connected', { login: 'gc-user', orgs: [], expiresAt: '2026-01-05T00:00:00.000Z' }), 'settings.gitcodeConnected:gc-user', 'warning', 'settings.gitcodeExpiresSoon:'],
    // No login to show: plain "Connected", never a stray "@".
    [gitcodeState('connected', { login: null, orgs: [] }), 'settings.gitcodeStatus.connected', 'ok', 'settings.gitcodeOrgsNone'],
    // A self-hosted token is made on that host, so the public token page isn't offered.
    [gitcodeState('rejected', { host: 'git.example.com', selfHosted: true }), 'settings.gitcodeStatusHost:settings.gitcodeStatus.rejected,git.example.com', 'error', 'settings.gitcodeRejected:'],
    [gitcodeState('no-token', { host: 'git.example.com', selfHosted: true }), 'settings.gitcodeStatusHost:settings.gitcodeStatus.no-token,git.example.com', 'neutral', 'settings.gitcodeIntro'],
    // A self-hosted GitCode names its host in the status.
    [gitcodeState('connected', { login: 'gc-user', orgs: [], host: 'git.example.com', selfHosted: true }),
      'settings.gitcodeStatusHost:settings.gitcodeConnected:gc-user,git.example.com', 'ok', 'settings.gitcodeOrgsNone'],
    [gitcodeState('forbidden', { login: 'gc-user', permission: 'read_groups' }), missing('Organizations'), 'error', 'settings.gitcodeForbidden:' + readOnly('Organizations', 'read_groups')],
    [gitcodeState('forbidden', { login: 'gc-user', permission: 'read_note' }), missing('Repositories → Notes'), 'error', 'settings.gitcodeForbidden:' + readOnly('Repositories → Notes', 'read_note')],
    [gitcodeState('forbidden', { login: 'gc-user', permission: 'read_user' }), missing('Users'), 'error', 'settings.gitcodeForbidden:' + readOnly('Users', 'read_user')],
    [gitcodeState('forbidden', { login: 'gc-user', permission: 'read_issue' }), missing('Repositories → Issue'), 'error', 'settings.gitcodeForbidden:' + readOnly('Repositories → Issue', 'read_issue')],
    // A scope GitCode names that the card has no words for is shown as GitCode spells it.
    [gitcodeState('forbidden', { login: 'gc-user', permission: 'read_projects' }), 'settings.gitcodeStatus.forbidden', 'error', 'settings.gitcodeForbidden:settings.gitcodePermissionScope:read_projects'],
    [gitcodeState('forbidden', { login: 'gc-user', permission: null }), 'settings.gitcodeStatus.forbidden', 'error', 'settings.gitcodeForbidden:settings.gitcodePermissionUnknown'],
  ]
  for (const [connection, status, tone, detail] of cases) {
    const harness = settingsHarness({ snapshotPayload: inbox(), configExtra: gitcodeConfig, clock: { now: Date.parse('2026-01-01T09:00:00.000Z') } })
    harness.host.gitcode = connection
    await openSettings(harness)
    const label = connection.state + (connection.selfHosted ? ' (self-hosted)' : '')
    const badge = statusOf(summaryOf(harness, 'settings.gitcodeTitle'))
    assert.ok(flattenTree(badge.props.children).includes(status), label + ': the header says ' + status)
    assert.equal(badge.props['data-tone'], tone, label + ': tone')
    const broken = !['no-token', 'connected'].includes(connection.state)
    // A warning or an error in a collapsed header is announced; an open card announces it in its body.
    assert.equal(badge.props.role, !broken && tone === 'warning' ? 'status' : undefined, label + ': the header is announced only while collapsed')
    const card = detailsOf(harness, 'settings.gitcodeTitle')
    assert.equal(card.props.open, broken, label + ': a broken connection opens the card')
    if (!broken) harness.click(summaryOf(harness, 'settings.gitcodeTitle'))
    assert.ok(harness.text().includes(detail), label + ': ' + detail)
    // A token to replace gets the token step again (unnumbered); the others don't.
    const tokenStep = harness.nodes().some((node) => node.props?.href === GITCODE_TOKEN_PAGE)
    assert.equal(tokenStep, ['no-token', 'rejected', 'forbidden'].includes(connection.state) && !connection.selfHosted, label + ': the token page')
    // The body's status has the header's tone (a rate limit is a warning in both).
    const bodyStatus = harness.nodes().find((node) => node.type === 'p' && node.props?.role === 'status')
    if (broken) assert.equal(bodyStatus.props['data-tone'], tone, label + ': the body has the header\'s tone')
    assert.ok(detailsOf(harness, 'settings.gitcodeDetails'), label + ': the details stay reachable')
    if (connection.orgs === null) {
      assert.ok(!harness.text().includes('settings.gitcodeOrgsNone'), 'organizations never read are not called none')
    }
    harness.dispose()
  }
  {
    // The route failed: the header says so, as a live status.
    const harness = settingsHarness({ snapshotPayload: inbox(), configExtra: gitcodeConfig })
    harness.host.gitcodeFails = true
    await openSettings(harness)
    const badge = statusOf(summaryOf(harness, 'settings.gitcodeTitle'))
    assert.ok(flattenTree(badge.props.children).includes('settings.gitcodeCheckFailed:check failed'))
    assert.deepEqual([badge.props['data-tone'], badge.props.role], ['error', 'status'])
    harness.dispose()
  }
  {
    // Check again fails on a card a broken connection opened: the open card
    // announces the failure in its body, not just the stale state.
    const harness = settingsHarness({ snapshotPayload: inbox(), configExtra: gitcodeConfig })
    harness.host.gitcode = gitcodeState('rejected')
    await openSettings(harness)
    harness.host.gitcodeFails = true
    harness.click(harness.nodes().find((node) => node.type === 'button' && flattenTree(node.props.children).includes('settings.gitcodeCheck')))
    await harness.flush()
    await harness.flush()
    assert.equal(detailsOf(harness, 'settings.gitcodeTitle').props.open, true)
    const failed = harness.nodes().find((node) => node.type === 'p' && node.props?.role === 'status' && flattenTree(node.props.children).includes('settings.gitcodeCheckFailed:check failed'))
    assert.ok(failed, 'the failed check is a live status in the open card')
    assert.equal(failed.props['data-tone'], 'error')
    harness.dispose()
  }
  {
    // The section list follows the host's answer; an older host that sends none shows no list.
    for (const [sections, lines] of [[['review', 'ci'], 2], [null, 0]]) {
      const harness = settingsHarness({ snapshotPayload: inbox(), configExtra: gitcodeConfig })
      harness.host.gitcode = gitcodeState('no-token')
      harness.host.gitcodeSections = sections
      await openSettings(harness)
      harness.click(summaryOf(harness, 'settings.gitcodeTitle'))
      const text = harness.text()
      assert.equal(text.split('settings.gitcodeSectionLine:').length - 1, lines, JSON.stringify(sections))
      assert.equal(text.includes('settings.gitcodeSectionsTitle'), lines > 0)
      if (sections) assert.ok(text.includes('settings.gitcodeSectionLine:section.ci,settings.gitcodeSection.ci') && !text.includes('section.merge,'))
      harness.dispose()
    }
  }
}

{
  // The card read in English and Chinese: the step 1 permissions are the
  // ones a missing permission is named with, in the token page's words.
  const expected = {
    en: { permissions: 'Permissions (Read-only): Users; Organizations; Repositories → PR, Issue, Notes, Action', missing: 'Repositories → PR: Read-only (read_pr)',
      section: 'Needs your action: your pull requests with merge conflicts, issues assigned to you and unread mentions' },
    zh: { permissions: '权限（均设为 Read-only，即只读）：Users; Organizations; Repositories → PR, Issue, Notes, Action', missing: 'Repositories → PR 设为 Read-only（只读，read_pr）',
      section: '需要你处理：有合并冲突的你的拉取请求、分配给你的议题和未读的提及' },
  }
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    for (const connection of [gitcodeState('no-token'), gitcodeState('forbidden', { login: 'gc-user', permission: 'read_pr' })]) {
      const harness = settingsHarness({ snapshotPayload: inbox(), configExtra: gitcodeConfig, t: tr })
      harness.host.gitcode = connection
      await openSettings(harness, tr)
      if (connection.state === 'no-token') harness.click(summaryOf(harness, tr('settings.gitcodeTitle')))
      const text = harness.text()
      assert.ok(text.includes(expected[lang].permissions), lang + ' ' + connection.state + ': ' + expected[lang].permissions)
      assert.ok(text.includes(expected[lang].section), lang + ': ' + expected[lang].section)
      if (connection.state === 'no-token') {
        for (const key of ['settings.gitcodeIntro', 'settings.gitcodeStepToken', 'settings.gitcodeOpenTokenPage', 'settings.gitcodeStepEnv', 'settings.gitcodeCheck', 'settings.gitcodeDetails']) {
          assert.ok(text.includes(tr(key)), lang + ': ' + key)
        }
      } else {
        assert.ok(text.includes(tr('settings.gitcodeForbidden', { permission: expected[lang].missing })), lang + ': ' + expected[lang].missing)
      }
      harness.dispose()
    }
  }
}

{
  // GitHub and GitCode together: chips and row tags name the forge, rows
  // carry a forge mark, and a GitCode row cannot launch on a host that lists
  // only GitHub (one from before GitCode could launch); the section group
  // leaves it out.
  const gitcodePull = gitcodeRow('review', 17258, { title: 'GitCode PR', reasonDetail: 'direct approval request' })
  const mixed = mixedInbox({ review: [pull('review', 1), gitcodePull], respond: [pull('respond', 8, { url: 'https://example.com/elsewhere' })] })
  const harness = settingsHarness({ snapshotPayload: mixed, configExtra: { supportsGitcodeConnection: true, launchForges: ['github'] } })
  await harness.flush()
  const chips = flattenTree(harness.nodes().find((node) => node.props?.className === 'adx-filters adx-filters--sources').props.children)
    .filter((node) => node.type === 'button').map((node) => flattenTree(node.props.children).join(''))
  assert.deepEqual(chips, ['filter.allSources', 'source.onForge:GitHub,source.personalOf:tester', 'source.onForge:GitHub,acme',
    'source.onForge:GitCode,source.personalOf:gc-user', 'source.onForge:GitCode,cann'])
  const marks = harness.nodes().filter((node) => node.props?.className === 'adx-forge-mark')
  assert.ok(marks.some((node) => node.props['aria-label'] === 'row.forge:GitCode' && node.props.role === 'img' && node.props.children.join('') === 'GC'))
  assert.ok(marks.some((node) => node.props['aria-label'] === 'row.forge:GitHub' && node.props.children.join('') === 'GH'))
  const [row] = rowNodes(harness, 'GitCode PR')
  const launch = flattenTree(row.props.children).find((node) => node?.props?.className === 'adx-icon-btn adx-launch-btn')
  assert.equal(launch.props.disabled, true)
  assert.equal(launch.props.title, 'launch.forgeUnavailable:GitCode')
  const [elsewhere] = rowNodes(harness, 'PR 8')
  assert.equal(flattenTree(elsewhere.props.children).find((node) => node?.props?.className === 'adx-icon-btn adx-launch-btn').props.disabled, true,
    'a GitHub row without a github.com link still cannot launch')
  const [githubRow] = rowNodes(harness, 'PR 1')
  assert.equal(flattenTree(githubRow.props.children).find((node) => node?.props?.className === 'adx-icon-btn adx-launch-btn').props.disabled, false)
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props['aria-label'] === 'launch.sectionTitle'))
  harness.click(menuAction(harness, 'launch.prepare'))
  await harness.flush()
  assert.deepEqual(harness.launches.at(-1).body.urls, ['https://github.com/acme/app/pull/1'], 'the group leaves the GitCode row out')
  harness.dispose()
}

{
  // GitCode's sections for my pull requests next to GitHub's: each GitCode row
  // carries its forge mark and the same pills (conflict, review, CI) as a
  // GitHub row, and a limit of GitCode's whole refresh names GitCode.
  const mine = (section, number, extra) => gitcodeRow(section, number, { title: 'GitCode ' + section + ' ' + number, author: { login: 'gc-user' }, ...extra })
  const red = { state: 'failure', total: 2, failing: [{ name: 'build', url: null }], pending: 0, truncated: false }
  const mixed = mixedInbox({
    feedback: [mine('feedback', 31, { reason: 'review-feedback', approved: false, mergeBlockers: ['approvals'] })],
    merge: [pull('merge', 5, { source: acme, reason: 'ready-to-merge' }), mine('merge', 32, { reason: 'ready-to-merge', approved: true, mergeBlockers: [] })],
    respond: [pull('respond', 4, { reason: 'conflict', mergeBlockers: ['conflict'] }), mine('respond', 33, { reason: 'conflict', approved: false, mergeBlockers: ['conflict', 'approvals'] })],
    ci: [pull('ci', 4, { reason: 'checks-failing', checks: red }), mine('ci', 34, { reason: 'checks-failing', checks: red, approved: null, mergeBlockers: [] })],
  }, {
    warnings: [{ code: 'prs-truncated', kind: 'limit', source: null, forge: 'gitcode', params: { list: 'authored', read: 50, total: 64 }, message: 'GitCode: showing 50 of 64' }],
  })
  const harness = settingsHarness({ snapshotPayload: mixed, configExtra: { supportsGitcodeConnection: true, launchForges: ['github'] } })
  await harness.flush()
  const rowText = (title) => flattenTree(rowNodes(harness, title)[0].props.children)
  const pills = (title) => rowPills(harness, title)
  const mark = (title) => rowText(title).find((node) => node?.props?.className === 'adx-forge-mark')
  for (const title of ['GitCode feedback 31', 'GitCode merge 32', 'GitCode respond 33', 'GitCode ci 34']) {
    assert.equal(mark(title).props['aria-label'], 'row.forge:GitCode', title + ' names GitCode')
    assert.ok(rowText(title).includes('source.onForge:GitCode,cann'), title + ' tags its source with the forge')
  }
  assert.deepEqual(pills('GitCode respond 33'), [['success', 'checks.success'], ['danger', 'meta.conflict']], 'a GitCode conflict reads like a GitHub one')
  assert.deepEqual(pills('PR 4').filter(([, text]) => text === 'meta.conflict'), [['danger', 'meta.conflict']])
  assert.deepEqual(pills('GitCode merge 32'), [['success', 'checks.success'], ['success', 'review.approved']])
  assert.deepEqual(pills('GitCode feedback 31'), [['success', 'checks.success'], ['outline', 'review.required']])
  assert.deepEqual(pills('GitCode ci 34'), [['danger', 'checks.failure']])
  assert.equal(rowText('GitCode ci 34').find((node) => node?.props?.className === 'adx-pill').props.title, 'build', 'the failing workflow is named')
  // Sections hold both forges' rows, GitHub's first only by their own order.
  const view = inboxView(harness)
  assert.ok(view.rows.includes('PR 5') && view.rows.includes('GitCode merge 32'))
  // The limit of GitCode's refresh is tagged GitCode.
  const limits = harness.nodes().find((node) => node.props?.className === 'adx-notice adx-limits')
  const limitText = flattenTree(limits.props.children)
  assert.ok(limitText.includes('GitCode') && limitText.includes('limit.prsTruncated:limit.list.authored,50,64'), 'GitCode\'s limit names its forge')
  harness.dispose()
}

{
  // Unknown checks (the forge could not say) draw no CI pill on either forge,
  // like `none`: GitCode's review and re-review rows never read CI, and the
  // viewer's own GitCode pull request can have runs left unread. Nothing is
  // known to be running. GitHub never sends unknown; its pills are unchanged.
  // Read with the real EN and ZH dictionaries, beside GitHub and on GitCode alone.
  const unknown = { state: 'unknown', failing: [], pending: 0, total: 0, truncated: false }
  const running = { state: 'pending', failing: [], pending: 1, total: 1, truncated: false }
  const gitcodeRows = {
    review: [gitcodeRow('review', 61, { title: 'GitCode review 61', checks: unknown })],
    rereview: [gitcodeRow('rereview', 62, { title: 'GitCode rereview 62', reason: 'author-replied', checks: unknown })],
    feedback: [gitcodeRow('feedback', 63, { title: 'GitCode feedback 63', author: { login: 'gc-user' }, reason: 'review-feedback', checks: unknown, approved: false, mergeBlockers: ['approvals'] })],
  }
  const githubRespond = [pull('respond', 4, { checks: running })]
  const mixed = mixedInbox({ ...gitcodeRows, review: [pull('review', 1), ...gitcodeRows.review], respond: githubRespond })
  const onlyGitcode = (payload) => ({ ...payload, sections: payload.sections.map((section) => ({ ...section, items: section.items.filter((item) => item.forge === 'gitcode') })) })
  const gitcodeOnly = onlyGitcode(mixedInbox(gitcodeRows, {
    sources: [gitcodeMe, cann], meta: forgesMeta('complete', 'skipped'),
  }))
  const githubOnly = inbox({ respond: githubRespond })
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    for (const [label, snapshotPayload] of [['mixed', mixed], ['GitCode only', gitcodeOnly], ['GitHub only', githubOnly]]) {
      const harness = settingsHarness({ snapshotPayload, t: tr, configExtra: { supportsGitcodeConnection: true, launchForges: ['github'] } })
      await harness.flush()
      const title = lang + ', ' + label + ': '
      if (snapshotPayload !== githubOnly) {
        assert.deepEqual(rowPills(harness, 'GitCode review 61'), [], title + 'a GitCode review row shows no CI pill')
        assert.deepEqual(rowPills(harness, 'GitCode rereview 62'), [], title + 'a GitCode re-review row shows no CI pill')
        assert.deepEqual(rowPills(harness, 'GitCode feedback 63'), [['outline', tr('review.required')]], title + 'my GitCode pull request with unknown CI shows only its review pill')
      }
      if (snapshotPayload !== gitcodeOnly) {
        assert.deepEqual(rowPills(harness, 'PR 1'), [['success', tr('checks.success')]], title + 'GitHub\'s green CI')
        assert.deepEqual(rowPills(harness, 'PR 4')[0], ['warning', tr('checks.pending')], title + 'GitHub\'s running CI')
      }
      harness.dispose()
    }
  }
}

{
  // GitHub's Organizations hint lists GitHub's sources only: a GitCode
  // organization or the GitCode account is not GitHub's, and on GitCode alone
  // the hint names none. A source without `forge` (an older host) is GitHub's.
  const github = { ...tester, forge: 'github' }
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    const listed = tr('settings.sourcesEffective', { list: tr('source.personal') + ', acme' }) + ' — ' + tr('settings.orgsHint')
    for (const [label, sources, expected] of [
      ['mixed', [github, acme, gitcodeMe, cann], listed],
      ['GitCode only', [gitcodeMe, cann], tr('settings.orgsHint')],
      ['GitHub only', [tester, acme], listed],
    ]) {
      const harness = settingsHarness({ snapshotPayload: inbox(), t: tr, configExtra: { ...gitcodeConfig, sources } })
      harness.host.gitcode = gitcodeState('connected', { login: 'gc-user', orgs: [] })
      await openSettings(harness, tr)
      const hint = fieldHint(harness, 'adx-orgs')
      assert.equal(hint, expected, lang + ', ' + label + ': ' + hint)
      harness.dispose()
    }
  }
}

{
  // GitHub only: the review and conflict pills come from the neutral row
  // facts (`approved`, `mergeBlockers`) as the classifier writes them next
  // to GitHub's own values; a draft comes first, then a conflict, then the
  // verdict. GitHub's raw values alone draw no pill.
  const github = (number, reviewDecision, mergeable, approved, mergeBlockers, extra = {}) =>
    pull('feedback', number, { reason: 'review-feedback', reviewDecision, mergeable, approved, mergeBlockers, ...extra })
  const harness = settingsHarness({
    snapshotPayload: inbox({
      feedback: [
        github(41, 'APPROVED', 'MERGEABLE', true, []),
        github(42, 'CHANGES_REQUESTED', 'MERGEABLE', false, ['changes-requested']),
        github(43, 'REVIEW_REQUIRED', 'MERGEABLE', false, ['approvals', 'policy']),
        github(44, 'APPROVED', 'CONFLICTING', true, ['conflict']),
        github(45, null, 'UNKNOWN', false, []),
        github(46, 'APPROVED', 'CONFLICTING', true, ['conflict'], { draft: true }),
        pull('feedback', 47, { reason: 'review-feedback', reviewDecision: 'APPROVED', mergeable: 'CONFLICTING' }),
      ],
      rereview: [pull('rereview', 48, { reason: 'author-replied', reviewDecision: 'APPROVED' })],
    }),
  })
  await harness.flush()
  const rowText = (title) => flattenTree(rowNodes(harness, title)[0].props.children)
  const reviewPills = (title) => rowPills(harness, title).filter(([, text]) => !text.startsWith('checks.'))
  assert.deepEqual(reviewPills('PR 41'), [['success', 'review.approved']])
  assert.deepEqual(reviewPills('PR 42'), [['warning', 'review.changes-requested']])
  assert.deepEqual(reviewPills('PR 43'), [['outline', 'review.required']])
  assert.deepEqual(reviewPills('PR 44'), [['danger', 'meta.conflict']], 'a conflict outranks the approval')
  assert.deepEqual(reviewPills('PR 45'), [], 'no verdict, no review pill')
  assert.deepEqual(reviewPills('PR 46'), [['neutral', 'meta.draft']], 'a draft outranks a conflict')
  assert.deepEqual(reviewPills('PR 47'), [], 'raw GitHub values without the neutral facts draw no pill')
  assert.ok(!rowText('PR 48').includes('meta.approvedByOthers'), 'nor do they name approvers in a review group')
  harness.dispose()
}

{
  // Mentioned pull requests under Needs your action, as the classifier writes
  // their rows: a GitHub draft shows Draft instead of its review pill, a
  // ready one its review pill, alone or next to a GitCode mention, which
  // reads no pull request state and so draws neither.
  const mention = (number, draft) => pull('respond', number, {
    title: 'GitHub mention ' + number, reason: 'mentioned', checks: null, draft, approved: false, mergeBlockers: ['approvals'],
  })
  const gitcodeMention = gitcodeRow('respond', 52, { title: 'GitCode mention 52', reason: 'mentioned', checks: null, draft: false, approved: null, mergeBlockers: null })
  const githubOnly = inbox({ respond: [mention(50, true), mention(51, false)] })
  const mixed = mixedInbox({ respond: [mention(50, true), mention(51, false), gitcodeMention] })
  for (const [label, snapshotPayload] of [['GitHub only', githubOnly], ['mixed forges', mixed]]) {
    const harness = settingsHarness({ snapshotPayload, configExtra: { supportsGitcodeConnection: true, launchForges: ['github'] } })
    await harness.flush()
    assert.deepEqual(rowPills(harness, 'GitHub mention 50'), [['neutral', 'meta.draft']], label + ': a mentioned draft shows Draft')
    assert.deepEqual(rowPills(harness, 'GitHub mention 51'), [['outline', 'review.required']], label + ': a mentioned ready pull request shows its review pill')
    if (snapshotPayload === mixed) assert.deepEqual(rowPills(harness, 'GitCode mention 52'), [], label + ': a GitCode mention draws no pull request pill')
    harness.dispose()
  }
}

{
  // GitHub only: a limit without a source gets no forge tag.
  const harness = settingsHarness({ snapshotPayload: { ...inbox(), warnings: [{ code: 'orgs-truncated', kind: 'limit', source: null, params: { max: 10 }, message: 'cap' }] } })
  await harness.flush()
  const limits = harness.nodes().find((node) => node.props?.className === 'adx-notice adx-limits')
  assert.ok(!flattenTree(limits.props.children).some((node) => node?.props?.className === 'adx-pill'), 'no forge tag with one forge')
  harness.dispose()
}

{
  // GitCode's assigned issues and mentions under Needs your action, next to
  // GitHub's: each GitCode row carries its forge mark and its source tag; an
  // issue and a pull request with one number in one GitCode repository are
  // two rows; each counts once and snoozes with its forge, and a cut mention
  // list is a limit tagged GitCode.
  const githubIssue = { ...pull('respond', 12), id: 'acme/app#12', kind: 'issue', url: 'https://github.com/acme/app/issues/12', title: 'GitHub issue 12', reason: 'assigned-to-you', checks: null }
  const respondRows = [
    pull('respond', 4, { reason: 'conflict', mergeBlockers: ['conflict'] }),
    gitcodeRow('respond', 12, { title: 'GitCode PR 12', reason: 'conflict', mergeBlockers: ['conflict'] }),
    githubIssue,
    gitcodeRow('respond', 12, { kind: 'issue', title: 'GitCode issue 12', reason: 'assigned-to-you', reasonDetail: 'assigned to you' }),
    gitcodeRow('respond', 13, { kind: 'issue', title: 'user-b mentioned you: please look', reason: 'mentioned', author: { login: 'user-b' }, reasonDetail: 'you were @-mentioned and have not replied yet' }),
    gitcodeRow('respond', 14, { title: 'user-c mentioned you', reason: 'mentioned', author: { login: 'user-c' } }),
  ]
  const mixed = mixedInbox({ respond: respondRows }, {
    warnings: [
      { code: 'prs-truncated', kind: 'limit', source: null, forge: 'gitcode', params: { list: 'mentions', read: 50, total: 64 }, message: 'GitCode: showing the 50 most recently updated of 64 mentions' },
      { code: 'prs-truncated', kind: 'limit', source: null, forge: 'gitcode', params: { list: 'notified', read: 200, total: 230 }, message: 'GitCode pull request notifications: only the 200 most recently updated were listed' },
      { code: 'notified-deferred', kind: 'limit', source: null, forge: 'gitcode', params: { read: 20, total: 25 }, message: 'GitCode: checked the 20 newest of 25 notified pull requests; the rest are checked on the next refresh' },
    ],
  })
  const storage = memoryStorage()
  const harness = settingsHarness({ snapshotPayload: mixed, withPanel: true, storage, clock: { now: snoozeNow }, configExtra: { supportsGitcodeConnection: true, launchForges: ['github'] } })
  await harness.flush()
  const rowText = (title) => flattenTree(rowNodes(harness, title)[0].props.children)
  const mark = (title) => rowText(title).find((node) => node?.props?.className === 'adx-forge-mark')
  // The reason labels come from the real dictionaries, which this harness's `t` leaves out; they are shared with GitHub's rows.
  for (const title of ['GitCode issue 12', 'user-b mentioned you: please look', 'user-c mentioned you', 'GitCode PR 12']) {
    assert.equal(mark(title).props['aria-label'], 'row.forge:GitCode', title + ' names GitCode')
    assert.ok(rowText(title).includes('source.onForge:GitCode,cann'), title + ' tags its source with the forge')
  }
  assert.equal(mark('GitHub issue 12').props['aria-label'], 'row.forge:GitHub', 'GitHub\'s issue keeps its own mark')
  const titleLink = (title) => rowText(title).find((node) => node?.type === 'a' && flattenTree(node.props.children).includes(title))
  assert.equal(titleLink('GitCode issue 12').props.href, 'https://gitcode.com/cann/ops-nn/issues/12')
  assert.equal(titleLink('GitCode PR 12').props.href, 'https://gitcode.com/cann/ops-nn/merge_requests/12', 'the issue and the pull request of one number are two rows')
  let view = inboxView(harness)
  assert.equal(view.chip('respond'), '6')
  // #1, #3, #5, #4 (respond + ci), the branch, GitHub's issue, and GitCode's PR 12, issue 12 and two mentions.
  assert.equal(view.badge, '10', 'GitCode issues and mentions count like GitHub\'s')
  snoozeChoice(harness, 'user-b mentioned you: please look', 'activity')
  view = inboxView(harness)
  assert.equal(view.badge, '9', 'a snoozed GitCode mention leaves the badge')
  assert.ok(!view.rows.includes('user-b mentioned you: please look') && view.rows.includes('GitCode issue 12'))
  const stored = JSON.parse(storage.data['triage-desk:snoozed:v2'])
  assert.deepEqual(stored['gitcode:issue:cann/ops-nn#13'].forge, 'gitcode', 'the snooze stores the mention\'s forge')
  // A limit of GitCode's mentions names GitCode and the list.
  const limits = harness.nodes().find((node) => node.props?.className === 'adx-notice adx-limits')
  const limitText = flattenTree(limits.props.children)
  assert.ok(limitText.includes('GitCode') && limitText.includes('limit.prsTruncated:limit.list.mentions,50,64'), 'GitCode\'s mention limit names its forge and list')
  assert.ok(limitText.includes('limit.prsTruncated:limit.list.notified,200,230'), 'the cut pull request notifications (test requests) are their own line')
  assert.ok(limitText.includes('limit.notifiedDeferred:20,25'), 'notified pull requests left for the next refresh say so, not that they are hidden')
  assert.ok(limitText.includes('limits.lead'), 'a cut list explains that only the most recent part is shown')
  harness.dispose()
}

{
  // A row whose link is no http(s) link (an older host that does not drop it
  // yet) gets a plain-text title: the panel links only to the web, by the
  // host's test (`webUrl` in snapshot.js).
  const rows = [
    pull('review', 1, { url: 'javascript:alert(1)' }),
    pull('review', 2, { url: 'data:text/html,<b>2</b>' }),
    pull('review', 3, { url: ' javascript:alert(3)' }),
    pull('review', 7, { url: 'HTTPS://github.com/acme/app/pull/7' }),
    pull('review', 8, { url: ' https://github.com/acme/app/pull/8' }),
  ]
  const harness = settingsHarness({ snapshotPayload: inbox({ review: rows }), withPanel: true })
  await harness.flush()
  const title = (name) => flattenTree(rowNodes(harness, name)[0].props.children).find((node) => node?.props?.className === 'adx-row-title')
  for (const name of ['PR 1', 'PR 2', 'PR 3']) assert.equal(title(name).type, 'span', name + ': the title is no link')
  assert.equal(title('PR 7').props.href, 'HTTPS://github.com/acme/app/pull/7', 'an http(s) link in capitals stays a link')
  assert.equal(title('PR 8').type, 'a', 'a link the host keeps (`new URL` drops the space) stays a link')
  harness.dispose()
}

{
  // Mentions hidden for GitCode (the notifications endpoint is missing or
  // forbidden): GitCode is incomplete, so the snapshot is partial and the
  // problem is listed, while GitCode's other rows stay.
  const gitcodeIssue = gitcodeRow('respond', 21, { kind: 'issue', title: 'GitCode issue 21', reason: 'assigned-to-you' })
  const partial = {
    ...inbox({ respond: [pull('respond', 4), gitcodeIssue] }),
    status: 'partial',
    sources: [tester, acme, cann],
    warnings: [{ code: 'mentions-unavailable', source: null, forge: 'gitcode', message: 'GitCode mentions are hidden: the GitCode token lacks a permission (HTTP 403)' }],
    meta: forgesMeta('incomplete'),
  }
  const harness = settingsHarness({ snapshotPayload: partial, configExtra: { supportsGitcodeConnection: true, launchForges: ['github'] } })
  await harness.flush()
  const problems = harness.nodes().find((node) => node.props?.className === 'adx-notice' && node.props['data-tone'] === 'warning')
  const problemText = flattenTree(problems.props.children)
  assert.ok(problemText.includes('page.partial') && problemText.includes('GitCode mentions are hidden: the GitCode token lacks a permission (HTTP 403)'), 'the hidden mentions are named')
  assert.ok(inboxView(harness).rows.includes('GitCode issue 21'), 'GitCode\'s other rows stay')
  harness.dispose()
}

{
  // GitCode's re-reviews next to GitHub's, read with the real EN and ZH
  // dictionaries: each GitCode row carries its forge mark and source tag and
  // the same reason text as a GitHub row (new commits, the author's reply,
  // the reply muted), its exact reason in the tooltip; GitCode rows launch
  // like GitHub's, and the section group includes them.
  const onGitcode = (number, extra) => gitcodeRow('rereview', number, { title: 'GitCode re-review ' + number, author: { login: 'user-b' }, ...extra })
  const rows = [
    pull('rereview', 8, { title: 'GitHub re-review 8', rereviewCause: 'new-head', reason: 'changes-after-my-review' }),
    onGitcode(41, { rereviewCause: 'new-head', reason: 'changes-after-my-review', myReview: { state: 'APPROVED', submittedAt: '2026-01-01T08:00:00.000Z' },
      reasonDetail: 'new head c0ffee0 committed 2026-01-01T09:30:00.000Z; your last action was 2026-01-01T08:00:00.000Z' }),
    onGitcode(42, { rereviewCause: 'author-reply', reason: 'author-replied', reasonDetail: 'author replied to you at 2026-01-01T10:00:00.000Z; your last action was 2026-01-01T08:00:00.000Z' }),
  ]
  const mixed = mixedInbox({ rereview: rows }, {
    warnings: [{ code: 'rereview-log-truncated', kind: 'limit', source: null, forge: 'gitcode', params: { entries: 150, pulls: 2 }, message: 'GitCode: on 2 review requests you accepted, …' }],
  })
  const expected = {
    en: { 'new-head': 'new commits since your review', 'author-reply': 'the author replied to you after your review', section: 'Awaiting my re-review' },
    zh: { 'new-head': '你审核后有新提交', 'author-reply': '作者回复了你', section: '等待我复审' },
  }
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    const harness = settingsHarness({ snapshotPayload: mixed, scenarios: defaultScenarios(), t: tr, configExtra: { supportsGitcodeConnection: true, launchForges: ['github', 'gitcode'] } })
    await harness.flush()
    const rowNode = (title) => rowNodes(harness, title)[0]
    const rowText = (title) => flattenTree(rowNode(title).props.children)
    const reasonOf = (title) => rowText(title).find((node) => node?.type === 'span' && typeof node.props.title === 'string' && Object.values(expected[lang]).includes(flattenTree(node.props.children).join('')))
    assert.ok(harness.text().includes(expected[lang].section), lang + ': the section is named')
    assert.equal(flattenTree(reasonOf('GitHub re-review 8').props.children).join(''), expected[lang]['new-head'], lang + ': GitHub new commits')
    assert.equal(flattenTree(reasonOf('GitCode re-review 41').props.children).join(''), expected[lang]['new-head'], lang + ': GitCode new commits read like GitHub\'s')
    assert.equal(reasonOf('GitCode re-review 41').props.title, rows[1].reasonDetail, lang + ': the tooltip gives the push and my last action')
    assert.equal(flattenTree(reasonOf('GitCode re-review 42').props.children).join(''), expected[lang]['author-reply'], lang + ': a GitCode author reply')
    assert.equal(rowNode('GitCode re-review 42').props['data-muted'], 'true', lang + ': a reply alone is quieter')
    assert.equal(rowNode('GitCode re-review 41').props['data-muted'], 'false')
    for (const title of ['GitCode re-review 41', 'GitCode re-review 42']) {
      assert.equal(rowText(title).find((node) => node?.props?.className === 'adx-forge-mark').props['aria-label'], tr('row.forge', { forge: 'GitCode' }), title + ' names GitCode')
      const launch = rowText(title).find((node) => node?.props?.className === 'adx-icon-btn adx-launch-btn')
      assert.equal(launch.props.disabled, false, title + ' launches')
      assert.equal(launch.props.title, tr('launch.title'))
    }
    assert.deepEqual(inboxView(harness).rows.filter((title) => title.includes('re-review')), ['GitHub re-review 8', 'GitCode re-review 41', 'GitCode re-review 42'])
    // A log too long to decide is a limit of GitCode's refresh, in words.
    const limitText = flattenTree(harness.nodes().find((node) => node.props?.className === 'adx-notice adx-limits').props.children)
    const logLimit = lang === 'en'
      ? 'Review requests you accepted: on 2, the newest 150 log entries show neither your acceptance nor a push, so they are listed under “Awaiting my review”'
      : '你已通过的审核请求：其中 2 个的最近 150 条日志中既没有你的通过记录，也没有推送，因此列在“等待我审核”中'
    assert.ok(limitText.includes(logLimit) && limitText.includes('GitCode'), lang + ': the cut log is explained and tagged GitCode: ' + limitText.filter((part) => typeof part === 'string').join(' | '))
    const section = harness.nodes().find((node) => node.props?.['data-section'] === 'rereview')
    harness.click(flattenTree(section.props.children).find((node) => node.type === 'button' && node.props['aria-label'] === tr('launch.sectionTitle')))
    const options = flattenTree(scenarioPicker(harness).props.children).filter((child) => typeof child === 'string')
    assert.ok(options.some((option) => option.startsWith(tr('launch.rereview', { n: 3 }))), lang + ': the group counts the GitCode rows too: ' + options.join(' | '))
    harness.click(menuAction(harness, tr('launch.prepare')))
    await harness.flush()
    assert.deepEqual(harness.launches.at(-1).body.urls, ['https://github.com/acme/app/pull/8', 'https://gitcode.com/cann/ops-nn/merge_requests/41', 'https://gitcode.com/cann/ops-nn/merge_requests/42'],
      lang + ': one request for a group spanning forges; the host renders a heading per forge')
    harness.dispose()
  }
}

{
  // GitHub only: an assigned issue and a mention carry no forge mark.
  const harness = settingsHarness({ snapshotPayload: inbox({ respond: [{ ...pull('respond', 12), id: 'acme/app#12', kind: 'issue', title: 'GitHub issue 12', reason: 'assigned-to-you' }, pull('respond', 13, { title: 'GitHub mention 13', reason: 'mentioned' })] }) })
  await harness.flush()
  for (const title of ['GitHub issue 12', 'GitHub mention 13']) {
    const text = flattenTree(rowNodes(harness, title)[0].props.children)
    assert.ok(!text.some((node) => node?.props?.className === 'adx-forge-mark'), title + ' has no forge mark with one forge')
    assert.ok(!text.some((node) => typeof node === 'string' && node.startsWith('source.onForge')), title + ' has no forge tag')
  }
  harness.dispose()
}

{
  // What clears a mention, read with the real EN and ZH dictionaries: a
  // GitCode mention stays until it is opened from GitCode's notifications
  // (opening the item's page doesn't mark it read), so its tooltip says so;
  // a GitHub mention, alone or next to it, keeps the classifier's reason, and
  // a GitCode row of another reason keeps its own.
  const githubDetail = 'you were @-mentioned and have not replied yet'
  const onGitcode = (kind, number, extra) => gitcodeRow('respond', number, { kind, checks: null, ...extra })
  const githubMention = pull('respond', 13, { title: 'GitHub mention 13', reason: 'mentioned', reasonDetail: githubDetail })
  const mixed = mixedInbox({ respond: [
    githubMention,
    onGitcode('issue', 21, { title: 'GitCode mention 21', reason: 'mentioned', reasonDetail: githubDetail }),
    onGitcode('pull', 22, { title: 'GitCode mention 22', reason: 'mentioned' }),
    onGitcode('issue', 23, { title: 'GitCode issue 23', reason: 'assigned-to-you', reasonDetail: 'assigned to you' }),
  ] })
  const expected = {
    en: { mentioned: 'you were mentioned', assigned: 'assigned to you', gitcode: 'Unread on GitCode until you open it from GitCode’s notifications; opening the issue or pull request itself doesn’t mark it read.' },
    zh: { mentioned: '有人提到了你', assigned: '分配给你', gitcode: '在 GitCode 的通知中打开之前，它在 GitCode 上一直是未读；直接打开议题或拉取请求不会将其标为已读。' },
  }
  for (const lang of ['en', 'zh']) {
    const render = async (snapshotPayload) => {
      const harness = settingsHarness({ snapshotPayload, t: dictionaryT(lang), configExtra: { supportsGitcodeConnection: true, launchForges: ['github'] } })
      await harness.flush()
      return harness
    }
    const titleOf = (harness, title, text) => {
      const span = flattenTree(rowNodes(harness, title)[0].props.children)
        .find((node) => node?.type === 'span' && flattenTree(node.props.children).join('') === text)
      assert.ok(span, lang + ': ' + title + ' shows the reason ' + text)
      return span.props.title
    }
    const githubOnly = await render(inbox({ respond: [githubMention] }))
    assert.equal(titleOf(githubOnly, 'GitHub mention 13', expected[lang].mentioned), githubDetail, lang + ': a GitHub-only mention keeps the classifier\'s reason')
    githubOnly.dispose()
    const harness = await render(mixed)
    assert.equal(titleOf(harness, 'GitHub mention 13', expected[lang].mentioned), githubDetail, lang + ': a GitHub mention keeps the classifier\'s reason')
    for (const title of ['GitCode mention 21', 'GitCode mention 22']) {
      assert.equal(titleOf(harness, title, expected[lang].mentioned), expected[lang].gitcode, lang + ': ' + title + ' says it clears when opened from GitCode\'s notifications')
    }
    assert.equal(titleOf(harness, 'GitCode issue 23', expected[lang].assigned), 'assigned to you', lang + ': a GitCode row of another reason keeps its own')
    harness.dispose()
  }
}

{
  // GitCode rows launch on a host that lists GitCode (#75), read with the real
  // EN and ZH dictionaries: the row's launch button and its menu, the prompt
  // preview the host renders for the row (POSIX for an SSH host), a plain
  // terminal, a mixed group as one request, and a GitHub-only inbox unchanged.
  const gitcodeUrl = 'https://gitcode.com/cann/ops-nn/merge_requests/17258'
  const mixed = mixedInbox({ review: [pull('review', 1), gitcodeRow('review', 17258, { title: 'GitCode PR', reasonDetail: 'direct approval request' })] })
  // On Windows the local draft is PowerShell and an SSH host's POSIX: switching renders the GitCode row again.
  const configExtra = { ...runOnConfig, platform: 'win32', supportsTerminalTarget: true, supportsGitcodeConnection: true, launchForges: ['github', 'gitcode'] }
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    const harness = settingsHarness({ snapshotPayload: mixed, scenarios: defaultScenarios(), t: tr, prompt: 'Review GitCode pull request ' + gitcodeUrl, configExtra })
    await harness.flush()
    const launchButton = (title) => flattenTree(rowNodes(harness, title)[0].props.children).find((node) => node?.props?.className === 'adx-icon-btn adx-launch-btn')
    for (const title of ['GitCode PR', 'PR 1']) {
      assert.equal(launchButton(title).props.disabled, false, lang + ': ' + title + ' launches')
      assert.equal(launchButton(title).props.title, tr('launch.title'))
    }
    harness.click(launchButton('GitCode PR'))
    await harness.flush()
    const prompts = () => harness.launches.filter((request) => request.url === '/triage-desk/prompt')
    assert.equal(prompts().at(-1).body.url, gitcodeUrl, lang + ': the preview is rendered for the GitCode row')
    assert.equal(prompts().at(-1).body.sshAlias, undefined)
    assert.equal(labeledControl(harness, tr('launch.prompt'), 'textarea').props.value, 'Review GitCode pull request ' + gitcodeUrl, lang + ': the host\'s text is previewed')
    assert.ok(harness.text().includes(tr('launch.open')) && harness.text().includes(tr('launch.copyPrompt')), lang)
    harness.change(labeledControl(harness, tr('launch.machine')), 'builder')
    await harness.flush()
    assert.equal(prompts().at(-1).body.sshAlias, 'builder', lang + ': an SSH host gets its own (POSIX) rendering')
    assert.equal(prompts().at(-1).body.url, gitcodeUrl)
    harness.change(labeledControl(harness, tr('launch.machine')), '')
    await harness.flush()
    harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes(tr('launch.open'))))
    await harness.flush()
    let request = harness.launches.at(-1)
    assert.equal(request.url, '/triage-desk/launch')
    assert.equal(request.body.url, gitcodeUrl, lang + ': the launch names the GitCode row; the host knows its forge')
    assert.equal(request.body.section, 'review')
    // A plain terminal for the GitCode row.
    harness.store.set({ openMenu: null })
    await harness.flush()
    harness.click(launchButton('GitCode PR'))
    await harness.flush()
    const terminal = flattenTree(labeledControl(harness, tr('launch.agent')).props.children).find((node) => node.type === 'option' && node.props.children.includes(tr('launch.terminalTarget')))
    harness.change(labeledControl(harness, tr('launch.agent')), terminal.props.value)
    harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes(tr('launch.open'))))
    await harness.flush()
    request = harness.launches.at(-1)
    assert.equal(request.body.target, 'terminal', lang)
    assert.equal(request.body.url, gitcodeUrl, lang)
    // The group spans both forges: one request with both rows.
    harness.store.set({ openMenu: null })
    await harness.flush()
    const section = harness.nodes().find((node) => node.props?.['data-section'] === 'review')
    harness.click(flattenTree(section.props.children).find((node) => node.type === 'button' && node.props['aria-label'] === tr('launch.sectionTitle')))
    await harness.flush()
    assert.deepEqual(prompts().at(-1).body.urls, ['https://github.com/acme/app/pull/1', gitcodeUrl], lang + ': the group preview includes the GitCode row')
    harness.dispose()
  }
  // The scenario editor says which forges' rows render their own text instead of the forge-neutral template:
  // only forges the host says have their own and the inbox has sources of. A GitHub-only inbox reads GitHub's
  // note and nothing about GitCode; an older host that lists only GitCode names only GitCode.
  const zh = dictionaryT('zh')
  const bothTexts = [{ id: 'github', label: 'GitHub' }, { id: 'gitcode', label: 'GitCode' }]
  const notes = {
    both: zh('settings.scenarioPreviewNoteForges', { forges: zh('page.forgeList', { first: 'GitHub', last: 'GitCode' }) }),
    github: zh('settings.scenarioPreviewNote'),
    gitcode: zh('settings.scenarioPreviewNoteForges', { forges: 'GitCode' }),
  }
  for (const [promptForges, snapshotPayload, shown] of [[bothTexts, mixed, 'both'], [bothTexts, inbox(), 'github'],
    [[{ id: 'gitcode', label: 'GitCode' }], mixed, 'gitcode'], [[{ id: 'gitcode', label: 'GitCode' }], inbox(), null], [[], mixed, null], [undefined, mixed, null]]) {
    const harness = settingsHarness({ snapshotPayload, scenarios: defaultScenarios(), t: zh, configExtra: { supportsGitcodeConnection: true, launchForges: ['github', 'gitcode'], scenarioDefaults: defaultScenarios(), ...(promptForges ? { promptForges } : {}) } })
    await harness.flush()
    harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === zh('page.settings')))
    await harness.flush()
    harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.className === 'adx-scenario-toggle'))
    const found = Object.keys(notes).filter((key) => harness.text().includes(notes[key]))
    assert.deepEqual(found, shown === null ? [] : [shown], JSON.stringify(promptForges) + ' ' + snapshotPayload.sources.length)
    harness.dispose()
  }
  // A custom scenario has no built-in text for a forge to replace: its preview has no note.
  const custom = { id: 'mine', label: 'Mine', scope: 'item', sections: ['review'], prompt: 'Look at {url}', agent: 'default', enabled: true }
  const harness = settingsHarness({ snapshotPayload: mixed, scenarios: [custom, ...defaultScenarios()], t: zh, configExtra: { supportsGitcodeConnection: true, launchForges: ['github', 'gitcode'], promptForges: bothTexts, scenarioDefaults: defaultScenarios() } })
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === zh('page.settings')))
  await harness.flush()
  harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.className === 'adx-scenario-toggle'))
  assert.ok(harness.text().includes(zh('settings.scenarioPreview')), 'the custom scenario is open')
  assert.deepEqual(Object.keys(notes).filter((key) => harness.text().includes(notes[key])), [], 'a custom scenario\'s preview has no forge note')
  harness.dispose()
}

{
  // The SSH host check names a host's credential only as found or missing
  // (never a value), for the forges in use: in Settings the inbox's sources'
  // forges, in a launch menu the forges of the rows it launches.
  const ssh = { ...runOnConfig, supportsGitcodeConnection: true, launchForges: ['github', 'gitcode'] }
  const withGitcode = { ...inbox({ review: [pull('review', 1), gitcodeRow('review', 7, { title: 'GitCode PR' })] }), sources: [tester, cann] }
  // The agents line, then any credential notes in their own lines.
  const status = (harness) => {
    const lines = harness.nodes().filter((node) => node.props?.role === 'status').map((node) => flattenTree(node.props.children).join(''))
    const at = lines.findIndex((line) => line.startsWith('settings.foundAgents'))
    assert.notEqual(at, -1, 'the agents line is shown')
    return lines.slice(at, at + 2).join(' | ')
  }
  for (const [snapshotPayload, credentials, expected, forges] of [
    [withGitcode, { gitcode: 'present' }, 'settings.ssh.credentialPresent:GitCode', ['github', 'gitcode']],
    [withGitcode, { gitcode: 'missing' }, 'settings.ssh.credentialMissing:GitCode', ['github', 'gitcode']],
    [inbox(), { gitcode: 'missing' }, null, ['github']],
    [withGitcode, undefined, null, ['github', 'gitcode']],
  ]) {
    const harness = settingsHarness({ snapshotPayload, configExtra: ssh })
    harness.host.sshCredentials = credentials
    await harness.flush()
    harness.click(harness.nodes().find((node) => node.props?.['aria-label'] === 'page.settings'))
    await harness.flush()
    harness.change(labeledControl(harness, 'launch.machine'), 'builder')
    await harness.flush()
    assert.deepEqual(harness.host.probedForges.at(-1), forges, 'Settings asks about the forges of the inbox\'s sources')
    const text = status(harness)
    if (expected === null) assert.ok(!text.includes('settings.ssh.credential'), text)
    else assert.ok(text.endsWith(' | ' + expected), text)
    harness.dispose()
  }
  for (const [title, expected] of [['GitCode PR', 'settings.ssh.credentialMissing:GitCode'], ['PR 1', null]]) {
    const harness = settingsHarness({ snapshotPayload: withGitcode, configExtra: ssh })
    harness.host.sshCredentials = { gitcode: 'missing' }
    await harness.flush()
    harness.click(flattenTree(rowNodes(harness, title)[0].props.children).find((node) => node?.props?.className === 'adx-icon-btn adx-launch-btn'))
    await harness.flush()
    harness.change(labeledControl(harness, 'launch.machine'), 'builder')
    await harness.flush()
    const text = status(harness)
    if (expected === null) assert.ok(!text.includes('settings.ssh.credential'), title + ': a GitHub row is not told about GitCode: ' + text)
    else assert.ok(text.endsWith(' | ' + expected), title + ': ' + text)
    harness.dispose()
  }
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    for (const key of ['settings.ssh.credentialPresent', 'settings.ssh.credentialMissing']) {
      assert.ok(tr(key, { forge: 'GitCode' }).includes('GitCode') && !tr(key, { forge: 'GitCode' }).includes('{forge}'), lang + ': ' + key)
    }
    assert.ok(tr('settings.scenarioPreviewNoteForges', { forges: 'GitCode' }).includes('GitCode'), lang)
    assert.ok(!tr('settings.scenarioPreviewNote').includes('GitCode') && tr('settings.scenarioPreviewNote').includes('GitHub'), lang)
  }
}

{
  // GitHub only, read with the real EN and ZH dictionaries: the inbox names no
  // other forge, Settings mentions GitCode only on its collapsed Connections
  // line, the scenario preview has GitHub's note only, and a row without a GitHub
  // link keeps the plain launch title it had before forges.
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    const unlinked = pull('respond', 8, { title: 'Unlinked PR', url: 'https://example.com/elsewhere' })
    const harness = settingsHarness({ snapshotPayload: inbox({ respond: [pull('respond', 4), unlinked] }), scenarios: defaultScenarios(), t: tr,
      configExtra: { ...gitcodeConfig, launchForges: ['github', 'gitcode'], promptForges: [{ id: 'github', label: 'GitHub' }, { id: 'gitcode', label: 'GitCode' }], scenarioDefaults: defaultScenarios() } })
    harness.host.gitcode = gitcodeState('no-token')
    await harness.flush()
    assert.ok(!harness.text().includes('GitCode') && !harness.text().includes(tr('source.onForge', { forge: 'GitHub', source: 'acme' })), lang + ': the inbox names no forge: ' + harness.text())
    assert.equal(harness.nodes().filter((node) => node.props?.className === 'adx-forge-mark').length, 0, lang + ': no forge mark')
    const launch = flattenTree(rowNodes(harness, 'Unlinked PR')[0].props.children).find((node) => node?.props?.className === 'adx-icon-btn adx-launch-btn')
    assert.equal(launch.props.disabled, true)
    assert.equal(launch.props.title, tr('launch.title'), lang + ': a GitHub row without a link is not called a forge that cannot launch')
    await openSettings(harness, tr)
    harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.className === 'adx-scenario-toggle'))
    const text = harness.text()
    assert.ok(text.includes(tr('settings.gitcodeTitle')) && text.split('GitCode').length === 2, lang + ': Settings names GitCode only on its card\'s line')
    assert.ok(text.includes(tr('settings.scenarioPreviewNote')), lang + ': the scenario preview says GitHub rows use GitHub\'s own text')
    assert.ok(!detailsOf(harness, tr('settings.gitcodeTitle')).props.open, lang + ': the card stays collapsed')
    harness.dispose()
  }
}

{
  // The page's own wording follows the forges the inbox reads, with the real
  // EN and ZH dictionaries: GitHub alone (an older host without `meta.forges`,
  // or GitCode not connected) keeps GitHub's text; GitHub and GitCode name
  // both; GitCode alone never claims GitHub; before a snapshot, none is named.
  const both = { github: { label: 'GitHub', outcome: 'complete', rateLimit: { remaining: 4321 } }, gitcode: { label: 'GitCode', outcome: 'complete', rateLimit: { remaining: 1950 } } }
  const cases = [
    ['older host', {}, 'github'],
    ['GitCode not connected', { forges: { github: both.github, gitcode: { label: 'GitCode', outcome: 'skipped' } } }, 'github'],
    ['both forges', { forges: both }, 'both'],
    ['GitCode failed', { forges: { ...both, gitcode: { label: 'GitCode', outcome: 'failed', rateLimit: null } } }, 'both'],
    ['GitCode alone', { forges: { github: { label: 'GitHub', outcome: 'skipped' }, gitcode: both.gitcode } }, 'gitcode'],
  ]
  const named = (text) => ['GitHub', 'GitCode'].filter((forge) => text.includes(forge)).join('+') || 'none'
  for (const lang of ['en', 'zh']) {
    const { description } = JSON.parse(fs.readFileSync(path.join(here, '..', 'locale', lang + '.json'), 'utf8')).meta
    assert.equal(named(description), 'GitHub+GitCode', lang + ': the plugin description names both forges: ' + description)
  }
  const strings = (harness) => harness.nodes().flatMap((node) => [node.props?.title, node.props?.['aria-label']])
    .filter((value) => typeof value === 'string').concat(harness.text())
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    for (const [label, meta, forges] of cases) {
      const title = lang + ', ' + label
      const expected = forges === 'github' ? 'GitHub' : forges === 'both' ? 'GitHub+GitCode' : 'GitCode'
      const sources = forges === 'github' ? [tester, acme] : forges === 'both' ? [tester, gitcodeMe] : [gitcodeMe]
      const rateLimit = forges === 'github' ? { remaining: 4321 } : null
      const harness = settingsHarness({ snapshotPayload: { ...inbox(), sources, meta: { ...meta, rateLimit } }, t: tr, configExtra: gitcodeConfig })
      harness.host.gitcode = gitcodeState('no-token')
      await harness.flush()
      const footer = flattenTree(harness.nodes().find((node) => node.type === 'footer').props.children).join('')
      const refresh = harness.nodes().find((node) => node.type === 'button' && flattenTree(node.props.children).includes(tr('page.refresh')))
      assert.equal(named(footer), expected, title + ': ' + footer)
      assert.equal(named(refresh.props.title), expected, title + ': ' + refresh.props.title)
      if (forges === 'github') {
        assert.equal(footer, tr('page.footer', { sec: 1200 }) + tr('page.footerRate', { n: 4321 }), title + ': GitHub keeps its footer')
        assert.equal(refresh.props.title, tr('page.refreshHint'), title)
        assert.ok(!strings(harness).some((text) => text.includes('GitCode')), title + ': the inbox never names GitCode')
      } else if (forges === 'both') {
        assert.ok(footer.includes('4321') && footer.includes(meta.forges.gitcode.rateLimit ? '1950' : '4321'), title + ': each forge\'s calls left: ' + footer)
        // Only a row's own forge (its mark, its source) may name one forge alone.
        const own = new Set(['GitHub', 'GitCode', tr('row.forge', { forge: 'GitHub' }), tr('row.forge', { forge: 'GitCode' })])
        const alone = strings(harness).filter((text) => named(text) === 'GitHub' && !own.has(text) && !text.includes(tr('source.onForge', { forge: 'GitHub', source: '' })))
        assert.deepEqual(alone, [], title + ': nothing names only GitHub')
      }
      await openSettings(harness, tr)
      const hint = fieldHint(harness, 'adx-refresh')
      assert.equal(named(hint), expected, title + ': ' + hint)
      harness.dispose()
    }

    // Every connected forge failed: the error names the forges the inbox reads;
    // the route's own failure (no `meta`) names none.
    for (const [meta, key] of [[{}, 'page.error'], [{ forges: both }, 'page.errorForges'], [undefined, 'page.errorAny']]) {
      const failed = { ok: false, status: 'error', sources: [], sections: [], warnings: [], settings: { refreshSeconds: 1200 },
        error: { code: 'gh-failed', message: 'boom' }, ...(meta ? { meta } : {}) }
      const harness = settingsHarness({ snapshotPayload: failed, t: tr })
      await harness.flush()
      const notice = harness.nodes().find((node) => node.props?.className?.startsWith?.('adx-notice') && flattenTree(node.props.children).includes(tr(key, { forges: tr('page.forgeList', { first: 'GitHub', last: 'GitCode' }) })))
      assert.ok(notice, lang + ': the error reads ' + key + ': ' + harness.text())
      harness.dispose()
    }

    // A failed inbox's hint and action follow the forge that failed: GitHub's
    // sign-in for a gh that is signed out or missing, naming GitCode as the
    // other way in; for GitCode's failure its connection, never `gh auth login`.
    const gitcodeAlone = { forges: { github: { label: 'GitHub', outcome: 'skipped' }, gitcode: { label: 'GitCode', outcome: 'failed' } } }
    for (const [code, message, meta, hint, action] of [
      ['gh-unauthenticated', 'To get started with GitHub CLI, please run:  gh auth login', {}, 'page.unauthHint', 'settings.githubLogin'],
      ['gh-unavailable', 'gh was not found on this machine, or its working directory is missing', {}, 'page.unavailableHint', 'settings.githubLogin'],
      ['gitcode-token-rejected', 'GitCode rejected the token (HTTP 401)', gitcodeAlone, 'page.gitcodeHint', 'page.retry'],
    ]) {
      const failed = { ok: false, status: 'error', sources: [], sections: [], warnings: [], settings: { refreshSeconds: 1200 }, error: { code, message }, meta }
      const harness = settingsHarness({ snapshotPayload: failed, t: tr })
      await harness.flush()
      const notice = harness.nodes().find((node) => node.props?.className?.startsWith?.('adx-notice') && flattenTree(node.props.children).some((child) => typeof child === 'string' && child.includes(tr(hint))))
      assert.ok(notice, lang + ', ' + code + ': the hint is ' + hint + ': ' + harness.text())
      const words = flattenTree(notice.props.children).filter((child) => typeof child === 'string').join(' ')
      assert.ok(words.includes(tr(action)), lang + ', ' + code + ': the action is ' + action + ': ' + words)
      assert.ok(words.includes('GitCode'), lang + ', ' + code + ': GitCode is named: ' + words)
      if (code.startsWith('gitcode-')) assert.ok(!words.includes('gh auth login') && !words.includes(tr('settings.githubLogin')), lang + ': GitCode\'s failure offers no GitHub sign-in: ' + words)
      harness.dispose()
    }

    // Before the first snapshot (loading, or the host unreachable) no forge is named.
    const harness = settingsHarness({ t: tr })
    await harness.flush()
    harness.store.set({ data: null, status: 'loading' })
    await harness.flush()
    assert.equal(named(strings(harness).join(' ')), 'none', lang + ': loading names no forge')
    harness.store.set({ data: null, status: 'error', error: 'connection refused' })
    await harness.flush()
    assert.ok(harness.text().includes(tr('page.errorAny')), lang + ': an unreachable host is no forge\'s failure')
    assert.equal(named(strings(harness).join(' ')), 'none', lang + ': ' + harness.text())
    harness.dispose()
  }
}

{
  // GitHub and GitCode together, read with the real EN and ZH dictionaries:
  // the forge mark leads each row's meta as a badge, with no separator dot
  // drawn inside the source pill after it; a nested GitCode repository shows
  // its path below the top-level group its source names; a GitCode list that
  // doesn't say how long it is reads as its most recent rows, not "of …".
  assert.ok(source.includes('.adx-row-meta > .adx-forge-mark + span::before { content: none; }'), 'no " · " inside the source pill after the forge mark')
  const nested = { forge: 'gitcode', kind: 'org', login: 'group' }
  const nestedRow = {
    ...pull('review', 7), forge: 'gitcode', source: nested, repo: 'group/team/sub/a-rather-long-repository-name', id: 'gitcode:pr:group/team/sub/a-rather-long-repository-name#7',
    title: 'Nested GitCode PR', url: 'https://gitcode.com/group/team/sub/a-rather-long-repository-name/merge_requests/7',
  }
  const mixed = mixedInbox({ review: [pull('review', 1), nestedRow] }, {
    sources: [tester, acme, gitcodeMe, nested],
    warnings: [{ code: 'prs-truncated', kind: 'limit', source: null, forge: 'gitcode', params: { list: 'mentions', read: 100, total: null }, message: 'GitCode mentions: only the 100 most recently updated were listed' }],
  })
  const expected = {
    en: { limit: 'Mentions: the 100 most recently updated', source: 'GitCode · group' },
    zh: { limit: '提及：显示最近更新的 100 个', source: 'GitCode · group' },
  }
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    const harness = settingsHarness({ snapshotPayload: mixed, t: tr, configExtra: { supportsGitcodeConnection: true, launchForges: ['github', 'gitcode'] } })
    await harness.flush()
    const meta = (title) => flattenTree(rowNodes(harness, title)[0].props.children).find((node) => node?.props?.className === 'adx-row-meta').props.children.flat().filter(Boolean)
    const parts = (title) => meta(title).map((node) => [node.props.className, flattenTree(node.props.children).join('')])
    assert.deepEqual(parts('Nested GitCode PR').slice(0, 3), [['adx-forge-mark', 'GC'], ['adx-meta-source', expected[lang].source], ['adx-meta-repo', 'team/sub/a-rather-long-repository-name']], lang)
    assert.deepEqual(parts('PR 1').slice(0, 2), [['adx-forge-mark', 'GH'], ['adx-meta-source', tr('source.onForge', { forge: 'GitHub', source: tr('source.personalOf', { login: 'tester' }) })]], lang)
    const limitText = flattenTree(harness.nodes().find((node) => node.props?.className === 'adx-notice adx-limits').props.children).filter((part) => typeof part === 'string')
    assert.ok(limitText.includes(expected[lang].limit) && !limitText.some((part) => part.includes('…')), lang + ': ' + limitText.join(' | '))
    harness.dispose()
  }
}

{
  // A self-hosted GitCode (GC_HOST, the host's `selfHosted`) names its host
  // once, in the header, in every state; the public hosts name none. A token
  // to replace on a self-hosted host gets the not-supported line, not a token
  // step that can't work there.
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    for (const [connection, times, notSupported] of [
      [gitcodeState('connected', { login: 'gc-user', orgs: [], host: 'git.example.com', selfHosted: true, source: { file: 'gc' } }), 1, false],
      [gitcodeState('unreachable', { host: 'git.example.com', selfHosted: true, source: { file: 'gc' }, message: 'GitCode could not be reached (ENOTFOUND)' }), 1, false],
      [gitcodeState('rejected', { host: 'git.example.com', selfHosted: true, source: { file: 'gc' } }), 1, true],
      [gitcodeState('forbidden', { login: 'gc-user', permission: 'read_pr', host: 'git.example.com', selfHosted: true, source: { file: 'gc' } }), 1, true],
      [gitcodeState('no-token', { host: 'git.example.com', selfHosted: true }), 1, true],
      [gitcodeState('connected', { login: 'gc-user', orgs: [] }), 0, false],
      [gitcodeState('connected', { login: 'gc-user', orgs: [], host: 'atomgit.com' }), 0, false],
      [gitcodeState('rejected'), 0, false],
    ]) {
      const harness = settingsHarness({ snapshotPayload: inbox(), t: tr, configExtra: gitcodeConfig })
      harness.host.gitcode = connection
      await openSettings(harness, tr)
      if (!detailsOf(harness, tr('settings.gitcodeTitle')).props.open) harness.click(summaryOf(harness, tr('settings.gitcodeTitle')))
      const label = lang + ': ' + connection.state + ' on ' + connection.host
      assert.equal(harness.text().split('git.example.com').length - 1, times, label + ': the host is named ' + times + ' time(s)')
      if (times === 1) assert.ok(flattenTree(statusOf(summaryOf(harness, tr('settings.gitcodeTitle'))).props.children).join('').includes('git.example.com'), label + ': in the header')
      assert.equal(harness.text().includes(tr('settings.gitcodeSelfHosted')), notSupported, label + ': not supported')
      assert.equal(harness.text().includes(tr('settings.gitcodeStepToken')), !notSupported && ['no-token', 'rejected', 'forbidden'].includes(connection.state), label + ': the token step')
      harness.dispose()
    }
  }
}

{
  // A self-hosted GC_HOST with no token found: the card names the host, says
  // self-hosted GitCode isn't fully supported, and suggests no token variable
  // (they don't count for that host) and no launch, in its steps or its
  // details. A GC_HOST that is no host name says so instead. A public host
  // with no token still gets the export step.
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    for (const platform of ['linux', 'win32']) {
      for (const [host, line, other] of [
        ['git.example.com', tr('settings.gitcodeSelfHosted'), tr('settings.gitcodeInvalidHost')],
        ['localhost:8080', tr('settings.gitcodeInvalidHost'), tr('settings.gitcodeSelfHosted')],
      ]) {
        const harness = settingsHarness({ snapshotPayload: inbox(), t: tr, configExtra: { ...gitcodeConfig, platform } })
        harness.host.gitcode = gitcodeState('no-token', { host, selfHosted: true, invalidHost: host === 'localhost:8080' })
        await openSettings(harness, tr)
        harness.click(summaryOf(harness, tr('settings.gitcodeTitle')))
        const text = harness.text()
        const label = lang + ' ' + platform + ' ' + host
        assert.ok(text.includes(line) && !text.includes(other), label + ': the host is named: ' + text)
        for (const unwanted of ['GITCODE_TOKEN', 'GC_TOKEN', 'ATOMGIT_TOKEN', 'setx', 'export ', 'auth login', tr('settings.gitcodeAgents')]) assert.ok(!text.includes(unwanted), label + ': no ' + unwanted)
        assert.ok(!harness.nodes().some((node) => node.props?.className === 'adx-gitcode-command'), label + ': no command to copy')
        assert.ok(!harness.nodes().some((node) => node.props?.href === GITCODE_TOKEN_PAGE), label + ': no public token page')
        assert.ok(harness.nodes().some((node) => node.type === 'button' && flattenTree(node.props.children).includes(tr('settings.gitcodeCheck'))), label + ': Check again')
        assert.ok(detailsOf(harness, tr('settings.gitcodeDetails')), label + ': the details stay reachable')
        harness.dispose()
      }
    }
    const harness = settingsHarness({ snapshotPayload: inbox(), t: tr, configExtra: gitcodeConfig })
    harness.host.gitcode = gitcodeState('no-token')
    await openSettings(harness, tr)
    harness.click(summaryOf(harness, tr('settings.gitcodeTitle')))
    assert.ok(harness.text().includes('export GITCODE_TOKEN=<token>') && harness.text().includes(tr('settings.gitcodeAgents')) && !harness.text().includes(tr('settings.gitcodeSelfHosted')), lang + ': the public host keeps its steps')
    harness.dispose()
  }
}

{
  // A row of a self-hosted GitCode, which the host marks with the link's
  // host and port (`unsupportedHost`), can't launch: its button is disabled
  // up front with the reason, naming the port, and the group leaves it out. Public GitCode and GitHub rows
  // launch as before.
  const cann = { forge: 'gitcode', kind: 'org', login: 'cann' }
  const gitcodeRow = (number, title, extra = {}) => ({
    ...pull('review', number), forge: 'gitcode', source: cann, repo: 'cann/ops-nn', id: 'gitcode:pr:cann/ops-nn#' + number,
    title, url: 'https://gitcode.com/cann/ops-nn/merge_requests/' + number, reasonDetail: 'direct approval request', ...extra,
  })
  const selfHosted = gitcodeRow(6, 'Self-hosted GitCode PR', { url: 'https://git.example.com:8443/cann/ops-nn/merge_requests/6', unsupportedHost: 'git.example.com:8443' })
  const mixed = {
    ...inbox({ review: [pull('review', 1), gitcodeRow(5, 'Public GitCode PR'), selfHosted] }),
    sources: [tester, acme, cann],
    meta: { forges: { github: { label: 'GitHub', outcome: 'complete' }, gitcode: { label: 'GitCode', outcome: 'complete' } } },
  }
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    const harness = settingsHarness({ snapshotPayload: mixed, t: tr, configExtra: { supportsGitcodeConnection: true, launchForges: ['github', 'gitcode'] } })
    await harness.flush()
    const button = (title) => flattenTree(rowNodes(harness, title)[0].props.children).find((node) => node?.props?.className === 'adx-icon-btn adx-launch-btn')
    const why = tr('launch.hostUnavailable', { forge: 'GitCode', host: 'git.example.com:8443' })
    assert.ok(!why.includes('launch.') && why.includes('git.example.com:8443'), lang + ': a real string with the port')
    assert.deepEqual([button('Self-hosted GitCode PR').props.disabled, button('Self-hosted GitCode PR').props.title], [true, why], lang + ': the self-hosted row says why')
    for (const title of ['Public GitCode PR', 'PR 1']) assert.deepEqual([button(title).props.disabled, button(title).props.title], [false, tr('launch.title')], lang + ': ' + title + ' launches')
    harness.click(harness.nodes().find((node) => node.type === 'button' && node.props['aria-label'] === tr('launch.sectionTitle')))
    harness.click(menuAction(harness, tr('launch.prepare')))
    await harness.flush()
    assert.deepEqual(harness.launches.at(-1).body.urls, ['https://github.com/acme/app/pull/1', 'https://gitcode.com/cann/ops-nn/merge_requests/5'], lang + ': the group leaves the self-hosted row out')
    harness.dispose()
  }
}

{
  // Host warnings and launch errors read with the real EN and ZH dictionaries:
  // rendered from their code and params, the host's message for a code the
  // panel doesn't know or one sent without its params (an older or newer host).
  const partial = (warnings, sources) => ({ ...inbox(), status: 'partial', sources, warnings, meta: forgesMeta('incomplete') })
  const problems = async (tr, warnings, sources = [tester, acme, cann]) => {
    const harness = settingsHarness({ snapshotPayload: partial(warnings, sources), t: tr, configExtra: { supportsGitcodeConnection: true, launchForges: ['github'] } })
    await harness.flush()
    const notice = harness.nodes().find((node) => node.props?.className === 'adx-notice' && node.props['data-tone'] === 'warning')
    const items = flattenTree(notice.props.children).filter((node) => node?.type === 'li').map((node) => flattenTree(node.props.children).join(''))
    harness.dispose()
    return items
  }
  const first = [
    { code: 'source-unavailable', forge: 'github', message: 'org:acme: pull request search (review requests) failed: HTTP 502',
      params: { login: 'acme', step: 'pulls', search: 'reviewRequested', detail: 'HTTP 502' } },
    { code: 'mentions-unavailable', forge: 'gitcode', source: null, message: 'GitCode mentions are hidden: the GitCode token lacks a permission (HTTP 403)',
      params: { list: 'mentions', detail: 'the GitCode token lacks a permission (HTTP 403)' } },
    { code: 'request-failed', forge: 'gitcode', source: null, message: 'GitCode log of cann/ops-nn#7: GitCode answered HTTP 500',
      params: { read: 'log', repo: 'cann/ops-nn', number: 7, detail: 'GitCode answered HTTP 500' } },
  ]
  const second = [
    { code: 'token-rejected', kind: 'refresh-failed', forge: 'gitcode', message: 'GitCode: refresh failed, showing its previous rows: GitCode rejected the token (HTTP 401)',
      params: { kept: true, detail: 'GitCode rejected the token (HTTP 401)' } },
    { code: 'forge-deadline', forge: 'gitcode', message: 'GitCode: the read stopped at its 45 s deadline; some data was not read', params: { seconds: 45 } },
    { code: 'a-future-code', forge: 'gitcode', message: 'Something a newer host reports', params: { what: 'unknown' } },
  ]
  const expected = {
    en: [
      [
        'GitHub · acme: pull request search (Review requests) failed: HTTP 502',
        'Mentions on GitCode are hidden: the GitCode token lacks a permission (HTTP 403)',
        'Log of cann/ops-nn#7 on GitCode: GitCode answered HTTP 500',
      ],
      [
        'GitCode: refresh failed, showing its previous rows: GitCode rejected the token (HTTP 401)',
        'GitCode: the read stopped at its 45 s deadline; some data was not read',
        'Something a newer host reports',
      ],
    ],
    zh: [
      [
        'GitHub · acme：拉取请求搜索（审核请求）失败：HTTP 502',
        'GitCode 上的提及已隐藏：the GitCode token lacks a permission (HTTP 403)',
        'GitCode 上 cann/ops-nn#7 的日志：GitCode answered HTTP 500',
      ],
      [
        'GitCode：刷新失败，显示上次读取的行：GitCode rejected the token (HTTP 401)',
        'GitCode：读取在 45 秒时限处停止，部分数据未读取',
        'Something a newer host reports',
      ],
    ],
  }
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    assert.deepEqual(await problems(tr, first), expected[lang][0], lang + ': GitHub and GitCode problems in the UI language, sources named with their forge')
    assert.deepEqual(await problems(tr, second), expected[lang][1], lang + ': a failed refresh and a deadline; an unknown code shows the host\'s message')
    // A token without the notes scope: one warning for every repository.
    const detail = 'the GitCode token lacks a permission: read-only access to notes, that is comments and logs (read_note) (HTTP 403)'
    assert.deepEqual(await problems(tr, [{ code: 'notes-unavailable', forge: 'gitcode', source: null, message: `GitCode comments and logs are hidden: ${detail}; requests you accepted are listed under review`, params: { detail } }]),
      [{ en: `Comments and logs on GitCode are hidden: ${detail}; review requests you accepted are listed under “Awaiting my review”`,
        zh: `GitCode 上的评论和日志已隐藏：${detail}；你已通过的审核请求列在“等待我审核”中` }[lang]], lang + ': notes-unavailable')
    assert.deepEqual(await problems(tr, first.slice(0, 1), [tester, acme]), [expected[lang][0][0].replace('GitHub · ', '')],
      lang + ': with GitHub alone the source has no forge prefix')
    // A known code without its params, as an older host sends it.
    assert.deepEqual(await problems(tr, [{ code: 'source-unavailable', message: 'org:acme: pull request search failed: HTTP 500' }]),
      ['org:acme: pull request search failed: HTTP 500'], lang + ': a known code without params shows the message')
  }

  // Launch errors: the section menu's detail line and the prompt preview.
  const launchErrors = [
    [{ code: 'agent-missing', message: 'the agent "Codex" is not an executable file', agent: 'codex', label: 'Codex', reason: 'not-executable' },
      { en: '“Codex” is not an executable file.', zh: '“Codex”不是可执行文件。' }],
    [{ code: 'bad-prompt', message: 'No items fit within the prompt limit. Shorten the scenario template or include {links} only once.', reason: 'no-items-fit' },
      { en: 'No item fits within the prompt limit. Shorten the scenario template or include {links} only once.', zh: '在提示长度上限内放不下任何条目。请缩短场景模板，或只包含一次 {links}。' }],
    [{ code: 'some-new-code', message: 'a newer host refused the launch' }, { en: 'a newer host refused the launch', zh: 'a newer host refused the launch' }],
  ]
  for (const lang of ['en', 'zh']) {
    const tr = dictionaryT(lang)
    for (const [error, text] of launchErrors) {
      const harness = settingsHarness({ snapshotPayload: inbox(), scenarios: defaultScenarios(), t: tr })
      await harness.flush()
      harness.host.launchError = error
      const section = harness.nodes().find((node) => node.props?.['data-section'] === 'review')
      harness.click(flattenTree(section.props.children).find((node) => node.type === 'button' && node.props['aria-label'] === tr('launch.sectionTitle')))
      harness.click(menuAction(harness, tr('launch.prepare')))
      await harness.flush()
      const alert = harness.nodes().find((node) => node.props?.className === 'adx-launch-error')
      const hint = flattenTree(alert.props.children).find((node) => node?.props?.className === 'adx-launch-hint')
      assert.equal(flattenTree(hint.props.children).join(''), text[lang], lang + ': ' + error.code)
      harness.dispose()
    }
    // The prompt preview of an editable draft fails with the host's refusal, in words.
    const harness = settingsHarness({ snapshotPayload: inbox({ review: [pull('review', 4)] }), scenarios: defaultScenarios(), t: tr, configExtra: runOnConfig })
    await harness.flush()
    harness.host.launchError = { code: 'unsupported-host', message: 'launching from GitCode on git.example.com is not supported yet', forge: 'GitCode', host: 'git.example.com' }
    harness.click(flattenTree(rowNodes(harness, 'PR 4')[0].props.children).find((node) => node?.props?.className === 'adx-icon-btn adx-launch-btn'))
    await harness.flush()
    const alert = harness.nodes().find((node) => node.props?.role === 'alert')
    const words = { en: 'Launching from GitCode on git.example.com is not supported yet.', zh: '尚不支持从 git.example.com 上的 GitCode 启动。' }
    assert.ok(flattenTree(alert.props.children).includes(words[lang]), lang + ': the preview names the refusal: ' + flattenTree(alert.props.children).filter((node) => typeof node === 'string').join(' | '))
    harness.dispose()
  }
}

{
  // The draft view remembers the Run on host and agent each row was last
  // launched with, in this browser's storage, after a successful launch only:
  // a GitHub row, a GitCode row and a group heading each keep their own; a
  // row never launched, a removed host or an agent no longer offered falls
  // back to the defaults, and the store is capped.
  const memoryKey = 'triage-desk:launch-targets:v1'
  const storage = memoryStorage()
  const payload = mixedInbox({ review: [pull('review', 1), pull('review', 2), gitcodeRow('review', 17258, { title: 'GitCode PR' })] })
  const configExtra = { ...runOnConfig, supportsGitcodeConnection: true, launchForges: ['github', 'gitcode'] }
  const harnessWith = async (extra = {}, agents) => {
    const harness = settingsHarness({ snapshotPayload: payload, storage, configExtra: { ...configExtra, ...extra }, ...(agents ? { agents } : {}) })
    harness.host.sshAgents = [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }]
    await harness.flush()
    return harness
  }
  // Escape closes an open menu the way the user does, which also clears its error.
  const close = (harness) => { if (harness.listeners('keydown') > 0) harness.dispatch('keydown', null, { key: 'Escape' }) }
  const openRow = async (harness, title) => {
    close(harness)
    harness.click(flattenTree(rowNodes(harness, title)[0].props.children).find((node) => node?.props?.className === 'adx-icon-btn adx-launch-btn'))
    await harness.flush()
  }
  const openGroup = async (harness) => {
    close(harness)
    const section = harness.nodes().find((node) => node.props?.['data-section'] === 'review')
    harness.click(flattenTree(section.props.children).find((node) => node.type === 'button' && node.props['aria-label'] === 'launch.sectionTitle'))
    await harness.flush()
  }
  const picks = (harness) => [labeledControl(harness, 'launch.machine').props.value, labeledControl(harness, 'launch.agent').props.value]
  const choose = async (harness, machine, agent) => {
    harness.change(labeledControl(harness, 'launch.machine'), machine)
    await harness.flush()
    harness.change(labeledControl(harness, 'launch.agent'), agent)
  }
  const launch = async (harness) => {
    harness.click(harness.nodes().find((node) => node.type === 'button' && node.props.children.includes('launch.open')))
    await harness.flush()
    return harness.launches.at(-1)
  }

  const harness = await harnessWith()
  await openRow(harness, 'PR 1')
  const defaults = picks(harness)
  assert.deepEqual(defaults, ['', 'claude'], 'a row never launched starts on this computer with the default agent')
  await choose(harness, 'staging', 'codex')
  assert.equal(storage.data[memoryKey], undefined, 'picking alone remembers nothing')
  // A failed launch is not remembered.
  harness.host.launchError = { code: 'launch-failed', message: 'no terminal' }
  await launch(harness)
  harness.host.launchError = null
  await openRow(harness, 'PR 1')
  assert.deepEqual(picks(harness), defaults, 'a failed launch leaves the defaults')
  await choose(harness, 'staging', 'codex')
  const sent = await launch(harness)
  assert.equal(sent.body.sshAlias, 'staging')
  assert.equal(sent.body.agent, 'codex')
  await openRow(harness, 'PR 1')
  assert.deepEqual(picks(harness), ['staging', 'codex'], 'the row reopens on the host and agent it was launched with')
  await openRow(harness, 'PR 2')
  assert.deepEqual(picks(harness), defaults, 'another row keeps the defaults')
  // An agent left at the host's default is not pinned: the host is kept and
  // the agent keeps following the default (builder's configured agent here).
  harness.change(labeledControl(harness, 'launch.machine'), 'builder')
  await harness.flush()
  assert.deepEqual(picks(harness), ['builder', 'codex'])
  assert.equal((await launch(harness)).body.agent, 'codex')
  await openRow(harness, 'PR 2')
  assert.deepEqual(picks(harness), ['builder', 'codex'])
  // A local launch of a GitCode row, with a non-default agent.
  await openRow(harness, 'GitCode PR')
  assert.deepEqual(picks(harness), defaults)
  harness.change(labeledControl(harness, 'launch.agent'), 'codex')
  assert.equal((await launch(harness)).body.agent, 'codex')
  await openRow(harness, 'GitCode PR')
  assert.deepEqual(picks(harness), ['', 'codex'], 'a GitCode row remembers its local agent')
  await openRow(harness, 'PR 1')
  assert.deepEqual(picks(harness), ['staging', 'codex'], 'each row keeps its own')
  // A group heading, on a configured SSH host with another agent than its own.
  await openGroup(harness)
  assert.deepEqual(picks(harness), defaults)
  await choose(harness, 'builder', 'claude')
  assert.equal((await launch(harness)).body.sshAlias, 'builder')
  await openGroup(harness)
  assert.deepEqual(picks(harness), ['builder', 'claude'], 'a group heading remembers its host and agent')
  harness.dispose()

  // Another page load reads the same storage; the staging host is gone and
  // Codex is no longer a local agent.
  const later = await harnessWith({ sshHosts: ['builder'], sshServers: [{ ...runOnConfig.sshServers[0], agent: 'claude' }] }, [state.config.agents[0]])
  await openRow(later, 'PR 1')
  assert.deepEqual(picks(later), defaults, 'a removed host falls back to the defaults')
  await openRow(later, 'GitCode PR')
  assert.deepEqual(picks(later), defaults, 'an agent no longer offered falls back to the default')
  await openRow(later, 'PR 2')
  assert.deepEqual(picks(later), ['builder', 'claude'], 'a default agent follows the host\'s new default')
  await openGroup(later)
  assert.deepEqual(picks(later), ['builder', 'claude'], 'the group heading survives a reload')
  later.dispose()

  // The menu of a host without editable drafts remembers nothing.
  const plain = memoryStorage()
  const older = settingsHarness({ snapshotPayload: payload, storage: plain, configExtra: { ...configExtra, supportsEditablePrompt: false } })
  await older.flush()
  older.click(flattenTree(rowNodes(older, 'PR 1')[0].props.children).find((node) => node?.props?.className === 'adx-icon-btn adx-launch-btn'))
  older.click(menuAction(older, 'launch.prepare'))
  await older.flush()
  assert.equal(older.launches.at(-1).url, '/triage-desk/launch')
  assert.equal(plain.data[memoryKey], undefined, 'only the draft view remembers')
  older.dispose()

  // Broken storage reads as empty.
  const broken = settingsHarness({ snapshotPayload: payload, storage: memoryStorage({ [memoryKey]: '{not json' }), configExtra })
  await broken.flush()
  await openRow(broken, 'PR 1')
  assert.deepEqual(picks(broken), defaults, 'unreadable storage keeps the defaults')
  broken.dispose()

  // The store is capped: the oldest entries go first, and only past the cap.
  for (const [stored, expected] of [[150, 151], [250, 200]]) {
    const filler = Object.fromEntries(Array.from({ length: stored }, (_, index) => ['github https://github.com/acme/old/pull/' + index, { machine: '', agent: 'codex' }]))
    const full = memoryStorage({ [memoryKey]: JSON.stringify(filler) })
    const capped = settingsHarness({ snapshotPayload: payload, storage: full, configExtra })
    await capped.flush()
    await openRow(capped, 'PR 2')
    capped.change(labeledControl(capped, 'launch.agent'), 'codex')
    await launch(capped)
    const kept = Object.keys(JSON.parse(full.data[memoryKey]))
    assert.equal(kept.length, expected, stored + ' stored rows and a launch keep ' + expected + ' (at most 200)')
    assert.equal(kept.at(-1), 'github ' + payload.sections.find((section) => section.id === 'review').items[1].url, 'the latest launch is kept')
    assert.equal(kept.includes('github https://github.com/acme/old/pull/0'), stored < 200, 'the oldest entry goes only past the cap')
    capped.dispose()
  }
}

console.log('render smoke OK (%d bytes of markup; settings success/202/failure/discard guard/discovery/pickers/validation, minute tick and menu interactions exercised)', html.length)
