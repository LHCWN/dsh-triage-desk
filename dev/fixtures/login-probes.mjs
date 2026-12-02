/**
 * Helpers for the smokes of login-shell probes (`forges/login-probe.js`):
 * the rc files of each probe shell, the login shell's argv inside the
 * runner's, the probe processes a stuck case leaves, and a host process in
 * a terminal.
 */
import { spawn, spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { which } from './platform.mjs'

/** The rc files that hold `text` for an interactive login bash (a Debian-style .bash_profile) or zsh. */
const RC_FILES = {
  bash: (text) => ({ '.bash_profile': '. "$HOME/.bashrc"\n', '.bashrc': text }),
  zsh: (text) => ({ '.zshrc': text }),
}

/**
 * `[name, path, rcFiles]` for each interactive probe shell installed here,
 * bash and zsh; on macOS only zsh, which the probes run whatever `$SHELL` is.
 */
export function probeShells() {
  return Object.entries(RC_FILES)
    .filter(([name]) => which(name) && !(process.platform === 'darwin' && name === 'bash'))
    .map(([name, rc]) => [name, which(name), rc])
}

/**
 * The login shell's argv of a host probe run through the runner
 * (`loginProbe`: `/bin/sh -c <runner> sh <seconds> <argv…>`), or null for
 * another command.
 */
export function loginProbeCommand(argv) {
  return argv[0] === '/bin/sh' && argv[1] === '-c' && argv[3] === 'sh' ? argv.slice(5) : null
}

/** A host probe's runner argv with its limit cut to `seconds`. */
export function withProbeLimit(argv, seconds) {
  return [...argv.slice(0, 4), String(seconds), ...argv.slice(5)]
}

/**
 * The PIDs a stuck case's probe wrote into `files` of `dir` that still run
 * one of the probe's commands; each is killed, so a failed case leaves no
 * spinning shell behind.
 */
export async function leftoverProcesses(dir, files) {
  const left = []
  for (const file of files) {
    const pid = (await fs.readFile(path.join(dir, file), 'utf8')).trim()
    // A zombie waiting for its new parent to reap it is gone too, and a PID taken by another program isn't the probe's.
    const running = () => {
      const [stat = '', comm = ''] = spawnSync('ps', ['-o', 'stat=', '-o', 'comm=', '-p', pid], { encoding: 'utf8' }).stdout.trim().split(/\s+/)
      return !stat.startsWith('Z') && /^-?(sh|bash|dash|zsh|sleep)$/.test(path.basename(comm))
    }
    let alive = running()
    for (let tries = 0; alive && tries < 10; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      alive = running()
    }
    if (!alive) continue
    left.push(file + ' ' + pid)
    try { process.kill(Number(pid), 'SIGKILL') } catch { /* it ended meanwhile */ }
  }
  return left
}

/*
 * A host process in a terminal: DSH started from a terminal runs its probes
 * with that terminal as their controlling one. The driver is Node in a pty
 * (Python's pty.spawn); it runs one probe as the host's runner does (stdin
 * ignored, stdout and stderr piped), stops it after `stopAfterMs` (SIGTERM,
 * then SIGKILL a second later, as the host's timer and DSH's grace would),
 * and reports whether it still leads the terminal's foreground group.
 */
const DRIVER = `
const { spawn, spawnSync } = require('node:child_process')
const { argv, stopAfterMs, env } = JSON.parse(process.argv[1])
const started = Date.now()
const child = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], env })
let stdout = ''
child.stdout.on('data', (chunk) => { stdout += chunk })
child.stderr.resume()
setTimeout(() => { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 1000).unref() }, stopAfterMs).unref()
// A probe that leaves its output pipe open past the stop holds the host: reported as code null.
const held = setTimeout(() => finish(null), stopAfterMs + 4000)
child.on('close', (code) => finish(code))
function finish(code) {
  clearTimeout(held)
  const [pgid, tpgid] = spawnSync('ps', ['-o', 'pgid=', '-o', 'tpgid=', '-p', String(process.pid)], { encoding: 'utf8' }).stdout.trim().split(/\\s+/)
  process.stdout.write('\\n__td_host__' + JSON.stringify({ code, stdout, ms: Date.now() - started, foreground: pgid !== undefined && pgid === tpgid }) + '\\n')
  process.exit(0)
}
`

/**
 * Runs `argv` from a host in a pty with `python` (a Python 3 with pty) and
 * `env`. Resolves `{ code, stdout, ms, foreground }`.
 */
export function runInPtyHost(python, argv, { stopAfterMs, env }) {
  return new Promise((resolve, reject) => {
    const run = spawn(python, ['-I', '-c', 'import pty, sys; pty.spawn(sys.argv[1:])', process.execPath, '-e', DRIVER, JSON.stringify({ argv, stopAfterMs, env })],
      { stdio: ['pipe', 'pipe', 'pipe'] })
    run.stdin.end()
    let output = ''
    run.stdout.on('data', (chunk) => { output += chunk })
    run.stderr.on('data', (chunk) => { output += chunk })
    const cap = setTimeout(() => run.kill('SIGKILL'), stopAfterMs + 15_000)
    run.on('close', () => {
      clearTimeout(cap)
      const line = output.split(/\r?\n/).find((entry) => entry.startsWith('__td_host__'))
      if (line === undefined) reject(new Error('the pty host reported nothing: ' + output))
      else resolve(JSON.parse(line.slice('__td_host__'.length)))
    })
  })
}
