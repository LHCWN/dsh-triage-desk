/**
 * Triage Desk — how a login-shell probe runs on macOS and Linux, shared by
 * the host's probes (the GitCode credential lookup, `./gitcode/credential.js`,
 * and agent detection, `launcher/executable-probe.js`) and the GitCode lookup
 * in launcher scripts (`./gitcode/launch-credential.sh`).
 *
 * A probe is an interactive login shell (`bash` or `zsh +m -lic`) or a login
 * shell (`-lc`) that may get stuck in its rc files, and in a terminal an
 * interactive one can take the terminal or stop on it. Verified with bash
 * 5.3 in a pty: `bash +m -lic`, in the terminal's foreground process group,
 * moved to a group of its own and took the terminal (the job-control setup
 * of an interactive bash runs before `+m` applies), and gave it back only on
 * a clean exit; in a background group (GNU and uutils timeout(1) put their
 * command in one) it sent SIGTTIN to its group and stopped, with uutils
 * timeout 0.10 too, so the launch waited forever. So the probe runs:
 * - under setsid(1) where it exists (util-linux, busybox): a new session
 *   without a controlling terminal, where bash and zsh can open no terminal
 *   (bash then says "no job control in this shell"). setsid(1) forks only
 *   when its caller leads a process group; a command started with `&` by a
 *   shell without job control (a script, or `$(…)`) does not, so the probe
 *   keeps the PID `$!` names. macOS has no setsid(1); there the probe is zsh,
 *   whose `+m` keeps it in the caller's group, off the terminal (zsh 5.9);
 *   on an SSH host, whose login shell may be bash, scripts that set
 *   `td_probe_perl_setsid=yes` (`launcher/ssh-environment.sh`) get perl's
 *   `POSIX::setsid` instead where setsid(1) is missing (macOS, the BSDs):
 *   the same session without a terminal, entered before perl execs the
 *   probe, which keeps perl's PID (perlfunc `exec`, POSIX(3pm) `setsid`);
 *   a perl without POSIX.pm (packaged apart on some systems) still runs it;
 * - with a watchdog: after the limit, the probe and everything it started
 *   are paused and killed (`td_probe_kill_tree`, from POSIX
 *   `ps -A -o pid= -o ppid=`, which procps, macOS and busybox 1.37 accept),
 *   then the probe's process group, the session setsid(1) made, which also
 *   stops a command an rc file left where ps is missing (dash's kill needs
 *   `--` before the group, busybox's refuses it, so both are tried). The
 *   watchdog ignores SIGHUP, and SIGTERM once the limit is reached, so it
 *   finishes even while the runner cancels it; when the probe ends first it
 *   is stopped with its `sleep`;
 * - when the probe ends, its process group is killed too: a command an rc
 *   file started in the background would keep the output pipe open;
 * - when the runner itself gets SIGTERM, SIGHUP or SIGINT (the host stopping
 *   it, the terminal closing), it stops the probe first.
 *   An interactive bash or zsh ignores SIGTERM (bash(1), zshmisc(1)), so
 *   the watchdog sends SIGKILL.
 * timeout(1) is not used: no form of it keeps the probe off the terminal and
 * still stops what the probe started.
 *
 * Portable to sh, dash, bash, ksh and zsh (no arrays, no `local`) and safe
 * under `set -eu`. dev/smoke-gitcode-launch.mjs runs it under each shell
 * found, in a pty, with GNU-style and BSD-style timeout(1) on PATH.
 */

/** The runner's shell functions: `td_probe_run <seconds> <argv…>` returns the probe's status. */
export const LOGIN_PROBE_RUNNER = Object.freeze([
  'td_probe_run() {',
  '  td_probe_limit=$1',
  '  shift',
  '  if command -v setsid >/dev/null 2>&1; then setsid "$@" &',
  '  elif [ "${td_probe_perl_setsid-}" = yes ] && command -v perl >/dev/null 2>&1; then',
  "    perl -e 'eval { require POSIX; POSIX::setsid() }; exec { $ARGV[0] } @ARGV or exit 127' -- \"$@\" &",
  '  else "$@" & fi',
  '  td_probe_pid=$!',
  '  {',
  '    trap "" HUP',
  '    td_probe_sleep=',
  '    trap \'kill $td_probe_sleep 2>/dev/null; exit\' TERM',
  '    sleep "$td_probe_limit" &',
  '    td_probe_sleep=$!',
  '    wait "$td_probe_sleep"',
  '    trap "" TERM',
  '    td_probe_stop "$td_probe_pid"',
  '  } </dev/null >/dev/null 2>&1 &',
  '  td_probe_watch=$!',
  '  trap \'kill "$td_probe_watch" 2>/dev/null; td_probe_stop "$td_probe_pid"; exit 143\' TERM HUP INT',
  '  td_probe_status=0',
  '  wait "$td_probe_pid" 2>/dev/null || td_probe_status=$?',
  '  trap - TERM HUP INT',
  '  kill "$td_probe_watch" 2>/dev/null || :',
  '  td_probe_stop_group "$td_probe_pid"',
  '  return "$td_probe_status"',
  '}',
  'td_probe_stop() {',
  '  td_probe_kill_tree "$1"',
  '  td_probe_stop_group "$1"',
  '}',
  'td_probe_stop_group() {',
  '  kill -s KILL -- "-$1" 2>/dev/null || kill -s KILL "-$1" 2>/dev/null || :',
  '}',
  'td_probe_kill_tree() {',
  '  kill -s STOP "$1" 2>/dev/null || return 0',
  "  ps -A -o pid= -o ppid= 2>/dev/null | awk -v parent=\"$1\" '$2 == parent { print $1 }' | while read -r td_probe_child; do",
  '    td_probe_kill_tree "$td_probe_child"',
  '  done',
  '  kill -s KILL "$1" 2>/dev/null || :',
  '}',
])

/** The runner as a `/bin/sh -c` script: `td_probe_run` with the script's arguments. */
const RUNNER_SCRIPT = [...LOGIN_PROBE_RUNNER, 'td_probe_run "$@"'].join('\n')
/** How long the host waits past a probe's own limit before it stops the runner itself. */
const HOST_GRACE_MS = 2000

/**
 * A host probe `argv` (a login shell and its arguments) run through the
 * runner by `/bin/sh`, stopped after `timeoutMs`; the host's own timer gets
 * `timeoutMs` plus a grace, so the runner stops the probe first.
 * @returns {{ argv: string[], timeoutMs: number }}
 */
export function loginProbe(argv, timeoutMs) {
  return { argv: ['/bin/sh', '-c', RUNNER_SCRIPT, 'sh', String(Math.max(1, Math.ceil(timeoutMs / 1000))), ...argv], timeoutMs: timeoutMs + HOST_GRACE_MS }
}
