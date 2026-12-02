# Triage Desk: the GitCode credential of the machine an agent runs on, for a
# launcher script (local macOS/Linux, or an SSH host). It follows the host's
# lookup (forges/gitcode/credential.js): GC_TOKEN, GITCODE_TOKEN and
# ATOMGIT_TOKEN in this environment, then in the login shell's, then the gc
# login file (auth.json in GC_CONFIG_DIR or ~/.config/gc, the token of the
# host's active user); a GC_HOST other than gitcode.com or atomgit.com takes
# its token from the login file only. Without a token it accepts, the agent
# gets neither GITCODE_TOKEN nor GC_TOKEN. The token goes from the probe's stdout
# and the login file into this shell's memory and out through awk's stdout,
# never into a command argument, a file or the terminal.
#
# Portable to sh, dash, bash, ksh and zsh (no arrays, no `local`, no reliance
# on word splitting) and to POSIX awk (mawk, gawk, BWK awk, busybox: no
# gensub, no interval expressions, no arrays of arrays); safe under `set -eu`.
# dev/smoke-gitcode-launch.mjs runs it under every shell and awk it finds.
#
# Before it, from launch-credential.js: td_gc_where (where the notice says
# no token was found), and from credential.js td_gc_vars (every variable, in
# the probe's field order), td_gc_tokens (how many of them are tokens),
# td_gc_public (the public hosts), td_gc_marker, td_gc_printf (the probe) and
# td_gc_timeout (how long the probe may take, in seconds).

td_gc_awk='
function trim(v) { gsub(/^[ \t\r\n]+|[ \t\r\n]+$/, "", v); return v }
function ispublic(h,   i) { for (i in pub) if (pub[i] == h) return 1; return 0 }
# normalizeHost in credential.js: "" when the value is no host name; the port is read as a
# number, and port 443 is left out.
function normhost(v,   port) {
  v = tolower(trim(v)); sub(/^https?:\/\//, "", v); sub(/\/+$/, "", v); sub(/^www\./, "", v)
  port = ""
  if (match(v, /:[0-9]+$/)) { port = substr(v, RSTART); v = substr(v, 1, RSTART - 1); if (length(port) > 6) return "" }
  if (v !~ /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/) return ""
  while (port ~ /^:0[0-9]/) port = ":" substr(port, 3)
  return port == ":443" ? v : v port
}
function first(name) { return env[name] != "" ? env[name] : shell[name] }
# One JSON string at s[p] (a double quote); p moves past it. bs is a backslash.
function jstr(   c, out) {
  out = ""; p++
  while (p <= n) {
    c = substr(s, p, 1)
    if (c == bs) {
      c = substr(s, p + 1, 1); p += 2
      if (c == "n") out = out "\n"; else if (c == "t") out = out "\t"; else if (c == "r") out = out "\r"
      else if (c == "u") { out = out bs "u" substr(s, p, 4); p += 4 }
      else if (c != "b" && c != "f") out = out c
      continue
    }
    if (c == "\"") { p++; return out }
    out = out c; p++
  }
  return out
}
# Walks the login file, keeping hosts.<h>.active_user and hosts.<h>.users.<u>.token.
function walk(   c, d, v) {
  d = 0
  while (p <= n) {
    c = substr(s, p, 1)
    if (c == "{" || c == "[") { d++; obj[d] = (c == "{"); key[d] = ""; want[d] = obj[d]; p++ }
    else if (c == "}" || c == "]") { d--; p++ }
    else if (c == ",") { if (obj[d]) want[d] = 1; p++ }
    else if (c == ":") { want[d] = 0; p++ }
    else if (c == "\"") {
      v = jstr()
      if (obj[d] && want[d]) { key[d] = v; if (d == 2 && key[1] == "hosts") seen[v] = 1 }
      else if (d == 3 && key[1] == "hosts" && key[3] == "active_user") active[key[2]] = v
      else if (d == 5 && key[1] == "hosts" && key[3] == "users" && key[5] == "token") tok[key[2], key[4]] = v
    }
    else p++
  }
}
BEGIN {
  # A backslash without writing two: the SSH host check reaches the host as
  # a single-quoted argument its login shell parses, and fish turns two
  # backslashes in single quotes into one.
  bs = sprintf("%c", 92)
  FS = "\t"
  count = split(vars, names, " "); split(public, pub, " ")
  for (i = 1; i <= count; i++) env[names[i]] = trim(ENVIRON[names[i]])
}
!probed { for (i = 1; i <= NF; i++) if ($i == marker && NF - i >= count) { for (j = 1; j <= count; j++) shell[names[j]] = trim($(i + j)); probed = 1; break } }
END {
  host = first("GC_HOST")
  host = host == "" ? pub[1] : normhost(host)
  if (host == "") { print "none"; exit }
  if (ispublic(host)) {
    for (l = 1; l <= 2; l++) for (j = 1; j <= tokens; j++) {
      v = l == 1 ? env[names[j]] : shell[names[j]]
      if (v != "") { print names[j] " (" (l == 1 ? "environment" : "login shell") ")"; print v; exit }
    }
  }
  dir = first("GC_CONFIG_DIR"); if (dir == "") dir = ENVIRON["HOME"] "/.config/gc"
  f = dir "/auth.json"; s = ""
  while ((getline line < f) > 0) s = s line "\n"
  close(f)
  n = length(s); p = 1; walk()
  # loginFileToken in credential.js: a login saved for host:443 belongs to the host, and a public
  # host without a login reads the login of the other public host. No apostrophe in this
  # program: the shell holds it in single quotes.
  other = host == pub[1] ? pub[2] : host == pub[2] ? pub[1] : ""
  port443 = host ":443"
  entry = (host in seen) ? host : (port443 in seen) ? port443 : (other != "" && (other in seen)) ? other : ""
  v = entry == "" || !(entry in active) ? "" : trim(tok[entry, active[entry]])
  if (v == "") { print "none"; exit }
  if (!ispublic(host)) { print "self-hosted " host; exit }
  print "the gc login"; print v
}'

# Runs a command for at most td_gc_timeout seconds (one more to die), so a
# login shell stuck in its rc files can't hold a launch or the SSH host check
# up. GNU and uutils timeout(1) send SIGTERM to the command's PID and its
# process group, which stops a command an rc file started (it would keep the
# output pipe open), then SIGKILL a second later (`-k 1`): an interactive
# bash or zsh (the -lic probe) ignores SIGTERM (bash(1), zshmisc(1)). GNU
# signals the PID "in case it has itself become group leader" (cleanup() in
# coreutils' timeout.c); uutils 0.10 was measured doing the same. Any other
# timeout(1) is not used, its behaviour not being verified here: the review
# in issue 137 reports that macOS's signals only its own group, which a zsh
# with job control leaves, and busybox's may lack -k. Without one, a
# watchdog kills the shell and everything it started (td_gc_kill_tree).
# dev/smoke-gitcode-launch.mjs checks each case, with a BSD-style timeout(1).
td_gc_run() {
  case $(timeout --version 2>/dev/null) in
    *'(GNU coreutils)'*|*'(uutils coreutils)'*)
      if timeout -k 1 1 true 2>/dev/null; then
        timeout -k 1 "$td_gc_timeout" "$@"
        return
      fi ;;
  esac
  "$@" &
  td_gc_pid=$!
  { sleep "$td_gc_timeout"; td_gc_kill_tree "$td_gc_pid"; } </dev/null >/dev/null 2>&1 &
  td_gc_watch=$!
  wait "$td_gc_pid" 2>/dev/null || :
  kill "$td_gc_watch" 2>/dev/null || :
}

# Kills process $1 and every process it started, however deep: each is
# paused first so it starts nothing more, then its children (from POSIX
# `ps -A -o pid= -o ppid=`, which procps, macOS and busybox 1.37 accept)
# get the same, then it is killed. Where ps can't list them, only the
# shell is killed and a command it started may hold the launch until it ends.
td_gc_kill_tree() {
  kill -s STOP "$1" 2>/dev/null || return 0
  ps -A -o pid= -o ppid= 2>/dev/null | awk -v parent="$1" '$2 == parent { print $1 }' | while read -r td_gc_child; do
    td_gc_kill_tree "$td_gc_child"
  done
  kill -s KILL "$1" 2>/dev/null || :
}

# Sets td_gc_source (where the token came from, "none", or "self-hosted
# <host>") and td_gc_token.
td_gitcode_credential() {
  # loginShellFor in host/processes.js: zsh on macOS, else a POSIX-family
  # $SHELL, else /bin/sh. It runs on the target machine, so an SSH host that
  # is a Mac gets zsh too.
  td_gc_shell=/bin/sh
  if [ "$(uname -s 2>/dev/null)" = Darwin ]; then
    td_gc_shell=/bin/zsh
  else
    case ${SHELL-} in /*) case ${SHELL##*/} in sh|bash|zsh|ksh|dash|ash) td_gc_shell=$SHELL ;; esac ;; esac
  fi
  # zsh and bash read their rc files only as interactive shells (-lic, with
  # `builtin` against an rc-file alias), others their profile as login shells.
  # +m keeps job control off: otherwise an interactive zsh that can open the
  # terminal moves to a process group of its own and takes the terminal,
  # which it hands back on exit to the group it started in (timeout(1)'s,
  # gone by then) or never, when it is killed, and the agent would start in
  # the background. Measured with zsh 5.9 in a pty: with +m it stays in the
  # launcher's group and leaves the terminal alone, and still reads .zshrc.
  # bash keeps job control off here anyway, its stderr being no terminal.
  case ${td_gc_shell##*/} in
    bash|zsh) td_gc_probe=$(td_gc_run "$td_gc_shell" +m -lic "builtin $td_gc_printf" </dev/null 2>/dev/null) || td_gc_probe= ;;
    *) td_gc_probe=$(td_gc_run "$td_gc_shell" -lc "$td_gc_printf" </dev/null 2>/dev/null) || td_gc_probe= ;;
  esac
  td_gc_found=$(printf '%s\n' "$td_gc_probe" | awk -v vars="$td_gc_vars" -v tokens="$td_gc_tokens" -v public="$td_gc_public" -v marker="$td_gc_marker" "$td_gc_awk") || td_gc_found=none
  td_gc_source=$(printf '%s\n' "$td_gc_found" | sed -n 1p)
  td_gc_token=$(printf '%s\n' "$td_gc_found" | sed -n 2p)
  td_gc_probe=
  td_gc_found=
}

# Exports the token as GITCODE_TOKEN for the agent, or says why there is none.
# Without one, GITCODE_TOKEN and GC_TOKEN are unset: the prompts read them,
# and here they hold no token the lookup accepts (a self-hosted host's, or
# none at all), so the agent can't send them to api.gitcode.com.
td_gitcode_export() {
  td_gitcode_credential
  case $td_gc_source in
    none|''|self-hosted\ *) unset GITCODE_TOKEN GC_TOKEN ;;
  esac
  case $td_gc_source in
    none|'')
      printf 'Triage Desk: no GitCode token found on %s (GC_TOKEN, GITCODE_TOKEN, ATOMGIT_TOKEN or a gc login), so the agent cannot call the GitCode API. Set one, then launch again.\n' "${td_gc_where-this computer}" ;;
    self-hosted\ *)
      printf 'Triage Desk: GC_HOST names a self-hosted GitCode (%s); its token is not given to the agent, whose commands call api.gitcode.com.\n' "${td_gc_source#self-hosted }" ;;
    *)
      GITCODE_TOKEN=$td_gc_token
      export GITCODE_TOKEN
      printf 'Triage Desk: the agent gets the GitCode token from %s as GITCODE_TOKEN.\n' "$td_gc_source" ;;
  esac
  td_gc_token=
}

# Prints whether a credential the agent would get is present, never its value.
td_gitcode_report() {
  td_gitcode_credential
  case $td_gc_source in
    none|''|self-hosted\ *) printf '__td_credential__gitcode\tmissing\n' ;;
    *) printf '__td_credential__gitcode\tpresent\n' ;;
  esac
  td_gc_token=
}
