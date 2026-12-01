/**
 * Windows quoting on any OS: what PowerShell 5.1 and cmd.exe would parse out
 * of the values the launcher writes into scripts and command lines. The same
 * values run through the real PowerShell 5.1 in dev/smoke-windows.mjs.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { launchErrorStatus } from '../host/errors.js'
import { createProcesses } from '../host/processes.js'
import {
  buildWindowsClipboardLauncherScript,
  buildWindowsDraftLauncherScript,
  buildWindowsLoginLauncherScript,
  buildWindowsPasteLauncherScript,
  buildWindowsShellLauncherScript,
  openTerminalPlan,
  windowsQuote,
} from '../launcher.js'
import { SINGLE_QUOTES, breakout, recordingSubprocess } from './fixtures/windows-quotes.js'
import { launchFor } from './helpers/launch.js'

const isSingleQuote = (char) => SINGLE_QUOTES.includes(char)
const codePoint = (char) => 'U+' + char.codePointAt(0).toString(16).toUpperCase()

/**
 * Splits one PowerShell line into `{ code, literals }` the way the tokenizer
 * reads single-quoted strings (tokenizer.cs ScanStringLiteral): a string
 * starts at any single quote, two quotes in a row are one literal quote, and
 * any other quote ends it. `code` is the text outside single-quoted strings.
 */
function psSingleQuoted(line) {
  let code = ''
  const literals = []
  for (let index = 0; index < line.length; index += 1) {
    if (!isSingleQuote(line[index])) {
      code += line[index]
      continue
    }
    let literal = ''
    for (index += 1; index < line.length; index += 1) {
      if (isSingleQuote(line[index])) {
        if (!isSingleQuote(line[index + 1] ?? '')) break
        index += 1
      }
      literal += line[index]
    }
    assert.ok(index < line.length, 'unterminated string in ' + JSON.stringify(line))
    code += "''"
    literals.push(literal)
  }
  return { code, literals }
}

/** The script's lines plus those of its `-EncodedCommand` payloads. */
function scriptLines(script) {
  const lines = script.split('\n')
  for (const [, payload] of script.matchAll(/-EncodedCommand ' \+ '([A-Za-z0-9+/=]+)'/g)) {
    lines.push(...Buffer.from(payload, 'base64').toString('utf16le').split('\n'))
  }
  return lines
}

/** Asserts that `value` reaches the script only inside single-quoted literals. */
function assertLiteral(script, value, where) {
  let seen = 0
  for (const line of scriptLines(script)) {
    const { code, literals } = psSingleQuoted(line)
    assert.doesNotMatch(code, /New-Item/, where + ': the value ran as code in ' + JSON.stringify(line))
    seen += literals.filter((literal) => literal.includes(value)).length
  }
  assert.ok(seen > 0, where + ': the value is in the script')
}

test('windowsQuote doubles every character PowerShell reads as a single quote', () => {
  assert.equal(windowsQuote('plain'), "'plain'")
  assert.equal(windowsQuote("O'Brien"), "'O''Brien'")
  assert.equal(windowsQuote('C:\\Users\\O\u2019Brien'), "'C:\\Users\\O\u2019\u2019Brien'")
  for (const quote of SINGLE_QUOTES) {
    assert.equal(windowsQuote('a' + quote + 'b'), "'a" + quote + quote + "b'", codePoint(quote))
  }
  // Double quotes of any kind are literal inside a single-quoted string.
  assert.equal(windowsQuote('a"\u201C\u201D\u201Eb'), "'a\"\u201C\u201D\u201Eb'")
})

test('every Windows launcher keeps a path, title or executable with any single quote inside one literal', () => {
  for (const quote of SINGLE_QUOTES) {
    const value = breakout(quote)
    const dir = 'C:\\Users\\' + value
    const exe = dir + '\\agent.exe'
    const cases = {
      'shell cwd': buildWindowsShellLauncherScript({ cwd: dir }),
      'draft cwd, title, prompt file and executable': buildWindowsDraftLauncherScript({
        cwd: dir, title: value, agentCommand: '"' + exe + '" --yes {prompt}', promptFile: dir + '\\prompt.txt', draftFlag: '--prefill',
      }),
      'clipboard cwd, title and executable': buildWindowsClipboardLauncherScript({ cwd: dir, title: value, bareCommand: '"' + exe + '" --yes' }),
      // An empty argument passes only through `--%`, after the quoted executable.
      'clipboard executable before --%': buildWindowsClipboardLauncherScript({ cwd: 'C:\\w', title: 't', bareCommand: '"' + exe + '" --model ""' }),
      'paste cwd, title, files and executable': buildWindowsPasteLauncherScript({
        cwd: dir, title: value, bareCommand: '"' + exe + '" --yes', wrapperFile: dir + '\\paste-host.cs', promptFile: dir + '\\prompt.txt',
      }),
      'login cwd and gh path': buildWindowsLoginLauncherScript({ cwd: dir, ghCommand: dir + '\\gh.exe' }),
    }
    for (const [where, script] of Object.entries(cases)) assertLiteral(script, value, where + ' ' + codePoint(quote))
  }
})

/**
 * The text PowerShell hands the program after `--%` on this line: up to a
 * `|` outside double quotes, where any of `"` and U+201C–U+201E toggles them
 * (tokenizer.cs GetVerbatimCommandArgument, CharTraits.cs IsDoubleQuote).
 */
function psVerbatimTail(line) {
  const start = line.indexOf(' --% ') + 5
  let inQuotes = false
  for (let index = start; index < line.length; index += 1) {
    if (/["\u201C-\u201E]/.test(line[index])) inQuotes = !inQuotes
    else if (line[index] === '|' && !inQuotes) return line.slice(start, index)
  }
  return line.slice(start)
}

test('a static argument with | stays on the --% line, and one PowerShell would cut is refused', () => {
  const verbatimLine = (script) => script.split('\n').find((line) => line.includes(' --% '))
  const clipboard = (bareCommand) => buildWindowsClipboardLauncherScript({ cwd: 'C:\\w', title: 't', bareCommand })
  const draft = (agentCommand) => buildWindowsDraftLauncherScript({ cwd: 'C:\\w', title: 't', agentCommand, promptFile: 'C:\\p.txt', draftFlag: '--prefill' })
  // An empty argument sends the whole line through `--%`.
  const line = verbatimLine(clipboard('"C:\\a.exe" --model "" --pipe "a|b" --yes'))
  assert.equal(psVerbatimTail(line), '--model "" --pipe "a|b" --yes')
  const draftLine = verbatimLine(draft('"C:\\a.exe" --model "" --pipe "a|b" {prompt}'))
  assert.equal(psVerbatimTail(draftLine), '--model "" --pipe "a|b" --prefill %TD_PROMPT_ARG%')
  // A typographic double quote already keeps the `|` inside PowerShell's quotes;
  // added quotes would move it out again.
  const typographic = verbatimLine(clipboard('"C:\\a.exe" --sep \u201Ca|b --model ""'))
  assert.equal(psVerbatimTail(typographic), '--sep \u201Ca|b --model ""')
  // The quote count runs on across arguments: after an unpaired U+201C a bare `|` is inside.
  assert.equal(psVerbatimTail(verbatimLine(clipboard('"C:\\a.exe" \u201Cx a|b --model ""'))), '\u201Cx a|b --model ""')
  // An argument whose own quotes leave the `|` outside cannot be passed; the
  // refusal doesn't repeat the command, which may hold a secret.
  const refused = (error) => /cannot pass/.test(error.message) && !error.message.includes('sk-secret')
  const arg = '"say \\"a|b\\""'
  assert.throws(() => clipboard('"C:\\a.exe" --key sk-secret --model "" ' + arg), refused)
  assert.throws(() => draft('"C:\\a.exe" --key sk-secret --model "" ' + arg + ' {prompt}'), refused)
})

test('a draft whose arguments PowerShell passes natively builds, and says so if its prompt needs --%', () => {
  const script = buildWindowsDraftLauncherScript({
    cwd: 'C:\\w', title: 't', agentCommand: '"C:\\a.exe" --settings "{\\"k\\":\\"a|b\\"}" {prompt}', promptFile: 'C:\\p.txt', draftFlag: '--prefill',
  })
  assert.equal(script.includes(' --% '), false)
  assert.match(script, /^ {2}& 'C:\\a\.exe' '--settings' '\{\\"k\\":\\"a\|b\\"\}' '--prefill' \$tdArg$/m)
  assert.match(script, /^} else \{\n {2}Write-Host 'Triage Desk: PowerShell 5\.1 cannot pass this prompt with the agent''s configured arguments\.[^\n]*'\n {2}\$global:LASTEXITCODE = 1\n\}$/m)
})

// A Windows user name may hold `&`, `^`, `%`, `!` and quotes, and the launcher
// script lives under its %TEMP%.
const CMD_HOSTILE = 'C:\\Users\\A&md,pwned^ %PATH% !OS! O\u2019Brien\'s\\AppData\\Local\\Temp\\triage-desk-x\\launch.ps1'

test('the PowerShell window opener keeps the script path away from cmd.exe and inside one literal', () => {
  const plan = openTerminalPlan('win32', { scriptPath: CMD_HOSTILE, title: 'a;b', wt: '' })
  assert.equal(plan.variant, 'window')
  assert.deepEqual(plan.argv.slice(0, -1), ['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand'])
  const payload = plan.argv.at(-1)
  assert.match(payload, /^[A-Za-z0-9+/=]+$/, 'the payload has nothing a command line parses')
  const script = Buffer.from(payload, 'base64').toString('utf16le')
  assert.equal(script.includes('\n'), false)
  const { code, literals } = psSingleQuoted(script)
  assert.doesNotMatch(code, /pwned|PATH|Brien/, script)
  assert.match(code, /^Start-Process -FilePath \(Join-Path \$PSHOME ''\) -Verb Open -ArgumentList ''(,'')+$/, script)
  assert.deepEqual(literals, ['powershell.exe', '-NoExit', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', '"' + CMD_HOSTILE + '"'])
  // Windows Terminal is not involved, so its `;` escape is not applied.
  assert.equal(literals.join('').includes('\\;'), false)
  // The path goes in its CommandLineToArgvW form: bare without blanks, else
  // quoted with trailing backslashes doubled.
  const fileArg = (scriptPath) => psSingleQuoted(Buffer.from(openTerminalPlan('win32', { scriptPath, wt: '' }).argv[4], 'base64').toString('utf16le')).literals.at(-1)
  assert.equal(fileArg('C:\\t&x\\launch.ps1'), 'C:\\t&x\\launch.ps1')
  assert.equal(fileArg('C:\\my dir\\'), '"C:\\my dir\\\\"')
})

// The number goes into the terminal title; a request can only name digits.
test('a launch request with a non-numeric number is refused before anything is written', async () => {
  const url = 'https://github.com/acme/widgets/pull/288'
  const rows = [{ section: 'review', item: { kind: 'pull', repo: 'acme/widgets', number: 288, title: 'Add feature', url } }]
  const { renderScenarioPrompt, launchForItem } = launchFor({ rows, platform: 'win32' })
  for (const number of [288, '288', undefined, null, '']) {
    assert.equal(String(renderScenarioPrompt({ url, number }).item.number), '288', JSON.stringify(number))
  }
  assert.equal(renderScenarioPrompt({ url, number: '0012' }).item.number, '0012')
  for (const number of ['1\u2019; New-Item pwned; \u2019', '12 ', '-1', '1.5', 1.5, -3, 'NaN', true, {}, ['1']]) {
    const refused = { name: 'Error', code: 'bad-number', message: 'the item number must be a whole number of digits' }
    assert.throws(() => renderScenarioPrompt({ url, number }), refused, JSON.stringify(number))
    await assert.rejects(launchForItem({ url, number }), refused, JSON.stringify(number))
  }
  assert.equal(launchErrorStatus('bad-number'), 400)
  // A URL no forge launches is refused for that, whatever its number.
  assert.throws(() => renderScenarioPrompt({ url: 'https://example.com/x', number: '12 ' }), { code: 'bad-url' })
})

test('the Windows executable probe keeps an agent name with any single quote inside one literal', async () => {
  const { ctx, argvs } = recordingSubprocess()
  const { locateExecutables } = createProcesses({ ctx, settings: { cwd: 'C:\\' }, platform: 'win32' })
  const names = SINGLE_QUOTES.map(breakout)
  await locateExecutables(names, 1000)
  assert.equal(argvs.length, 1)
  assert.deepEqual(argvs[0].slice(0, 4), ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command'])
  for (const name of names) assertLiteral(argvs[0][4], name, 'probe ' + JSON.stringify(name))
})

/**
 * The string literals of the array `$<variable>=@(...)` in a one-line
 * script, read with the tokenizer rules of psSingleQuoted.
 */
function arrayLiterals(script, variable) {
  const { code, literals } = psSingleQuoted(script)
  const start = code.indexOf('$' + variable + '=@(')
  assert.ok(start >= 0, '$' + variable + ' is assigned in ' + JSON.stringify(script))
  const before = code.slice(0, start).split("''").length - 1
  const list = code.slice(start).match(/^\$\w+=@\(((?:'',?)*)\)/)
  assert.ok(list !== null, '$' + variable + ' holds only string literals')
  return literals.slice(before, before + (list[1].match(/''/g) || []).length)
}

// Issue #151: Get-Command -Name reads [ ] * ? as wildcards (WildcardPattern),
// so `agent[1]` matched `agent1` and `ag*` the first command starting `ag`.
test('the Windows executable probe looks names with wildcard characters up literally, not through Get-Command', async () => {
  const { ctx, argvs } = recordingSubprocess()
  const { locateExecutables } = createProcesses({ ctx, settings: { cwd: 'C:\\' }, platform: 'win32' })
  const wild = ['agent[1]', 'agent[1', 'agent]1', 'ag*', 'agent?', 'tools[x]\\agent', 'O\u2019Brien[1]']
  const plain = ['claude', 'tools\\agent.cmd', 'a`b']
  await locateExecutables([...plain, ...wild], 1000)
  const script = argvs[0][4]
  assert.match(script, /foreach\(\$name in \$names\)\{\$cmd=Get-Command \$name /, 'Get-Command reads $names')
  assert.deepEqual(arrayLiterals(script, 'names'), plain)
  assert.deepEqual(arrayLiterals(script, 'literal'), wild)
})
