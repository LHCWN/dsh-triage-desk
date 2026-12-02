/**
 * One inbox from several forges: the host snapshot store reading the GitHub
 * adapter (on the fake `gh`) and a fake second forge, with the clock moved by
 * hand so cache times and deadlines are deterministic.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { githubForge } from '../forges/github/index.js'
import { githubSettings } from '../forges/github/settings.js'
import { createSnapshotStore, READ_DEADLINE } from '../host/snapshot.js'
import { normalizeSettings } from '../settings.js'
import { createFakeForge, fakeBranch, fakeForgeSettings, fakeIssue, fakePull, fakeSource, manualClock } from './fixtures/fake-forge.js'
import { fakeCtx, handle, ok, pr, searchData, viewer } from './fixtures/fake-gh.js'
import { tick } from './helpers/ticks.js'

const NOW = Date.parse('2026-01-08T12:00:00.000Z')

/**
 * GitHub with one review request (`acme/app#7`) and the fake forge with `fake`
 * as its initial state. `store(config, previous)` normalizes `config` with the
 * fake forge's settings module registered: its block `forges.fake` is the fake
 * forge's inputs, as GitHub's block is GitHub's.
 */
function harness({ fake = {}, config = {}, answers, ready } = {}) {
  const clock = manualClock(NOW)
  const github = fakeCtx(answers || { prs: () => [pr({ number: 7, headOid: 'h7', requested: true })] })
  const forge = createFakeForge(fake)
  const store = (settingsConfig = config, previous) => {
    const settings = normalizeSettings({ cwd: '/work', ...settingsConfig }, [githubSettings, fakeForgeSettings])
    return createSnapshotStore({
      forges: [
        githubForge({ settings, transport: github.ctx.subprocess, clock }),
        { id: 'fake', inputs: structuredClone(settings.forges.fake), create: () => forge.adapter, ...(ready ? { ready } : {}) },
      ],
      settings,
      log: () => {},
      previous,
      clock,
    })
  }
  return { clock, github, forge, store }
}

const teamPull = (number) => fakeSource('org', 'team', { pulls: [fakePull('fake', 'team/app', number)] })
const items = (snapshot) => snapshot.sections.flatMap((section) => section.items.map((item) => ({ section: section.id, ...item })))
const idsIn = (snapshot, section) => snapshot.sections.find((entry) => entry.id === section).items.map((item) => item.id)

test('a second forge contributes rows to the same sections as GitHub, each row naming its forge', async () => {
  const { store } = harness({
    fake: { sources: [fakeSource('org', 'team', { pulls: [fakePull('fake', 'team/app', 1)], branches: [fakeBranch('fake', 'team', 'team/app', 'main')] })] },
  })
  const snapshot = await store().cache.read(false)
  assert.equal(snapshot.status, 'ok')
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7', 'fake:pr:team/app#1'])
  assert.deepEqual(idsIn(snapshot, 'ci'), ['fake:branch:team@team/app@main'])
  for (const item of items(snapshot)) {
    const forge = item.id.startsWith('fake:') ? 'fake' : 'github'
    assert.equal(item.forge, forge, `${item.id} names its forge`)
    assert.equal(item.source.forge, forge, `${item.id}'s source names its forge`)
  }
  assert.deepEqual(snapshot.sources.map((source) => `${source.forge}:${source.kind}:${source.login}`), ['github:user:me', 'fake:org:team'])
  assert.equal(snapshot.meta.forges.github.outcome, 'complete')
  assert.equal(snapshot.meta.forges.fake.outcome, 'complete')
  assert.equal(snapshot.meta.forges.fake.user.login, 'me')
  assert.equal(snapshot.user.login, 'me', 'the top-level user is GitHub\'s')
})

test('a row whose link its forge launches from no host of (a self-hosted GitCode\'s) names that host, so the panel disables its launch; other rows carry nothing', async () => {
  const { store } = harness({
    fake: { sources: [fakeSource('org', 'team', { pulls: [fakePull('fake', 'team/app', 1), fakePull('fake', 'team/app', 2, { url: 'https://Code.Example.com/team/app/pulls/2' }),
      // A link on the forge's own host that its parser refuses blames no host: the launch says why.
      fakePull('fake', 'team/app', 3, { url: 'https://forge.example/team' }),
      // The host keeps a port that is not the scheme's default, and drops one that is.
      fakePull('fake', 'team/app', 4, { url: 'https://Code.Example.com:8443/team/app/pulls/4' }),
      fakePull('fake', 'team/app', 5, { url: 'https://code.example.com:443/team/app/pulls/5' })] })] },
  })
  const snapshot = await store().cache.read(false)
  assert.deepEqual(items(snapshot).map((item) => [item.id, item.unsupportedHost]), [
    ['acme/app#7', undefined],
    ['fake:pr:team/app#1', undefined],
    ['fake:pr:team/app#2', 'code.example.com'],
    ['fake:pr:team/app#3', undefined],
    ['fake:pr:team/app#4', 'code.example.com:8443'],
    ['fake:pr:team/app#5', 'code.example.com'],
  ])
})

test('a pull request and an issue with the same number in one fake-forge repository stay two rows', async () => {
  const { store } = harness({
    fake: { sources: [fakeSource('org', 'team', { pulls: [fakePull('fake', 'team/app', 3)], assignedIssues: [fakeIssue('fake', 'team/app', 3)] })] },
  })
  const snapshot = await store().cache.read(false)
  const rows = items(snapshot).filter((item) => item.forge === 'fake')
  assert.deepEqual(rows.map((item) => [item.section, item.id, item.kind, item.number]), [
    ['review', 'fake:pr:team/app#3', 'pull', 3],
    ['respond', 'fake:issue:team/app#3', 'issue', 3],
  ])
})

test('a nested owner keeps its full slug in IDs, rows and sources', async () => {
  const repo = 'group/sub/app'
  const { store } = harness({
    fake: { sources: [fakeSource('org', 'group/sub', { pulls: [fakePull('fake', repo, 4)], branches: [fakeBranch('fake', 'group/sub', repo, 'main')] })] },
  })
  const snapshot = await store().cache.read(false)
  const rows = items(snapshot).filter((item) => item.forge === 'fake')
  assert.deepEqual(rows.map((item) => [item.id, item.repo, item.source.login]), [
    ['fake:pr:group/sub/app#4', repo, 'group/sub'],
    ['fake:branch:group/sub@group/sub/app@main', repo, 'group/sub'],
  ])
  assert.ok(snapshot.sources.some((source) => source.forge === 'fake' && source.login === 'group/sub'))
})

test('the same login on both forges is two sources, and each forge classifies with its own viewer', async () => {
  // On the fake forge the viewer is `bob`; GitHub's `me` asking there is someone else.
  const { store } = harness({
    fake: {
      viewer: 'bob',
      sources: [fakeSource('user', 'me', { pulls: [fakePull('fake', 'me/tool', 5)] })],
    },
  })
  const snapshot = await store().cache.read(false)
  assert.deepEqual(snapshot.sources.filter((source) => source.login === 'me').map((source) => source.forge), ['github', 'fake'])
  assert.ok(!idsIn(snapshot, 'review').includes('fake:pr:me/tool#5'), 'a request to GitHub\'s `me` is not a request to the fake forge\'s viewer')
  assert.equal(snapshot.meta.forges.fake.user.login, 'bob')
})

for (const mode of ['fail', 'rate-limit']) {
  test(`a fake forge that ${mode === 'fail' ? 'fails' : 'is rate limited'} leaves GitHub live and the snapshot partial`, async () => {
    const { store } = harness({ fake: { mode, sources: [teamPull(1)] } })
    const snapshot = await store().cache.read(false)
    assert.equal(snapshot.status, 'partial')
    assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7'], 'GitHub\'s rows, none of the fake forge\'s')
    assert.equal(snapshot.meta.forges.github.outcome, 'complete')
    const fake = snapshot.meta.forges.fake
    assert.equal(fake.outcome, 'failed')
    assert.equal(fake.error.code, mode === 'fail' ? 'http-500' : 'rate-limit')
    if (mode === 'rate-limit') assert.equal(fake.error.retryAt, '2026-01-08T13:00:00Z')
    const failed = snapshot.warnings.find((warning) => warning.forge === 'fake' && /^Fake: refresh failed: /.test(warning.message))
    assert.equal(failed.kind, 'refresh-failed')
    assert.deepEqual({ ...failed.params, detail: typeof failed.params.detail }, { kept: false, detail: 'string' })
    assert.equal(snapshot.error, undefined, 'the top-level error stays GitHub\'s')
  })
}

test('a failed fake forge keeps its last good rows for the same account', async () => {
  const { store, forge, clock } = harness({ fake: { sources: [teamPull(1)] } })
  const current = store()
  assert.equal((await current.cache.read(false)).status, 'ok')
  forge.state.mode = 'fail'
  clock.advance(forge.state.ttlMs)
  const snapshot = await current.cache.read(true)
  assert.equal(snapshot.status, 'partial')
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7', 'fake:pr:team/app#1'])
  assert.ok(snapshot.warnings.some((warning) => warning.forge === 'fake' && /showing its previous rows/.test(warning.message) && warning.params.kept === true))
})

test('a fake forge that never answers is cut off at its deadline: GitHub\'s rows arrive inside the tool timeout', async () => {
  const { store, forge, github, clock } = harness({ fake: { mode: 'hang', sources: [teamPull(1)] } })
  const startedAt = clock.now()
  const pending = store().cache.read(false)
  await tick()
  assert.ok(github.calls.length > 0 && forge.reads === 1, 'both forges are read at the same time')
  clock.advance(READ_DEADLINE.softMs)
  assert.equal(forge.signals[0].aborted, true, 'the soft deadline aborts the read')
  clock.advance(READ_DEADLINE.graceMs)
  const snapshot = await pending
  assert.ok(clock.now() - startedAt < 60_000, 'inside the agent tool timeout')
  assert.equal(snapshot.status, 'partial')
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7'])
  assert.equal(snapshot.meta.forges.fake.outcome, 'failed')
  assert.equal(snapshot.meta.forges.fake.error.code, 'timeout')
})

test('a forge that answers only after its soft deadline is incomplete', async () => {
  const { store, clock } = harness({ fake: { mode: 'slow', sources: [teamPull(1)] } })
  const pending = store().cache.read(false)
  await tick()
  clock.advance(READ_DEADLINE.softMs)
  const snapshot = await pending
  assert.equal(snapshot.status, 'partial')
  assert.equal(snapshot.meta.forges.fake.outcome, 'incomplete')
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7', 'fake:pr:team/app#1'])
  assert.ok(snapshot.warnings.some((warning) => warning.code === 'forge-deadline' && warning.forge === 'fake' && warning.kind === undefined &&
    warning.params.seconds === READ_DEADLINE.softMs / 1000))
})

test('a build reads only the forges whose cache time has passed, and Refresh reads all', async () => {
  const { store, forge, github, clock } = harness({ fake: { sources: [teamPull(1)], ttlMs: 600_000 } })
  const current = store()
  await current.cache.read(false)
  const githubCalls = github.calls.length
  clock.advance(600_000)
  const snapshot = await current.cache.read(false)
  assert.equal(forge.reads, 2, 'the fake forge\'s 10 minutes have passed')
  assert.equal(github.calls.length, githubCalls, 'GitHub\'s 20 minutes have not')
  assert.equal(snapshot.status, 'ok')
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7', 'fake:pr:team/app#1'], 'GitHub\'s cached rows stay')
  assert.equal(snapshot.meta.forges.github.ttlMs, 1_200_000)
  assert.equal(snapshot.meta.forges.fake.ttlMs, 600_000)
  await current.cache.read(true)
  assert.equal(forge.reads, 3)
  assert.ok(github.calls.length > githubCalls, 'Refresh reads GitHub too')
})

test('a save reads only the forge whose settings changed', async () => {
  const { store, forge, github } = harness({ fake: { sources: [teamPull(1)] } })
  const first = store({ forges: { fake: { orgs: ['team'] } } })
  await first.cache.read(false)
  const githubCalls = github.calls.length

  const fakeSave = store({ forges: { fake: { orgs: ['team', 'group/sub'] } } }, first)
  await fakeSave.cache.read(false)
  assert.equal(forge.reads, 2, 'the fake forge\'s settings changed')
  assert.equal(github.calls.length, githubCalls, 'a fake-forge save makes no GitHub request')

  const rules = store({ includeBotReviews: true, forges: { fake: { orgs: ['team', 'group/sub'] } } }, fakeSave)
  assert.equal((await rules.cache.read(false)).settings.includeBotReviews, true)
  assert.equal(forge.reads, 2, 'a shared-rule save reads no forge')
  assert.equal(github.calls.length, githubCalls)

  const githubSave = store({ includeBotReviews: true, meLogins: ['me-alt'], forges: { fake: { orgs: ['team', 'group/sub'] } } }, rules)
  await githubSave.cache.read(false)
  assert.ok(github.calls.length > githubCalls, 'a GitHub save reads GitHub')
  assert.equal(forge.reads, 2, 'a GitHub save makes no request to the fake forge')
})

/** GitHub answers until `state.failing` is set, then its viewer query fails with `stderr` (a signed-out `gh`: `SIGNED_OUT`). */
function failingGithub({ stderr = 'gh: HTTP 500', failing = false } = {}) {
  const state = { failing }
  const answers = {
    viewer: () => (state.failing ? handle(1, '', stderr) : ok(viewer())),
    search: () => ok(searchData({ prs: [pr({ number: 7, headOid: 'h7', requested: true })] })),
  }
  return { state, answers }
}

test('when every connected forge fails, the snapshot is stale with the last good rows, as today', async () => {
  const { state, answers } = failingGithub()
  const { store, forge, clock } = harness({ answers, fake: { sources: [teamPull(1)] } })
  const current = store()
  assert.equal((await current.cache.read(false)).status, 'ok')
  state.failing = true
  forge.state.mode = 'fail'
  clock.advance(60_000)
  const snapshot = await current.cache.read(true)
  assert.equal(snapshot.status, 'stale')
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7', 'fake:pr:team/app#1'])
  assert.equal(snapshot.generatedAt, new Date(NOW).toISOString(), 'the time of the reads shown')
  assert.deepEqual(snapshot.meta.lastError, { code: 'failed', message: 'gh: HTTP 500' })
  assert.ok(snapshot.warnings.some((warning) => warning.code === 'failed' && /^refresh failed, showing the previous snapshot: /.test(warning.message)))
})

test('when every connected forge fails with nothing cached, the snapshot is GitHub\'s error, as today', async () => {
  const { state, answers } = failingGithub()
  state.failing = true
  const { store } = harness({ answers, fake: { mode: 'fail', sources: [teamPull(1)] } })
  const snapshot = await store().cache.read(false)
  assert.equal(snapshot.ok, false)
  assert.equal(snapshot.status, 'error')
  assert.equal(snapshot.error.code, 'gh-failed')
  assert.equal(snapshot.meta.forges.fake.outcome, 'failed')
})

test('a save that changes GitHub\'s settings and fails at once never shows the rows read for the old settings', async () => {
  const { state, answers } = failingGithub()
  const { store, forge } = harness({ answers, fake: { sources: [teamPull(1)] } })
  const first = store()
  await first.cache.read(false)
  state.failing = true
  const saved = store({ meLogins: ['me-alt'] }, first)
  const partial = await saved.cache.read(false)
  assert.equal(partial.status, 'partial', 'the fake forge is still live')
  assert.deepEqual(idsIn(partial, 'review'), ['fake:pr:team/app#1'], 'GitHub\'s rows were read for other settings')
  forge.state.mode = 'fail'
  const outage = await saved.cache.read(true)
  assert.equal(outage.status, 'stale', 'every connected forge failed')
  assert.deepEqual(idsIn(outage, 'review'), ['fake:pr:team/app#1'], 'only the fake forge\'s rows, read for its current settings')
  assert.equal(outage.meta.forges.github.readAt, null)
})

test('changing a forge\'s sources never serves the rows read for the old sources, even when every forge fails', async () => {
  const { state, answers } = failingGithub()
  const { store, forge } = harness({ answers, fake: { sources: [teamPull(1)] }, config: { forges: { fake: { orgs: ['team'] } } } })
  const first = store()
  assert.deepEqual(idsIn(await first.cache.read(false), 'review'), ['acme/app#7', 'fake:pr:team/app#1'])
  state.failing = true
  forge.state.mode = 'fail'
  const saved = store({ forges: { fake: { orgs: ['other'] } } }, first)
  const outage = await saved.cache.read(true)
  assert.equal(outage.status, 'stale', 'GitHub\'s settings did not change: its last good rows stay')
  assert.deepEqual(idsIn(outage, 'review'), ['acme/app#7'], 'none of the rows read for the fake forge\'s old sources')
  assert.equal(outage.meta.forges.fake.outcome, 'failed')
  assert.equal(outage.meta.forges.fake.readAt, null)

  const both = store({ meLogins: ['me-alt'], forges: { fake: { orgs: ['other'] } } }, saved)
  const error = await both.cache.read(true)
  assert.equal(error.status, 'error', 'with every forge\'s settings changed there is nothing to show')
  assert.equal(error.error.code, 'gh-failed')
  assert.deepEqual(error.sections.flatMap((section) => section.items), [])
})

test('a save that changes only how GitHub is read, not its sources, keeps the last good rows for a full outage', async () => {
  const { state, answers } = failingGithub()
  const { store, forge } = harness({ answers, fake: { sources: [teamPull(1)] } })
  const first = store()
  await first.cache.read(false)
  state.failing = true
  forge.state.mode = 'fail'
  // The refresh interval sets the cache time; ghCommand and timeoutMs say how gh runs.
  const saved = store({ refreshSeconds: 1800, ghCommand: '/opt/gh', timeoutMs: 10_000 }, first)
  const outage = await saved.cache.read(true)
  assert.equal(outage.status, 'stale')
  assert.deepEqual(idsIn(outage, 'review'), ['acme/app#7', 'fake:pr:team/app#1'], 'the same sources, so the same rows')
  assert.equal(outage.meta.forges.github.readAt, new Date(NOW).toISOString())
})

test('a save during a rate limit does not ask the forge again before its retry time', async () => {
  const { store, forge } = harness({ fake: { mode: 'rate-limit', sources: [teamPull(1)] }, config: { forges: { fake: { orgs: ['team'] } } } })
  const first = store()
  await first.cache.read(false)
  assert.equal(forge.reads, 1)
  const saved = store({ forges: { fake: { orgs: ['other'] } } }, first)
  const snapshot = await saved.cache.read(false)
  assert.equal(forge.reads, 1, 'retryAt is an hour away; the quota is the account\'s, not the settings\'')
  assert.equal(snapshot.meta.forges.fake.outcome, 'failed')
  assert.equal(snapshot.meta.forges.fake.error.retryAt, '2026-01-08T13:00:00Z')
})

test('row lookups never resolve a row read for a forge\'s old sources', async () => {
  const { store, github } = harness({ fake: { sources: [teamPull(1)] }, config: { forges: { fake: { orgs: ['team'] } } } })
  const first = store()
  await first.cache.read(false)
  const url = 'https://forge.example/team/app/pulls/1'
  assert.equal(first.findSnapshotEntry(url).item.id, 'fake:pr:team/app#1')
  const rules = store({ includeBotReviews: true, forges: { fake: { orgs: ['team'] } } }, first)
  assert.equal(rules.findSnapshotEntry(url).item.id, 'fake:pr:team/app#1', 'until it builds, a rules-only save looks rows up in the replaced snapshot')
  const interval = store({ refreshSeconds: 1800, forges: { fake: { orgs: ['team'] } } }, first)
  assert.equal(interval.findSnapshotEntry(url).item.id, 'fake:pr:team/app#1', 'so does a save that keeps every forge\'s sources')
  const moved = store({ forges: { fake: { orgs: ['other'] } } }, first)
  assert.equal(moved.findSnapshotEntry(url), null, 'the fake forge\'s sources changed')
  assert.ok(github.calls.length > 0)
})

test('a fake forge without a credential is skipped: GitHub complete is ok', async () => {
  const { store, forge } = harness({ fake: { credential: null, sources: [teamPull(1)] } })
  const snapshot = await store().cache.read(false)
  assert.equal(snapshot.status, 'ok')
  assert.equal(forge.reads, 0)
  assert.equal(snapshot.meta.forges.fake.outcome, 'skipped')
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7'])
})

test('a forge is planned only once its credential lookup (ready) ends, and GitHub is read meanwhile', async () => {
  let release
  const lookup = new Promise((resolve) => {
    release = resolve
  })
  const { store, forge, github } = harness({ fake: { sources: [teamPull(1)] }, ready: () => lookup })
  let built = false
  const building = store().cache.read(false).then((snapshot) => {
    built = true
    return snapshot
  })
  await tick()
  assert.ok(github.calls.length > 0, 'GitHub is read while the lookup runs')
  assert.deepEqual([forge.reads, built], [0, false])
  release()
  assert.deepEqual(idsIn(await building, 'review'), ['acme/app#7', 'fake:pr:team/app#1'])
})

test('a credential found or removed after a build makes the next plain read rebuild, reading only that forge', async () => {
  const { store, forge, github } = harness({ fake: { credential: null, sources: [teamPull(1)] } })
  const current = store()
  await current.cache.read(false)
  const githubCalls = github.calls.length
  forge.state.credential = 'token-a'
  const connected = await current.cache.read(false)
  assert.deepEqual(idsIn(connected, 'review'), ['acme/app#7', 'fake:pr:team/app#1'], 'the newly connected forge is read without a Refresh')
  assert.equal(github.calls.length, githubCalls, 'GitHub is not read again before its cache time')
  assert.equal(forge.reads, 1)
  forge.state.credential = null
  const removed = await current.cache.read(false)
  assert.deepEqual(idsIn(removed, 'review'), ['acme/app#7'])
  assert.equal(await current.cache.read(false), removed, 'an unchanged credential keeps the cached snapshot')
})

test('a forge that lost a page is incomplete and makes the snapshot partial', async () => {
  const { store } = harness({
    fake: { sources: [teamPull(1)], warnings: [{ code: 'page-lost', message: 'team: the second page failed' }, { code: 'capped', kind: 'limit', message: 'capped' }] },
  })
  const snapshot = await store().cache.read(false)
  assert.equal(snapshot.status, 'partial')
  assert.equal(snapshot.meta.forges.fake.outcome, 'incomplete')
  assert.equal(snapshot.meta.forges.github.outcome, 'complete')
})

test('a forge with only limit warnings is complete', async () => {
  const { store } = harness({ fake: { sources: [teamPull(1)], warnings: [{ code: 'capped', kind: 'limit', message: 'capped' }] } })
  const snapshot = await store().cache.read(false)
  assert.equal(snapshot.status, 'ok')
  assert.equal(snapshot.meta.forges.fake.outcome, 'complete')
})

test('a switched or removed credential drops the previous account\'s rows while GitHub stays live', async () => {
  const { store, forge, clock } = harness({ fake: { sources: [teamPull(1)] } })
  const current = store()
  await current.cache.read(false)
  forge.state.credential = 'token-b'
  forge.state.mode = 'fail'
  clock.advance(1_000)
  const switched = await current.cache.read(true)
  assert.equal(switched.status, 'partial')
  assert.deepEqual(idsIn(switched, 'review'), ['acme/app#7'], 'no rows of the previous account')
  forge.state.credential = 'token-a'
  const back = await current.cache.read(true)
  assert.deepEqual(idsIn(back, 'review'), ['acme/app#7'], 'the dropped rows do not come back with the old credential')

  forge.state.mode = 'ok'
  await current.cache.read(true)
  forge.state.credential = null
  const removed = await current.cache.read(true)
  assert.equal(removed.status, 'ok')
  assert.deepEqual(idsIn(removed, 'review'), ['acme/app#7'])
  assert.equal(removed.meta.forges.fake.outcome, 'skipped')
})

test('a forge whose read fails after its soft deadline reports the deadline', async () => {
  const { store, clock } = harness({ fake: { mode: 'abort-fail', sources: [teamPull(1)] } })
  const pending = store().cache.read(false)
  await tick()
  clock.advance(READ_DEADLINE.softMs)
  const snapshot = await pending
  assert.equal(snapshot.meta.forges.fake.outcome, 'failed')
  assert.equal(snapshot.meta.forges.fake.error.code, 'timeout')
})

test('a read cut off at the hard deadline is not started again while it is still running', async () => {
  const { store, forge, clock } = harness({ fake: { mode: 'hang', sources: [teamPull(1)] } })
  const current = store()
  const pending = current.cache.read(false)
  await tick()
  clock.advance(READ_DEADLINE.softMs + READ_DEADLINE.graceMs)
  await pending
  const again = await current.cache.read(true)
  assert.equal(forge.reads, 1, 'no second read piles up behind the hung one')
  assert.equal(again.meta.forges.fake.outcome, 'failed')
})

test('a failed forge is read again on the next build, not after the cache time', async () => {
  const { store, forge } = harness({ fake: { mode: 'fail', sources: [teamPull(1)] } })
  const current = store()
  assert.equal((await current.cache.read(false)).status, 'partial')
  forge.state.mode = 'ok'
  const next = await current.cache.read(false)
  assert.equal(forge.reads, 2)
  assert.equal(next.status, 'ok')
})

test('a rate-limited forge is not read again before its retry time', async () => {
  const { store, forge, clock } = harness({ fake: { mode: 'rate-limit', sources: [teamPull(1)] } })
  const current = store()
  await current.cache.read(false)
  await current.cache.read(false)
  assert.equal(forge.reads, 1, 'retryAt is an hour away')
  clock.advance(3_600_000)
  forge.state.mode = 'ok'
  assert.equal((await current.cache.read(false)).status, 'ok')
  assert.equal(forge.reads, 2)
})

test('a carried-over read expires on its own cache time, not the save\'s', async () => {
  const { store, github, clock } = harness({ fake: { sources: [teamPull(1)], ttlMs: 1_800_000 } })
  const first = store()
  await first.cache.read(false)
  const githubCalls = github.calls.length
  clock.advance(19 * 60_000)
  const rules = store({ includeBotReviews: true }, first)
  await rules.cache.read(false)
  assert.equal(github.calls.length, githubCalls, 'GitHub\'s read is 19 minutes old')
  clock.advance(2 * 60_000)
  await rules.cache.read(false)
  assert.ok(github.calls.length > githubCalls, 'at 21 minutes GitHub\'s 20-minute cache time has passed')
})

test('a read joined across a credential switch never shows the previous account\'s rows', async () => {
  const { store, forge } = harness({ fake: { mode: 'gated', sources: [teamPull(1)] } })
  const before = store()
  const first = before.cache.read(false)
  await tick()
  // The account switches and a save replaces the store while the read is in flight.
  forge.state.credential = 'token-b'
  const second = store({ includeBotReviews: true }, before).cache.read(false)
  await tick()
  forge.state.mode = 'fail'
  forge.release()
  await first
  const snapshot = await second
  assert.equal(forge.reads, 2, 'the new account is read after the old read')
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7'], 'no rows of token-a under token-b')
})

test('a switched credential while a cut-off read still runs fails that forge, not the build', async () => {
  const { store, forge, clock } = harness({ fake: { mode: 'hang', sources: [teamPull(1)] } })
  const current = store()
  const pending = current.cache.read(false)
  await tick()
  clock.advance(READ_DEADLINE.softMs + READ_DEADLINE.graceMs)
  await pending
  forge.state.credential = 'token-b'
  const snapshot = await current.cache.read(true)
  assert.equal(snapshot.status, 'partial')
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7'])
  assert.equal(snapshot.meta.forges.fake.outcome, 'failed')
  assert.equal(forge.reads, 1, 'not read again while the old read runs')
})

const SIGNED_OUT = 'To get started with GitHub CLI, please run:  gh auth login'
/** GitHub whose `gh` is not signed in. */
const unsetGithub = () => failingGithub({ stderr: SIGNED_OUT, failing: true })
const failedRefreshes = (snapshot) => snapshot.warnings.filter((warning) => warning.kind === 'refresh-failed').map((warning) => warning.forge)

test('a GitHub that is not set up is not connected while another forge is: its rows alone, with no warning', async () => {
  const { store } = harness({ answers: unsetGithub().answers, fake: { sources: [teamPull(1)] } })
  const snapshot = await store().cache.read(false)
  assert.equal(snapshot.status, 'ok')
  assert.deepEqual(failedRefreshes(snapshot), [])
  assert.equal(snapshot.meta.forges.github.outcome, 'skipped')
  assert.equal(snapshot.meta.forges.github.error.code, 'unauthenticated', 'why it is not connected stays told')
  assert.equal(snapshot.meta.forges.fake.outcome, 'complete')
  assert.deepEqual(idsIn(snapshot, 'review'), ['fake:pr:team/app#1'])
})

test('a GitHub that is not set up sets no cache time: plain reads within the connected forge\'s cache time ask neither forge again', async () => {
  const { store, forge, github, clock } = harness({ answers: unsetGithub().answers, fake: { sources: [teamPull(1)] } })
  const current = store()
  const first = await current.cache.read(false)
  assert.equal(first.meta.forges.github.outcome, 'skipped')
  const githubCalls = github.calls.length
  clock.advance(60_000)
  const again = await current.cache.read(false)
  assert.equal(again, first, 'the cached snapshot is served')
  assert.equal(github.calls.length, githubCalls, 'gh is not asked again on every read')
  assert.equal(forge.reads, 1)
  // Once the connected forge's cache time passes, GitHub is tried again with it.
  clock.advance(forge.state.ttlMs)
  await current.cache.read(false)
  assert.equal(forge.reads, 2)
  assert.ok(github.calls.length > githubCalls, 'gh is asked again, so a sign-in shows up')
})

/** A `gh` whose spawn fails as a missing binary does: the handle's `done` rejects with ENOENT. */
const ghNotFound = () => ({ ...handle(0, ''), done: Promise.reject(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })) })

test('a gh that is not installed is not set up either', async () => {
  const { store } = harness({ answers: { viewer: ghNotFound }, config: { cwd: tmpdir() }, fake: { sources: [teamPull(1)] } })
  const snapshot = await store().cache.read(false)
  assert.equal(snapshot.status, 'ok')
  assert.equal(snapshot.meta.forges.github.outcome, 'skipped')
  assert.equal(snapshot.meta.forges.github.error.code, 'unavailable')
})

test('a GitHub that fails without gh saying it is missing or signed out stays a failed refresh', async () => {
  const failures = {
    'gh could not start (a plugin reload)': { viewer: () => { throw new Error('cannot get required service: inactive context') } },
    'a working directory that is gone': { viewer: ghNotFound },
    'a proxy asking for authentication': failingGithub({ stderr: 'Post "https://api.github.com/graphql": Proxy Authentication Required', failing: true }).answers,
    'gh answering without a viewer': { viewer: () => ok({ viewer: null }) },
  }
  // A working directory that is certain not to exist: made, then removed.
  const gone = mkdtempSync(path.join(tmpdir(), 'triage-desk-gone-'))
  rmSync(gone, { recursive: true })
  for (const [name, answers] of Object.entries(failures)) {
    const { store } = harness({ answers, config: { cwd: gone }, fake: { sources: [teamPull(1)] } })
    const snapshot = await store().cache.read(false)
    assert.equal(snapshot.status, 'partial', name)
    assert.deepEqual(failedRefreshes(snapshot), ['github'], name)
    assert.equal(snapshot.meta.forges.github.outcome, 'failed', name)
  }
})

test('saving GitHub\'s sources while it is signed out keeps the failed refresh: it was read before', async () => {
  const { state, answers } = failingGithub({ stderr: SIGNED_OUT })
  const { store, clock } = harness({ answers, fake: { sources: [teamPull(1)] } })
  const first = store()
  assert.equal((await first.cache.read(false)).status, 'ok')
  state.failing = true
  clock.advance(60_000)
  const saved = store({ orgs: ['acme'] }, first)
  const snapshot = await saved.cache.read(false)
  assert.equal(snapshot.status, 'partial')
  assert.deepEqual(failedRefreshes(snapshot), ['github'])
  assert.deepEqual(idsIn(snapshot, 'review'), ['fake:pr:team/app#1'], 'rows read for the old sources are not shown')
})

test('with the first forge not connected, the snapshot\'s account, organizations and settings are the first connected forge\'s', async () => {
  const { store, forge } = harness({ answers: unsetGithub().answers, fake: { sources: [teamPull(1)] } })
  const snapshot = await store().cache.read(false)
  assert.equal(snapshot.user.login, forge.state.viewer)
  assert.deepEqual(snapshot.orgs, ['team'])
  assert.deepEqual(snapshot.settings.orgs, forge.adapter.settingsSummary().orgs)
  assert.equal(snapshot.meta.rateLimit.remaining, 99, 'the quota shown is the connected forge\'s')
})

test('with no other forge connected, a GitHub that is not set up is the snapshot\'s error, as today', async () => {
  const { store } = harness({ answers: unsetGithub().answers, fake: { credential: null } })
  const snapshot = await store().cache.read(false)
  assert.equal(snapshot.status, 'error')
  assert.equal(snapshot.error.code, 'gh-unauthenticated')
  assert.equal(snapshot.meta.forges.github.outcome, 'failed')
})

test('when the only connected forge fails next to a GitHub that is not set up, the error is that forge\'s', async () => {
  const { store } = harness({ answers: unsetGithub().answers, fake: { mode: 'fail', sources: [teamPull(1)] } })
  const snapshot = await store().cache.read(false)
  assert.equal(snapshot.status, 'error')
  assert.equal(snapshot.error.code, 'fake-http-500')
  assert.equal(snapshot.meta.forges.github.outcome, 'skipped')
})

test('a GitHub that was read and then signs out stays a failed refresh with its previous rows', async () => {
  const { state, answers } = failingGithub({ stderr: SIGNED_OUT })
  const { store, clock } = harness({ answers, fake: { sources: [teamPull(1)] } })
  const current = store()
  assert.equal((await current.cache.read(false)).status, 'ok')
  state.failing = true
  clock.advance(60_000)
  const snapshot = await current.cache.read(true)
  assert.equal(snapshot.status, 'partial')
  assert.deepEqual(failedRefreshes(snapshot), ['github'])
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7', 'fake:pr:team/app#1'])
})

test('a token GitHub rejects is a failed refresh, never "not connected"', async () => {
  const { store } = harness({ answers: failingGithub({ stderr: 'gh: Bad credentials (HTTP 401)', failing: true }).answers, fake: { sources: [teamPull(1)] } })
  const snapshot = await store().cache.read(false)
  assert.equal(snapshot.status, 'partial')
  assert.deepEqual(failedRefreshes(snapshot), ['github'])
  assert.equal(snapshot.meta.forges.github.outcome, 'failed')
})

test('a row whose link is no http(s) link is no row, whatever forge it comes from: the panel opens a row\'s link', async () => {
  const links = ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'file:///etc/passwd', 'not a link', '']
  const pulls = [...links.map((url, index) => fakePull('fake', 'team/app', index + 1, { url })),
    fakePull('fake', 'team/app', 8), fakePull('fake', 'team/app', 9, { url: 'http://code.example.com/team/app/pulls/9' })]
  const { store } = harness({ fake: { sources: [fakeSource('org', 'team', { pulls })] } })
  const snapshot = await store().cache.read(false)
  assert.deepEqual(idsIn(snapshot, 'review'), ['acme/app#7', 'fake:pr:team/app#8', 'fake:pr:team/app#9'], 'a self-hosted forge may serve plain http')
  assert.equal(snapshot.counts.review, 3, 'a dropped row is not counted')
})
