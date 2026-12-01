/**
 * Opt-in live check of the GitCode adapter: looks the token up the way the
 * host does (this process's environment, the login shell or the Windows user
 * and machine environment, then the `gc` login file), checks the connection
 * as Settings does, reads the review requests, the account's own pull
 * requests, its assigned issues and its unread mentions once and prints a
 * summary.
 *
 * Then, on macOS and Linux, it runs the read commands the built-in GitCode
 * prompts give an agent (`gitcodeReadCommand`, curl with the header on
 * stdin and the token in the child's environment only) for each endpoint
 * they name, on a public repository's pull request and issue, and checks
 * that `git fetch`'s `refs/merge-requests/<N>/head` is the API's `head.sha`.
 *
 * GET requests only, about 3 + 6, plus one per review request and two or
 * three per pull request of the account's, plus about 10 for the prompts' commands. It prints where
 * the token came from but never the token, the account's login or any email.
 * Requires a GitCode token and network access. Run with
 * `npm run smoke:host:gitcode`; never part of `npm run check` or CI.
 * Not shipped in the npm package.
 */
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { systemClock } from '../forges/contract.js'
import { checkGitcodeConnection } from '../forges/gitcode/connection.js'
import { lookupGitcodeCredential } from '../forges/gitcode/credential.js'
import { createFetchTransport } from '../forges/gitcode/http.js'
import { createGitcodeAccount, createGitcodeAdapter } from '../forges/gitcode/index.js'
import { GITCODE_API, gitcodeReadCommand } from '../forges/gitcode/prompts.js'
import { loginShellFor } from '../host/processes.js'
import { normalizeSettings } from '../settings.js'
import { classify } from '../classify.js'

const runProcess = async (argv, { timeoutMs }) => {
  const result = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] })
  return { code: result.status ?? 1, stdout: result.stdout || '', stderr: '' }
}

const account = createGitcodeAccount({
  clock: systemClock,
  lookup: () => lookupGitcodeCredential({
    env: process.env,
    platform: process.platform,
    runProcess,
    readFile: (file) => fs.readFile(file, 'utf8'),
    homedir: os.homedir(),
    shell: loginShellFor(process.platform),
  }),
})
const transport = createFetchTransport()
const connection = await checkGitcodeConnection({ account, transport, clock: systemClock })
const credential = account.current()
const where = (source) => (source === null ? 'none' : source.file === 'gc' ? 'gc login' : `${source.variable} (${source.where})`)

console.log('connection: %s', connection.state)
console.log('token from: %s; host: %s', where(connection.source), connection.host ?? '-')
console.log('account: %s; organizations listed: %s', connection.login ? 'present' : 'none', connection.orgs === null ? '-' : connection.orgs.length)
if (connection.expiresAt) console.log('token expires: %s', connection.expiresAt)
if (connection.permission) console.log('missing permission: %s', connection.permission)
if (connection.state !== 'connected') {
  console.log('detail: %s', connection.message)
  process.exitCode = connection.state === 'no-token' ? 2 : 1
} else {
  const started = Date.now()
  const adapter = createGitcodeAdapter({ settings: normalizeSettings({}), transport, clock: systemClock, account })
  const result = await adapter.fetch({ signal: AbortSignal.timeout(45_000) })
  const pulls = result.facts.sources.flatMap((facts) => facts.pulls)
  const issues = result.facts.sources.flatMap((facts) => facts.assignedIssues)
  const mentions = result.facts.sources.flatMap((facts) => facts.mentions)
  const sections = classify(result.facts, { me: result.me, includeBotReviews: false, requireGreenChecks: true }, Date.now())
  const text = JSON.stringify(result)
  console.log('read in %d ms: %d requests, %d pull requests, %d assigned issues and %d mentions listed, %d sources',
    Date.now() - started, result.meta.calls[0].count, pulls.length, issues.length, mentions.length, result.sources.length)
  console.log('rows: %s', adapter.capabilities.sections.map((id) => `${id} ${sections[id].length}`).join(', '))
  console.log('cache time: %d s%s', adapter.cacheTtlMs() / 1000, result.meta.rateLimit.ttlStretchedMs === null ? '' : ' (stretched)')
  console.log('warnings: %s', result.warnings.map((warning) => warning.code).join(', ') || 'none')
  // The privacy rules the tests enforce, checked on live data.
  if (credential !== null && text.includes(credential.token)) throw new Error('the token reached the result')
  // Identity fields only: comment bodies are people's text and may name an address.
  const people = JSON.stringify([
    pulls.map((pull) => [pull.author, pull.requests, pull.assignees, pull.comments.map((comment) => comment.author)]),
    [...issues, ...mentions].map((item) => [item.author, item.assignees]),
  ])
  if (/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.test(people) || people.includes('"email"')) throw new Error('an email reached the facts')
  console.log('privacy: no token and no email in the result')
}

/**
 * The prompts' read commands on a public pull request and issue: each must
 * answer JSON that is not one of GitCode's error shapes.
 */
async function promptCommands(token) {
  if (process.platform === 'win32') {
    console.log('prompt commands: skipped on Windows (the PowerShell form is checked by npm run smoke:gitcode)')
    return
  }
  const [repo, number] = ['atomgit-cli/cli', 646]
  const read = (pathAndQuery) => {
    const command = gitcodeReadCommand('posix').replace(`${GITCODE_API}/<path>`, `${GITCODE_API}/${pathAndQuery}`)
    const result = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, GITCODE_TOKEN: token, GC_TOKEN: '' } })
    let body = null
    try { body = JSON.parse(result.stdout) } catch { /* reported below */ }
    const failed = body === null || (body && !Array.isArray(body) && (body.error_code || body.error_message || body.status >= 400 || body.message))
    console.log('  GET %s: %s', pathAndQuery.replace(/\?.*/, ''), failed ? 'FAILED ' + String(result.stdout).slice(0, 160) : Array.isArray(body) ? `${body.length} entries` : 'object')
    if (failed) process.exitCode = 1
    return body
  }
  console.log('prompt commands (POSIX, %s):', repo)
  const pull = read(`repos/${repo}/pulls/${number}`)
  read(`repos/${repo}/pulls/${number}/files`)
  read(`repos/${repo}/pulls/${number}/comments?direction=desc&per_page=2`)
  read(`repos/${repo}/pulls/${number}/operate_logs?per_page=2`)
  read(`repos/${repo}/labels`)
  const issues = read(`repos/${repo}/issues?state=open&per_page=2`)
  const issue = Array.isArray(issues) && issues[0] ? issues[0].number : null
  if (issue !== null) {
    read(`repos/${repo}/issues/${issue}`)
    read(`repos/${repo}/issues/${issue}/comments`)
  }
  const runs = gitcodeReadCommand('posix').replace(`${GITCODE_API}/<path>`, `https://api.gitcode.com/api/v8/repos/${repo}/actions/runs?pull_request_id=${number}`)
  const ran = spawnSync('/bin/sh', ['-c', runs], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, GITCODE_TOKEN: token, GC_TOKEN: '' } })
  console.log('  GET (v8) actions/runs: %s', /"workflow_runs"/.test(ran.stdout) ? 'object' : 'FAILED ' + ran.stdout.slice(0, 160))
  // The checkout step: the head ref, anonymously, as the agent's git would fetch it.
  const remote = spawnSync('git', ['ls-remote', `https://gitcode.com/${repo}.git`, `refs/merge-requests/${number}/head`], { encoding: 'utf8', timeout: 60_000 })
  const advertised = remote.stdout.split(/\s+/)[0] || ''
  const head = pull && pull.head ? pull.head.sha : ''
  console.log('  refs/merge-requests/%d/head %s head.sha', number, advertised !== '' && advertised === head ? 'equals' : 'DIFFERS FROM')
  if (advertised === '' || advertised !== head) process.exitCode = 1
}

if (connection.state === 'connected' && credential !== null) await promptCommands(credential.token)
