/**
 * The GitCode credential lookup and the HTTP transport: where a token is
 * found and in which order, that it never travels in command arguments, and
 * that the transport refuses a redirect without sending the token onward.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { test } from 'node:test'
import { loginProbeCommand } from '../dev/fixtures/login-probes.mjs'
import { lookupGitcodeCredential, normalizeHost, TOKEN_VARIABLES } from '../forges/gitcode/credential.js'
import { createFetchTransport, USER_AGENT } from '../forges/gitcode/http.js'

const HOME = path.join(path.sep, 'home', 'tester')
const VARIABLES = [...TOKEN_VARIABLES, 'GC_HOST', 'GC_CONFIG_DIR']
const line = (values, prefix = []) => ['__td_gc__', ...prefix, ...VARIABLES.map((name) => values[name] || '')].join('\t')

/**
 * The lookup on `platform` with `env` as the plugin's environment, the login
 * shell (or the Windows user and machine environments) answering `shell` /
 * `user` / `machine`, and `files` as the file system. Returns the credential
 * and every argv the lookup ran.
 */
async function lookup({ platform = 'linux', env = {}, shell = {}, user = {}, machine = {}, files = {}, noise = 'Welcome!\n' } = {}) {
  const argvs = []
  const runProcess = async (argv) => {
    argvs.push(argv)
    const stdout = platform === 'win32'
      ? `${line(user, ['User'])}\r\n${line(machine, ['Machine'])}\r\n`
      : `${noise}${line(shell)}\n`
    return { code: 0, stdout, stderr: '' }
  }
  const readFile = async (file) => {
    if (!Object.hasOwn(files, file)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return files[file]
  }
  const { credential: found, host } = await lookupGitcodeCredential({ env, platform, runProcess, readFile, homedir: HOME, shell: '/bin/bash' })
  return { found, host, argvs }
}

const where = (found) => found && { token: found.token, host: found.host, source: found.source }
const authJson = (hosts) => JSON.stringify({ hosts })

test('GC_TOKEN wins over GITCODE_TOKEN and ATOMGIT_TOKEN, as gc orders them, and the source names the variable', async () => {
  const { found } = await lookup({ env: { GITCODE_TOKEN: 'b', GC_TOKEN: 'a', ATOMGIT_TOKEN: 'c' } })
  assert.deepEqual(where(found), { token: 'a', host: 'gitcode.com', source: { variable: 'GC_TOKEN', where: 'process' } })
  assert.deepEqual(where((await lookup({ env: { ATOMGIT_TOKEN: 'c' } })).found).source, { variable: 'ATOMGIT_TOKEN', where: 'process' })
})

test('the plugin\'s own environment wins over the login shell, which is asked only for its output', async () => {
  const session = await lookup({ env: { GITCODE_TOKEN: 'session' }, shell: { GC_TOKEN: 'profile' } })
  assert.deepEqual(where(session.found).source, { variable: 'GITCODE_TOKEN', where: 'process' }, 'a session token wins')
  const gui = await lookup({ shell: { GITCODE_TOKEN: 'from-profile' } })
  assert.deepEqual(where(gui.found), { token: 'from-profile', host: 'gitcode.com', source: { variable: 'GITCODE_TOKEN', where: 'shell' } })
  assert.deepEqual(gui.argvs.map((argv) => loginProbeCommand(argv).slice(0, 3)), [['/bin/bash', '+m', '-lic']], 'through the probe runner')
  assert.ok(gui.argvs.every((argv) => !argv.join(' ').includes('from-profile')), 'no token in the argv')
})

test('on Windows the user environment wins over the machine environment, so a setx is found', async () => {
  const { found, argvs } = await lookup({ platform: 'win32', user: { GITCODE_TOKEN: 'user' }, machine: { GC_TOKEN: 'machine' } })
  assert.deepEqual(where(found).source, { variable: 'GITCODE_TOKEN', where: 'user' })
  assert.equal(argvs[0][0], 'powershell.exe')
  assert.match(argvs[0].at(-1), /GetEnvironmentVariable\(\$_, \$t\)/)
  assert.deepEqual(where((await lookup({ platform: 'win32', machine: { ATOMGIT_TOKEN: 'm' } })).found).source, { variable: 'ATOMGIT_TOKEN', where: 'machine' })
})

test('a gc login is found in auth.json: GC_CONFIG_DIR, else ~/.config/gc, the active user of the host', async () => {
  const hosts = { 'gitcode.com': { active_user: 'me', users: { other: { token: 'other' }, me: { token: 'gc-login' } } } }
  const home = await lookup({ files: { [path.join(HOME, '.config', 'gc', 'auth.json')]: authJson(hosts) } })
  assert.deepEqual(where(home.found), { token: 'gc-login', host: 'gitcode.com', source: { file: 'gc' } })
  const custom = await lookup({ shell: { GC_CONFIG_DIR: '/etc/gc' }, files: { [path.join('/etc/gc', 'auth.json')]: authJson(hosts) } })
  assert.equal(custom.found.token, 'gc-login')
  assert.equal((await lookup({ env: { GITCODE_TOKEN: 'env' }, files: { [path.join(HOME, '.config', 'gc', 'auth.json')]: authJson(hosts) } })).found.token, 'env',
    'a variable wins over the login file, as in gc')
  for (const broken of ['{', authJson({}), authJson({ 'gitcode.com': { active_user: 'ghost', users: {} } })]) {
    assert.equal((await lookup({ files: { [path.join(HOME, '.config', 'gc', 'auth.json')]: broken } })).found, null, broken)
  }
})

test('a gc login under either public host name serves the other: gitcode.com and atomgit.com are one platform', async () => {
  const login = (host) => ({ [path.join(HOME, '.config', 'gc', 'auth.json')]: authJson({ [host]: { active_user: 'me', users: { me: { token: 'gc-login' } } } }) })
  assert.deepEqual(where((await lookup({ files: login('atomgit.com') })).found), { token: 'gc-login', host: 'gitcode.com', source: { file: 'gc' } })
  assert.deepEqual(where((await lookup({ shell: { GC_HOST: 'atomgit.com' }, files: login('gitcode.com') })).found),
    { token: 'gc-login', host: 'atomgit.com', source: { file: 'gc' } })
  const both = authJson({
    'gitcode.com': { active_user: 'me', users: { me: { token: 'gitcode-login' } } },
    'atomgit.com': { active_user: 'me', users: { me: { token: 'atomgit-login' } } },
  })
  const file = { [path.join(HOME, '.config', 'gc', 'auth.json')]: both }
  assert.equal((await lookup({ shell: { GC_HOST: 'atomgit.com' }, files: file })).found.token, 'atomgit-login', 'the host\'s own login wins')
  assert.equal((await lookup({ files: file })).found.token, 'gitcode-login', 'the host\'s own login wins')
  assert.equal((await lookup({ shell: { GC_HOST: 'code.example.com' }, files: login('gitcode.com') })).found, null, 'a self-hosted host never takes a public login')
})

test('nothing found is null, also when the probe fails', async () => {
  assert.equal((await lookup()).found, null)
  const { credential } = await lookupGitcodeCredential({
    env: { GC_TOKEN: 'kept' }, platform: 'linux', homedir: HOME, shell: '/bin/sh',
    runProcess: async () => { throw new Error('spawn failed') }, readFile: async () => { throw new Error('ENOENT') },
  })
  assert.equal(credential.token, 'kept')
})

test('a self-hosted GC_HOST ignores the token variables and reads its own gc login, as gc does', async () => {
  const hosts = { 'code.example.com': { active_user: 'me', users: { me: { token: 'self-hosted' } } } }
  const { found } = await lookup({
    env: { GC_TOKEN: 'public' },
    shell: { GC_HOST: 'https://Code.Example.com/' },
    files: { [path.join(HOME, '.config', 'gc', 'auth.json')]: authJson(hosts) },
  })
  assert.deepEqual(where(found), { token: 'self-hosted', host: 'code.example.com', source: { file: 'gc' } })
  assert.equal(normalizeHost('atomgit.com'), 'atomgit.com')
  for (const unusable of ['localhost:8080', 'git_corp.example', 'https://git.corp/gitcode']) {
    const { found: none } = await lookup({ env: { GC_TOKEN: 'meant-for-self-hosted' }, shell: { GC_HOST: unusable } })
    assert.equal(none, null, `${unusable}: an unusable GC_HOST never sends the token to the public API`)
  }
  assert.equal(normalizeHost('not a host'), null)
})

test('a GC_HOST on the default port of https is that host without it, and its gc login is found under either spelling', async () => {
  assert.equal(normalizeHost('https://Git.Example.com:443/'), 'git.example.com')
  assert.equal(normalizeHost('git.example.com:8443'), 'git.example.com:8443', 'another port stays')
  assert.deepEqual(['git.example.com:0443', 'git.example.com:08443'].map(normalizeHost), ['git.example.com', 'git.example.com:8443'], 'a port is read as a number, as URL reads it')
  const public443 = await lookup({ env: { GC_TOKEN: 'public' }, shell: { GC_HOST: 'gitcode.com:443' } })
  assert.deepEqual(where(public443.found), { token: 'public', host: 'gitcode.com', source: { variable: 'GC_TOKEN', where: 'process' } })
  const login = (key) => ({ [path.join(HOME, '.config', 'gc', 'auth.json')]: authJson({ [key]: { active_user: 'me', users: { me: { token: `saved-as-${key}` } } } }) })
  for (const [setHost, key] of [['git.example.com:443', 'git.example.com'], ['git.example.com', 'git.example.com:443']]) {
    const { found, host } = await lookup({ shell: { GC_HOST: setHost }, files: login(key) })
    assert.equal(host, 'git.example.com', setHost)
    assert.deepEqual(where(found), { token: `saved-as-${key}`, host: 'git.example.com', source: { file: 'gc' } }, `GC_HOST ${setHost}, login saved for ${key}`)
  }
  const other = await lookup({ shell: { GC_HOST: 'git.example.com' }, files: login('git.example.com:8443') })
  assert.equal(other.found, null, 'a login for another port is another server\'s')
  // A host entry that is present wins even when it holds no login, as in the launch scripts (awk `in`, PowerShell's PSObject.Properties).
  const shadowed = authJson({ 'git.example.com': null, 'git.example.com:443': { active_user: 'me', users: { me: { token: 'behind' } } } })
  assert.equal((await lookup({ shell: { GC_HOST: 'git.example.com' }, files: { [path.join(HOME, '.config', 'gc', 'auth.json')]: shadowed } })).found, null)
})

test('the host GC_HOST names is reported without a token too, so Settings can name it; unset, it is gitcode.com', async () => {
  const selfHosted = await lookup({ env: { GITCODE_TOKEN: 'public' }, shell: { GC_HOST: 'https://Code.Example.com/' } })
  assert.deepEqual({ found: selfHosted.found, host: selfHosted.host }, { found: null, host: 'code.example.com' })
  const unusable = await lookup({ env: { GC_TOKEN: 'public' }, shell: { GC_HOST: ' localhost:8080 ' } })
  assert.deepEqual({ found: unusable.found, host: unusable.host }, { found: null, host: 'localhost:8080' }, 'a GC_HOST that is no host name is reported as set')
  assert.equal((await lookup()).host, 'gitcode.com')
  assert.equal((await lookup({ env: { GC_HOST: 'atomgit.com', GC_TOKEN: 'a' } })).host, 'atomgit.com')
})

test('the fingerprint changes with the token or its source and never contains the token', async () => {
  const a = (await lookup({ env: { GC_TOKEN: 'token-aaaaaaaaaaaa' } })).found
  const b = (await lookup({ env: { GC_TOKEN: 'token-bbbbbbbbbbbb' } })).found
  const c = (await lookup({ shell: { GC_TOKEN: 'token-aaaaaaaaaaaa' } })).found
  assert.notEqual(a.fingerprint, b.fingerprint)
  assert.notEqual(a.fingerprint, c.fingerprint)
  assert.ok(!a.fingerprint.includes('token-aaaa'))
})

/** A local server answering every request with `respond(req, res)`; resolves its origin and the requests it saw. */
async function server(respond) {
  const seen = []
  const instance = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers })
    respond(req, res)
  })
  await new Promise((resolve) => instance.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${instance.address().port}`, seen, close: () => new Promise((resolve) => instance.close(resolve)) }
}

test('the transport sends the token only as Bearer with the plugin User-Agent, and refuses a redirect without sending it onward', async () => {
  const target = await server((req, res) => res.end('{}'))
  const api = await server((req, res) => {
    if (req.url === '/user') {
      res.setHeader('content-type', 'application/json')
      res.end('{"login":"me"}')
      return
    }
    res.statusCode = 302
    res.setHeader('location', `${target.origin}/stolen`)
    res.end()
  })
  try {
    const transport = createFetchTransport()
    const answer = await transport.get(`${api.origin}/user`, { token: 'secret-token' })
    assert.deepEqual([answer.status, answer.body], [200, { login: 'me' }])
    assert.equal(api.seen[0].headers.authorization, 'Bearer secret-token')
    assert.equal(api.seen[0].headers['user-agent'], USER_AGENT)
    assert.match(USER_AGENT, /^dsh-triage-desk\/\d+\.\d+\.\d+/)
    assert.ok(!('private-token' in api.seen[0].headers))
    assert.ok(!api.seen[0].url.includes('secret-token'), 'no token in the query string')
    await assert.rejects(transport.get(`${api.origin}/moved`, { token: 'secret-token' }),
      (error) => error.code === 'server' && error.reason === 'redirect' && !error.message.includes('secret-token'))
    assert.deepEqual(target.seen, [], 'the redirect target got no request')
  } finally {
    await api.close()
    await target.close()
  }
})

test('the transport reports an unreachable host as network, without the token', async () => {
  const closed = await server(() => {})
  await closed.close()
  await assert.rejects(createFetchTransport().get(`${closed.origin}/user`, { token: 'secret-token' }),
    (error) => error.code === 'network' && !error.message.includes('secret-token'))
})

test('an abort or a timeout while the body arrives is the abort or a timeout, not an unreadable answer', async () => {
  const stalled = await server((req, res) => {
    res.setHeader('content-type', 'application/json')
    res.write('{"login":')
  })
  try {
    const controller = new AbortController()
    const reading = createFetchTransport().get(`${stalled.origin}/user`, { token: 'secret-token', signal: controller.signal })
    setTimeout(() => controller.abort(new Error('deadline')), 50)
    await assert.rejects(reading, (error) => error.message === 'deadline')
    await assert.rejects(createFetchTransport({ timeoutMs: 100 }).get(`${stalled.origin}/user`, { token: 'secret-token' }),
      (error) => error.code === 'network' && error.reason === 'timeout' && error.message === 'GitCode did not answer within 0.1 s')
  } finally {
    stalled.close()
  }
})
