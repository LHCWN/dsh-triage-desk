/**
 * Settings per forge: GitHub's fields stay top-level in the saved config, other
 * forges' blocks are saved under `forges.<id>`, and both read as one internal
 * shape (`settings.forges.<id>`). Covers normalization, the config route's
 * patch validation and merge, and the public config, with the fake second
 * forge's settings module registered next to GitHub's.
 */
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { test } from 'node:test'
import { githubSettings } from '../forges/github/settings.js'
import { gitcodeSettings } from '../forges/gitcode/settings.js'
import { mergeSavedConfig, publicConfig, sanitizePatch } from '../host/config.js'
import { BadRequest } from '../host/errors.js'
import { normalizeLauncherConfig } from '../launcher.js'
import { FORGE_SETTINGS, normalizeSettings } from '../settings.js'
import { fakeForgeSettings } from './fixtures/fake-forge.js'

const BOTH = [githubSettings, fakeForgeSettings]

test('an existing config loads unchanged and reads as forges.github', () => {
  const saved = { orgs: ['acme'], includePersonal: false, ghCommand: '/opt/gh', meLogins: ['alt'], humanLogins: ['bot-smith', 7, ''], refreshSeconds: 600 }
  const before = structuredClone(saved)
  const settings = normalizeSettings(saved)
  assert.deepEqual(saved, before, 'normalizing never rewrites the saved config')
  assert.deepEqual(Object.keys(settings.forges), ['github', 'gitcode'])
  assert.deepEqual(settings.forges.github, {
    orgs: ['acme'],
    includePersonal: false,
    ghCommand: '/opt/gh',
    cwd: homedir(),
    timeoutMs: 30_000,
    meLogins: ['alt'],
    humanLogins: ['bot-smith'],
    teams: [],
  })
  assert.equal(settings.refreshSeconds, 600, 'the shared rules stay top-level')
  assert.deepEqual(FORGE_SETTINGS, [githubSettings, gitcodeSettings], 'GitHub and GitCode are registered')
})

test('another forge reads its block from forges.<id>, with defaults when the block is missing', () => {
  const settings = normalizeSettings({ orgs: ['acme'], forges: { fake: { orgs: ['group/sub'], includePersonal: false } } }, BOTH)
  assert.deepEqual(settings.forges.fake, { orgs: ['group/sub'], includePersonal: false })
  assert.deepEqual(settings.forges.github.orgs, ['acme'], 'GitHub still reads the top-level fields')
  assert.deepEqual(normalizeSettings({}, BOTH).forges.fake, { orgs: [], includePersonal: true })
  for (const forges of [null, [], 'x', { fake: 'x' }, { fake: [] }]) {
    assert.deepEqual(normalizeSettings({ forges }, BOTH).forges.fake, { orgs: [], includePersonal: true }, JSON.stringify(forges))
  }
})

test('a forges.github block in the saved config is ignored: GitHub\'s fields are top-level', () => {
  const settings = normalizeSettings({ orgs: ['acme'], forges: { github: { orgs: ['other'] } } })
  assert.deepEqual(settings.forges.github.orgs, ['acme'])
})

const launcher = normalizeLauncherConfig({})
const patchOf = (body, forgeSettings = BOTH) => sanitizePatch(body, launcher, forgeSettings)
const rejects = (body, message, forgeSettings = BOTH) =>
  assert.throws(() => patchOf(body, forgeSettings), (error) => error instanceof BadRequest && message.test(error.message), JSON.stringify(body))

test('a save validates each sent forge block with that forge\'s settings module', () => {
  assert.deepEqual(patchOf({ forges: { fake: { orgs: [' group/sub '], includePersonal: false } } }), {
    forges: { fake: { orgs: ['group/sub'], includePersonal: false } },
  })
  assert.deepEqual(patchOf({ forges: { github: { orgs: ['acme', 'acme', ' '], includePersonal: true } } }), {
    forges: { github: { orgs: ['acme'], includePersonal: true } },
  })
  assert.deepEqual(patchOf({ forges: {} }), { forges: {} })
})

test('a forge block with an unknown key, such as a token, is rejected', () => {
  rejects({ forges: { fake: { orgs: [], token: 'secret' } } }, /^unknown setting "forges\.fake\.token"$/)
  rejects({ forges: { github: { token: 'secret' } } }, /^unknown setting "forges\.github\.token"$/)
  rejects({ forges: { github: { ghCommand: '/tmp/gh' } } }, /^unknown setting "forges\.github\.ghCommand"$/)
})

test('a block for an unregistered forge, or a malformed forges value, is rejected', () => {
  rejects({ forges: { gitlab: { orgs: [] } } }, /^unknown forge "gitlab"$/)
  rejects({ forges: { fake: { orgs: [] } } }, /^unknown forge "fake"$/, [githubSettings])
  for (const forges of [null, [], 'fake']) rejects({ forges }, /^forges must be an object of forge settings blocks$/)
  for (const block of [null, [], 'x']) rejects({ forges: { fake: block } }, /^forges\.fake must be an object$/)
})

test('GitHub\'s fields are sent either top-level or as forges.github, not both', () => {
  rejects({ orgs: ['acme'], forges: { github: { includePersonal: true } } }, /^send GitHub's settings either top-level or under forges\.github$/)
  assert.deepEqual(patchOf({ orgs: ['acme'], forges: { fake: { orgs: [] } } }), { orgs: ['acme'], forges: { fake: { orgs: [] } } })
})

test('organization names are validated by the forge that owns them; GitHub\'s rules are unchanged', () => {
  // GitHub: one segment of letters, digits and inner hyphens, at most 39 characters.
  for (const login of ['my_group', 'group/sub', '-acme', 'a.b', 'a'.repeat(40)]) {
    rejects({ orgs: [login] }, new RegExp(`^invalid organization login "${login.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"$`))
    rejects({ forges: { github: { orgs: [login] } } }, /^forges\.github: invalid organization login /)
  }
  assert.deepEqual(patchOf({ orgs: ['a'.repeat(39), 'Acme-1'] }).orgs, ['a'.repeat(39), 'Acme-1'])
  rejects({ orgs: Array.from({ length: 11 }, (_, index) => `org${index}`) }, /^at most 10 organizations are supported$/)
  rejects({ orgs: 'acme' }, /^orgs must be an array of organization logins$/)
  rejects({ includePersonal: 'yes' }, /^includePersonal must be a boolean$/)
  // The fake forge allows nested owners and names GitHub rejects.
  assert.deepEqual(patchOf({ forges: { fake: { orgs: ['my_group', 'group/sub', 'a.b'] } } }).forges.fake.orgs, ['my_group', 'group/sub', 'a.b'])
  rejects({ forges: { fake: { orgs: ['group//sub'] } } }, /^forges\.fake: invalid owner "group\/\/sub"$/)
})

const save = (current, body) => mergeSavedConfig(current, patchOf(body), BOTH)

test('saving one forge\'s block leaves every other forge\'s saved block unchanged', () => {
  const current = {
    orgs: ['acme'],
    includePersonal: false,
    ghCommand: '/opt/gh',
    refreshSeconds: 600,
    forges: { fake: { orgs: ['team'] }, retired: { orgs: ['kept'] } },
  }
  const before = structuredClone(current)
  const fakeSave = save(current, { forges: { fake: { orgs: ['group/sub'], includePersonal: false } } })
  assert.deepEqual(fakeSave, {
    ...before,
    forges: { fake: { orgs: ['group/sub'], includePersonal: false }, retired: { orgs: ['kept'] } },
  })
  assert.deepEqual(current, before, 'the current config is not changed in place')
  const githubSave = save(fakeSave, { forges: { github: { orgs: ['globex'], includePersonal: true } } })
  assert.deepEqual(githubSave, { ...fakeSave, orgs: ['globex'], includePersonal: true }, 'GitHub\'s block stays top-level')
  assert.equal('github' in githubSave.forges, false)
  const rules = save(githubSave, { refreshSeconds: 900 })
  assert.deepEqual(rules.forges, githubSave.forges, 'a save without forges keeps every block')
})

test('a sent block replaces the fields a save may set; fields only the profile sets stay', () => {
  const current = { orgs: ['acme'], includePersonal: false, ghCommand: '/opt/gh', forges: { fake: { orgs: ['a'], includePersonal: false, host: 'https://forge.example' } } }
  assert.deepEqual(save(current, { forges: { fake: { orgs: ['b'] } } }).forges.fake, { host: 'https://forge.example', orgs: ['b'] })
  const github = save(current, { forges: { github: { orgs: [] } } })
  assert.deepEqual(github, { orgs: [], ghCommand: '/opt/gh', forges: current.forges })
  assert.equal(normalizeSettings(github).forges.github.includePersonal, true, 'a field the block left out reads as its default')
})

test('GitHub\'s top-level fields from an older client merge field by field, as before', () => {
  const current = { orgs: ['acme'], includePersonal: false, forges: { fake: { orgs: ['team'] } } }
  assert.deepEqual(save(current, { includePersonal: true }), { ...current, includePersonal: true })
  assert.deepEqual(save({}, { orgs: ['acme'] }), { orgs: ['acme'] }, 'no forges key is added')
  assert.deepEqual(save(undefined, { forges: { fake: { orgs: [] } } }), { forges: { fake: { orgs: [] } } }, 'a row without a saved config')
})

test('saving and reloading keeps both the legacy GitHub fields and a forges.<id> block', () => {
  let saved = { refreshSeconds: 600 }
  saved = save(saved, { orgs: ['acme'], includePersonal: false })
  saved = save(saved, { forges: { fake: { orgs: ['group/sub'] } } })
  assert.deepEqual(saved, { refreshSeconds: 600, orgs: ['acme'], includePersonal: false, forges: { fake: { orgs: ['group/sub'] } } })
  const settings = normalizeSettings(saved, BOTH)
  const config = publicConfig(settings, { sources: [], editable: true }, launcher, {}, {}, BOTH)
  assert.equal(config.supportsForgeSettings, true)
  assert.deepEqual(config.forges, {
    github: { orgs: ['acme'], includePersonal: false, sourcesAuto: false },
    fake: { orgs: ['group/sub'], includePersonal: true },
  })
  assert.deepEqual([config.orgs, config.includePersonal, config.sourcesAuto], [['acme'], false, false], 'an older client reads GitHub\'s top-level fields')
})

test('GitCode reads its block from forges.gitcode: organizations, the personal toggle and other logins, never a credential', () => {
  assert.deepEqual(normalizeSettings({}).forges.gitcode, { orgs: [], includePersonal: true, meLogins: [], humanLogins: [] })
  assert.deepEqual(normalizeSettings({ forges: { gitcode: { orgs: [' cann ', 'cann', 'hf_mirrors/Qwen'], includePersonal: false, meLogins: ['alt'], humanLogins: [' cann_robot '], token: 'x' } } }).forges.gitcode,
    { orgs: ['cann', 'hf_mirrors/Qwen'], includePersonal: false, meLogins: ['alt'], humanLogins: ['cann_robot'] })
  const config = publicConfig(normalizeSettings({ forges: { gitcode: { orgs: ['cann'] } } }), { sources: [], editable: true }, launcher, {})
  assert.deepEqual(config.forges.gitcode, { orgs: ['cann'], includePersonal: true, sourcesAuto: false })
})

test('GitCode validates its own organization names: underscores, dots and nested groups pass, a credential never does', () => {
  const gitcode = (block) => sanitizePatch({ forges: { gitcode: block } }, launcher)
  assert.deepEqual(gitcode({ orgs: [' my_group ', 'a.b', 'hf_mirrors/Qwen', '1st-org', 'a.b'], includePersonal: false }),
    { forges: { gitcode: { orgs: ['my_group', 'a.b', 'hf_mirrors/Qwen', '1st-org'], includePersonal: false } } })
  for (const [block, message] of [
    [{ orgs: ['group//sub'] }, /^forges\.gitcode: invalid organization "group\/\/sub"$/],
    [{ orgs: ['-acme'] }, /^forges\.gitcode: invalid organization "-acme"$/],
    [{ orgs: ['a b'] }, /^forges\.gitcode: invalid organization "a b"$/],
    [{ orgs: ['/acme'] }, /^forges\.gitcode: invalid organization "\/acme"$/],
    [{ orgs: Array.from({ length: 21 }, (_, index) => `org${index}`) }, /^forges\.gitcode: at most 20 organizations are supported$/],
    [{ orgs: 'cann' }, /^forges\.gitcode: orgs must be an array of organization names$/],
    [{ includePersonal: 1 }, /^forges\.gitcode: includePersonal must be a boolean$/],
    [{ token: 'secret' }, /^unknown setting "forges\.gitcode\.token"$/],
    [{ meLogins: ['alt'] }, /^unknown setting "forges\.gitcode\.meLogins"$/],
  ]) {
    assert.throws(() => gitcode(block), (error) => error instanceof BadRequest && message.test(error.message), JSON.stringify(block))
  }
})
