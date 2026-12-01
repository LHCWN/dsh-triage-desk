/**
 * Shared by test/windows-quoting.test.js and dev/smoke-windows.mjs: the
 * characters PowerShell reads as a single quote, a payload that is valid
 * PowerShell once one breaks out of a string, and a host subprocess service
 * that records the argv it is asked to spawn.
 */

// PowerShell's tokenizer ends a single-quoted string at any of these
// (CharExtensions.IsSingleQuote in PowerShell's parser/CharTraits.cs).
export const SINGLE_QUOTES = ["'", '‘', '’', '‚', '‛']

/** Creates the file `$env:TD_CANARY` when `quote` ends the string it sits in. */
export const breakout = (quote) => 'x' + quote + '; New-Item -ItemType File -Path $env:TD_CANARY | Out-Null; ' + quote + 'y'

/** `{ ctx, argvs }`: a `ctx.subprocess.spawn` that records each argv and exits 0 with no output. */
export function recordingSubprocess() {
  const argvs = []
  const ctx = {
    subprocess: {
      spawn: ({ argv }) => {
        argvs.push(argv)
        return { stdout: null, stderr: null, done: Promise.resolve({ exitCode: 0 }), terminate() {} }
      },
    },
  }
  return { ctx, argvs }
}
