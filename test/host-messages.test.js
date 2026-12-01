/**
 * What the panel renders host warnings and launch errors from: each carries
 * a code and the params its EN/ZH text needs, next to the English message an
 * older client and the agent tool show. GitCode's warnings are read through
 * the fake GitCode API, launch errors through the host's launch glue.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGitcodeAccount, createGitcodeAdapter } from '../forges/gitcode/index.js'
import { normalizeSettings } from '../settings.js'
import { ACCEPTED, FAKE_CREDENTIAL, acceptedRequest, fakeGitcode, lookedUp, myPulls, recorded } from './fixtures/fake-gitcode.js'
import { fixedClock } from './helpers/forge-contract.js'
import { launchFor } from './helpers/launch.js'

const NOW = Date.parse('2026-12-01T00:00:00.000Z')

async function gitcodeRead({ requests, override } = {}) {
  const api = fakeGitcode({ ...(requests ? { requests } : {}), override })
  const account = createGitcodeAccount({ lookup: async () => lookedUp(FAKE_CREDENTIAL), clock: fixedClock(NOW) })
  await account.refresh()
  const settings = normalizeSettings({ forges: { gitcode: {} } })
  return createGitcodeAdapter({ settings, transport: api.transport, clock: fixedClock(NOW), account }).fetch()
}

const paramsOf = (result) => result.warnings.map(({ code, params }) => [code, params])

test('a GitCode read that fails names what it read and keeps the failure as the detail', async () => {
  const pull = await gitcodeRead({ override: (path) => (path === '/repos/openHiTLS/openhitls/pulls/1881' ? { status: 500, headers: {}, body: null } : undefined) })
  assert.deepEqual(paramsOf(pull), [['request-failed', { read: 'pull', repo: 'openHiTLS/openhitls', number: 1881, detail: 'GitCode answered HTTP 500' }]])
  assert.equal(pull.warnings[0].message, 'GitCode pull request openHiTLS/openhitls#1881: GitCode answered HTTP 500', 'the English message is unchanged')

  const list = await gitcodeRead({ requests: myPulls(), override: (path) => (path === '/user/issues' ? { status: 502, headers: {}, body: null } : undefined) })
  assert.deepEqual(paramsOf(list), [['request-failed', { read: 'list', list: 'assignedIssues', detail: 'GitCode answered HTTP 502' }]])

  const scope = await gitcodeRead({ override: (path, query) => (path === '/user/pulls' && query.get('scope') === 'need_my_review' ? { status: 500, headers: {}, body: null } : undefined) })
  assert.deepEqual(paramsOf(scope), [['request-failed', { read: 'list', list: 'reviewRequested', scope: 'need_my_review', detail: 'GitCode answered HTTP 500' }]],
    'the two review-request lists are told apart')

  const [ownerRepo, number] = ACCEPTED.split('#')
  const log = await gitcodeRead({ requests: acceptedRequest(), override: (path) => (path.endsWith('/operate_logs') ? { status: 502, headers: {}, body: null } : undefined) })
  assert.deepEqual(paramsOf(log), [['request-failed', { read: 'log', repo: ownerRepo, number: Number(number), detail: 'GitCode answered HTTP 502' }]])
})

test('a GitCode list or re-review it hides, and a 429, carry their params', async () => {
  const hidden = await gitcodeRead({
    requests: myPulls(),
    override: (path, query) => (path === '/notifications' && query.get('type') === 'mention' ? { status: 404, headers: {}, body: recorded('pull-reviews-not-found').body } : undefined),
  })
  assert.deepEqual(hidden.warnings.map(({ code, params }) => [code, params.list, typeof params.detail]), [['mentions-unavailable', 'mentions', 'string']])

  const rereview = await gitcodeRead({
    requests: acceptedRequest(),
    override: (path) => (path.endsWith('/operate_logs') ? { status: 403, headers: {}, body: recorded('error-forbidden').body } : undefined),
  })
  assert.deepEqual(rereview.warnings.map(({ code, params }) => [code, params.repo, typeof params.detail]), [['rereview-unavailable', ACCEPTED.split('#')[0], 'string']])

  const notes = await gitcodeRead({
    requests: acceptedRequest(),
    override: (path) => (path.endsWith('/operate_logs') ? { status: 403, headers: {}, body: recorded('error-scope-note-logs').body } : undefined),
  })
  assert.deepEqual(notes.warnings.map(({ code, params }) => [code, params.detail]),
    [['notes-unavailable', 'the GitCode token lacks a permission: read-only access to notes, that is comments and logs (read_note) (HTTP 403): CH.00000403 authByApiAuthScopeHeader failed, requested scope:read_note is not covered']])

  const limited = await gitcodeRead({
    override: (path) => (path === '/repos/atomgit-cli/cli/pulls/646'
      ? { status: 429, headers: { 'retry-after': '120' }, body: { error_code: 429, error_code_name: 'UN_KNOW', error_message: 'Limited', trace_id: 't' } }
      : undefined),
  })
  const warning = limited.warnings.find((entry) => entry.code === 'rate-limit')
  assert.deepEqual({ ...warning.params, detail: typeof warning.params.detail }, { read: 'pulls', retryAt: '2026-12-01T00:02:00.000Z', detail: 'string' })
})

test('launch errors carry the fields their text needs', () => {
  const url = 'https://git.example.com/team/app/merge_requests/4'
  const rows = [{ section: 'review', item: { id: 'gitcode:pr:team/app#4', forge: 'gitcode', kind: 'pull', repo: 'team/app', number: 4, title: 'Self-hosted', url } }]
  const { renderScenarioPrompt } = launchFor({ rows })
  assert.throws(() => renderScenarioPrompt({ url }), (error) => error.code === 'unsupported-host' &&
    error.data.forge === 'GitCode' && error.data.host === 'git.example.com')
  const github = { section: 'review', item: { id: 'acme/app#1', kind: 'pull', repo: 'acme/app', number: 1, title: 'One', url: 'https://github.com/acme/app/pull/1' } }
  assert.throws(() => launchFor({ rows: [github] }).renderScenarioPrompt({ url: github.item.url, scenario: 'missing' }),
    (error) => error.code === 'bad-scenario' && error.data.scenario === 'missing')
})
