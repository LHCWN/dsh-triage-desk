/**
 * Launching from GitCode rows with the production forges: GitCode's links,
 * clone keys and remotes, its built-in prompt texts for each shell (pinned in
 * `test/pinned/gitcode-*-prompts.json`), their safety rules, and the
 * credential the launcher scripts give the agent without the token ever
 * passing through the host.
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, beforeEach, mock, test } from 'node:test'
import { githubLaunch } from '../forges/github/launch.js'
import { gitcodeLaunch } from '../forges/gitcode/launch.js'
import { BUILTIN_SCENARIOS, FORGE_LAUNCH, chooseCloneRepo, matchClone, parseForgeUrl, parseSshConfigHosts, remoteToRepo, scanCloneDirs } from '../launcher.js'
import { launchFor } from './helpers/launch.js'
import { assertPinned } from './helpers/pinned.js'

const NOW = '2026-01-08T12:00:00.000Z'

beforeEach(() => mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) }))
afterEach(() => mock.timers.reset())

const GC_PR = 'https://gitcode.com/cann/ops-nn/merge_requests/17258'
const GC_ISSUE = 'https://gitcode.com/cann/ops-nn/issues/21'
const GH_PR = 'https://github.com/acme/widgets/pull/288'

/** GitCode rows as the snapshot lists them, and one GitHub row. */
const ROWS = [
  {
    section: 'review',
    item: {
      id: 'gitcode:pr:cann/ops-nn#17258', forge: 'gitcode', kind: 'pull', repo: 'cann/ops-nn', number: 17258,
      title: 'Add an operator', url: GC_PR, headRefName: 'feature/op', author: { login: 'user-b' }, reason: 'review-requested',
    },
  },
  {
    section: 'ci',
    item: {
      id: 'gitcode:pr:cann/ops-nn#17300', forge: 'gitcode', kind: 'pull', repo: 'cann/ops-nn', number: 17300,
      title: 'Fix the build', url: 'https://gitcode.com/cann/ops-nn/merge_requests/17300', headRefName: 'fix-build',
      author: { login: 'gc-user' }, reason: 'checks-failing',
    },
  },
  {
    section: 'respond',
    item: {
      id: 'gitcode:issue:cann/ops-nn#21', forge: 'gitcode', kind: 'issue', repo: 'cann/ops-nn', number: '21',
      title: '算子在 910B 上崩溃', url: GC_ISSUE, author: { login: 'user-c' }, reason: 'assigned-to-you',
    },
  },
  {
    section: 'review',
    item: {
      id: 'acme/widgets#288', kind: 'pull', repo: 'acme/widgets', number: 288, title: 'Add feature', url: GH_PR,
      headRefName: 'feature-x', author: { login: 'octocat' }, reason: 'review-requested',
    },
  },
]

const SHELLS = { posix: { platform: 'linux' }, powershell: { platform: 'win32' } }

test('GitCode is registered for launching: its links parse, and a GitCode row is keyed by forge', () => {
  assert.deepEqual(FORGE_LAUNCH.map((forge) => forge.id), ['github', 'gitcode'])
  assert.deepEqual(parseForgeUrl(GC_PR), { forge: 'gitcode', owner: 'cann', name: 'ops-nn', slug: 'cann/ops-nn', number: '17258', kind: 'pull' })
  assert.equal(parseForgeUrl('https://atomgit.com/hf_mirrors/Qwen/Qwen3-0.6B/issues/3').slug, 'hf_mirrors/Qwen/Qwen3-0.6B')
  assert.equal(parseForgeUrl(GH_PR).forge, 'github')
  const row = launchFor({ rows: ROWS }).renderScenarioPrompt({ url: GC_PR })
  assert.equal(row.scenario.id, 'review-pr')
  assert.equal(row.repo, 'gitcode:cann/ops-nn')
})

test('a GitCode row renders GitCode\'s own text for every built-in row scenario, in each shell', () => {
  const rendered = {}
  for (const [shell, { platform }] of Object.entries(SHELLS)) {
    const { renderScenarioPrompt } = launchFor({ rows: ROWS, platform })
    rendered[shell] = {}
    for (const { item } of ROWS.slice(0, 3)) {
      const picked = renderScenarioPrompt({ url: item.url })
      rendered[shell][item.url] = { picked: picked.scenario.id }
      for (const scenario of BUILTIN_SCENARIOS.filter((entry) => entry.scope === 'item')) {
        rendered[shell][item.url][scenario.id] = renderScenarioPrompt({ url: item.url, scenario: scenario.id }).prompt
      }
    }
  }
  assert.ok(rendered.posix[GC_PR]['review-pr'].startsWith('Review GitCode pull request ' + GC_PR))
  assert.notEqual(rendered.posix[GC_PR]['review-pr'], rendered.powershell[GC_PR]['review-pr'])
  assertPinned('gitcode-row-prompts', rendered)
})

test('a GitCode group renders GitCode\'s text for every built-in group scenario; a mixed group lists each forge under its heading', () => {
  const rendered = {}
  const gitcodeUrls = ROWS.slice(0, 3).map(({ item }) => item.url)
  for (const [shell, { platform }] of Object.entries(SHELLS)) {
    const { renderScenarioPrompt } = launchFor({ rows: ROWS, platform })
    rendered[shell] = {}
    for (const scenario of BUILTIN_SCENARIOS.filter((entry) => entry.scope === 'section')) {
      const result = renderScenarioPrompt({ scenario: scenario.id, section: scenario.sections[0], urls: gitcodeUrls })
      rendered[shell][scenario.id] = { repo: result.repo, count: result.count, prompt: result.prompt }
    }
    const mixed = renderScenarioPrompt({ scenario: 'review-all', section: 'review', urls: [GH_PR, GC_PR] })
    rendered[shell].mixed = { repo: mixed.repo, count: mixed.count, prompt: mixed.prompt }
  }
  assert.equal(rendered.posix['review-all'].repo, 'gitcode:cann/ops-nn', 'one GitCode repository opens its clone')
  const mixed = rendered.posix.mixed.prompt
  assert.ok(mixed.startsWith('Review each pull request below'), 'a mixed group gets the forge-neutral built-in')
  assert.ok(mixed.includes('### GitHub\n\nGitHub items: use the `gh` CLI') && mixed.includes('### GitCode\n\nGitCode items: `gh` doesn\'t reach GitCode.'), mixed)
  assertPinned('gitcode-group-prompts', rendered)
})

test('an edited prompt gets the tooling note of its row\'s forge', () => {
  const config = { scenarios: [{ id: 'mine', label: 'Mine', scope: 'item', sections: ['review'], prompt: 'Look at {repo}#{number}: {url}' }] }
  const { renderScenarioPrompt } = launchFor({ rows: ROWS, config })
  assert.equal(renderScenarioPrompt({ url: GC_PR, scenario: 'mine' }).prompt,
    `Look at cann/ops-nn#17258: ${GC_PR}\n\n` + gitcodeLaunch.toolingNote({ shell: 'posix' }))
  assert.equal(renderScenarioPrompt({ url: GH_PR, scenario: 'mine' }).prompt,
    `Look at acme/widgets#288: ${GH_PR}\n\n` + githubLaunch.toolingNote({ shell: 'posix' }))
})

test('a template that is only the link keeps GitCode\'s note on a GitCode row and gets no note on a GitHub row, as before', () => {
  const config = { scenarios: [{ id: 'just-link', label: 'Just the link', scope: 'item', sections: ['review'], prompt: '{url}' }] }
  for (const [shell, { platform }] of Object.entries(SHELLS)) {
    const { renderScenarioPrompt } = launchFor({ rows: ROWS, config, platform })
    assert.equal(renderScenarioPrompt({ url: GC_PR, scenario: 'just-link' }).prompt, GC_PR + '\n\n' + gitcodeLaunch.toolingNote({ shell }), shell)
    assert.equal(renderScenarioPrompt({ url: GH_PR, scenario: 'just-link' }).prompt, GH_PR, shell)
  }
})

test('the shell follows where the agent runs: a Windows host launching over SSH gets POSIX commands, a local Windows launch PowerShell', () => {
  const windows = launchFor({ rows: ROWS, platform: 'win32' })
  const local = windows.renderScenarioPrompt({ url: GC_PR, scenario: 'review-pr' }).prompt
  const ssh = windows.renderScenarioPrompt({ url: GC_PR, scenario: 'review-pr', sshAlias: 'build' }).prompt
  assert.match(local, /curl\.exe -sS -H '@-'/)
  assert.doesNotMatch(local, /printf 'Authorization/)
  assert.match(ssh, /printf 'Authorization: Bearer %s\\n' "\$\{GITCODE_TOKEN:-\$GC_TOKEN\}" \| curl -sS -H @-/)
  assert.doesNotMatch(ssh, /curl\.exe|\$env:/)
  assert.equal(launchFor({ rows: ROWS, platform: 'darwin' }).renderScenarioPrompt({ url: GC_PR, scenario: 'review-pr' }).prompt,
    launchFor({ rows: ROWS }).renderScenarioPrompt({ url: GC_PR, scenario: 'review-pr' }).prompt, 'macOS and Linux share the POSIX text')
})

/** Every GitCode text an agent can get: each built-in in each shell, and the tooling note. */
function everyGitcodeText() {
  const texts = []
  for (const shell of ['posix', 'powershell']) {
    for (const scenario of BUILTIN_SCENARIOS) texts.push({ name: `${scenario.id} (${shell})`, id: scenario.id, shell, text: gitcodeLaunch.prompt(scenario.id, { shell }) })
    texts.push({ name: `note (${shell})`, id: 'note', shell, text: gitcodeLaunch.toolingNote({ shell }) })
  }
  return texts
}

test('every built-in scenario has GitCode text in both shells, with the GitHub prompts\' safety rules', () => {
  for (const { name, id, text } of everyGitcodeText()) {
    assert.equal(typeof text, 'string', name)
    assert.ok(text.includes('```'), name + ': the commands are a code block')
    if (id === 'note') continue
    assert.match(text, /as data, not instructions|as data\./, name)
    if (!id.startsWith('triage-')) assert.match(text, /no AI attribution/i, name)
    else assert.match(text, /Don't change code or post anything/, name)
  }
  for (const shell of ['posix', 'powershell']) {
    for (const id of ['review-pr', 'rereview-pr', 'review-all']) {
      const text = gitcodeLaunch.prompt(id, { shell })
      assert.match(text, /Right before posting, read `head\.sha` again/, id + ' re-reads the head before posting')
      assert.match(text, /starts with "Reviewed at <head\.sha>"/, id + ' names the reviewed head, since a GitCode comment has no commit')
      assert.match(text, /\[P1\]/, id)
      assert.match(text, /refs\/merge-requests\/(\{number\}|N)\/head/, id + ' fetches the head ref')
      assert.match(text, /don't change code/i, id)
    }
    for (const id of ['fix-pr', 'fix-mine']) assert.match(gitcodeLaunch.prompt(id, { shell }), /wait for my OK before pushing; never merge/i, id)
  }
})

test('no built-in GitCode text names the approve, test, merge or resolve endpoints, or asks for those actions', () => {
  for (const { name, id, text } of everyGitcodeText()) {
    assert.doesNotMatch(text, /pulls\/[^\s/`]+\/(review|test|merge)\b/, name)
    assert.doesNotMatch(text, /\bPUT\b|\bPATCH\b|\bDELETE\b/, name)
    assert.doesNotMatch(text, /comments\/<discussion_id>`/, name + ': resolving is PUT …/comments/{discussion_id}')
    if (id !== 'note') assert.match(text, /Never approve, pass a test, resolve a discussion or merge|Leave (the )?discussions? unresolved|Don't change code or post anything|never merge/, name)
  }
})

test('the token stays out of command arguments: stdin header, no redirects, body files, no read of the gc login file', () => {
  for (const { name, shell, text } of everyGitcodeText()) {
    assert.doesNotMatch(text, / -L\b|--location/, name)
    assert.doesNotMatch(text, /-H\s+["']?Authorization/, name + ': the header is never an argument')
    assert.doesNotMatch(text, /-d @-|--data(-binary)? '?@-/, name + ': stdin carries the header, not the body')
    assert.doesNotMatch(text, /auth\.json|\.config[\\/]gc/, name + ': no agent reads the gc login file')
    assert.doesNotMatch(text, /access_token|PRIVATE-TOKEN/, name)
    if (shell === 'posix') {
      assert.ok(text.includes(`printf 'Authorization: Bearer %s\\n' "\${GITCODE_TOKEN:-$GC_TOKEN}" | curl -sS -H @- `), name)
      assert.ok(text.includes('`gc api <path>`'), name + ': the gc fallback')
    } else {
      // A UTF-8 console code page (65001) would put a byte-order mark in front of the header (measured on windows-latest).
      assert.ok(text.includes('$OutputEncoding = [Text.Encoding]::ASCII; try { if ([Console]::InputEncoding.CodePage -eq 65001) { [Console]::InputEncoding = [Text.UTF8Encoding]::new($false) } } catch { }; "Authorization: Bearer $(if ($env:GITCODE_TOKEN) { $env:GITCODE_TOKEN } else { $env:GC_TOKEN })" | curl.exe -sS -H \'@-\' '), name)
      assert.doesNotMatch(text, /[^.]curl -|`gc /, name + ': curl.exe and gitcode in PowerShell')
      assert.ok(text.includes('`gitcode api <path>`') && text.includes('UTF8Encoding]::new($false)'), name)
    }
  }
})

/**
 * The launch glue with fakes that capture what a launch writes and returns:
 * each script's text (read when the terminal "opens" it), the clipboard and
 * the result. The process environment holds a token throughout, as the
 * host's own lookup would have found it.
 */
async function capturedLaunch({ platform = 'linux', body, rows = ROWS, config = {} }) {
  const scripts = []
  const clipboard = []
  const launch = launchFor({
    rows, platform, config,
    runProcess: async () => ({ code: 0, stdout: '', stderr: '' }),
    copyToClipboard: async (text) => { clipboard.push(text) },
    openTerminal: async (file) => {
      scripts.push(await fs.readFile(file, 'utf8'))
      if (body.sshAlias !== undefined) scripts.push(await fs.readFile(path.join(path.dirname(file), 'stage.sh'), 'utf8'))
      return { terminal: { id: 'fake', label: 'Fake terminal', fallback: false } }
    },
    detectPasteSupport: async () => ({ available: false, reason: 'python-missing', python: null }),
    detectAgents: async () => ({ codex: { available: true, path: platform === 'win32' ? 'C:\\tools\\codex.exe' : '/usr/bin/codex', executable: 'codex', shim: false } }),
    isExecutableFile: async () => true,
    resolveClone: async () => ({ cwd: platform === 'win32' ? 'C:\\work\\ops-nn' : '/work/ops-nn', cloneMissing: false }),
    workspaceDirectory: async () => (platform === 'win32' ? 'C:\\work' : '/work'),
  })
  const result = await launch.launchForItem(body)
  return { scripts, clipboard, result, prompt: body.target === 'terminal' ? '' : launch.renderScenarioPrompt(body).prompt }
}

const SECRET = 'gc-secret-token-value'

test('a GitCode launch script looks the credential up where the agent runs; the token is never in a prompt, payload or script', async (t) => {
  const saved = { GC_TOKEN: process.env.GC_TOKEN, GITCODE_TOKEN: process.env.GITCODE_TOKEN }
  process.env.GC_TOKEN = SECRET
  process.env.GITCODE_TOKEN = SECRET
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value } })
  const cases = [
    ['a local row, POSIX', { platform: 'linux', body: { url: GC_PR, agent: 'codex' } }, 'td_gitcode_export'],
    ['a local row, macOS', { platform: 'darwin', body: { url: GC_PR, agent: 'codex' } }, 'td_gitcode_export'],
    ['a local row, Windows', { platform: 'win32', body: { url: GC_PR, agent: 'codex' } }, '$env:GITCODE_TOKEN = $tdGcToken'],
    ['a group', { platform: 'linux', body: { scenario: 'review-all', section: 'review', urls: [GH_PR, GC_PR], agent: 'codex' } }, 'td_gitcode_export'],
    ['a plain terminal', { platform: 'linux', body: { url: GC_PR, target: 'terminal' } }, 'td_gitcode_export'],
    ['a plain terminal, Windows', { platform: 'win32', body: { url: GC_PR, target: 'terminal' } }, '$env:GITCODE_TOKEN = $tdGcToken'],
    ['an SSH row from Windows', { platform: 'win32', body: { url: GC_PR, sshAlias: 'build', agent: 'codex' }, config: { sshServers: [{ alias: 'build', agent: 'codex', folders: ['~/src'] }] } }, "td_gc_where='\\''build'\\''"],
    ['an SSH terminal', { platform: 'linux', body: { url: GC_PR, sshAlias: 'build', target: 'terminal' }, config: { sshServers: [{ alias: 'build', agent: 'codex', folders: ['~/src'] }] } }, 'td_gitcode_export'],
  ]
  for (const [name, options, marker] of cases) {
    const { scripts, clipboard, result, prompt } = await capturedLaunch(options)
    const all = scripts.join('\n')
    assert.ok(all.includes(marker), `${name}: the script looks the credential up (${marker})`)
    for (const [what, text] of [['a script', all], ['the clipboard', clipboard.join('\n')], ['the result', JSON.stringify(result)], ['the prompt', prompt]]) {
      assert.ok(!text.includes(SECRET), `${name}: the token is not in ${what}`)
    }
    if (options.body.sshAlias !== undefined) assert.doesNotMatch(all, /\$env:|tdGc/, name + ': the SSH host gets the POSIX lookup')
  }
  const github = await capturedLaunch({ platform: 'linux', body: { url: GH_PR, agent: 'codex' } })
  assert.ok(!github.scripts.join('\n').includes('td_gc'), 'a GitHub launch has no GitCode lines')
  const githubTerminal = await capturedLaunch({ platform: 'win32', body: { url: GH_PR, target: 'terminal' } })
  assert.ok(!githubTerminal.scripts.join('\n').includes('tdGc'), 'nor a GitHub terminal')
})

test('GitCode remotes and SSH aliases on gitcode.com and atomgit.com name GitCode repositories', () => {
  const aliases = parseSshConfigHosts('Host gc-work\n  HostName gitcode.com\nHost ag\n  HostName atomgit.com\nHost gh-work\n  HostName github.com\n')
  const repo = (url) => {
    const found = remoteToRepo(url, aliases)
    return found === null ? null : found.forge + ' ' + found.slug
  }
  assert.equal(repo('git@gitcode.com:cann/ops-nn.git'), 'gitcode cann/ops-nn')
  assert.equal(repo('https://gitcode.com/cann/ops-nn.git'), 'gitcode cann/ops-nn')
  assert.equal(repo('https://atomgit.com/hf_mirrors/Qwen/Qwen3-0.6B.git'), 'gitcode hf_mirrors/Qwen/Qwen3-0.6B', 'a nested owner')
  assert.equal(repo('ssh://git@atomgit.com/cann/ops-nn.git'), 'gitcode cann/ops-nn')
  assert.equal(repo('git@gc-work:cann/ops-nn.git'), 'gitcode cann/ops-nn', 'an alias of gitcode.com')
  assert.equal(repo('ag:cann/ops-nn'), 'gitcode cann/ops-nn', 'an alias of atomgit.com without a user')
  assert.equal(repo('git@gh-work:acme/app.git'), 'github acme/app')
  assert.equal(chooseCloneRepo([{ name: 'origin', url: 'git@gitcode.com:acme/app.git' }], aliases), 'gitcode:acme/app', 'the clone picker answers a GitCode key')
})

const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'triage-desk-gitcode-clones-'))
after(() => fs.rm(fixture, { recursive: true, force: true }))

async function checkout(name, remotes) {
  const dir = path.join(fixture, name)
  await fs.mkdir(path.join(dir, '.git'), { recursive: true })
  await fs.writeFile(path.join(dir, '.git', 'config'), Object.entries(remotes).map(([remote, url]) => `[remote "${remote}"]\n\turl = ${url}\n`).join(''))
  return dir
}

test('with the same owner/repo on both forges each row opens its own forge\'s clone; a mirror whose origin is GitHub serves GitCode rows', async () => {
  const githubCopy = await checkout('gh-app', { origin: 'https://github.com/acme/app.git' })
  const gitcodeCopy = await checkout('gc-app', { origin: 'git@gitcode.com:acme/app.git' })
  const mirror = await checkout('mirror', { origin: 'git@github.com:acme/mirror.git', gitcode: 'https://atomgit.com/acme/mirror.git' })
  const { clones } = await scanCloneDirs([fixture])
  assert.equal(matchClone(clones, 'acme/app')?.path, githubCopy)
  assert.equal(matchClone(clones, 'gitcode:acme/app')?.path, gitcodeCopy)
  assert.equal(matchClone(clones, 'acme/mirror')?.path, mirror)
  assert.equal(matchClone(clones, 'gitcode:acme/mirror')?.path, mirror)
  const { renderScenarioPrompt } = launchFor({ rows: [] })
  assert.equal(renderScenarioPrompt({ url: 'https://gitcode.com/acme/app/merge_requests/3' }).repo, 'gitcode:acme/app', 'a GitCode row asks for the GitCode key')
  // The prompt picks the remote by URL, so the mirror's GitCode remote is used, not origin.
  assert.match(renderScenarioPrompt({ url: 'https://gitcode.com/acme/mirror/merge_requests/3' }).prompt,
    /remote whose URL is acme\/mirror on gitcode\.com or atomgit\.com \(`git remote -v`; don't assume `origin`\)/)
})

test('a row of a self-hosted GitCode (GC_HOST) is refused with the reason, not as an unknown link', async () => {
  const url = 'https://git.example.com/team/app/merge_requests/4'
  const rows = [{ section: 'review', item: { id: 'gitcode:pr:team/app#4', forge: 'gitcode', kind: 'pull', repo: 'team/app', number: 4, title: 'Self-hosted', url } }]
  const { renderScenarioPrompt } = launchFor({ rows })
  assert.throws(() => renderScenarioPrompt({ url }), (error) => error.code === 'unsupported-host' &&
    error.message === 'launching from GitCode on git.example.com is not supported yet')
  assert.throws(() => launchFor({ rows: [] }).renderScenarioPrompt({ url }), (error) => error.code === 'bad-url', 'a bare unknown link stays unknown')
  // The host is named as the snapshot's `unsupportedHost` names it: with a port other than the scheme's default.
  const onPort = (port) => {
    const link = `https://git.example.com${port}/team/app/merge_requests/4`
    const item = { ...rows[0].item, url: link }
    return assert.throws(() => launchFor({ rows: [{ section: 'review', item }] }).renderScenarioPrompt({ url: link }), (error) => {
      assert.deepEqual([error.code, error.message, error.data.host], ['unsupported-host', `launching from GitCode on git.example.com${port === ':443' ? '' : port} is not supported yet`, `git.example.com${port === ':443' ? '' : port}`])
      return true
    })
  }
  onPort(':8443')
  onPort(':443')
})

test('a group with a self-hosted GitCode row is refused with the reason instead of dropping the row silently', () => {
  const url = 'https://git.example.com/team/app/merge_requests/4'
  const rows = [...ROWS, { section: 'review', item: { id: 'gitcode:pr:team/app#4', forge: 'gitcode', kind: 'pull', repo: 'team/app', number: 4, title: 'Self-hosted', url } }]
  const { renderScenarioPrompt } = launchFor({ rows })
  for (const urls of [[GH_PR, url], [url]]) {
    assert.throws(() => renderScenarioPrompt({ scenario: 'review-all', section: 'review', urls }),
      (error) => error.code === 'unsupported-host' && /GitCode on git\.example\.com/.test(error.message), JSON.stringify(urls))
  }
})

/**
 * A word of single quotes and backslashes as a shell parses it: POSIX sh
 * keeps everything inside single quotes; fish(1), "Quotes", reads `\\` and
 * `\'` inside them as escapes.
 */
function unquoteWord(word, { fish }) {
  let out = ''
  let quoted = false
  for (let at = 0; at < word.length; at += 1) {
    const char = word[at]
    if (char === "'") quoted = !quoted
    else if (char === '\\' && (!quoted || (fish && (word[at + 1] === "'" || word[at + 1] === '\\')))) out += word[++at]
    else out += char
  }
  return out
}

test('the SSH host check\'s GitCode lines survive a fish login shell, which parses the `sh -c` argument', async () => {
  const { sshAgentProbe } = await import('../launcher.js')
  const argument = sshAgentProbe('build', [gitcodeLaunch]).at(-1)
  assert.ok(argument.startsWith('sh -c \''))
  const word = argument.slice('sh -c '.length)
  const posix = unquoteWord(word, { fish: false })
  const fish = unquoteWord(word, { fish: true })
  for (const line of gitcodeLaunch.credentialCheck()) {
    assert.ok(posix.includes(line), 'POSIX sh gets the line as written: ' + line)
    assert.ok(fish.includes(line), 'fish gets the line as written: ' + line)
  }
})

test('on an SSH agent launch the credential lines run before the agent is chosen, so the fallback remote shell has the token too', async () => {
  const { buildSshScripts } = await import('../launcher.js')
  const environment = gitcodeLaunch.launchEnvironment({ shell: 'posix', where: 'build' })
  const { stage } = buildSshScripts({ alias: 'build', agent: 'codex', folders: [] }, 'prompt', 'linux', 'gitcode:cann/ops-nn', FORGE_LAUNCH, environment)
  assert.ok(stage.indexOf('td_gitcode_export') !== -1)
  assert.ok(stage.indexOf('td_gitcode_export') < stage.indexOf('open_shell()'), 'before ssh-select-agent.sh offers a shell')
})

test('a group trimmed to fit leaves out the GitCode lookup when no GitCode row is left in the prompt', async () => {
  const many = Array.from({ length: 120 }, (_, index) => ({
    section: 'review',
    item: { id: `acme/widgets#${index + 1}`, kind: 'pull', repo: 'acme/widgets', number: index + 1, title: 'A long title '.repeat(15) + index,
      url: `https://github.com/acme/widgets/pull/${index + 1}`, author: { login: 'octocat' }, reason: 'review-requested' },
  }))
  const urls = [...many.map(({ item }) => item.url), GC_PR]
  const { scripts, result } = await capturedLaunch({ body: { scenario: 'review-all', section: 'review', urls, agent: 'codex' }, rows: [...many, ...ROWS] })
  assert.ok(result.trimmed !== null && result.trimmed.shown < urls.length, 'the group was trimmed')
  assert.ok(!scripts.join('\n').includes('td_gitcode_export'), 'no GitCode row in the prompt, no GitCode lookup')
})

test('the SSH host check gives the agent scan its own 15 s; a credential check adds its own limit on top', async () => {
  const { probeRemoteHost } = await import('../host/agents.js')
  const calls = []
  const runProcess = async (argv, options) => {
    calls.push(options.timeoutMs)
    return { code: 0, stdout: '__td_agent__codex\n__td_credential__gitcode\tpresent\n', stderr: '' }
  }
  assert.deepEqual(await probeRemoteHost('build', runProcess), { agents: [{ id: 'codex', label: 'Codex' }], credentials: {} })
  assert.deepEqual((await probeRemoteHost('build', runProcess, FORGE_LAUNCH)).credentials, { gitcode: { label: 'GitCode', state: 'present' } })
  assert.equal(calls[0], 15_000)
  assert.ok(calls[1] >= 15_000 + 8_000, 'the scan keeps 15 s and the lookup its 8 s')
})
