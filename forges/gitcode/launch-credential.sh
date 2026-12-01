# Triage Desk: the GitCode credential of the machine an agent runs on, for a
# launcher script (local macOS/Linux, or an SSH host). It follows the host's
# lookup (forges/gitcode/credential.js): GC_TOKEN, GITCODE_TOKEN and
# ATOMGIT_TOKEN in this environment, then in the login shell's, then the gc
# login file (auth.json in GC_CONFIG_DIR or ~/.config/gc, the token of the
# host's active user); a GC_HOST other than gitcode.com or atomgit.com takes
# its token from the login file only. The token goes from the probe's stdout
# and the login file into this shell's memory and out through awk's stdout,
# never into a command argument, a file or the terminal.
#
# Portable to sh, dash, bash, ksh and zsh (no arrays, no `local`, no reliance
# on word splitting) and to POSIX awk (mawk, gawk, BWK awk, busybox: no
# gensub, no interval expressions, no arrays of arrays); safe under `set -eu`.
# dev/smoke-gitcode-launch.mjs runs it under every shell and awk it finds.
#
# Before it: td_gc_where (where the notice says no token was found) and, on
# macOS, td_gc_login_shell=/bin/zsh, the shell the host probes there.

td_gc_awk='
function trim(v) { gsub(/^[ \t\r\n]+|[ \t\r\n]+$/, "", v); return v }
# normalizeHost in credential.js: "" when the value is no host name.
function normhost(v,   port) {
  v = tolower(trim(v)); sub(/^https?:\/\//, "", v); sub(/\/+$/, "", v); sub(/^www\./, "", v)
  port = ""
  if (match(v, /:[0-9]+$/)) { port = substr(v, RSTART); v = substr(v, 1, RSTART - 1); if (length(port) > 6) return "" }
  if (v !~ /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/) return ""
  return v port
}
function first(name) { return env[name] != "" ? env[name] : shell[name] }
# One JSON string at s[p] (a double quote); p moves past it.
function jstr(   c, out) {
  out = ""; p++
  while (p <= n) {
    c = substr(s, p, 1)
    if (c == "\\") {
      c = substr(s, p + 1, 1); p += 2
      if (c == "n") out = out "\n"; else if (c == "t") out = out "\t"; else if (c == "r") out = out "\r"
      else if (c == "u") { out = out "\\u" substr(s, p, 4); p += 4 }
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
  FS = "\t"
  split("GC_TOKEN GITCODE_TOKEN ATOMGIT_TOKEN GC_HOST GC_CONFIG_DIR", names, " ")
  for (i = 1; i <= 5; i++) env[names[i]] = trim(ENVIRON[names[i]])
}
!probed { for (i = 1; i <= NF; i++) if ($i == "__td_gc__" && NF - i >= 5) { for (j = 1; j <= 5; j++) shell[names[j]] = trim($(i + j)); probed = 1; break } }
END {
  host = first("GC_HOST")
  host = host == "" ? "gitcode.com" : normhost(host)
  if (host == "") { print "none"; exit }
  if (host == "gitcode.com" || host == "atomgit.com") {
    for (l = 1; l <= 2; l++) for (j = 1; j <= 3; j++) {
      v = l == 1 ? env[names[j]] : shell[names[j]]
      if (v != "") { print names[j] " (" (l == 1 ? "environment" : "login shell") ")"; print v; exit }
    }
  }
  dir = first("GC_CONFIG_DIR"); if (dir == "") dir = ENVIRON["HOME"] "/.config/gc"
  f = dir "/auth.json"; s = ""
  while ((getline line < f) > 0) s = s line "\n"
  close(f)
  n = length(s); p = 1; walk()
  entry = (host in seen) ? host : (host == "gitcode.com" && ("atomgit.com" in seen)) ? "atomgit.com" : ""
  v = entry == "" || !(entry in active) ? "" : trim(tok[entry, active[entry]])
  if (v == "") { print "none"; exit }
  if (host != "gitcode.com" && host != "atomgit.com") { print "self-hosted " host; exit }
  print "the gc login"; print v
}'

# Sets td_gc_source (where the token came from, "none", or "self-hosted
# <host>") and td_gc_token.
td_gitcode_credential() {
  td_gc_shell=${td_gc_login_shell-}
  if [ -z "$td_gc_shell" ]; then
    # loginShellFor in host/processes.js: a POSIX-family $SHELL, else /bin/sh.
    td_gc_shell=/bin/sh
    case ${SHELL-} in /*) case ${SHELL##*/} in sh|bash|zsh|ksh|dash|ash) td_gc_shell=$SHELL ;; esac ;; esac
  fi
  td_gc_printf='printf "__td_gc__\t%s\t%s\t%s\t%s\t%s\n" "${GC_TOKEN-}" "${GITCODE_TOKEN-}" "${ATOMGIT_TOKEN-}" "${GC_HOST-}" "${GC_CONFIG_DIR-}"'
  # zsh and bash read their rc files only as interactive shells (-lic, with
  # `builtin` against an rc-file alias), others their profile as login shells.
  case ${td_gc_shell##*/} in
    bash|zsh) td_gc_probe=$("$td_gc_shell" -lic "builtin $td_gc_printf" </dev/null 2>/dev/null) || td_gc_probe= ;;
    *) td_gc_probe=$("$td_gc_shell" -lc "$td_gc_printf" </dev/null 2>/dev/null) || td_gc_probe= ;;
  esac
  td_gc_found=$(printf '%s\n' "$td_gc_probe" | awk "$td_gc_awk") || td_gc_found=none
  td_gc_source=$(printf '%s\n' "$td_gc_found" | sed -n 1p)
  td_gc_token=$(printf '%s\n' "$td_gc_found" | sed -n 2p)
  td_gc_probe=
  td_gc_found=
}

# Exports the token as GITCODE_TOKEN for the agent, or says why there is none.
td_gitcode_export() {
  td_gitcode_credential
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
