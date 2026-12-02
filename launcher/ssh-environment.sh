# Run the same lookup in the settings probe and in the launch directory. A tty
# alone does not load interactive rc files. Bash can configure different paths
# in .bashrc and .bash_profile, so also consult the login environment.
user_shell=${SHELL:-/bin/sh}
# Print the exported PATH in a POSIX child, even when the parent shell is fish.
probe_script="sh -c 'printf \"__td_path__%s\\n\" \"\$PATH\"'"
case "${user_shell##*/}" in
  bash|zsh)
    probe_script="$probe_script
for name in $agent_names; do
  if alias \"\$name\" >/dev/null 2>&1 || typeset -f \"\$name\" >/dev/null 2>&1; then printf '__td_shortcut__%s\\n' \"\$name\"; fi
done" ;;
  fish)
    probe_script="$probe_script
for name in $agent_names
  if functions -q \$name; printf '__td_shortcut__%s\\n' \$name; end
end" ;;
esac
# The probes run through td_probe_run (forges/login-probe.js, before this
# file), stopped at td_profile_limit seconds: a profile that hangs or waits
# for input cannot hold the launch or the host check. Under `ssh -tt` an
# interactive bash takes the terminal and keeps it when it is killed, so a
# probe must have no controlling terminal: the runner uses setsid(1) where the
# host has it (util-linux, busybox); elsewhere (macOS, the BSDs) perl's
# POSIX::setsid detaches it the same way, before it execs the shell with the
# same PID. With neither, a bash stopped at the limit can leave the terminal
# unusable (zsh's +m keeps it off the terminal). Output goes to a file (a pipe
# only without mktemp), so a command an rc file left running, which the
# runner stops only with ps(1) or a session of its own, holds nothing open.
# A probe stopped at the limit (status above 128) contributes nothing and the
# login probe is skipped, since both read the same rc files: agents are then
# looked up on the PATH this script started with.
interactive_env=
login_env=
case "${user_shell##*/}" in bash|zsh) job_control=+m ;; *) job_control= ;; esac
detach=
if ! command -v setsid >/dev/null 2>&1 && command -v perl >/dev/null 2>&1; then detach=perl_setsid; fi
# Run by td_probe_run in a background subshell, which exec turns into the probe.
perl_setsid() {
  exec perl -e 'use POSIX (); POSIX::setsid(); exec { $ARGV[0] } @ARGV or exit 127' -- "$@"
}
profile_output=$(mktemp 2>/dev/null) || profile_output=
probe_profile() {
  profile_status=0
  td_probe_run "$td_profile_limit" $detach "$user_shell" $job_control "$1" "$probe_script" </dev/null >"${profile_output:-/dev/stdout}" 2>/dev/null || profile_status=$?
  if [ "$profile_status" -gt 128 ]; then
    printf 'The shell profile on %s did not finish within %s s; looking for agents without it.\n' "${server:-this host}" "$td_profile_limit" >&2
    return 1
  fi
  [ -z "$profile_output" ] || cat "$profile_output"
}
if interactive_env=$(probe_profile -ic); then login_env=$(probe_profile -lic) || login_env=; else interactive_env=; fi
[ -z "$profile_output" ] || rm -f "$profile_output"
for profile in "$login_env" "$interactive_env"; do
  extra=$(printf '%s\n' "$profile" | awk '/^__td_path__/ {sub(/^__td_path__/, ""); value=$0} END {print value}')
  if [ -n "$extra" ]; then PATH="$extra:$PATH"; fi
done
export PATH

agent_executable() {
  program=$(command -v "$1" 2>/dev/null) || return 1
  case "$program" in
    */*) [ -f "$program" ] && [ -x "$program" ] ;;
    *) return 1 ;;
  esac
}

# Names originate in the preset catalog. Shortcuts must run in the same shell
# mode that defined them. Never interpolate the draft into its command string.
agent_available() {
  agent_executable "$1" && return 0
  marker="__td_shortcut__$1"
  case "
$interactive_env
" in *"
$marker
"*) shortcut_mode=-ic; return 0 ;; esac
  case "
$login_env
" in *"
$marker
"*) shortcut_mode=-lic; return 0 ;; esac
  return 1
}
