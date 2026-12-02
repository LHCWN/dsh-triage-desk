/**
 * Dev smoke test that runs the generated PowerShell 5.1 launchers for real on
 * Windows (CI runs it on windows-latest through `npm run check`; elsewhere it
 * skips). A recording agent writes the arguments and working directory it
 * received, so the checks are byte-exact:
 *   - a drive-letter working directory with non-ASCII characters and `;`
 *     survives (the UTF-8 BOM makes PowerShell 5.1 read the script as UTF-8);
 *   - draft prompts with spaces, quotes and trailing backslashes, and a
 *     hostile one (`"`, `& | < > ^`, `%PATH%`, a line break), arrive at an .exe
 *     agent as one intact argument, and static arguments follow the same rules
 *     (the host drafts only an .exe, issue #5);
 *   - the clipboard launcher keeps static arguments of an npm-style `.cmd` shim;
 *   - the paste launcher types the hostile prompt into a `.cmd` shim agent
 *     intact; the command it smuggles in never runs;
 *   - paste launches run a `.cmd`, `.exe` and `.ps1` agent by the path
 *     detection reported, pinned as the host pins it (the command's own name
 *     is not on PATH); the `.ps1` runs under the launcher's Bypass
 *     (docs/REFERENCE.md#agents);
 *   - an `.exe` shim in Scoop's layout (`<name>.shim` beside it) that starts a
 *     `.cmd` gets no native draft from the host, and the paste launcher types
 *     the hostile prompt through it intact (issue #12); a symlink to it in
 *     another folder is recognized too (when the shell may create symlinks);
 *   - every launcher removes itself and its per-launch directory;
 *   - `'` and the typographic single quotes U+2018–U+201B stay inside one
 *     PowerShell literal in quoted values, working copies, titles, agent paths
 *     and the executable probe, and the PowerShell window opener starts a
 *     launcher whose path holds `&`, `^`, `%PATH%` and quotes without cmd.exe
 *     (issue #138);
 *   - the executable probe finds names and relative paths with `[` and `]`
 *     as written, and reports a name with `*` or `?` missing, never a decoy
 *     file its wildcard reading would match (issue #151);
 *   - the executable probe finds an agent whose name and folder are outside
 *     the console's code page: its output is UTF-8 (issue #153), and neither
 *     it nor the GitCode credential probe changes the code page of a console
 *     it shares.
 *
 * Run with `npm run smoke:windows`. Not shipped in the npm package.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { promises as fs, existsSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PASTE_WRAPPER_CS,
  bareAgentCommand,
  buildWindowsClipboardLauncherScript,
  buildWindowsShellLauncherScript,
  buildWindowsDraftLauncherScript,
  buildWindowsPasteLauncherScript,
  draftCommandForStatus,
  isWindowsShim,
  openTerminalPlan,
  parseExecutableProbe,
  sanitizePastePrompt,
  windowsQuote,
  withAgentExecutable,
} from '../launcher.js'
import { createProcesses } from '../host/processes.js'
import { lookupGitcodeCredential } from '../forges/gitcode/credential.js'
import { assertUnsentPaste } from './fixtures/paste.mjs'
import { onCodePage437, removeOnExit } from './fixtures/platform.mjs'
import { SINGLE_QUOTES, breakout, recordingSubprocess } from '../test/fixtures/windows-quotes.js'

if (process.platform !== 'win32') {
  console.log('windows smoke SKIPPED (runs only on Windows)')
  process.exit(0)
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'triage-desk-windows-'))
removeOnExit(root)

// The recording agent and its npm-style shim live in a folder with spaces.
const tools = path.join(root, 'agent tools')
await fs.mkdir(tools, { recursive: true })
const recorder = path.join(tools, 'record-args.mjs')
await fs.writeFile(recorder, [
  "import { writeFileSync } from 'node:fs'",
  "writeFileSync(process.env.TD_RECORD, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }), 'utf8')",
  '',
].join('\n'))
const shim = path.join(tools, 'record-args.cmd')
await fs.writeFile(shim, '@"' + process.execPath + '" "%~dp0record-args.mjs" %*\r\n')
// The paste smoke's fake TUI agent behind the same kind of npm-style shim.
const fakeAgent = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-agent.mjs')
const agentShim = path.join(tools, 'fake-agent.cmd')
await fs.writeFile(agentShim, '@"' + process.execPath + '" "' + fakeAgent + '" %*\r\n')
// And behind an npm-style PowerShell shim, marked as downloaded
// (Zone.Identifier ZoneId=3); it records its execution policy into TD_RECORD.
const agentPs1 = path.join(tools, 'fake-agent.ps1')
// A Process-scope policy is passed to child sessions through
// $Env:PSExecutionPolicyPreference (about_Execution_Policies); Get-ExecutionPolicy
// is recorded too when it can run, and its error otherwise.
await fs.writeFile(agentPs1, [
  'if ($env:TD_RECORD) {',
  '  $tdPolicy = @{ preference = [string]$env:PSExecutionPolicyPreference }',
  '  try {',
  '    $tdPolicy.process = [string](Get-ExecutionPolicy -Scope Process -ErrorAction Stop)',
  '    $tdPolicy.effective = [string](Get-ExecutionPolicy -ErrorAction Stop)',
  '  } catch { $tdPolicy.error = [string]$_.Exception.Message }',
  '  [System.IO.File]::WriteAllText($env:TD_RECORD, (ConvertTo-Json -InputObject $tdPolicy -Compress))',
  '}',
  '& ' + windowsQuote(process.execPath) + ' ' + windowsQuote(fakeAgent) + ' @args',
  'exit $LASTEXITCODE',
  '',
].join('\r\n'))
await fs.writeFile(agentPs1 + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n')

// The clone directory: drive letter, non-ASCII characters, a space and `;`.
const clone = path.join(root, '工作 repo; ü')
await fs.mkdir(clone, { recursive: true })
// The temp dir can be an 8.3 short path (RUNNER~1); the agent reports the long
// one, so both sides are compared through realpathSync.native.

/**
 * A runLauncher build for paste mode: writes the prompt and the paste host
 * source into the launch directory as the host does (host/launch.js).
 */
function pasteLauncher({ bareCommand, prompt, title }) {
  return (dir) => {
    const promptFile = path.join(dir, 'prompt.txt')
    const wrapperFile = path.join(dir, 'paste-host.cs')
    writeFileSync(promptFile, sanitizePastePrompt(prompt), 'utf8')
    writeFileSync(wrapperFile, PASTE_WRAPPER_CS, 'utf8')
    return buildWindowsPasteLauncherScript({ cwd: clone, title, bareCommand, wrapperFile, promptFile })
  }
}

/** The bare command the host runs for `agentCommand` once detection found `detected`. */
function pinnedBareCommand(agentCommand, detected) {
  return bareAgentCommand(withAgentExecutable(agentCommand, detected, 'win32'), 'win32')
}

const checks = []
async function check(name, callback) {
  try {
    await callback()
    checks.push({ name, ok: true })
    console.log('ok   ' + name)
  } catch (error) {
    checks.push({ name, ok: false, error })
    console.error('FAIL ' + name + ': ' + error.message)
  }
}

/**
 * Writes `script` with a UTF-8 BOM, as the host does (the host's own write is
 * checked by smoke:launcher), into its own launch directory and runs it.
 */
async function runLauncher(build, timeout = 60_000) {
  // Under root, so a launcher that fails to remove it is still cleaned up.
  const dir = await fs.mkdtemp(path.join(root, 'triage-desk-'))
  const record = path.join(root, 'record-' + path.basename(dir) + '.json')
  const scriptFile = path.join(dir, 'launch.ps1')
  const script = build(dir)
  await fs.writeFile(scriptFile, '\uFEFF' + script, 'utf8')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile], {
    env: { ...process.env, TD_RECORD: record },
    encoding: 'utf8',
    timeout,
  })
  const recordText = existsSync(record) ? await fs.readFile(record, 'utf8') : null
  let recorded = null
  if (recordText !== null) {
    try {
      recorded = JSON.parse(recordText)
    } catch (error) {
      throw new Error('unreadable agent record ' + JSON.stringify(recordText) + ': ' + error.message +
        '\n' + result.stdout + result.stderr)
    }
  }
  return { result, recorded, dirLeft: existsSync(dir) }
}

const PROMPT = 'Review C:\\work\\a b with "quotes" and a trailing backslash\\'
// cmd.exe would run `type nul > canary` if the prompt reached it on a command
// line: in `x \"y & ...` the `&` is outside cmd.exe's quotes. The canary path
// is unquoted there, and cmd.exe ends a redirection target at whitespace or
// `;` `,` `=`: such a path would send the injected write elsewhere and the
// check would pass falsely. So the canary goes in the first plain directory:
// the smoke's temp root, else the repository, else the drive root.
const PLAIN_PATH = /^[A-Za-z]:\\[\w.~\\-]*$/
async function plainDirectory() {
  if (PLAIN_PATH.test(root)) return root
  for (const base of [fileURLToPath(new URL('..', import.meta.url)), path.parse(root).root]) {
    if (!PLAIN_PATH.test(base)) continue
    const dir = await fs.mkdtemp(path.join(base, 'td-canary-'))
    removeOnExit(dir)
    return dir
  }
  throw new Error('no directory without whitespace or cmd.exe delimiters for the injection canary under ' + root)
}
const canary = path.join(await plainDirectory(), 'injected.txt')
assert.match(canary, PLAIN_PATH, 'the canary path has nothing cmd.exe would split')
const HOSTILE = 'Review x "y & type nul > ' + canary + ' & rem | more < in > out ^ caret %PATH%\n' +
  'second line: "a & b" | c < d > e ^ f %PATH% end'
assert.equal(sanitizePastePrompt(HOSTILE), HOSTILE, 'the hostile prompt has nothing the paste removes')

for (const [label, prompt] of [['the prompt', PROMPT], ['a hostile prompt', HOSTILE]]) {
  await check('draft launcher passes ' + label + ' to an .exe agent as one intact argument', async () => {
    const run = await runLauncher((dir) => {
      const promptFile = path.join(dir, 'prompt.txt')
      writeFileSync(promptFile, prompt, 'utf8')
      return buildWindowsDraftLauncherScript({
        cwd: clone,
        title: 'Triage Desk: a;b [Agent]',
        agentCommand: '"' + process.execPath + '" "' + recorder + '" {prompt}',
        promptFile,
        draftFlag: '--prefill',
      })
    })
    assert.ok(run.recorded, 'the agent ran: ' + run.result.stdout + run.result.stderr)
    assert.deepEqual(run.recorded.argv, ['--prefill', prompt])
    assert.equal(realpathSync.native(run.recorded.cwd), realpathSync.native(clone), 'the non-ASCII drive-letter cwd survives')
    assert.equal(existsSync(canary), false, 'nothing in the prompt ran')
    assert.equal(run.dirLeft, false, 'the launcher removes its directory')
  })
}

await check('draft launcher keeps quoted-only spaces, bare trailing backslashes and static arguments', async () => {
  const agentCommand = '"' + process.execPath + '" "' + recorder + '" --dir "C:\\My Repos\\\\" --say \\"hi\\" {prompt}'
  for (const prompt of ['"a b"', 'plain\\', 'two\\ \\\\']) {
    const run = await runLauncher((dir) => {
      const promptFile = path.join(dir, 'prompt.txt')
      writeFileSync(promptFile, prompt, 'utf8')
      return buildWindowsDraftLauncherScript({ cwd: clone, title: 't', agentCommand, promptFile, draftFlag: '--prefill' })
    })
    assert.ok(run.recorded, 'the agent ran: ' + run.result.stdout + run.result.stderr)
    assert.deepEqual(run.recorded.argv, ['--dir', 'C:\\My Repos\\', '--say', '"hi"', '--prefill', prompt], JSON.stringify(prompt))
  }
})

await check('plain terminal leaves PowerShell in the working copy', async () => {
  const run = await runLauncher(() => buildWindowsShellLauncherScript({ cwd: clone }) +
    '[System.IO.File]::WriteAllText($env:TD_RECORD, (ConvertTo-Json -InputObject (Get-Location).Path))')
  assert.equal(run.result.status, 0, run.result.stderr)
  assert.equal(realpathSync.native(run.recorded), realpathSync.native(clone))
  assert.equal(run.dirLeft, false)
})

await check('clipboard launcher keeps static arguments of a .cmd shim', async () => {
  const run = await runLauncher(() => buildWindowsClipboardLauncherScript({
    cwd: clone,
    title: 'Triage Desk: clipboard',
    bareCommand: '"' + shim + '" --label "two words" --yes',
  }))
  assert.ok(run.recorded, 'the agent ran: ' + run.result.stdout + run.result.stderr)
  assert.deepEqual(run.recorded.argv, ['--label', 'two words', '--yes'])
  // Whitespace only inside quote pairs: PowerShell 5.1 cannot pass it, so the
  // launcher switches to --% with the command-line form.
  const verbatim = await runLauncher(() => buildWindowsClipboardLauncherScript({
    cwd: clone,
    title: 'Triage Desk: clipboard',
    bareCommand: '"' + process.execPath + '" "' + recorder + '" --say "\\"a b\\"" --yes',
  }))
  assert.ok(verbatim.recorded, 'the agent ran: ' + verbatim.result.stdout + verbatim.result.stderr)
  assert.deepEqual(verbatim.recorded.argv, ['--say', '"a b"', '--yes'])
  assert.equal(verbatim.dirLeft, false)
  // PowerShell 5.1 drops an empty native argument, so it goes through --% too.
  const empty = await runLauncher(() => buildWindowsClipboardLauncherScript({
    cwd: clone,
    title: 'Triage Desk: clipboard',
    bareCommand: '"' + process.execPath + '" "' + recorder + '" --model "" --yes',
  }))
  assert.ok(empty.recorded, 'the agent ran: ' + empty.result.stdout + empty.result.stderr)
  assert.deepEqual(empty.recorded.argv, ['--model', '', '--yes'])
  assert.equal(realpathSync.native(run.recorded.cwd), realpathSync.native(clone))
  assert.equal(run.dirLeft, false)
})

// Paste launches run the program detection reported (issue #11): each
// command names a program that is not on PATH, so only the pin can start it.
await check('paste launcher types a hostile prompt into a .cmd shim agent intact, by its detected path', async () => {
  const result = path.join(root, 'paste-result.json')
  const bareCommand = pinnedBareCommand('td-not-on-path plain "' + result + '" {prompt}', agentShim)
  assert.equal(bareCommand, '"' + agentShim + '" plain "' + result + '"')
  const run = await runLauncher(pasteLauncher({ bareCommand, prompt: HOSTILE, title: 'Triage Desk: paste [Claude Code]' }), 90_000)
  const output = run.result.stdout + run.result.stderr
  assert.ok(existsSync(result), 'the agent ran: ' + output)
  assertUnsentPaste(JSON.parse(await fs.readFile(result, 'utf8')), HOSTILE, output)
  assert.doesNotMatch(output, /could not type the prompt/, 'the ConPTY host ran')
  assert.equal(existsSync(canary), false, 'nothing in the prompt ran')
  assert.equal(run.dirLeft, false, 'the launcher removes its prompt, host source and directory')
})

for (const [kind, detected, args] of [
  ['an .exe', process.execPath, '"' + fakeAgent + '" plain'],
  ['a .ps1', agentPs1, 'plain'],
]) {
  await check('paste launcher runs ' + kind + ' agent by its detected path', async () => {
    const result = path.join(root, 'pinned-' + path.extname(detected).slice(1) + '.json')
    const bareCommand = pinnedBareCommand('td-not-on-path ' + args + ' "' + result + '" {prompt}', detected)
    assert.equal(bareCommand, '"' + detected + '" ' + args + ' "' + result + '"')
    const run = await runLauncher(pasteLauncher({ bareCommand, prompt: PROMPT, title: 'Triage Desk: paste [Agent]' }), 90_000)
    const output = run.result.stdout + run.result.stderr
    assert.ok(existsSync(result), 'the agent ran: ' + output)
    assertUnsentPaste(JSON.parse(await fs.readFile(result, 'utf8')), PROMPT, output)
    assert.doesNotMatch(output, /could not type the prompt/, 'the ConPTY host ran')
    if (kind === 'a .ps1') {
      // The nested powershell.exe inherits the launcher's Process-scope Bypass.
      assert.ok(run.recorded !== null, 'the .ps1 agent recorded its policy: ' + output)
      assert.equal(run.recorded.preference, 'Bypass',
        'the .ps1 agent inherits the launch window\'s Bypass: ' + JSON.stringify(run.recorded) + '\n' + output)
      if (run.recorded.error === undefined) {
        assert.equal(run.recorded.process, 'Bypass', JSON.stringify(run.recorded))
        assert.equal(run.recorded.effective, 'Bypass', JSON.stringify(run.recorded))
      } else {
        console.log('note Get-ExecutionPolicy failed in the nested session: ' + run.recorded.error)
      }
    }
    assert.equal(run.dirLeft, false)
  })
}

// A stand-in for Scoop's shim.exe (kiennq/scoop-better-shimexe shim.cpp): it
// reads `path = …` from the `.shim` file beside it and starts that target with
// the caller's raw arguments appended, through CreateProcess (Process.Start
// without the shell), so a `.cmd` target runs in cmd.exe. Compiled once by
// PowerShell 5.1 Add-Type (C# 5).
const FAKE_SHIM_CS = String.raw`using System;
using System.Diagnostics;
using System.IO;
public static class FakeShim {
  public static int Main() {
    string self = Process.GetCurrentProcess().MainModule.FileName;
    string target = null;
    foreach (string line in File.ReadAllLines(Path.ChangeExtension(self, ".shim"))) {
      int separator = line.IndexOf('=');
      if (separator > 0 && line.Substring(0, separator).Trim().ToLowerInvariant() == "path") {
        target = line.Substring(separator + 1).Trim().Trim('"');
      }
    }
    string commandLine = Environment.CommandLine;
    int end = commandLine.StartsWith("\"") ? commandLine.IndexOf('"', 1) + 1 : commandLine.IndexOf(' ');
    string rest = end <= 0 || end >= commandLine.Length ? "" : commandLine.Substring(end).TrimStart();
    ProcessStartInfo start = new ProcessStartInfo(target, rest);
    start.UseShellExecute = false;
    using (Process child = Process.Start(start)) {
      child.WaitForExit();
      return child.ExitCode;
    }
  }
}
`
let fakeShimExe = null
/** `<tools>\<name>.exe` and `<name>.shim` pointing at `target`, as Scoop lays them out. */
async function scoopShim(name, target) {
  if (fakeShimExe === null) {
    const source = path.join(root, 'fake-shim.cs')
    const exe = path.join(root, 'fake-shim.exe')
    await fs.writeFile(source, FAKE_SHIM_CS, 'utf8')
    const compiled = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Add-Type -Path ' + windowsQuote(source) + ' -OutputAssembly ' + windowsQuote(exe) + ' -OutputType ConsoleApplication'],
    { encoding: 'utf8', timeout: 120_000 })
    assert.ok(existsSync(exe), 'the fake shim compiled: ' + compiled.stdout + compiled.stderr)
    fakeShimExe = exe
  }
  const exe = path.join(tools, name + '.exe')
  await fs.copyFile(fakeShimExe, exe)
  await fs.writeFile(path.join(tools, name + '.shim'), 'path = "' + target + '"\r\n', 'utf8')
  return exe
}

await check('an .exe shim of a .cmd gets no draft, and the paste launcher types a hostile prompt through it intact', async () => {
  const exe = await scoopShim('agent-shim', agentShim)
  const status = { available: true, path: exe, executable: 'claude', shim: await isWindowsShim(exe) }
  assert.equal(status.shim, true, 'the Scoop layout is recognized')
  assert.equal(draftCommandForStatus({ command: 'claude {prompt}', draftFlag: '--prefill' }, status, 'win32'), null)
  const result = path.join(root, 'paste-shim-result.json')
  const bareCommand = pinnedBareCommand('td-not-on-path plain "' + result + '" {prompt}', exe)
  assert.equal(bareCommand, '"' + exe + '" plain "' + result + '"')
  const run = await runLauncher(pasteLauncher({ bareCommand, prompt: HOSTILE, title: 'Triage Desk: paste [shim]' }), 90_000)
  const output = run.result.stdout + run.result.stderr
  assert.ok(existsSync(result), 'the agent ran through the shim: ' + output)
  assertUnsentPaste(JSON.parse(await fs.readFile(result, 'utf8')), HOSTILE, output)
  assert.equal(existsSync(canary), false, 'nothing in the prompt ran')
  assert.equal(run.dirLeft, false)
})

// A file symlink needs SeCreateSymbolicLinkPrivilege (an elevated shell, as on
// the CI runner) or Developer Mode; without it this check only says so.
await check('a symlink in another folder to an .exe shim is recognized through its target', async () => {
  const exe = await scoopShim('linked-shim', agentShim)
  const elsewhere = path.join(root, 'linked bin')
  await fs.mkdir(elsewhere, { recursive: true })
  const link = path.join(elsewhere, 'claude.exe')
  try {
    await fs.symlink(exe, link, 'file')
  } catch (error) {
    if (error && error.code === 'EPERM') {
      console.log('     (skipped: creating a symlink needs elevation or Developer Mode)')
      return
    }
    throw error
  }
  assert.equal(await isWindowsShim(link), true)
})

// Issue #138: PowerShell ends a single-quoted string at `'` and at U+2018,
// U+2019, U+201A and U+201B. Each payload below is valid PowerShell once a
// quote breaks out, so a broken quoting runs it and creates the canary.
const quoteCanary = path.join(root, 'quote-canary.txt')
process.env.TD_CANARY = quoteCanary
const quoted = path.join(root, 'O\u2019Brien\'s \u2018q\u201A \u201B')

await check('PowerShell 5.1 reads every value windowsQuote writes as one literal, whatever single quotes it holds', async () => {
  const values = SINGLE_QUOTES.flatMap((quote) => [quote, quote + quote, 'O' + quote + 'Brien', breakout(quote)])
  const run = await runLauncher(() =>
    '[System.IO.File]::WriteAllText($env:TD_RECORD, (ConvertTo-Json -Compress -InputObject @(' + values.map(windowsQuote).join(', ') + ')))\n')
  assert.deepEqual(run.recorded, values, run.result.stdout + run.result.stderr)
  assert.equal(existsSync(quoteCanary), false, 'no payload ran')
})

await check('launchers keep a working copy, title and agent path with every single quote intact', async () => {
  const quotedClone = path.join(quoted, 'repo')
  await fs.mkdir(quotedClone, { recursive: true })
  const agentDir = path.join(quoted, 'agent')
  await fs.mkdir(agentDir, { recursive: true })
  await fs.copyFile(recorder, path.join(agentDir, 'record-args.mjs'))
  const agent = path.join(agentDir, 'record-args.cmd')
  await fs.writeFile(agent, '@"' + process.execPath + '" "%~dp0record-args.mjs" %*\r\n')
  const draft = await runLauncher((dir) => {
    const promptFile = path.join(dir, 'prompt.txt')
    writeFileSync(promptFile, 'O\u2019Brien\'s prompt', 'utf8')
    return buildWindowsDraftLauncherScript({
      cwd: quotedClone, title: breakout('\u2019'), agentCommand: '"' + process.execPath + '" "' + path.join(agentDir, 'record-args.mjs') + '" {prompt}', promptFile, draftFlag: '--prefill',
    })
  })
  assert.deepEqual(draft.recorded?.argv, ['--prefill', 'O\u2019Brien\'s prompt'], draft.result.stdout + draft.result.stderr)
  const runs = [draft]
  // One title per quote: a terminal title is cut at 90 characters.
  for (const quote of SINGLE_QUOTES) {
    const run = await runLauncher(() => buildWindowsClipboardLauncherScript({ cwd: quotedClone, title: breakout(quote), bareCommand: '"' + agent + '" --label "O\u2019Brien \u2018x\u201B" --yes' }))
    assert.deepEqual(run.recorded?.argv, ['--label', 'O\u2019Brien \u2018x\u201B', '--yes'], run.result.stdout + run.result.stderr)
    runs.push(run)
  }
  for (const run of runs) {
    assert.equal(realpathSync.native(run.recorded.cwd), realpathSync.native(quotedClone), 'the working copy survives')
    assert.equal(run.dirLeft, false)
  }
  assert.equal(existsSync(quoteCanary), false, 'nothing in the title ran')
})

// `--%` lasts only to a `|` outside double quotes; an empty argument sends the line through it.
await check('a static argument with | reaches the agent through --% intact', async () => {
  const run = await runLauncher(() => buildWindowsClipboardLauncherScript({
    cwd: clone, title: 't', bareCommand: '"' + process.execPath + '" "' + recorder + '" --model "" --pipe "a|b" --yes',
  }))
  assert.deepEqual(run.recorded?.argv, ['--model', '', '--pipe', 'a|b', '--yes'], run.result.stdout + run.result.stderr)
})

await check('the Windows executable probe looks up agent names with every single quote as names', async () => {
  const { ctx, argvs } = recordingSubprocess()
  const names = SINGLE_QUOTES.map(breakout)
  await createProcesses({ ctx, settings: { cwd: root }, platform: 'win32' }).locateExecutables(names, 1000)
  const [argv] = argvs
  const result = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', timeout: 60_000 })
  const answers = result.stdout.split(/\r?\n/).filter((line) => line.startsWith('__td__\t'))
  assert.equal(answers.length, names.length, result.stdout + result.stderr)
  assert.equal(existsSync(quoteCanary), false, 'no name ran')
})

/**
 * Runs the host's Windows executable probe for `names` in `cwd`, with `dirs`
 * in front of PATH (and PATHEXT removed when `pathext` is null). Returns
 * `{ located: { name: path } , output }`.
 */
async function runProbe(names, { cwd, dirs, pathext, wrap = (argv) => argv }) {
  const { ctx, argvs } = recordingSubprocess()
  await createProcesses({ ctx, settings: { cwd }, platform: 'win32' }).locateExecutables(names, 1000)
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase()
    if (upper === 'PATH') env.PATH = [...dirs, value].join(';')
    else if (upper !== 'PATHEXT' || pathext !== null) env[key] = value
  }
  const argv = wrap(argvs[0])
  const result = spawnSync(argv[0], argv.slice(1), { cwd, env, encoding: 'utf8', timeout: 60_000 })
  const answers = parseExecutableProbe(result.stdout)
  return { located: Object.fromEntries(names.map((name) => [name, answers.get(name)?.located])), output: result.stdout + result.stderr }
}

// Issue #151: Get-Command -Name reads [ ] * ? as wildcards. Each name has a
// decoy its pattern would match; `*` and `?` cannot be in a Windows file name,
// so a name holding them is missing, never the decoy.
await check('the Windows executable probe looks names with [ ] * ? up literally', async () => {
  const bin = path.join(root, 'wild bin')
  const cwd = path.join(root, 'wild cwd')
  const files = ['agent[1].cmd', 'agent[1.cmd', 'agent]1.cmd', 'agent1.cmd', 'agentx.cmd', 'plain-agent.cmd']
  for (const dir of [bin, path.join(cwd, 'sub[1]'), path.join(cwd, 'sub1')]) await fs.mkdir(dir, { recursive: true })
  for (const name of files) await fs.writeFile(path.join(bin, name), '@exit /b 0\r\n')
  for (const dir of ['sub[1]', 'sub1']) await fs.writeFile(path.join(cwd, dir, 'tool.cmd'), '@exit /b 0\r\n')
  const expected = {
    'agent[1]': path.join(bin, 'agent[1].cmd'),
    'agent[1': path.join(bin, 'agent[1.cmd'),
    'agent]1': path.join(bin, 'agent]1.cmd'),
    'agent[1].cmd': path.join(bin, 'agent[1].cmd'),
    'agen*': '',
    'agent?': '',
    'sub[1]\\tool': path.join(cwd, 'sub[1]', 'tool.cmd'),
    'sub[1]/tool.cmd': path.join(cwd, 'sub[1]', 'tool.cmd'),
    'plain-agent': path.join(bin, 'plain-agent.cmd'),
  }
  const { located, output } = await runProbe(Object.keys(expected), { cwd, dirs: [bin] })
  const real = (file) => file && realpathSync.native(file)
  const found = Object.fromEntries(Object.keys(expected).map((name) => [name, real(located[name])]))
  const want = Object.fromEntries(Object.entries(expected).map(([name, file]) => [name, real(file)]))
  assert.deepEqual(found, want, output)
})

// The literal lookup must answer as Get-Command does for a name without
// wildcards: each pair has the same files under a plain stem and a stem with
// `[1]`, and the two answers must match byte for byte (folder, extension
// order, the file name's case, an extension outside PATHEXT, no PATHEXT).
await check('the literal lookup of a name with [ ] picks the file Get-Command picks for a plain name', async () => {
  const first = path.join(root, 'twin a')
  const second = path.join(root, 'twin b')
  for (const dir of [first, second]) await fs.mkdir(dir, { recursive: true })
  const twins = { [first]: ['order.cmd', 'both.cmd', 'both.ps1', 'Case.Cmd', 'run.py', 'noext', 'bare.cmd'], [second]: ['order.ps1', 'run.cmd'] }
  for (const [dir, names] of Object.entries(twins)) {
    for (const name of names) {
      for (const stem of [name, name.replace(/^[^.]+/, '$&[1]')]) await fs.writeFile(path.join(dir, stem), '@exit /b 0\r\n')
    }
  }
  const wild = (name) => name.replace(/^[^.\\]+/, '$&[1]')
  // The folder as its long real path (one side may report the 8.3 form), the file name exactly.
  const where = (file) => file && path.join(realpathSync.native(path.dirname(file)), path.basename(file))
  const compare = async (names, options) => {
    const { located, output } = await runProbe(names.flatMap((name) => [name, wild(name)]), { cwd: root, dirs: [first, second], ...options })
    const plain = Object.fromEntries(names.map((name) => [name, where(located[name] && path.join(path.dirname(located[name]), wild(path.basename(located[name]))))]))
    const literal = Object.fromEntries(names.map((name) => [name, where(located[wild(name)])]))
    return { literal, plain, located, output }
  }
  // Both runs first, so one failure still shows the other's answers.
  const runs = [await compare(['order', 'both', 'case', 'run.py', 'run', 'noext']), await compare(['bare', 'bare.cmd'], { pathext: null })]
  for (const { literal, plain, output } of runs) assert.deepEqual(literal, plain, output)
  const { located } = runs[0]
  assert.ok(located.order && located.case && located['run.py'] && located.noext, 'Get-Command found the plain names')
})

// The probe's output is UTF-8 whatever the console's code page (issue #153).
await check('the Windows executable probe finds an agent whose name and folder are not ASCII, on code page 437', async () => {
  const dir = path.join(root, '\u5DE5\u5177 O\u2019Brien \u00FC')
  const name = 'td-o\u2019brien-\u00FC-\u5DE5'
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, name + '.cmd'), '@echo off\r\n')
  const { located, output } = await runProbe([name], { cwd: root, dirs: [dir], wrap: onCodePage437 })
  assert.equal(located[name], path.join(dir, name + '.cmd'), output)
})

// A probe shares the console of DSH when DSH runs in one, so it must not
// set [Console]::OutputEncoding, which changes the console's code page
// (SetConsoleOutputCP): it writes UTF-8 bytes to stdout instead. Each probe
// runs in a PowerShell on code page 437 that reports its encoding after; a
// script that does set it shows the check can tell.
await check('the Windows probes leave the console\'s encoding as they found it', async () => {
  const { ctx, argvs } = recordingSubprocess()
  await createProcesses({ ctx, settings: { cwd: root }, platform: 'win32' }).locateExecutables(['node'], 1000)
  const runProcess = async (argv) => {
    argvs.push(argv)
    return { code: 0, stdout: '' }
  }
  await lookupGitcodeCredential({ env: {}, platform: 'win32', runProcess, readFile: async () => { throw new Error('no login file') }, homedir: root, shell: '' })
  assert.equal(argvs.length, 2)
  const encodingAfter = (script) => {
    const wrapped = '[Console]::OutputEncoding=[Text.Encoding]::GetEncoding(437)\n' + script + '\n[Console]::Error.Write(\'td-code-page:\' + [Console]::OutputEncoding.CodePage)'
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', wrapped], { encoding: 'utf8', timeout: 60_000 })
    return (/td-code-page:(\d+)/.exec(result.stderr) || [null, result.stdout + result.stderr])[1]
  }
  assert.equal(encodingAfter('[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)'), '65001', 'the check sees a script that sets the encoding')
  for (const argv of argvs) assert.equal(encodingAfter(argv[4]), '437', argv[4].slice(0, 80))
})

// Issue #138: cmd.exe would run `&` in a path without spaces (`md,x` is
// `md x`), drop `^`, and expand %PATH% even inside quotes. The PowerShell
// window plan starts the launcher through Start-Process instead. The started
// script records its path and process and stays open like an agent's window,
// so the opener, spawned with piped output as the host spawns it, must return
// without waiting for the window (it would if the window held its pipes).
await check('the PowerShell window opener starts a launcher whose path holds cmd.exe metacharacters', async () => {
  const opener = await fs.mkdtemp(path.join(root, 'opener-'))
  for (const [index, name] of ['t&md,pwned-cmd^x', 'O\u2019Brien\'s %PATH% ^ & !OS! (x)'].entries()) {
    const dir = path.join(root, name)
    await fs.mkdir(dir, { recursive: true })
    const scriptPath = path.join(dir, 'launch.ps1')
    const record = path.join(root, 'opened-' + index + '.json')
    await fs.writeFile(scriptPath, '\uFEFF[System.IO.File]::WriteAllText($env:TD_RECORD, (ConvertTo-Json -Compress -InputObject @{ path = $PSCommandPath; pid = $PID }))\r\nStart-Sleep -Seconds 300\r\n', 'utf8')
    const plan = openTerminalPlan('win32', { scriptPath, title: 'Triage Desk', wt: '' })
    const started = Date.now()
    const result = spawnSync(plan.argv[0], plan.argv.slice(1), { cwd: opener, env: { ...process.env, TD_RECORD: record }, encoding: 'utf8', timeout: 60_000 })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.ok(Date.now() - started < 30_000, 'the opener returned while the window stayed open: ' + (Date.now() - started) + ' ms')
    const deadline = Date.now() + 60_000
    while (!existsSync(record) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 250))
    assert.ok(existsSync(record), 'the launcher ran in a new window: ' + name)
    const opened = JSON.parse(await fs.readFile(record, 'utf8'))
    try { process.kill(opened.pid) } catch { /* the window may already be gone */ }
    assert.equal(realpathSync.native(opened.path), realpathSync.native(scriptPath), name)
  }
  assert.deepEqual(await fs.readdir(opener), [], 'cmd.exe ran nothing from the path')
})

const failed = checks.filter((entry) => entry.ok === false)
console.log(`\n${checks.length - failed.length}/${checks.length} windows checks passed`)
if (failed.length > 0) {
  console.error(failed.map((entry) => entry.name).join(', '))
  process.exitCode = 1
} else {
  console.log('windows smoke OK')
}
