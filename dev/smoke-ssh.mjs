/** Exercise the generated SSH launcher and retry in an isolated, offline SSH home. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { FORGE_LAUNCH, SSH_PROFILE_LIMIT_S, buildSshShellScripts, buildSshScripts, sshRepositoryScan, sshAgentProbe, configuredSshHosts } from '../launcher.js'
import { gitcodeLaunch } from '../forges/gitcode/launch.js'
import { githubLaunch } from '../forges/github/launch.js'
import { fakeForgeLaunch } from '../test/fixtures/fake-forge.js'
import { pythonWithPty, removeOnExit, spawnSyncOffTerminal, which } from './fixtures/platform.mjs'
import { assertUnsentPaste } from './fixtures/paste.mjs'
import { leftoverProcesses } from './fixtures/login-probes.mjs'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'triage-desk-ssh-test-'))
removeOnExit(root)
const windows = process.platform === 'win32'
// A pre-commit hook exports GIT_DIR and other repository-local variables.
// All Git operations here, including those behind fake SSH, belong to fixtures.
const fixtureEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
fixtureEnv.GIT_CONFIG_NOSYSTEM = '1'
fixtureEnv.GIT_CONFIG_GLOBAL = path.join(root, 'gitconfig')
function git(args) {
  const result = spawnSync('git', args, { env: fixtureEnv, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
}

const bin = path.join(root, 'bin')
const prompt = "Review this PR\n\n检查 'these' links · $HOME and `pwd`\nhttps://github.com/acme/widgets/pull/7"
await fs.mkdir(bin)
const writeTool = (name, script) => fs.writeFile(path.join(bin, name), script, { mode: 0o700 })
if (windows) {
  // Record the bytes sent by cmd's file redirection and simulate OpenSSH
  // returning a connection error before the interactive script can start.
  await writeTool('ssh.cmd', '@echo off\r\n"' + process.execPath + '" "%~dp0ssh.cjs" %*\r\n')
  await writeTool('ssh.cjs', `const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(process.env.RECORD, JSON.stringify(args) + '\\n')
if (args.includes('-s')) fs.writeFileSync(process.env.UPLOAD, fs.readFileSync(0))
if (args[0] === '-tt' && process.env.DECLINE === 'yes') process.exit(255)
`)
} else {
  await writeTool('ssh', `#!/bin/sh
set -eu
mode=$1
while [ "$1" != -- ]; do shift; done
test "$2" = build-one || exit 2
cd "$REMOTE"
shift 2
if [ "$mode" = -tt ] && [ ! -e failed-once ]; then touch failed-once; exit 255; fi
PATH="$REMOTE_BIN" exec "$@"
`)
  for (const tool of ['sh', 'rm', 'git', 'awk', 'sed', 'sort', 'mv', 'mkdir', 'mktemp', 'python3', 'node', 'touch', 'sleep', 'cat']) {
    const which = spawnSync('which', [tool], { encoding: 'utf8' })
    if (which.status === 0) await fs.symlink(which.stdout.trim().split('\n')[0], path.join(bin, tool))
  }
  // Some POSIX shells report this path from command -v even though exec fails.
  await fs.writeFile(path.join(bin, 'agy'), 'not executable', { mode: 0o600 })
  await writeTool('claude', '#!/bin/sh\npwd -P > "$RECORD.cwd"\nprintf "%s\\0" "$@" > "$RECORD"\nexit 130\n')
  await writeTool('codex', '#!/bin/sh\nexec node "$FAKE_AGENT" plain "$RECORD"\n')
}

// Run both halves in the same isolated SSH home across successive launches.
async function checkRemoteChoices() {
  const remote = await fs.mkdtemp(path.join(root, 'choices-'))
  const folders = [path.join(remote, 'missing'), path.join(remote, 'projects')]
  const first = path.join(folders[1], 'first')
  const copies = [first, path.join(first, 'worktrees', 'second'), path.join(folders[1], 'third')]
  const record = path.join(remote, 'record')
  await fs.mkdir(path.join(remote, '.ssh'))
  const sshConfig = path.join(remote, '.ssh', 'config')
  const aliases = [
    'Host unused github-work # aliases on this server',
    '  HostName = "github.com"',
    'Host _github-443',
    '  HostName ssh.github.com',
    'Host other-work',
    '  HostName gitlab.example',
    'Host other-work',
    '  HostName github.com',
    'Host ?hadow-*',
    '  HostName gitlab.example',
    'Host shadow-work',
    '  HostName github.com',
    'Host excluded-work !excluded-*',
    '  HostName github.com',
    'Host wildcard-*',
    '  HostName github.com',
  ].join('\n') + '\n'
  await fs.writeFile(sshConfig, aliases)
  for (const [folder, url] of [
    [copies[0], 'git@github-work:Acme/Widgets.git'],
    [copies[1], 'ssh://git@_github-443:443/Acme/Widgets.git'],
    [copies[2], 'git@github.com:Acme/Widgets.git'],
    [path.join(folders[1], 'other-host'), 'git@other-work:Acme/Widgets.git'],
    [path.join(folders[1], 'other-protocol'), 'https://github-work/Acme/Widgets.git'],
    [path.join(folders[1], 'shadowed'), 'git@shadow-work:Acme/Widgets.git'],
    [path.join(folders[1], 'excluded'), 'git@excluded-work:Acme/Widgets.git'],
    [path.join(folders[1], 'wildcard-only'), 'git@wildcard-work:Acme/Widgets.git'],
    [path.join(folders[1], 'different-case'), 'git@GitHub-Work:Acme/Widgets.git'],
    [path.join(remote, 'outside'), 'git@github.com:Acme/Widgets.git'],
  ]) {
    await fs.mkdir(folder, { recursive: true })
    git(['init', '-q', folder])
    git(['-C', folder, 'remote', 'add', 'origin', url])
  }
  const env = { ...fixtureEnv, HOME: remote, PATH: bin, RECORD: record, SHELL: path.join(bin, 'fixture-shell') }
  await writeTool('fixture-shell', '#!/bin/sh\ntest "$1" = -i || exit 1\npwd -P > "$RECORD.shell"\nexit 12\n')
  const server = { alias: 'build-one', agent: 'claude', folders, alternatives: ['codex'] }
  const run = (command, input = '') => {
    const result = spawnSyncOffTerminal('/bin/sh', ['-c', command], { input, cwd: remote, env, encoding: 'utf8', timeout: 5000 })
    assert.equal(result.status, 0, result.stderr + '\n' + result.stdout)
    return result.stdout
  }
  const launch = (options, input, repo = 'acme/widgets') => {
    const { stage } = buildSshScripts({ ...server, ...options }, prompt, 'linux', repo)
    run(stage)
    return run('sh .triage-desk-*.sh', input)
  }
  const actual = await Promise.all(copies.map((folder) => fs.realpath(folder)))
  const shell = buildSshShellScripts(server, 'linux', 'acme/widgets')
  run(shell.stage)
  run('sh .triage-desk-*.sh', '1\nn\n')
  assert.equal((await fs.readFile(record + '.shell', 'utf8')).trimEnd(), actual[0])
  await fs.unlink(record + '.shell')
  await assert.rejects(fs.access(record), { code: 'ENOENT' })
  // Bash can export SHELLOPTS to child processes when it inherited the variable.
  await writeTool('check-shell-options', '#!/bin/bash\nprintf "%s" "$-" > "$RECORD.options"\n')
  run(shell.stage)
  const shellOptions = spawnSyncOffTerminal('/bin/bash', ['-c', 'export SHELLOPTS; /bin/bash .triage-desk-*.sh'], {
    cwd: remote, env: { ...env, SHELL: path.join(bin, 'check-shell-options') }, input: '1\nn\n', encoding: 'utf8', timeout: 5000,
  })
  assert.equal(shellOptions.status, 0, shellOptions.stderr)
  assert.doesNotMatch(await fs.readFile(record + '.options', 'utf8'), /[eu]/)
  const scan = () => run(sshRepositoryScan({ ...server, folders: ['~/projects'] }).at(-1)).trimEnd().split('\n')
  assert.deepEqual(scan(), actual.map((dir) => 'acme/widgets\t' + dir))
  // OpenSSH hands the remote command to the login shell, which may be fish: the scan must find the same copies.
  const fish = which('fish')
  if (fish === null) {
    console.log('skip the repository scan under fish: no fish here')
  } else {
    const result = spawnSyncOffTerminal(fish, ['-c', sshRepositoryScan({ ...server, folders: ['~/projects'] }).at(-1)], { cwd: remote, env, encoding: 'utf8', timeout: 5000 })
    assert.equal(result.status, 0, 'the scan under fish: ' + result.stderr)
    assert.deepEqual(result.stdout.trimEnd().split('\n'), actual.map((dir) => 'acme/widgets\t' + dir), 'the scan under fish')
  }
  await fs.writeFile(sshConfig, 'HostName gitlab.example\n' + aliases)
  assert.deepEqual(scan(), ['acme/widgets\t' + actual[2]], 'global HostName shadows aliases')
  await fs.writeFile(sshConfig, aliases)
  // An agent installed only on the interactive bash PATH must be found by
  // both the settings check and the SSH launcher, using the same draft.
  const privateBin = path.join(remote, '.local', 'bin')
  await fs.mkdir(privateBin, { recursive: true })
  await fs.copyFile(path.join(bin, 'claude'), path.join(privateBin, 'pi'))
  await fs.writeFile(path.join(remote, '.bashrc'), 'export PATH="$HOME/.local/bin:$PATH"\n')
  if (process.platform === 'darwin') {
    const loginBin = path.join(remote, 'login-bin')
    await fs.mkdir(loginBin)
    await fs.copyFile(path.join(bin, 'claude'), path.join(loginBin, 'gemini'))
    await fs.writeFile(path.join(remote, '.zprofile'), 'export PATH="$HOME/login-bin:$PATH"\n')
    const probe = spawnSyncOffTerminal('/bin/sh', ['-c', sshAgentProbe('build-one').at(-1)], {
      env: { ...env, SHELL: '/bin/zsh', ZDOTDIR: remote }, encoding: 'utf8', timeout: 30_000,
    })
    assert.match(probe.stdout, /__td_agent__gemini/)
  }
  const originalShell = env.SHELL
  env.SHELL = '/bin/bash'
  assert.match(run(sshAgentProbe('build-one').at(-1)), /__td_agent__pi/)
  await fs.rename(path.join(bin, 'claude'), path.join(privateBin, 'claude'))
  try {
    assert.match(run(sshAgentProbe('build-one').at(-1)), /__td_agent__claude/)
    launch({}, '1\nn\n')
    assert.equal(await fs.readFile(record, 'utf8'), '--prefill\0' + prompt + '\0')
    await fs.rename(path.join(privateBin, 'claude'), path.join(privateBin, 'actual-claude'))
    await fs.appendFile(path.join(remote, '.bashrc'), 'alias claude=actual-claude\n')
    assert.match(run(sshAgentProbe('build-one').at(-1)), /__td_agent__claude/)
    await fs.unlink(record)
    launch({}, '1\nn\n')
    assert.equal(await fs.readFile(record, 'utf8'), '--prefill\0' + prompt + '\0')
  } finally {
    await fs.rename(path.join(privateBin, 'actual-claude'), path.join(bin, 'claude'))
    env.SHELL = originalShell
  }
  await fs.mkdir(path.join(remote, '.ssh', 'conf.d'))
  await fs.writeFile(path.join(remote, '.ssh', 'conf.d', 'build1.conf'), 'Host build-included\n')
  await fs.appendFile(sshConfig, 'Include conf.d/build[12].conf\n')
  const hosts = await configuredSshHosts(remote)
  assert.ok(hosts.includes('build-included'))
  assert.ok(hosts.includes('github-work') && !hosts.includes('wildcard-*'))
  const menu = launch({}, '2\ny\n')
  for (const dir of actual) assert.ok(menu.includes(dir))
  const opened = async () => (await fs.readFile(record + '.cwd', 'utf8')).trimEnd()
  assert.equal(await opened(), actual[1])
  assert.doesNotMatch(launch({}, ''), /Choose a working copy|Available agents/)
  assert.equal(await opened(), actual[1])
  assert.match(launch({ alias: 'build-two' }, '1\nn\n'), /Choose a working copy/)
  assert.equal(await opened(), actual[0])

  git(['-C', copies[1], 'remote', 'set-url', 'origin', 'git@github.com:else/widgets.git'])
  const staleMenu = launch({}, '2\ny\n')
  assert.match(staleMenu, /Choose a working copy/)
  assert.ok(staleMenu.includes(actual[0]) && staleMenu.includes(actual[2]))
  assert.ok(!staleMenu.includes(actual[1]))
  assert.equal(await opened(), actual[2], 'choose and remember a different valid checkout')

  git(['-C', copies[2], 'remote', 'remove', 'origin'])
  launch({}, '')
  assert.equal(await opened(), actual[0])
  assert.match(launch({}, '\n', 'missing/widgets'), /press Enter to continue/)
  assert.equal(await opened(), await fs.realpath(folders[1]))
  assert.match(launch({ folders: [folders[0]] }, '\n'), /press Enter to continue/)
  assert.equal(await opened(), await fs.realpath(remote))
  assert.match(launch({}, '', ''), /spans repositories/)
  assert.equal(await opened(), await fs.realpath(folders[1]))

  for (const alternatives of [[], ['codex', 'claude']]) {
    const output = launch({ agent: 'agy', alternatives }, alternatives.length ? '\ny\n' : 'y\n')
    assert.match(output, /Could not find agy in the launch environment on build-one/)
    assert.match(output, alternatives.length ? /Available agents: claude/ : /No configured alternative/)
    assert.match(output, /Opening a remote shell/)
    assert.equal((await fs.readFile(record + '.shell', 'utf8')).trimEnd(), actual[0])
    await fs.unlink(record + '.shell')
  }
  // Shadow Python with an interpreter that lacks pty. An installed paste-only
  // agent cannot accept this draft; the native alternative remains usable.
  const unavailable = path.join(remote, 'no-pty')
  await fs.mkdir(unavailable)
  await fs.writeFile(path.join(unavailable, 'python3'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  env.PATH = unavailable + path.delimiter + bin
  const noPaste = launch({ agent: 'agy', alternatives: ['codex', 'claude'] }, 'claude\n')
  assert.match(noPaste, /Available agents: claude\n/)
  assert.equal(await fs.readFile(record, 'utf8'), '--prefill\0' + prompt + '\0')
  const noPython = launch({ agent: 'codex' }, 'y\n')
  assert.match(noPython, /needs Python 3 with pty support/)
  assert.match(noPython, /Opening a remote shell/)

}

// Working copies of the same owner/repo on GitHub and on the fake forge, a
// mirror with a remote on each, and a choice remembered before forges.
async function checkForgeChoices() {
  const forges = [githubLaunch, fakeForgeLaunch]
  const remote = await fs.mkdtemp(path.join(root, 'forges-'))
  const projects = path.join(remote, 'projects')
  const record = path.join(remote, 'record')
  await fs.mkdir(path.join(remote, '.ssh'))
  await fs.writeFile(path.join(remote, '.ssh', 'config'), 'Host fake-work\n  HostName ssh.forge.example\nHost gh-work\n  HostName github.com\n')
  const copies = {
    github: [path.join(projects, 'gh-one'), 'git@gh-work:Acme/App.git'],
    githubSecond: [path.join(projects, 'gh-two'), 'https://github.com/acme/app.git'],
    fake: [path.join(projects, 'fake-one'), 'git@fake-work:Acme/App.git'],
    fakeSecond: [path.join(projects, 'fake-two'), 'https://forge.example/acme/app.git'],
    nested: [path.join(projects, 'nested'), 'ssh://git@ssh.forge.example:2222/group/sub/app.git'],
    mirror: [path.join(projects, 'mirror'), 'git@github.com:acme/mirror.git'],
  }
  for (const [folder, url] of Object.values(copies)) {
    await fs.mkdir(folder, { recursive: true })
    git(['init', '-q', folder])
    git(['-C', folder, 'remote', 'add', 'origin', url])
  }
  git(['-C', copies.mirror[0], 'remote', 'add', 'fake', 'git@forge.example:group//sub/mirror.git'])
  const real = Object.fromEntries(await Promise.all(Object.entries(copies).map(async ([name, [folder]]) => [name, await fs.realpath(folder)])))
  const env = { ...fixtureEnv, HOME: remote, PATH: bin, RECORD: record, SHELL: path.join(bin, 'fixture-shell') }
  await writeTool('fixture-shell', '#!/bin/sh\ntest "$1" = -i || exit 1\npwd -P > "$RECORD.shell"\nexit 12\n')
  const run = (command, input = '') => {
    const result = spawnSyncOffTerminal('/bin/sh', ['-c', command], { input, cwd: remote, env, encoding: 'utf8', timeout: 5000 })
    assert.equal(result.status, 0, result.stderr + '\n' + result.stdout)
    return result.stdout
  }
  const server = { alias: 'build-one', agent: 'claude', folders: ['~/projects'] }
  const scan = (registered) => run(sshRepositoryScan(server, registered).at(-1)).trimEnd().split('\n').sort()
  assert.deepEqual(scan(forges), [
    'acme/app\t' + real.github,
    'acme/app\t' + real.githubSecond,
    'acme/mirror\t' + real.mirror,
    'fake:acme/app\t' + real.fake,
    'fake:acme/app\t' + real.fakeSecond,
    'fake:group/sub/app\t' + real.nested,
    'fake:group/sub/mirror\t' + real.mirror,
  ].sort())
  assert.deepEqual(scan(undefined).filter((line) => line.startsWith('fake:')), [], 'only registered forges are scanned')
  const opened = async (repo, input) => {
    const { stage } = buildSshShellScripts(server, 'linux', repo, forges)
    run(stage)
    const output = run('sh .triage-desk-*.sh', input)
    return { output, cwd: (await fs.readFile(record + '.shell', 'utf8')).trimEnd() }
  }
  assert.equal((await opened('fake:group/sub/app', '')).cwd, real.nested)
  assert.equal((await opened('acme/mirror', '')).cwd, real.mirror, 'a mirror opens for GitHub rows')
  assert.equal((await opened('fake:group/sub/mirror', '')).cwd, real.mirror, 'and for fake rows')
  // A choice remembered before forges: the file is named by the SHA-256 of
  // the JSON array [alias, lower-case owner/repo] and holds the folder.
  const choices = path.join(remote, '.triage-desk', 'working-copies')
  await fs.mkdir(choices, { recursive: true })
  const legacy = createHash('sha256').update('["build-one","acme/app"]').digest('hex')
  await fs.writeFile(path.join(choices, legacy), real.githubSecond + '\n')
  const github = await opened('acme/app', '')
  assert.equal(github.cwd, real.githubSecond, 'the remembered GitHub choice still applies')
  assert.doesNotMatch(github.output, /Choose a working copy/)
  const fake = await opened('fake:acme/app', '2\ny\n')
  assert.match(fake.output, /Choose a working copy/, 'the GitHub choice never applies to the fake forge')
  assert.ok(!fake.output.includes(real.github) && !fake.output.includes(real.githubSecond), 'only the fake forge\'s copies are offered')
  assert.ok(fake.output.includes(real.fake) && fake.output.includes(real.fakeSecond))
  const chosen = fake.cwd
  assert.ok([real.fake, real.fakeSecond].includes(chosen))
  assert.equal((await opened('fake:acme/app', '')).cwd, chosen, 'the fake choice is remembered on its own')
  assert.equal((await opened('acme/app', '')).cwd, real.githubSecond, 'and leaves the GitHub choice alone')
}

/**
 * GitCode over SSH with the production forges: a GitHub and a GitCode copy of
 * the same owner/repo are told apart, a mirror whose origin is GitHub serves
 * GitCode rows through its GitCode remote, the remote shell gets the SSH
 * host's own GitCode credential as GITCODE_TOKEN (the local one is never
 * sent), and the host check reports only whether one is present.
 */
async function checkGitcode() {
  const remote = await fs.mkdtemp(path.join(root, 'gitcode-'))
  const projects = path.join(remote, 'projects')
  const record = path.join(remote, 'record')
  const copies = {
    github: [path.join(projects, 'gh-app'), [['origin', 'https://github.com/acme/app.git']]],
    gitcode: [path.join(projects, 'gc-app'), [['origin', 'git@gitcode.com:acme/app.git']]],
    mirror: [path.join(projects, 'mirror'), [['origin', 'git@github.com:acme/mirror.git'], ['gitcode', 'https://atomgit.com/acme/mirror.git']]],
  }
  for (const [folder, remotes] of Object.values(copies)) {
    await fs.mkdir(folder, { recursive: true })
    git(['init', '-q', folder])
    for (const [name, url] of remotes) git(['-C', folder, 'remote', 'add', name, url])
  }
  const real = Object.fromEntries(await Promise.all(Object.entries(copies).map(async ([name, [folder]]) => [name, await fs.realpath(folder)])))
  const shell = path.join(bin, 'gitcode-shell')
  await writeTool('gitcode-shell', '#!/bin/sh\ntest "$1" = -i || exit 1\npwd -P > "$RECORD.shell"\nif [ "${GITCODE_TOKEN-}" = remote-login-token ]; then echo remote; elif [ -n "${GITCODE_TOKEN-}" ]; then echo other; else echo none; fi > "$RECORD.token"\nexit 12\n')
  // The local machine's token is in the environment the launcher starts in; the remote side must not use it.
  const env = { ...fixtureEnv, HOME: remote, PATH: bin, RECORD: record, SHELL: shell }
  const run = (command) => {
    const result = spawnSyncOffTerminal('/bin/sh', ['-c', command], { input: '', cwd: remote, env, encoding: 'utf8', timeout: 10_000 })
    assert.equal(result.status, 0, result.stderr + '\n' + result.stdout)
    assert.ok(!(result.stdout + result.stderr).includes('remote-login-token'), 'the token is never printed')
    return result.stdout
  }
  const server = { alias: 'build-one', agent: 'claude', folders: ['~/projects'] }
  assert.deepEqual(run(sshRepositoryScan(server, FORGE_LAUNCH).at(-1)).trimEnd().split('\n').sort(), [
    'acme/app\t' + real.github,
    'acme/mirror\t' + real.mirror,
    'gitcode:acme/app\t' + real.gitcode,
    'gitcode:acme/mirror\t' + real.mirror,
  ].sort())
  const environment = gitcodeLaunch.launchEnvironment({ shell: 'posix', where: server.alias })
  const opened = async (repo) => {
    const { stage } = buildSshShellScripts(server, 'linux', repo, FORGE_LAUNCH, environment)
    assert.ok(!stage.includes('remote-login-token'))
    run(stage)
    const output = run('sh .triage-desk-*.sh')
    return { output, cwd: (await fs.readFile(record + '.shell', 'utf8')).trimEnd(), token: (await fs.readFile(record + '.token', 'utf8')).trim() }
  }
  let launched = await opened('gitcode:acme/app')
  assert.equal(launched.cwd, real.gitcode, 'the GitCode copy of a slug GitHub also has')
  assert.equal(launched.token, 'none')
  assert.match(launched.output, /no GitCode token found on build-one/)
  assert.equal((await opened('acme/app')).cwd, real.github, 'and the GitHub copy for GitHub rows')
  assert.equal((await opened('gitcode:acme/mirror')).cwd, real.mirror, 'a mirror whose origin is GitHub serves GitCode rows')
  const probe = sshAgentProbe('build-one', FORGE_LAUNCH).at(-1)
  assert.match(run(probe), /^__td_credential__gitcode\tmissing$/m, 'the host check reports a missing credential')
  await fs.mkdir(path.join(remote, '.config', 'gc'), { recursive: true })
  await fs.writeFile(path.join(remote, '.config', 'gc', 'auth.json'), JSON.stringify({ hosts: { 'gitcode.com': { active_user: 'u', users: { u: { token: 'remote-login-token' } } } } }))
  launched = await opened('gitcode:acme/app')
  assert.equal(launched.token, 'remote', 'the SSH host\'s own credential reaches the remote shell')
  assert.match(launched.output, /GitCode token from the gc login as GITCODE_TOKEN/)
  assert.match(run(probe), /^__td_credential__gitcode\tpresent$/m, 'and the host check reports it present')
  assert.doesNotMatch(run(sshAgentProbe('build-one').at(-1)), /__td_credential__/, 'a launch\'s agent probe leaves credentials out')
}

/**
 * An interactive profile that never finishes: the host check and the launch
 * stop its probe at the limit (cut to 1 s) and still use the login profile,
 * a .bash_profile that doesn't read .bashrc. With perl or setsid the launch
 * runs in a pty, as under `ssh -tt`, and the agent still reads the terminal.
 */
async function checkHungProfile() {
  const bash = which('bash')
  if (bash === null) return console.log('skip the hung profile case: no bash here')
  const python = pythonWithPty(['python3'])
  const remote = await fs.mkdtemp(path.join(root, 'hung-'))
  const record = path.join(remote, 'record')
  const project = path.join(remote, 'projects', 'widgets')
  await fs.mkdir(project, { recursive: true })
  git(['init', '-q', project])
  git(['-C', project, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git'])
  await fs.mkdir(path.join(remote, 'login-bin'))
  await fs.copyFile(path.join(bin, 'claude'), path.join(remote, 'login-bin', 'pi'))
  await fs.writeFile(path.join(remote, '.bash_profile'), 'export PATH="$HOME/login-bin:$PATH"\n')
  await fs.writeFile(path.join(remote, '.bashrc'), 'export PATH="$HOME/profile-bin:$PATH"\nsleep 60 &\nprintf "%s\\n" "$!" > "$HOME/profile.$!.pid"\nwait\n')
  const limit = 'td_profile_limit=' + SSH_PROFILE_LIMIT_S + '\n'
  const limited = (script) => {
    assert.ok(script.includes(limit), 'the probe limit is in the script')
    return script.replace(limit, 'td_profile_limit=1\n')
  }
  const server = { alias: 'build-one', agent: 'claude', folders: [path.dirname(project)] }
  for (const [name, tools] of [['no setsid, perl or ps', []], ['perl only', ['perl']], ['setsid and ps', ['setsid', 'ps']]]) {
    const found = tools.map((tool) => [tool, which(tool)])
    const inPty = tools.length > 0
    if (found.some(([, located]) => located === null) || (inPty && python === null)) { console.log('skip the hung profile case with ' + name + ': not installed here'); continue }
    const toolBin = await fs.mkdtemp(path.join(root, 'hung-tools-'))
    for (const [tool, located] of found) await fs.symlink(located, path.join(toolBin, tool))
    // Ahead of the fixture's claude: it also records a line typed at the terminal.
    await fs.writeFile(path.join(toolBin, 'claude'), '#!/bin/sh\nprintf "%s\\0" "$@" > "$RECORD"\nIFS= read -r typed || typed=EOF\nprintf "%s" "$typed" > "$RECORD.typed"\n', { mode: 0o700 })
    const env = { ...fixtureEnv, HOME: remote, PATH: toolBin + path.delimiter + bin, RECORD: record, SHELL: bash }
    const run = (argv, label, input = '') => {
      const started = Date.now()
      const result = spawnSyncOffTerminal(argv[0], argv.slice(1), { input, cwd: remote, env, encoding: 'utf8', timeout: 10_000 })
      assert.equal(result.status, 0, label + ' with ' + name + ' finishes: ' + (result.error?.message || '') + result.stderr + '\n' + result.stdout)
      assert.ok(Date.now() - started < 8000, label + ' with ' + name + ' stops the probe at its limit')
      return result.stdout + result.stderr
    }
    const check = run(['/bin/sh', '-c', limited(sshAgentProbe('build-one').at(-1))], 'the host check')
    assert.match(check, /^__td_agent__claude$/m, 'the host check finds agents on the non-interactive PATH')
    assert.match(check, /^__td_agent__pi$/m, 'and on the login profile\'s PATH')
    run(['/bin/sh', '-c', limited(buildSshScripts(server, prompt, 'linux', 'acme/widgets').stage)], 'the upload')
    const launch = ['/bin/sh', '-c', 'sh .triage-desk-*.sh']
    const output = inPty
      ? run([python, '-I', '-c', 'import os, pty, sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))', ...launch], 'the launch in a pty', 'typed\n')
      : run(launch, 'the launch')
    assert.match(output, /interactive shell profile on build-one did not finish within 1 s/, 'the launch names the stopped probe')
    assert.equal(await fs.readFile(record, 'utf8'), '--prefill\0' + prompt + '\0', 'and opens the agent')
    if (inPty) assert.equal(await fs.readFile(record + '.typed', 'utf8'), 'typed', 'which reads the terminal with ' + name)
    await fs.unlink(record)
    const pids = (await fs.readdir(remote)).filter((file) => /^profile\.\d+\.pid$/.test(file))
    assert.equal(pids.length, 2, 'the host check and the launch each ran the profile once')
    // Without ps or a session of its own, what the profile started outlives the probe.
    const left = await leftoverProcesses(remote, pids)
    if (inPty) assert.deepEqual(left, [], 'what the profile started is stopped too with ' + name)
    for (const file of pids) await fs.unlink(path.join(remote, file))
  }
}

async function checkLaunch(agent, decline = false, alternative = false) {
  const fixture = await fs.mkdtemp(path.join(root, agent + '-'))
  const remote = path.join(fixture, 'remote')
  await fs.mkdir(remote)
  const cwd = windows ? '/work/repo' : path.join(remote, "repo's checkout")
  const checkout = path.join(cwd, 'renamed fork')
  if (!windows) {
    await fs.mkdir(checkout, { recursive: true })
    for (const [folder, name, url] of [
      [checkout, 'origin', 'git@github.com:other/widgets.git'],
      [checkout, 'upstream', 'https://github.com/ACME/Widgets.git'],
      [path.join(cwd, 'widgets'), 'origin', 'https://example.com/acme/widgets.git'],
    ]) {
      await fs.mkdir(folder, { recursive: true })
      git(['init', '-q', folder])
      git(['-C', folder, 'remote', 'add', name, url])
    }
  }
  const dir = path.join(fixture, 'launch')
  await fs.mkdir(dir)
  const file = path.join(dir, windows ? 'launch.ps1' : 'launch.command')
  const { stage, local } = buildSshScripts({ alias: 'build-one', cwd, agent, alternatives: alternative ? ['claude'] : [] }, prompt, process.platform, 'acme/widgets')
  await fs.writeFile(file, windows ? '\uFEFF' + local : local)
  await fs.writeFile(path.join(dir, 'stage.sh'), stage)
  const record = path.join(fixture, 'record')
  const uploadFile = path.join(fixture, 'upload')
  const psInvocation = decline ? ['-Command', "function Read-Host { 'n' }; & $env:LAUNCH_SCRIPT"] : ['-File', file]
  const result = spawnSyncOffTerminal(windows ? 'powershell.exe' : '/bin/sh',
    windows ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...psInvocation] : [file], {
      encoding: 'utf8', timeout: 30_000, input: decline ? 'n\n' : alternative ? 'y\nclaude\n' : 'y\n', cwd: root,
      env: { ...fixtureEnv, PATH: bin + path.delimiter + process.env.PATH,
        HOME: remote, REMOTE_BIN: bin, REMOTE: remote, RECORD: record, UPLOAD: uploadFile, DECLINE: decline ? 'yes' : 'no', LAUNCH_SCRIPT: file,
        FAKE_AGENT: fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url)) },
    })
  assert.equal(result.status, 0, result.error?.message || result.stderr)
  if (windows) {
    const calls = (await fs.readFile(record, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    const [upload, connect, cleanup] = calls
    assert.deepEqual(upload, ['-T', '--', 'build-one', 'sh', '-s'])
    assert.deepEqual(connect.slice(0, 4), ['-tt', '--', 'build-one', 'sh'])
    assert.equal(await fs.readFile(uploadFile, 'utf8'), stage)
    if (decline) assert.deepEqual(cleanup?.slice(-4), ['build-one', 'rm', '-f', connect[4]])
    else assert.equal(calls.length, 2)
  } else {
    assert.equal(result.stdout.split('Retry the same draft?').length - 1, 1, result.stdout)
    if (decline) {
      await assert.rejects(fs.access(record), { code: 'ENOENT' })
    } else if (agent === 'claude' || alternative) {
      assert.equal(await fs.readFile(record, 'utf8'), '--prefill\0' + prompt + '\0')
      assert.equal((await fs.readFile(record + '.cwd', 'utf8')).trim(), await fs.realpath(checkout))
    } else {
      assertUnsentPaste(JSON.parse(await fs.readFile(record, 'utf8')), prompt)
    }
  }
  assert.deepEqual((await fs.readdir(remote)).filter((name) => name.startsWith('.triage-desk-')), [])
}

await checkLaunch('claude', true)
if (!windows) {
  if (pythonWithPty(['python3'])) await checkLaunch('codex')
  else console.log('SSH paste case SKIPPED (no python3 with pty on this machine)')
}
await checkLaunch('claude')
if (!windows) {
  await checkLaunch('agy', false, true)
  await checkRemoteChoices()
  await checkForgeChoices()
  await checkGitcode()
  await checkHungProfile()
}
console.log('SSH smoke OK (' + process.platform + ')')
