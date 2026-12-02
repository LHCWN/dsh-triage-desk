/**
 * The scripts the host sends to an SSH host as one `sh -c '…'` argument:
 * OpenSSH hands the command line to the remote user's login shell, which
 * may be fish. Each must reach sh as one word, unchanged, whether POSIX sh
 * or fish parses it. fish(1), "Quotes": inside single quotes `\\` and `\'`
 * are escapes (POSIX keeps both as written); outside quotes and inside
 * double quotes both shells drop the backslash before `\`, `"` and `$`.
 * dev/smoke-ssh.mjs runs the same scripts under a real fish where it is
 * installed.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { gitcodeLaunch } from '../forges/gitcode/launch.js'
import { FORGE_LAUNCH, sshAgentProbe, sshRepositoryScan } from '../launcher.js'

/**
 * One shell word as POSIX sh or fish reads it. Anything that would split it
 * into several words or expand (an unquoted blank or special character, `$`
 * or a backquote in double quotes) throws, as does an unterminated quote.
 */
function unquoteWord(word, { fish }) {
  let out = ''
  let at = 0
  const fail = (what) => { throw new Error(`${what} at ${at}: ${JSON.stringify(word.slice(Math.max(0, at - 20), at + 20))}`) }
  while (at < word.length) {
    const char = word[at]
    if (char === "'") {
      for (at += 1; word[at] !== "'"; at += 1) {
        if (at >= word.length) fail('unterminated single quote')
        if (fish && word[at] === '\\' && (word[at + 1] === "'" || word[at + 1] === '\\')) at += 1
        out += word[at]
      }
      at += 1
    } else if (char === '"') {
      for (at += 1; word[at] !== '"'; at += 1) {
        if (at >= word.length) fail('unterminated double quote')
        if (word[at] === '$' || word[at] === '`') fail('an expansion in double quotes')
        if (word[at] === '\\' && '"\\$'.includes(word[at + 1])) at += 1
        out += word[at]
      }
      at += 1
    } else if (char === '\\') {
      out += word[at + 1]
      at += 2
    } else if (/[\s$`;&|<>()*?[\]{}~#"]/.test(char)) {
      fail('an unquoted special character')
    } else {
      out += char
      at += 1
    }
  }
  return out
}

/** The script of an ssh argv's remote `sh -c` command, as POSIX sh gets it; it must be fish's too. */
function remoteScript(argv, label) {
  const command = argv.at(-1)
  assert.ok(command.startsWith('sh -c '), label)
  const word = command.slice('sh -c '.length)
  const posix = unquoteWord(word, { fish: false })
  assert.equal(unquoteWord(word, { fish: true }), posix, label + ': fish reads the script as POSIX sh does')
  return posix
}

const file = (name) => readFileSync(new URL('../launcher/' + name, import.meta.url), 'utf8')

test('the SSH repository scan reaches sh unchanged under a fish login shell', () => {
  const script = remoteScript(sshRepositoryScan({ alias: 'build', folders: ['~/src', "/srv/o'neil"] }), 'repository scan')
  assert.ok(script.includes(file('ssh-repositories.sh')), 'the scan script as written, with its "\\\\" awk escape')
  assert.ok(script.endsWith("scan_repositories '~/src' '/srv/o'\\''neil'"), script.slice(-80))
})

test('the SSH host check reaches sh unchanged under a fish login shell, with and without the forges\' credential lines', () => {
  const plain = remoteScript(sshAgentProbe('build'), 'host check')
  assert.ok(plain.includes(file('ssh-environment.sh')), 'the PATH probe as written')
  const checked = remoteScript(sshAgentProbe('build', FORGE_LAUNCH), 'host check with credentials')
  for (const line of gitcodeLaunch.credentialCheck()) assert.ok(checked.includes(line), 'the GitCode line as written: ' + line)
})
