/**
 * Dev smoke for launching agents from GitCode rows, run for real on the
 * machine it runs on (`npm run check` on Linux and Windows CI; the macOS CI
 * job runs it too):
 *   - the credential lines of a launcher script (POSIX sh/zsh on macOS and
 *     Linux, PowerShell 5.1 on Windows) find the token the host's lookup
 *     finds, in its order (environment, login shell or the Windows user
 *     environment, the `gc` login file), export it to the agent as
 *     `GITCODE_TOKEN`, print where it came from but never its value, and
 *     still start the agent with a notice when there is none; when the
 *     lookup accepts no token (none, or a self-hosted `GC_HOST`), the agent
 *     inherits neither `GITCODE_TOKEN` nor `GC_TOKEN`. On Windows the lookup's
 *     variables in the user environment are set aside around these cases;
 *     a system-environment one skips them;
 *   - a POSIX login shell stuck in its profile is stopped at the probe's
 *     limit and leaves no process running, with setsid(1), without it (as
 *     on macOS, also for a probe shell that leaves its process group) and
 *     without ps(1); in a terminal (a pty), a bash or zsh probe, ended or
 *     stopped, with the system's or GNU's timeout(1) on PATH,
 *     neither stops on the terminal nor keeps it from the agent;
 *   - the SSH host check finds a profile token under a fish login shell;
 *   - the read and write commands the GitCode prompts give the agent
 *     (`gitcodeReadCommand`, `gitcodeWriteCommand`) are run against a local
 *     raw TCP server with a dummy token: the recorded request carries exactly
 *     `Authorization: Bearer <token>` with no carriage return or byte-order
 *     mark in it, the token is in no process's arguments while curl waits,
 *     a redirect is not followed, and a UTF-8 body file (Chinese text)
 *     arrives byte for byte without a byte-order mark.
 * Never contacts GitCode. Run with `npm run smoke:gitcode`.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { randomBytes } from 'node:crypto'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { lookupGitcodeCredential, VARIABLES } from '../forges/gitcode/credential.js'
import { gitcodeLaunch } from '../forges/gitcode/launch.js'
import { gitcodeReadCommand, gitcodeWriteCommand, GITCODE_API } from '../forges/gitcode/prompts.js'
import { buildClipboardLauncherScript, buildWindowsClipboardLauncherScript, sshAgentProbe } from '../launcher.js'
import { leftoverProcesses, probeShells, runInPtyHost, withProbeLimit } from './fixtures/login-probes.mjs'
import { onCodePage437, pythonWithPty, removeOnExit, spawnSyncOffTerminal, which } from './fixtures/platform.mjs'

const windows = process.platform === 'win32'
const PYTHON_PTY = windows ? null : pythonWithPty()
/**
 * Runs argv in a pty (Python's pty.spawn), as a launch runs in a terminal.
 * Once the fake agent says `agent: done`, it types Ctrl-D on each output
 * after it, which ends the interactive shell the launcher leaves open after
 * the agent (bash's readline drops one typed before its prompt).
 */
const PTY_RUN = [
  'import os, pty, sys',
  'tail = [b""]',
  'done = [False]',
  'def master_read(fd):',
  '    data = os.read(fd, 1024)',
  '    tail[0] = (tail[0] + data)[-64:]',
  '    done[0] = done[0] or b"agent: done" in tail[0]',
  '    if done[0]:',
  '        os.write(fd, b"\\x04")',
  '    return data',
  'sys.exit(pty.spawn(sys.argv[1:], master_read) >> 8)',
].join('\n')
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'triage-desk-gitcode-launch-'))
removeOnExit(root)
const realRoot = await fs.realpath(root)
let checks = 0

// Every lookup variable a developer may have is dropped: each case sets its own.
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !VARIABLES.includes(key)))
// The tokens the credential cases use: none may reach a terminal's output.
const CASE_TOKENS = ['env-gc-token', 'env-gitcode-token', 'env-atomgit-token', 'profile-token', 'bashrc-token', 'user-token', 'login-file-token', 'self-hosted-token', 'not-the-active-user']

/** A fresh fake home with `files` (paths relative to it) written. */
async function makeHome(files) {
  const home = await fs.mkdtemp(path.join(root, 'home-'))
  for (const [file, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(home, file)), { recursive: true })
    await fs.writeFile(path.join(home, file), text)
  }
  return home
}

/** `env` with `<home>` in its values replaced by `home`. */
const withHome = (env, home) => Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value.replace('<home>', home)]))

/** Counts a credential case whose terminal output holds none of the case tokens. */
function assertNoTokens(output, name) {
  for (const token of CASE_TOKENS) assert.ok(!output.includes(token), `${name}: the token never reaches the terminal output`)
  checks += 1
  return output
}

/** A `gc` login file holding `token` for `host`'s active user, beside a token of another user. */
function authJson(host, token) {
  return JSON.stringify({ hosts: { [host]: { active_user: 'gc-user', users: { other: { token: 'not-the-active-user' }, 'gc-user': { token, user: 'gc-user' } }, git_protocol: 'https' } } }, null, 2)
}

/* ------------------------------------------------- credential: POSIX */

/**
 * Runs a POSIX clipboard launcher for a GitCode row under `shell` with a fake
 * agent that reports whether it got `expect` as GITCODE_TOKEN. `home` files
 * are written first; `env` is the terminal's environment.
 */
async function runPosix({ name, shell, platform, awk, files = {}, env = {}, expect, loginShell, probeSeconds, onlyTools, tools = {}, pty = false }) {
  const home = await makeHome(files)
  const bin = path.join(home, 'bin')
  await fs.mkdir(bin, { recursive: true })
  // `onlyTools`: PATH holds only these of the system's tools, such as the lookup's without setsid(1), as on macOS.
  if (onlyTools) {
    for (const tool of onlyTools.filter((tool) => !(tool in tools))) {
      const file = which(tool)
      if (file) await fs.symlink(file, path.join(bin, tool))
    }
  }
  // `tools`: scripts put first on PATH, standing in for the system's.
  for (const [tool, text] of Object.entries(tools)) await fs.writeFile(path.join(bin, tool), text, { mode: 0o755 })
  // The awk the snippet runs: each implementation in turn.
  await fs.writeFile(path.join(bin, 'awk'), `#!/bin/sh\nexec ${awk} "$@"\n`, { mode: 0o755 })
  const agent = path.join(bin, 'fake-agent')
  await fs.writeFile(agent, '#!/bin/sh\nif [ -z "${GITCODE_TOKEN-}" ]; then echo "agent: no token"; elif [ "$GITCODE_TOKEN" = "$EXPECT" ]; then echo "agent: token ok"; else echo "agent: wrong token"; fi\nif [ -n "${GC_TOKEN-}" ]; then echo "agent: GC_TOKEN set"; fi\n' +
    // In a terminal, the agent must be in its foreground process group, or it stops on its first read.
    // An empty field (a ps without the keyword) counts as not in the foreground, so the check can't pass by accident.
    'if [ -n "${TD_PTY-}" ]; then pg=$(ps -o pgid= -p $$ | tr -d \' \'); fg=$(ps -o tpgid= -p $$ | tr -d \' \')\n' +
    '  if [ -z "$pg" ] || [ "$pg" != "$fg" ]; then echo "agent: not in the terminal foreground"; fi; fi\n' +
    'if [ -n "${TD_PTY-}" ]; then echo "agent: done"; fi\n', { mode: 0o755 })
  const dir = await fs.mkdtemp(path.join(root, 'launch-'))
  const script = path.join(dir, 'launch.command')
  // `probeSeconds` shortens the login-shell probe's time limit for the stuck-shell cases.
  const environment = gitcodeLaunch.launchEnvironment({ shell: 'posix', where: 'this computer' })
    .map((line) => (probeSeconds !== undefined && /^td_gc_timeout=\d+$/.test(line) ? 'td_gc_timeout=' + probeSeconds : line))
  assert.ok(probeSeconds === undefined || environment.includes('td_gc_timeout=' + probeSeconds), 'the probe has a time limit')
  await fs.writeFile(script, buildClipboardLauncherScript({ cwd: home, title: 'GitCode', bareCommand: agent, platform, environment }), { mode: 0o700 })
  // `pty`: the launcher runs in a terminal of its own, as a launch does.
  const [command, args] = pty ? [PYTHON_PTY, ['-I', '-c', PTY_RUN, shell, script]] : [shell, [script]]
  const result = spawnSyncOffTerminal(command, args, {
    encoding: 'utf8', timeout: 20_000, input: '',
    env: { ...baseEnv, HOME: home, PATH: onlyTools ? bin : bin + ':/usr/bin:/bin', EXPECT: expect ?? '', ...(pty ? { TD_PTY: '1' } : {}), ...withHome({ SHELL: loginShell, ...env }, home) },
  })
  return assertNoTokens(result.stdout + result.stderr, name)
}

/**
 * GNU coreutils' timeout(1) as its timeout.c runs a command (read in
 * coreutils 9.x, `main` and `cleanup`): without --foreground it moves into a
 * process group of its own, so in a terminal the command runs in the
 * background; it ignores SIGTTIN and SIGTTOU itself and the command gets
 * them back; on expiry it signals the command and its group, then SIGCONT,
 * then SIGKILL after -k. An interactive bash under it stops on the terminal.
 */
const GNU_TIMEOUT = `#!/usr/bin/env perl
use strict; use warnings; use POSIX ':sys_wait_h'; use Time::HiRes qw(time sleep);
if (($ARGV[0] // '') eq '--version') { print "timeout (GNU coreutils) 9.4\\n"; exit 0 }
my $after = 0; if ($ARGV[0] eq '-k') { shift @ARGV; $after = shift @ARGV }
my $limit = shift @ARGV;
setpgrp(0, 0);
$SIG{TTIN} = $SIG{TTOU} = 'IGNORE';
my $pid = fork() // die "fork: $!";
if ($pid == 0) { $SIG{TTIN} = $SIG{TTOU} = 'DEFAULT'; exec { $ARGV[0] } @ARGV or exit 127 }
$SIG{TERM} = 'IGNORE';
my ($start, $sent) = (time, 0);
while (waitpid($pid, WNOHANG) == 0) {
  my $elapsed = time - $start;
  if ($sent == 0 && $elapsed >= $limit) { kill 'TERM', $pid, -getpgrp(); kill 'CONT', $pid, -getpgrp(); $sent = 1 }
  elsif ($sent == 1 && $elapsed >= $limit + $after) { kill 'KILL', $pid, -getpgrp(); $sent = 2 }
  sleep 0.05;
}
exit($? & 127 ? 128 + ($? & 127) : $? >> 8);
`
/**
 * A login shell named zsh that takes a process group of its own, as an
 * interactive zsh does when it can open the terminal (job control), then
 * runs bash with the probe's arguments; bash -i ignores SIGTERM like zsh -i.
 */
const GROUP_LEAVING_ZSH = `#!/bin/sh\nexec perl -e 'setpgrp(0, 0); exec @ARGV or exit 127' ${which('bash')} "$@"\n`

/** The candidates that exist, one per real binary (`awk` and `nawk`, or `sh` and `dash`, are often the same program). */
async function distinct(candidates) {
  const seen = new Set()
  const kept = []
  for (const [name, file, ...rest] of candidates) {
    if (!file) continue
    const real = await fs.realpath(file.split(' ')[0]) + file.slice(file.split(' ')[0].length)
    if (seen.has(real)) continue
    seen.add(real)
    kept.push([name, file, ...rest])
  }
  return kept
}

async function posixCredentialCases() {
  const awks = await distinct([['awk', which('awk')], ['mawk', which('mawk')], ['busybox awk', which('busybox') && which('busybox') + ' awk'], ['nawk', which('nawk')]])
  // A zsh script is what macOS launches (`.command` files run by zsh).
  const shells = await distinct([['sh', '/bin/sh', 'linux'], ['bash', which('bash'), 'linux'], ['dash', which('dash'), 'linux'], ['zsh', which('zsh'), 'darwin']])
  const mac = process.platform === 'darwin'
  const hasPs = Boolean(which('ps'))
  const hasSetsid = Boolean(which('setsid'))
  const canLeaveGroup = Boolean(which('perl') && which('bash'))
  for (const [awkName, awk] of awks) {
    for (const [shellName, shell, platform] of shells) {
      const tag = `${shellName} + ${awkName}`
      // The probe runs zsh on macOS, as the host does, else a POSIX-family $SHELL.
      const loginShell = platform === 'darwin' ? shell : '/bin/sh'
      const profile = mac || platform === 'darwin' ? '.zprofile' : '.profile'
      const run = (name, options) => runPosix({ name: tag + ': ' + name, shell, platform, awk, loginShell, ...options })
      let out = await run('GC_TOKEN wins', { env: { GC_TOKEN: 'env-gc-token', GITCODE_TOKEN: 'env-gitcode-token' }, expect: 'env-gc-token' })
      assert.match(out, /agent: token ok/, tag + out)
      assert.match(out, /GitCode token from GC_TOKEN \(environment\)/, tag + out)
      out = await run('ATOMGIT_TOKEN', { env: { ATOMGIT_TOKEN: 'env-atomgit-token' }, expect: 'env-atomgit-token' })
      assert.match(out, /agent: token ok/, tag + out)
      out = await run('a login-shell export', { files: { [profile]: 'export GITCODE_TOKEN=profile-token\n' }, expect: 'profile-token' })
      assert.match(out, /agent: token ok/, tag + out)
      assert.match(out, /GITCODE_TOKEN \(login shell\)/, tag + out)
      out = await run('the environment before the login shell', { env: { GITCODE_TOKEN: 'env-gitcode-token' }, files: { [profile]: 'export GC_TOKEN=profile-token\n' }, expect: 'env-gitcode-token' })
      assert.match(out, /agent: token ok/, tag + ': a token of the environment wins, as in the host\'s lookup' + out)
      out = await run('the gc login file', { files: { '.config/gc/auth.json': authJson('gitcode.com', 'login-file-token') }, expect: 'login-file-token' })
      assert.match(out, /agent: token ok/, tag + out)
      assert.match(out, /GitCode token from the gc login/, tag + out)
      out = await run('an atomgit.com login', { files: { '.config/gc/auth.json': authJson('atomgit.com', 'login-file-token') }, expect: 'login-file-token' })
      assert.match(out, /agent: token ok/, tag + out)
      out = await run('GC_HOST atomgit.com with a gitcode.com login', { env: { GC_HOST: 'atomgit.com' }, files: { '.config/gc/auth.json': authJson('gitcode.com', 'login-file-token') }, expect: 'login-file-token' })
      assert.match(out, /agent: token ok/, tag + ': either public host reads the other\'s login' + out)
      out = await run('GC_CONFIG_DIR', { files: { 'gcdir/auth.json': authJson('gitcode.com', 'login-file-token') }, env: { GC_CONFIG_DIR: '<home>/gcdir' }, expect: 'login-file-token' })
      assert.match(out, /agent: token ok/, tag + ': GC_CONFIG_DIR names the login file\'s folder' + out)
      if (shellName === 'bash' && !mac) {
        // A Debian-style .bashrc exports only in interactive shells; the probe runs `bash -lic`.
        out = await runPosix({ name: tag + ': a .bashrc export', shell, platform, awk, loginShell: shell, expect: 'bashrc-token',
          files: { '.bash_profile': '. "$HOME/.bashrc"\n', '.bashrc': 'case $- in *i*) ;; *) return ;; esac\nexport GC_TOKEN=bashrc-token\n' } })
        assert.match(out, /agent: token ok/, tag + out)
      }
      // A login shell stuck in its profile can't hold the launch up: the probe stops at its limit and
      // leaves neither the shell nor a command it started running. Each writes its PID to $TD_PIDS.
      // Once per shell: with the system's tools (setsid(1) where it exists), without setsid(1) as on macOS,
      // and without ps(1), where the probe's process group (setsid's session) is killed instead.
      const loop = 'echo $$ > "$TD_PIDS/shell"\nwhile :; do :; done\n'
      // A command waiting on another, not exec'd, so what holds the pipe is the shell's grandchild.
      const command = 'echo $$ > "$TD_PIDS/shell"\n/bin/sh -c \'/bin/sh -c "echo \\$\\$ > \\"\\$TD_PIDS/grandchild\\"; exec sleep 30"; echo done\'\n'
      const leftBehind = 'echo $$ > "$TD_PIDS/shell"\n/bin/sh -c \'echo $$ > "$TD_PIDS/grandchild"; exec sleep 30\' &\n'
      const lookupTools = ['uname', 'sed', 'sleep']
      const withoutSetsid = [...lookupTools, 'ps']
      const stuck = awk !== awks[0][1] ? [] : [
        { what: 'a profile stuck in a loop, without setsid(1)', text: loop, onlyTools: withoutSetsid },
        { what: 'a profile waiting on a command', text: command },
        ...(!hasPs ? [] : [{ what: 'a profile waiting on a command, without setsid(1)', text: command, onlyTools: withoutSetsid }]),
        ...(!hasSetsid ? [] : [{ what: 'a profile waiting on a command, without ps(1)', text: command, onlyTools: [...lookupTools, 'setsid'] }]),
        // A probe that ends but leaves a command holding its output: the command is stopped with the probe's group.
        ...(!hasSetsid ? [] : [{ what: 'a profile that leaves a command running', text: leftBehind }]),
        // Without setsid(1), a probe shell that took a process group of its own (an interactive zsh with job
        // control) is still stopped by PID. Under one launcher shell: the other cases run the watchdog under each.
        ...(!canLeaveGroup || !hasPs || shell !== shells[0][1] ? [] : [{ what: 'a probe shell that takes a process group of its own, without setsid(1)', text: loop,
          probeShell: '<home>/bin/zsh', file: '.bash_profile', onlyTools: [...withoutSetsid, 'perl'], tools: { zsh: GROUP_LEAVING_ZSH, uname: '#!/bin/sh\necho Linux\n' } }]),
        // An interactive probe shell (bash or zsh -lic) ignores SIGTERM, so it must be stopped with SIGKILL.
        ...(shellName !== 'bash' || mac ? [] : [undefined, withoutSetsid].map((onlyTools) => ({ what: 'an interactive login shell stuck in .bash_profile' + (onlyTools ? ', without setsid(1)' : ''),
          text: loop, onlyTools, probeShell: shell, file: '.bash_profile' }))),
      ]
      for (const { what, text, onlyTools, probeShell = loginShell, file = profile, tools } of stuck) {
        const pids = await fs.mkdtemp(path.join(root, 'pids-'))
        const started = Date.now()
        out = await runPosix({ name: tag + ': ' + what, shell, platform, awk, loginShell: probeShell, files: { [file]: text }, env: { GITCODE_TOKEN: 'env-gitcode-token', TD_PIDS: pids }, expect: 'env-gitcode-token', probeSeconds: 1, onlyTools, tools })
        const elapsed = Date.now() - started
        const written = await fs.readdir(pids)
        const left = await leftoverProcesses(pids, written)
        assert.match(out, /agent: token ok/, tag + ': ' + what + out)
        assert.ok(elapsed < 8000, `${tag}: ${what}: the launch went on after the probe's limit (${elapsed} ms)`)
        assert.ok(written.includes('shell'), `${tag}: ${what}: the probe shell ran its profile`)
        assert.deepEqual(left, [], `${tag}: ${what}: no probe process is left running`)
      }
      // In a terminal, an interactive bash or zsh probe must neither stop on the terminal (bash -i under GNU's
      // timeout(1), which runs it in the background, as the runner once did) nor take the terminal with a process
      // group of its own. After the probe, ended or stopped, the agent must still be in the terminal's foreground.
      // Once per probe shell, with the system's timeout(1) and GNU's on PATH.
      // Stuck for the probe only: the interactive shell the launcher leaves open after the agent reads the rc file too.
      const loopOnce = 'if [ ! -e "$TD_PIDS/shell" ]; then echo $$ > "$TD_PIDS/shell"; while :; do :; done; fi\n'
      const timeouts = [['', undefined], [', with GNU timeout(1)', { timeout: GNU_TIMEOUT }]]
      const terminal = !PYTHON_PTY || awk !== awks[0][1] || shell !== shells[0][1] ? [] : probeShells()
        .flatMap(([name, file, rc]) => timeouts.flatMap(([label, tools]) => [
          { what: `a ${name} login-shell export, in a terminal${label}`, probeShell: file, files: rc('export GITCODE_TOKEN=profile-token\n'), expect: 'profile-token', tools },
          { what: `a ${name} stuck in its rc file, in a terminal${label}`, probeShell: file, files: rc(loopOnce), stuck: true, tools },
        ]))
      for (const { what, probeShell, files, expect = 'env-gitcode-token', stuck: isStuck = false, tools } of terminal) {
        const pids = await fs.mkdtemp(path.join(root, 'pids-'))
        const started = Date.now()
        out = await runPosix({ name: tag + ': ' + what, shell, platform, awk, loginShell: probeShell, files, tools, pty: true, expect,
          env: { TD_PIDS: pids, ...(isStuck ? { GITCODE_TOKEN: 'env-gitcode-token' } : {}) }, probeSeconds: isStuck ? 1 : undefined })
        const elapsed = Date.now() - started
        const left = await leftoverProcesses(pids, await fs.readdir(pids))
        assert.match(out, /agent: token ok/, tag + ': ' + what + out)
        assert.doesNotMatch(out, /agent: not in the terminal foreground/, tag + ': ' + what + ': the agent owns the terminal' + out)
        assert.ok(elapsed < 8000, `${tag}: ${what}: the launch went on after the probe's limit (${elapsed} ms)`)
        assert.deepEqual(left, [], `${tag}: ${what}: no probe process is left running`)
      }
      out = await run('nothing', { expect: '' })
      assert.match(out, /agent: no token/, tag + ': the agent still starts' + out)
      assert.match(out, /no GitCode token found on this computer/, tag + out)
      out = await run('a self-hosted GC_HOST', { env: { GC_HOST: 'https://Git.Example.com/' }, files: { '.config/gc/auth.json': authJson('git.example.com', 'self-hosted-token') }, expect: '' })
      assert.match(out, /agent: no token/, tag + ': a self-hosted token never goes to the public API' + out)
      assert.match(out, /GC_HOST names a self-hosted GitCode \(git\.example\.com\)/, tag + out)
      // The terminal's own token variables hold the self-hosted host's token here: the agent must not inherit them.
      out = await run('a self-hosted GC_HOST with tokens in the environment', { env: { GC_HOST: 'git.example.com', GC_TOKEN: 'self-hosted-token', GITCODE_TOKEN: 'self-hosted-token' }, expect: '' })
      assert.match(out, /agent: no token/, tag + ': GITCODE_TOKEN is cleared for the agent' + out)
      assert.doesNotMatch(out, /agent: GC_TOKEN set/, tag + ': GC_TOKEN is cleared for the agent' + out)
      // normalizeHost: port 443 is the host without it, for the token variables and the gc login alike.
      out = await run('GC_HOST gitcode.com:443', { env: { GC_HOST: 'https://GitCode.com:443/', GC_TOKEN: 'env-gc-token' }, expect: 'env-gc-token' })
      assert.match(out, /agent: token ok/, tag + ': gitcode.com:443 is the public host' + out)
      for (const [setHost, saved] of [['git.example.com:443', 'git.example.com'], ['git.example.com', 'git.example.com:443'], ['git.example.com:0443', 'git.example.com']]) {
        out = await run(`GC_HOST ${setHost} with a login saved for ${saved}`, { env: { GC_HOST: setHost }, files: { '.config/gc/auth.json': authJson(saved, 'self-hosted-token') }, expect: '' })
        assert.match(out, /GC_HOST names a self-hosted GitCode \(git\.example\.com\)/, `${tag}: ${setHost} finds the login saved for ${saved}` + out)
      }
      out = await run('a GC_HOST that is no host name', { env: { GC_HOST: 'localhost:8080', GC_TOKEN: 'env-gc-token', GITCODE_TOKEN: 'env-gitcode-token' }, expect: '' })
      assert.match(out, /agent: no token/, tag + out)
      assert.doesNotMatch(out, /agent: GC_TOKEN set/, tag + ': GC_TOKEN is cleared for the agent' + out)
    }
  }
  console.log('credential (POSIX): %s × %s', shells.map(([name]) => name).join('/'), awks.map(([name]) => name).join('/'))
  // How the probe ran on this machine: in a session of its own under setsid(1) where it exists.
  console.log('probe runner: the watchdog, %s', hasSetsid ? 'under setsid(1)' : 'without setsid(1)')
}

/**
 * The SSH host check as an SSH host runs it: its login shell gets the
 * `sh -c '…'` argument of `sshAgentProbe`. fish reads `\'` and `\\` inside
 * single quotes as escapes, so the GitCode lines must reach sh unchanged
 * under fish as under sh. Skipped without fish.
 */
async function sshHostCheckCases() {
  const fish = which('fish')
  if (!fish) {
    console.log('skip the SSH host check under fish: no fish here')
    return
  }
  const argument = sshAgentProbe('build', [gitcodeLaunch]).at(-1)
  for (const loginShell of ['/bin/sh', fish]) {
    // A token in the profile only, so the login-shell probe's printf (the line fish could break) must find it:
    // .profile for /bin/sh, .zprofile for the zsh a Mac probes with.
    const profile = 'export GITCODE_TOKEN=profile-token\n'
    const home = await makeHome({ '.profile': profile, '.zprofile': profile })
    const result = spawnSyncOffTerminal(loginShell, ['-c', argument], {
      encoding: 'utf8', timeout: 30_000, input: '',
      env: { ...baseEnv, HOME: home, SHELL: loginShell },
    })
    const out = assertNoTokens(result.stdout + result.stderr, loginShell + ': the SSH host check')
    assert.match(out, /__td_credential__gitcode\tpresent/, `${loginShell}: the SSH host check finds the token\n${out}`)
  }
  console.log('SSH host check: sh and fish (%s)', spawnSync(fish, ['--version'], { encoding: 'utf8' }).stdout.trim())
}

/**
 * The host's own lookup (`lookupGitcodeCredential`) when DSH was started
 * from a terminal: its login-shell probe runs with that terminal, and an
 * interactive bash or zsh must neither take it from the host nor stay
 * behind, found or stuck. Once per login shell; bash where the probe can
 * be bash (not macOS).
 */
async function hostLookupCases() {
  if (!PYTHON_PTY) {
    console.log('skip the host lookup in a terminal: no Python with pty')
    return
  }
  const shells = probeShells()
  for (const [name, file, rc] of shells) {
    for (const stuck of [false, true]) {
      const pids = await fs.mkdtemp(path.join(root, 'pids-'))
      const home = await makeHome(rc(stuck ? 'echo $$ > "$TD_PIDS/shell"\nwhile :; do :; done\n' : 'export GITCODE_TOKEN=profile-token\n'))
      const what = `the host lookup, a ${name} ${stuck ? 'stuck in its rc file' : 'login-shell export'}, in a terminal`
      let reported
      const { credential } = await lookupGitcodeCredential({
        env: {}, platform: process.platform, homedir: home, shell: file, readFile: async () => { throw new Error('no login file') },
        // A stuck probe's limit is cut from 8 s to 1 s, and the host's stop to 3 s.
        runProcess: async (argv, { timeoutMs }) => {
          reported = await runInPtyHost(PYTHON_PTY, stuck ? withProbeLimit(argv, 1) : argv,
            { stopAfterMs: stuck ? 3000 : timeoutMs, env: { ...baseEnv, HOME: home, ZDOTDIR: home, TD_PIDS: pids } })
          return reported
        },
      })
      assert.equal(reported.foreground, true, what + ': the host keeps the terminal')
      assert.notEqual(reported.code, null, what + ': the probe does not hold the host past its limit')
      if (stuck) {
        assert.equal(credential, null, what)
        assert.ok(reported.ms < 2500, `${what}: stopped at the probe's limit (${reported.ms} ms)`)
        assert.deepEqual(await leftoverProcesses(pids, ['shell']), [], what + ': no probe process is left running')
      } else {
        assert.deepEqual(credential && credential.source, { variable: 'GITCODE_TOKEN', where: 'shell' }, what)
      }
      checks += 1
    }
  }
  console.log('host lookup in a terminal: %s', shells.map(([name]) => name).join('/'))
}

/**
 * A stand-in for macOS `zsh -i` with a controlling terminal: as `-i` it
 * ignores SIGTERM and reads the terminal instead of its stdin, so it never
 * ends on stdin's EOF; without a terminal it says so and ends. Anything else
 * runs /bin/sh.
 */
const TERMINAL_SHELL = '#!/bin/sh\nif [ "$1" = -i ]; then\n  trap "" TERM\n' +
  '  if ! (: </dev/tty) 2>/dev/null; then echo "interactive shell: no terminal"; exit 0; fi\n' +
  '  echo "interactive shell: reads the terminal"\n  while :; do read -r line </dev/tty || sleep 1; done\nfi\nexec /bin/sh "$@"\n'

/**
 * `npm run check` started from a terminal (Terminal.app, iTerm): this
 * process has a controlling terminal, and a launcher run through
 * `spawnSyncOffTerminal` must not hand it to the interactive shell the
 * script ends with, or that shell holds the smoke forever. A host in a pty
 * (Python's pty.spawn) runs a clipboard launcher whose shell is
 * `TERMINAL_SHELL`; where /bin/zsh exists, also macOS's own script ending
 * in `exec /bin/zsh -i`.
 */
async function terminalRunCases() {
  // At the time limit, what the run started (a stuck probe beside its runner) is stopped with it.
  // The command's stdio is not the run's, so only the group kill can stop it.
  const stuck = spawnSyncOffTerminal('/bin/sh', ['-c', 'sleep 30 </dev/null >/dev/null 2>&1 & echo $!; wait'], { encoding: 'utf8', timeout: 2000 })
  assert.equal(stuck.error?.code, 'ETIMEDOUT', 'the run reaches its time limit')
  // Signal only a PID the run printed: an empty answer would be 0, this process's own group.
  const sleeper = Number(stuck.stdout.trim())
  assert.ok(Number.isInteger(sleeper) && sleeper > 1, `the run started its background command before the time limit (it printed ${JSON.stringify(stuck.stdout)})`)
  let alive = true
  for (let tries = 0; alive && tries < 20; tries += 1) {
    try { process.kill(sleeper, 0) } catch { alive = false }
    if (alive) await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (alive) process.kill(sleeper, 'SIGKILL')
  assert.equal(alive, false, 'the time limit stops what the run started')
  checks += 1
  if (!PYTHON_PTY) {
    console.log('skip the launcher run from a terminal: no Python with pty')
    return
  }
  const driver = `import { spawnSyncOffTerminal } from ${JSON.stringify(new URL('./fixtures/platform.mjs', import.meta.url).href)}
const [command, args, options] = JSON.parse(process.argv[1])
const started = Date.now()
const result = spawnSyncOffTerminal(command, args, { encoding: 'utf8', input: '', timeout: 5000, ...options })
process.stdout.write('\\n__td_run__' + JSON.stringify({ ms: Date.now() - started, output: result.stdout + result.stderr, signal: result.signal }) + '\\n')
`
  const cases = [['an interactive shell that reads the terminal', 'linux', '/bin/sh'], ...(which('zsh') === '/bin/zsh' ? [['macOS\'s `exec /bin/zsh -i`', 'darwin', '/bin/zsh']] : [])]
  const home = await makeHome({})
  const terminalShell = path.join(home, 'interactive-shell')
  await fs.writeFile(terminalShell, TERMINAL_SHELL, { mode: 0o755 })
  const agent = path.join(home, 'fake-agent')
  await fs.writeFile(agent, '#!/bin/sh\necho "agent: ran"\n', { mode: 0o755 })
  const env = { ...baseEnv, HOME: home, ZDOTDIR: home, SHELL: terminalShell }
  for (const [what, platform, shell] of cases) {
    const script = path.join(home, `launch-${platform}.command`)
    await fs.writeFile(script, buildClipboardLauncherScript({ cwd: home, title: 'GitCode', bareCommand: agent, platform, environment: [] }), { mode: 0o700 })
    const host = spawnSyncOffTerminal(PYTHON_PTY, ['-I', '-c', 'import pty, sys; pty.spawn(sys.argv[1:])', process.execPath, '--input-type=module', '-e', driver, JSON.stringify([shell, [script], { env }])],
      { encoding: 'utf8', input: '', timeout: 20_000 })
    const line = (host.stdout || '').split(/\r?\n/).find((entry) => entry.startsWith('__td_run__'))
    assert.ok(line, `${what}, from a terminal: the run returns (the interactive shell held it)\n${host.stdout}${host.stderr}`)
    const run = JSON.parse(line.slice('__td_run__'.length))
    assert.match(run.output, /agent: ran/, what + run.output)
    assert.doesNotMatch(run.output, /interactive shell: reads the terminal/, `${what}: the launcher's shell gets no terminal\n${run.output}`)
    assert.equal(run.signal, null, `${what}: the shell ends on stdin's end, not at the time limit (${run.ms} ms)\n${run.output}`)
    checks += 1
  }
  console.log('launcher runs from a terminal: %s', cases.map(([, platform]) => platform).join('/'))
}

if (!windows) {
  await terminalRunCases()
  await posixCredentialCases()
  await sshHostCheckCases()
  await hostLookupCases()
}

/* ------------------------------------------- credential: PowerShell */

/**
 * Runs a PowerShell 5.1 clipboard launcher for a GitCode row with a fake
 * agent (a .cmd) that reports whether it got `expect` as GITCODE_TOKEN.
 * `user` sets user-environment variables for the case and restores them
 * (CI only: they live in the registry).
 */
async function runPowershell({ name, env = {}, files = {}, expect, user = {} }) {
  const home = await makeHome(files)
  const agent = path.join(home, 'fake-agent.cmd')
  await fs.writeFile(agent, '@echo off\r\nif "%GITCODE_TOKEN%"=="" (echo agent: no token) else if "%GITCODE_TOKEN%"=="%EXPECT%" (echo agent: token ok) else (echo agent: wrong token)\r\nif not "%GC_TOKEN%"=="" echo agent: GC_TOKEN set\r\n')
  const dir = await fs.mkdtemp(path.join(root, 'launch-'))
  const script = path.join(dir, 'launch.ps1')
  const environment = gitcodeLaunch.launchEnvironment({ shell: 'powershell' })
  await fs.writeFile(script, '﻿' + buildWindowsClipboardLauncherScript({ cwd: home, title: 'GitCode', bareCommand: agent, environment }))
  const setUser = (values) => {
    for (const [key, value] of Object.entries(values)) {
      const quoted = value === null ? '$null' : "'" + value + "'"
      const set = spawnSync('powershell.exe', ['-NoProfile', '-Command', `[Environment]::SetEnvironmentVariable('${key}', ${quoted}, 'User')`], { encoding: 'utf8' })
      assert.equal(set.status, 0, set.stderr)
    }
  }
  setUser(user)
  try {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...baseEnv, USERPROFILE: home, EXPECT: expect ?? '', ...withHome(env, home) },
    })
    return assertNoTokens(result.stdout + result.stderr, name)
  } finally {
    setUser(Object.fromEntries(Object.keys(user).map((key) => [key, null])))
  }
}

/** Runs a Windows PowerShell `command` with `env` added to this process's environment; its stdout. */
function powershellOutput(command, env = {}) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...env } })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

const PS_NAMES = "'" + VARIABLES.join("','") + "'"

/**
 * Takes the lookup's variables out of the user environment for the
 * PowerShell cases, which the lookup reads from the registry and a child's
 * `env` can't mask (a developer who ran `setx GITCODE_TOKEN …` would fail
 * them). Each is saved raw with its registry kind (a REG_EXPAND_SZ stays
 * one) and the values travel in a child's environment, never its
 * arguments. Returns the function that puts them back; it also runs on exit,
 * so an aborted run still restores them.
 */
function clearUserVariables() {
  const saved = powershellOutput(`$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment'); $v = @{}
    if ($k) { foreach ($n in ${PS_NAMES}) { $x = $k.GetValue($n, $null, 'DoNotExpandEnvironmentNames'); if ($null -ne $x) { $v[$n] = @{ value = [string]$x; kind = [string]$k.GetValueKind($n) } } } }
    ConvertTo-Json -Compress $v`).trim() || '{}'
  const names = Object.keys(JSON.parse(saved))
  if (names.length === 0) return () => {}
  powershellOutput(`$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true); foreach ($n in ${PS_NAMES}) { $k.DeleteValue($n, $false) }`)
  console.log('the user environment\'s %s are set aside for the PowerShell cases and restored after them', names.join(', '))
  let restored = false
  const restore = () => {
    if (restored) return
    restored = true
    powershellOutput(`$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); $s = ConvertFrom-Json $env:TD_SAVED_USER_ENV
      foreach ($p in $s.PSObject.Properties) { $k.SetValue($p.Name, $p.Value.value, [Microsoft.Win32.RegistryValueKind]$p.Value.kind) }`, { TD_SAVED_USER_ENV: saved })
  }
  process.on('exit', restore)
  return restore
}

async function powershellCredentialCases() {
  // A variable of the machine's environment can't be set aside without elevation: the cases would find it.
  const machine = powershellOutput(`foreach ($n in ${PS_NAMES}) { if ([Environment]::GetEnvironmentVariable($n, 'Machine')) { $n } }`).split(/\s+/).filter(Boolean)
  if (machine.length > 0) {
    assert.ok(!process.env.CI, 'the CI runner has GitCode variables in its system environment: ' + machine.join(', '))
    console.log('skip the PowerShell credential cases: the system environment sets %s, which the lookup would find', machine.join(', '))
    return
  }
  const restore = clearUserVariables()
  try {
    await powershellCases()
  } finally {
    restore()
  }
  console.log('credential (PowerShell 5.1): checked')
}

async function powershellCases() {
  let out = await runPowershell({ name: 'GC_TOKEN wins', env: { GC_TOKEN: 'env-gc-token', GITCODE_TOKEN: 'env-gitcode-token' }, expect: 'env-gc-token' })
  assert.match(out, /agent: token ok/, out)
  assert.match(out, /GitCode token from GC_TOKEN \(environment\)/, out)
  out = await runPowershell({ name: 'the gc login file', files: { '.config/gc/auth.json': authJson('gitcode.com', 'login-file-token') }, expect: 'login-file-token' })
  assert.match(out, /agent: token ok/, out)
  assert.match(out, /GitCode token from the gc login/, out)
  out = await runPowershell({ name: 'GC_CONFIG_DIR', env: { GC_CONFIG_DIR: '<home>\\gcdir' }, files: { 'gcdir/auth.json': authJson('atomgit.com', 'login-file-token') }, expect: 'login-file-token' })
  assert.match(out, /agent: token ok/, out)
  out = await runPowershell({ name: 'GC_HOST atomgit.com with a gitcode.com login', env: { GC_HOST: 'atomgit.com' }, files: { '.config/gc/auth.json': authJson('gitcode.com', 'login-file-token') }, expect: 'login-file-token' })
  assert.match(out, /agent: token ok/, 'either public host reads the other\'s login: ' + out)
  out = await runPowershell({ name: 'nothing', expect: '' })
  assert.match(out, /agent: no token/, 'the agent still starts: ' + out)
  assert.match(out, /no GitCode token found on this computer/, out)
  out = await runPowershell({ name: 'a self-hosted GC_HOST', env: { GC_HOST: 'git.example.com' }, files: { '.config/gc/auth.json': authJson('git.example.com', 'self-hosted-token') }, expect: '' })
  assert.match(out, /agent: no token/, out)
  assert.match(out, /self-hosted GitCode \(git\.example\.com\)/, out)
  // The session's own token variables hold the self-hosted host's token here: the agent must not inherit them.
  out = await runPowershell({ name: 'a self-hosted GC_HOST with tokens in the environment', env: { GC_HOST: 'git.example.com', GC_TOKEN: 'self-hosted-token', GITCODE_TOKEN: 'self-hosted-token' }, expect: '' })
  assert.match(out, /agent: no token/, 'GITCODE_TOKEN is cleared for the agent: ' + out)
  assert.doesNotMatch(out, /agent: GC_TOKEN set/, 'GC_TOKEN is cleared for the agent: ' + out)
  out = await runPowershell({ name: 'GC_HOST gitcode.com:443', env: { GC_HOST: 'https://GitCode.com:443/', GC_TOKEN: 'env-gc-token' }, expect: 'env-gc-token' })
  assert.match(out, /agent: token ok/, 'gitcode.com:443 is the public host: ' + out)
  for (const [setHost, saved] of [['git.example.com:443', 'git.example.com'], ['git.example.com', 'git.example.com:443'], ['git.example.com:0443', 'git.example.com']]) {
    out = await runPowershell({ name: `GC_HOST ${setHost} with a login saved for ${saved}`, env: { GC_HOST: setHost }, files: { '.config/gc/auth.json': authJson(saved, 'self-hosted-token') }, expect: '' })
    assert.match(out, /self-hosted GitCode \(git\.example\.com\)/, `${setHost} finds the login saved for ${saved}: ` + out)
  }
  out = await runPowershell({ name: 'a GC_HOST that is no host name', env: { GC_HOST: 'localhost:8080', GC_TOKEN: 'env-gc-token' }, expect: '' })
  assert.match(out, /agent: no token/, out)
  assert.doesNotMatch(out, /agent: GC_TOKEN set/, 'GC_TOKEN is cleared for the agent: ' + out)
  // A terminal launch keeps its PowerShell session open: no variable may still hold the token.
  {
    const home = await makeHome({})
    const script = path.join(home, 'leftovers.ps1')
    await fs.writeFile(script, '\uFEFF' + [...gitcodeLaunch.launchEnvironment({ shell: 'powershell' }),
      "Get-Variable | ForEach-Object { $_.Name + '=' + ($_.Value | Out-String -Width 4096) }"].join('\n'))
    const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
      encoding: 'utf8', timeout: 60_000, env: { ...baseEnv, USERPROFILE: home, GC_TOKEN: 'env-gc-token' },
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /GitCode token from GC_TOKEN/, result.stdout.slice(0, 400))
    assert.ok(!result.stdout.split('\n').some((line) => line.includes('env-gc-token')),
      'no variable keeps the token: ' + result.stdout.split('\n').filter((line) => line.includes('env-gc-token')).join(' | '))
    checks += 1
  }
  if (process.env.CI) {
    // A setx while DSH runs: only in the user environment, not in this process's.
    out = await runPowershell({ name: 'the user environment', user: { GITCODE_TOKEN: 'user-token' }, expect: 'user-token' })
    assert.match(out, /agent: token ok/, out)
    assert.match(out, /GITCODE_TOKEN \(user environment\)/, out)
    // The host's probe of the user environment answers in UTF-8 whatever the console's code page.
    const gcDir = path.join(root, '\u5DE5\u4F5C \u00FC gc')
    await fs.mkdir(gcDir, { recursive: true })
    await fs.writeFile(path.join(gcDir, 'auth.json'), authJson('gitcode.com', 'user-dir-token'))
    powershellOutput("[Environment]::SetEnvironmentVariable('GC_CONFIG_DIR', $env:TD_VALUE, 'User')", { TD_VALUE: gcDir })
    try {
      const runProcess = async (argv, { timeoutMs }) => {
        const [command, ...args] = onCodePage437(argv)
        const result = spawnSync(command, args, { encoding: 'utf8', timeout: timeoutMs })
        return { code: result.status, stdout: result.stdout }
      }
      const readFile = (file) => fs.readFile(file, 'utf8')
      const { credential } = await lookupGitcodeCredential({ env: {}, platform: 'win32', runProcess, readFile, homedir: await makeHome({}), shell: '' })
      assert.deepEqual(credential && { token: credential.token, source: credential.source }, { token: 'user-dir-token', source: { file: 'gc' } }, 'a non-ASCII GC_CONFIG_DIR of the user environment')
      checks += 1
    } finally {
      powershellOutput("[Environment]::SetEnvironmentVariable('GC_CONFIG_DIR', $null, 'User')")
    }
  } else {
    console.log('skip the user-environment case: it writes the registry, so it runs on CI only')
  }
}

if (windows) await powershellCredentialCases()

/* ----------------------------------------------- the agent's curl */

// Random per run, so no other process (such as the one that started this smoke) can hold it.
const TOKEN = 'dummy' + randomBytes(12).toString('hex')

/** The command lines of every process, for the argument-leak check. */
async function processArguments() {
  if (windows) {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }'], { encoding: 'utf8', timeout: 60_000 })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
  if (process.platform === 'linux') {
    const lines = []
    for (const pid of (await fs.readdir('/proc')).filter((name) => /^\d+$/.test(name))) {
      try {
        lines.push((await fs.readFile(`/proc/${pid}/cmdline`)).toString('utf8').split('\0').join(' '))
      } catch {
        // the process ended, or belongs to another user
      }
    }
    return lines.join('\n')
  }
  return spawnSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8' }).stdout
}

/**
 * A raw TCP server recording each request's bytes. `answer(request)` gives
 * the response text; before answering it records whether the token is in
 * any process's arguments (curl is still running then).
 */
async function recordingServer(answer) {
  const requests = []
  const server = net.createServer((socket) => {
    let data = Buffer.alloc(0)
    let done = false
    socket.on('data', async (chunk) => {
      data = Buffer.concat([data, chunk])
      const end = data.indexOf('\r\n\r\n')
      if (done || end === -1) return
      const head = data.subarray(0, end).toString('latin1')
      const length = Number(/\r\ncontent-length: *(\d+)/i.exec(head)?.[1] || 0)
      if (data.length < end + 4 + length) return
      done = true
      const request = { raw: data, head, body: data.subarray(end + 4, end + 4 + length) }
      request.leaked = (await processArguments()).includes(TOKEN)
      requests.push(request)
      socket.end(answer(request))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { requests, port: server.address().port, close: () => new Promise((resolve) => server.close(resolve)) }
}

/** Runs `command` in the shell the prompts target here, with `env`. */
function runAgentCommand(command, env) {
  const argv = windows
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')]]
    : ['/bin/sh', ['-c', command]]
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv[1], { env: { ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => { output += chunk })
    child.stderr.on('data', (chunk) => { output += chunk })
    const timer = setTimeout(() => child.kill(), 90_000)
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, output }) })
  })
}

/** The header lines of a recorded request, as bytes split on CRLF. */
function headerLines(request) {
  const raw = request.raw.subarray(0, request.raw.indexOf('\r\n\r\n'))
  const lines = []
  let start = 0
  for (let at = raw.indexOf('\r\n'); at !== -1; at = raw.indexOf('\r\n', start)) {
    lines.push(raw.subarray(start, at))
    start = at + 2
  }
  lines.push(raw.subarray(start))
  return lines
}

function assertExactAuthorization(request, label) {
  const lines = headerLines(request)
  const auth = lines.filter((line) => /authorization/i.test(line.toString('latin1')))
  assert.equal(auth.length, 1, label + ': one Authorization header')
  assert.deepEqual(auth[0], Buffer.from('Authorization: Bearer ' + TOKEN, 'latin1'), label + ': the header line is exact (no CR, no byte-order mark): ' + JSON.stringify(auth[0].toString('latin1')))
  assert.equal(request.raw.subarray(0, request.raw.indexOf('\r\n\r\n')).indexOf(Buffer.from([0xef, 0xbb, 0xbf])), -1, label + ': no byte-order mark in the request head')
  for (const line of lines) assert.equal(line.indexOf(13), -1, label + ': no carriage return inside a header line')
  assert.equal(request.head.split(TOKEN).length - 1, 1, label + ': the token is in the Authorization header only')
  assert.equal(request.leaked, false, label + ': the token is in no process\'s arguments while curl runs')
}

async function curlCases() {
  const shell = windows ? 'powershell' : 'posix'
  const curl = windows ? 'curl.exe' : 'curl'
  const version = spawnSync(curl, ['--version'], { encoding: 'utf8' })
  if (version.status !== 0) {
    console.log('skip the curl cases: no %s here', curl)
    return
  }
  console.log('curl: %s', version.stdout.split('\n')[0])
  // A read the server redirects: the request is exact, and the redirect is not followed.
  const read = await recordingServer((request) => request.head.startsWith('GET /api/v5/repos/acme/app/pulls/1?')
    ? 'HTTP/1.1 302 Found\r\nLocation: /redirected\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}'
    : 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n[]')
  const base = `http://127.0.0.1:${read.port}/api/v5`
  const command = gitcodeReadCommand(shell).replace(`${GITCODE_API}/<path>`, `${base}/repos/acme/app/pulls/1?state=open&per_page=1`)
  if (windows) {
    // What the guard against a byte-order mark answers on this machine: the
    // encodings, and what the pipe sends without it (logged, not asserted).
    const encodings = await runAgentCommand("'console input ' + [Console]::InputEncoding.CodePage + ' (preamble ' + [Console]::InputEncoding.GetPreamble().Length + '), output ' + [Console]::OutputEncoding.CodePage + ', $OutputEncoding ' + $OutputEncoding.WebName", {})
    console.log('PowerShell encodings: %s', encodings.output.trim())
    const guard = /try \{ if \(\[Console\]::InputEncoding\.CodePage -eq 65001\) \{[^}]*\} \} catch \{ \}; /
    assert.match(command, guard)
    await runAgentCommand(command.replace(guard, ''), { GITCODE_TOKEN: TOKEN })
    const unguarded = headerLines(read.requests.at(-1)).find((line) => /authorization/i.test(line.toString('latin1')))
    console.log('without the guard the header line starts with: %s', unguarded ? unguarded.subarray(0, 4).toString('hex') : 'no header')
  }
  for (const [label, env] of [['GITCODE_TOKEN', { GITCODE_TOKEN: TOKEN }], ['GC_TOKEN only', { GC_TOKEN: TOKEN }]]) {
    const before = read.requests.length
    const result = await runAgentCommand(command, env)
    assert.equal(result.code, 0, label + ': ' + result.output)
    // Each request is recorded before its answer, so a followed redirect would be counted by now.
    assert.equal(read.requests.length, before + 1, label + ': one request; the redirect is not followed')
    const request = read.requests.at(-1)
    assert.match(request.head, /^GET \/api\/v5\/repos\/acme\/app\/pulls\/1\?state=open&per_page=1 HTTP\/1\.1\r\n/, label)
    assertExactAuthorization(request, label)
    checks += 1
  }
  await read.close()

  // A write: a UTF-8 body file with Chinese text arrives byte for byte, without a byte-order mark.
  const write = await recordingServer(() => 'HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}')
  const json = JSON.stringify({ body: '[P2] 这里缺少对空输入的检查，会导致崩溃。', path: 'src/算子.cc', position: 12 })
  const file = path.join(realRoot, 'comment body.json')
  if (windows) {
    // The prompt's way to write a body file in PowerShell 5.1.
    const writer = `[IO.File]::WriteAllText('${file.split("'").join("''")}', '${json.split("'").join("''")}', [Text.UTF8Encoding]::new($false))`
    const written = await runAgentCommand(writer, {})
    assert.equal(written.code, 0, written.output)
  } else {
    await fs.writeFile(file, json)
  }
  const bytes = await fs.readFile(file)
  assert.deepEqual(bytes, Buffer.from(json, 'utf8'), 'the body file is UTF-8 without a byte-order mark')
  const target = windows ? `'@${file.split("'").join("''")}'` : `@'${file}'`
  const post = gitcodeWriteCommand(shell)
    .replace(windows ? "'@<file>'" : '@<file>', target)
    .replace(`${GITCODE_API}/<path>`, `http://127.0.0.1:${write.port}/api/v5/repos/acme/app/pulls/1/comments`)
  const result = await runAgentCommand(post, { GITCODE_TOKEN: TOKEN })
  assert.equal(result.code, 0, result.output)
  const [request] = write.requests
  assert.match(request.head, /^POST \/api\/v5\/repos\/acme\/app\/pulls\/1\/comments HTTP\/1\.1\r\n/)
  assert.match(request.head, /\r\nContent-Type: application\/json\r\n/i)
  assertExactAuthorization(request, 'write')
  assert.deepEqual(request.body, Buffer.from(json, 'utf8'), 'the body arrives byte for byte')
  checks += 1
  await write.close()
  console.log('curl (%s): read, redirect and write checked', shell)
}

await curlCases()

console.log('GitCode launch smoke OK (%s, %d checks)', process.platform, checks)
