/**
 * Characterization of the prompts a launch renders for GitHub rows: every
 * built-in scenario for a row, the scenario a launch picks without one, and
 * every built-in group scenario, through the host's `renderScenarioPrompt`
 * with the date pinned, for an agent in a POSIX shell and in PowerShell (a
 * local Windows launch). Each case compares the rendered text with a file in
 * `test/pinned/`; a GitHub launch must keep producing exactly this text.
 */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { BUILTIN_SCENARIOS } from '../launcher.js'
import { launchFor } from './helpers/launch.js'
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

/** What a launch on `platform` renders for GitHub rows, for every built-in row scenario. */
function rowPrompts(platform) {
  const { renderScenarioPrompt } = launchFor({ rows: ROWS, platform })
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
  // An edited prompt.
  const edited = launchFor({ rows: ROWS, platform, config: {
    scenarios: [{ id: 'mine', label: 'Mine', scope: 'item', sections: ['review'], prompt: 'Look at {repo}#{number}: {url}' }],
  } }).renderScenarioPrompt({ url: ROWS[0].item.url, scenario: 'mine' })
  rendered.edited = edited.prompt
  return rendered
}

test('a GitHub row renders today\'s text for every built-in row scenario and for the picked one, in each shell', () => {
  const posix = rowPrompts('linux')
  assertPinned('github-row-prompts', posix)
  assert.deepEqual(rowPrompts('win32'), posix, 'GitHub\'s texts are the same in PowerShell')
})

/** What a launch on `platform` renders for GitHub groups, for every built-in group scenario. */
function groupPrompts(platform) {
  const { renderScenarioPrompt } = launchFor({ rows: ROWS, platform })
  const urls = ROWS.map(({ item }) => item.url)
  const rendered = {}
  for (const scenario of BUILTIN_SCENARIOS.filter((entry) => entry.scope === 'section')) {
    const section = scenario.sections[0]
    const result = renderScenarioPrompt({ scenario: scenario.id, section, urls })
    rendered[scenario.id] = { repo: result.repo, count: result.count, prompt: result.prompt }
  }
  const sameRepo = renderScenarioPrompt({ scenario: 'review-all', section: 'review', urls: urls.slice(0, 2) })
  rendered.sameRepo = { repo: sameRepo.repo, count: sameRepo.count, prompt: sameRepo.prompt }
  return rendered
}

test('a GitHub group renders today\'s text for every built-in group scenario, in each shell', () => {
  const posix = groupPrompts('linux')
  assertPinned('github-group-prompts', posix)
  assert.deepEqual(groupPrompts('win32'), posix, 'GitHub\'s texts are the same in PowerShell')
})
