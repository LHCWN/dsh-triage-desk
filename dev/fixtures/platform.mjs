/**
 * Platform helpers shared by the dev smokes, so checks that need a POSIX shell,
 * a fake home directory or symlinks behave the same on macOS, Linux and
 * Windows.
 */
import { spawnSync } from 'node:child_process'
import { promises as fs, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * True when `/bin/sh` can run commands. Windows has no POSIX shell, so checks
 * that execute generated shell code skip that part there; their Windows
 * counterparts assert the generated PowerShell instead.
 */
export const POSIX_SHELL = process.platform !== 'win32' && spawnSync('/bin/sh', ['-c', 'exit 0']).status === 0

const located = new Map()
/** The absolute path of POSIX tool `tool` on PATH (`command -v`), or null; looked up once. */
export function which(tool) {
  if (!located.has(tool)) {
    const result = spawnSync('/bin/sh', ['-c', 'command -v "$0"', tool], { encoding: 'utf8' })
    located.set(tool, result.status === 0 && result.stdout.trim().startsWith('/') ? result.stdout.trim() : null)
  }
  return located.get(tool)
}

/**
 * spawnSync for a launcher script or a login-shell probe: on macOS and Linux
 * the child runs in a session of its own (`detached`, which spawnSync passes
 * on as setsid(2)), without this process's controlling terminal, as
 * `forges/login-probe.js` runs probes under setsid(1). A launcher script ends
 * in an interactive shell (`exec /bin/zsh -i`): with a controlling terminal,
 * macOS zsh reads the terminal instead of its stdin and ignores SIGTERM, so
 * `npm run check` started from Terminal.app or iTerm waited on it forever.
 * The time limit's signal is SIGKILL, which nothing ignores; a SIGKILL
 * skips the child's own traps, so the child's process group (the session
 * it leads, with what it started there) is killed too. Ctrl-C reaches only
 * the smoke now: a smoke without a SIGINT handler leaves the run going.
 */
export function spawnSyncOffTerminal(command, args, options = {}) {
  const detached = process.platform !== 'win32'
  const result = spawnSync(command, args, { ...options, detached, killSignal: 'SIGKILL' })
  if (detached && result.error?.code === 'ETIMEDOUT' && result.pid > 1) {
    try {
      process.kill(-result.pid, 'SIGKILL')
    } catch {
      // the group ended with its leader
    }
  }
  return result
}

/**
 * A Python 3 with `pty`, or null. On macOS `/usr/bin/python3` is only an
 * installer stub until the Command Line Tools exist, and running it opens a
 * dialog, so it is skipped then (as the host does); every probe has a timeout.
 */
export function pythonWithPty(candidates = ['python3', 'python']) {
  const stubOnly = process.platform === 'darwin' && spawnSync('/usr/bin/xcode-select', ['-p'], { timeout: 5000 }).status !== 0
  for (const candidate of candidates) {
    const located = spawnSync('/bin/sh', ['-c', 'command -v "$0"', candidate], { encoding: 'utf8', timeout: 5000 }).stdout.trim()
    if (located === '' || (stubOnly && located === '/usr/bin/' + candidate)) continue
    const probe = spawnSync(located, ['-I', '-c', 'import pty, sys; print(sys.version_info[0])'], { encoding: 'utf8', timeout: 10_000 })
    if (probe.status === 0 && probe.stdout.trim() === '3') return located
  }
  return null
}

/**
 * Runs the part of a check that executes generated shell code, or logs a skip
 * when there is no POSIX shell (Windows). Every such skip goes through here so
 * it is visible in the output.
 */
export function withPosixShell(label, callback) {
  if (!POSIX_SHELL) {
    console.log('skip ' + label + ': needs a POSIX shell')
    return
  }
  callback()
}

/**
 * Removes `dir` on every exit: success, a skip, a failed assertion, or an
 * abort. A signal's default action skips the `exit` event, so SIGINT, SIGTERM
 * and SIGHUP leave through process.exit with the usual 128 + signal status.
 */
export function removeOnExit(dir) {
  process.on('exit', () => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // best effort: a file still held open on Windows stays for the OS to clean
    }
  })
  for (const [signal, status] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.once(signal, () => process.exit(status))
  }
}

/**
 * Runs `callback` with `home` as the home directory. `os.homedir()` reads
 * `HOME` on macOS and Linux but `USERPROFILE` on Windows, so both are set and
 * restored; the host resolves `~`, `~/.ssh/config` and default clone roots
 * through `os.homedir()`.
 */
export async function withHome(home, callback) {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  try {
    if (os.homedir() !== home) throw new Error('os.homedir() did not follow the fake home: ' + os.homedir())
    return await callback()
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

/**
 * Whether this account may create directory symlinks. A standard Windows
 * account without Developer Mode or administrator rights gets EPERM, which is
 * an environment limit, not a defect in the code under test.
 */
export async function canSymlink(dir) {
  const target = path.join(dir, 'symlink-probe-target')
  const link = path.join(dir, 'symlink-probe-link')
  await fs.mkdir(target, { recursive: true })
  try {
    await fs.symlink(target, link, 'dir')
    return true
  } catch (error) {
    if (error && (error.code === 'EPERM' || error.code === 'EACCES')) return false
    throw error
  } finally {
    await fs.rm(link, { force: true }).catch(() => undefined)
    await fs.rm(target, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * `argv` of a host PowerShell probe (`powershell.exe -NoProfile
 * -NonInteractive -Command <script>`), run with the console's output set to
 * code page 437 first, as on an English Windows: the CI runner's is UTF-8,
 * which would hide output the probe leaves in the console's code page.
 */
export function onCodePage437(argv) {
  if (argv.length !== 5 || argv.slice(0, 4).join(' ') !== 'powershell.exe -NoProfile -NonInteractive -Command') throw new Error('not a PowerShell probe: ' + argv.slice(0, 4).join(' '))
  return [...argv.slice(0, 4), '[Console]::OutputEncoding=[Text.Encoding]::GetEncoding(437); ' + argv[4]]
}
