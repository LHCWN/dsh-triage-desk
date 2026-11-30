/**
 * Characterization of the prompts a launch renders for GitHub rows: every
 * built-in scenario for a row, the scenario a launch picks without one, and
 * every built-in group scenario, through the host's `renderScenarioPrompt`
 * with the date pinned. Each case compares the rendered text with a file in
 * `test/pinned/`; a GitHub launch must keep producing exactly this text.
 */
import { afterEach, beforeEach, mock, test } from 'node:test'
import { createLaunch } from '../host/launch.js'
import { BUILTIN_SCENARIOS, normalizeLauncherConfig } from '../launcher.js'
import { assertPinned } from './helpers/pinned.js'

const NOW = '2026-01-08T12:00:00.000Z'

beforeEach(() => mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) }))
afterEach(() => mock.timers.reset())

/** GitHub rows as the snapshot lists them (no `forge`: older data is GitHub's). */
const ROWS = [
  {
    section: 'review',
    item: {
      id: 'acme/widgets#288', kind: 'pull', repo: 'acme/widgets', number: 288, title: 'Add feature',
      url: 'https://github.com/acme/widgets/pull/288', headRefName: 'feature-x',
      author: { login: 'octocat' }, reason: 'review-requested',
    },
  },
  {
    section: 'ci',
    item: {
      id: 'acme/widgets#12', kind: 'pull', repo: 'acme/widgets', number: 12, title: 'Fix build', forge: 'github',
      url: 'https://github.com/acme/widgets/pull/12', headRefName: 'fix-build',
      author: { login: 'me' }, reason: 'checks-failing',
    },
  },
  {
    section: 'issues',
    item: {
      id: 'acme/relay#7', kind: 'issue', repo: 'acme/relay', number: 7, title: 'Crash on start',
      url: 'https://github.com/acme/relay/issues/7', author: { login: 'hubot' }, reason: 'assigned-to-you',
    },
  },
]

function launchFor(rows, config = {}) {
  return createLaunch({
    launcherSettings: normalizeLauncherConfig(config),
    platform: 'linux',
    log: () => {},
    findSnapshotEntry: (url, section) => {
      const row = rows.find((entry) => entry.item.url === url && (!section || entry.section === section))
      return row === undefined ? null : { section: row.section, item: row.item }
    },
  })
}

test('a GitHub row renders today\'s text for every built-in row scenario and for the picked one', () => {
  const { renderScenarioPrompt } = launchFor(ROWS)
  const rendered = {}
  for (const { item } of ROWS) {
    const picked = renderScenarioPrompt({ url: item.url })
    rendered[item.url] = { picked: picked.scenario.id, prompt: picked.prompt }
    for (const scenario of BUILTIN_SCENARIOS.filter((entry) => entry.scope === 'item')) {
      rendered[item.url][scenario.id] = renderScenarioPrompt({ url: item.url, scenario: scenario.id }).prompt
    }
  }
  // A bare URL that is not in the snapshot.
  const bare = renderScenarioPrompt({ url: 'https://github.com/acme/other/pull/5/files' })
  rendered.bare = { picked: bare.scenario.id, prompt: bare.prompt }
  // An edited prompt gets no tooling note on a GitHub row.
  const edited = launchFor(ROWS, {
    scenarios: [{ id: 'mine', label: 'Mine', scope: 'item', sections: ['review'], prompt: 'Look at {repo}#{number}: {url}' }],
  }).renderScenarioPrompt({ url: ROWS[0].item.url, scenario: 'mine' })
  rendered.edited = edited.prompt
  assertPinned('github-row-prompts', rendered)
})

test('a GitHub group renders today\'s text for every built-in group scenario', () => {
  const { renderScenarioPrompt } = launchFor(ROWS)
  const urls = ROWS.map(({ item }) => item.url)
  const rendered = {}
  for (const scenario of BUILTIN_SCENARIOS.filter((entry) => entry.scope === 'section')) {
    const section = scenario.sections[0]
    const result = renderScenarioPrompt({ scenario: scenario.id, section, urls })
    rendered[scenario.id] = { repo: result.repo, count: result.count, prompt: result.prompt }
  }
  const sameRepo = renderScenarioPrompt({ scenario: 'review-all', section: 'review', urls: urls.slice(0, 2) })
  rendered.sameRepo = { repo: sameRepo.repo, count: sameRepo.count, prompt: sameRepo.prompt }
  assertPinned('github-group-prompts', rendered)
})
