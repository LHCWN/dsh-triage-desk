/**
 * The GitCode adapter's assigned issues and mentions, read through the fake
 * GitCode API over the recorded fixtures and classified by the shared
 * classifier: `/user/issues?filter=assigned` and unread `type=mention`
 * notifications under *Needs your action*, the link parser turning a
 * notification into a row, failures that hide only their own rows, the
 * filter before the cap, and one snapshot store over GitHub and GitCode.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify } from '../classify.js'
import { createGitcodeAccount, createGitcodeAdapter } from '../forges/gitcode/index.js'
import { CONCURRENCY, MAX_ITEMS, MENTION_WINDOW_DAYS, scanGitcode } from '../forges/gitcode/scan.js'
import { normalizeSettings } from '../settings.js'
import { FAKE_CREDENTIAL, FAKE_TOKEN, assignedIssue, fakeGitcode, lookedUp, mentionOf, myPulls, recorded } from './fixtures/fake-gitcode.js'
import { fixedClock } from './helpers/forge-contract.js'
import { mixedSnapshot } from './helpers/mixed-snapshot.js'
import { tick } from './helpers/ticks.js'

const NOW = Date.parse('2026-12-01T00:00:00.000Z')
const RULES = { includeBotReviews: false, requireGreenChecks: true }
const ISSUE_URL = (repo, number) => `https://gitcode.com/${repo}/issues/${number}`
const PULL_URL = (repo, number) => `https://gitcode.com/${repo}/merge_requests/${number}`

/** The viewer's pull requests of `myPulls()` plus `issues` and `mentions`. */
function account({ issues = [], mentions = [] } = {}) {
  return { ...myPulls(), issues, mentions }
}

async function setup({ requests = account(), override, delay, config = {}, clock = fixedClock(NOW) } = {}) {
  const api = fakeGitcode({ requests, override, delay })
  const gitcode = createGitcodeAccount({ lookup: async () => lookedUp(FAKE_CREDENTIAL), clock })
  await gitcode.refresh()
  const settings = normalizeSettings({ forges: { gitcode: config } })
  const adapter = createGitcodeAdapter({ settings, transport: api.transport, clock, account: gitcode })
  return { api, adapter }
}

/** The *Needs your action* rows as `id reason`. */
const respond = (result) => classify(result.facts, { me: result.me, ...RULES }, NOW).respond.map((row) => `${row.id} ${row.reason}`)
const rowsOf = (result) => classify(result.facts, { me: result.me, ...RULES }, NOW).respond

test('assigned issues come from /user/issues?filter=assigned&state=open, newest first, and need my action with an issue ID', async () => {
  const issue = assignedIssue('cann/cann-local-lm', 79)
  const { api, adapter } = await setup({ requests: account({ issues: [issue] }) })
  const result = await adapter.fetch()
  assert.deepEqual(api.errors, [])
  assert.ok(api.seen.includes('/user/issues?filter=assigned&state=open&sort=updated_at&direction=desc&per_page=50&page=1'))
  assert.ok(!api.seen.some((entry) => entry.includes('progressing')), 'state=progressing is rejected by GitCode (#70) and never sent')
  assert.deepEqual(respond(result), [
    'gitcode:pr:openHiTLS/openhitls#1881 conflict',
    'gitcode:issue:cann/cann-local-lm#79 assigned-to-you',
  ])
  const row = rowsOf(result).find((each) => each.kind === 'issue')
  assert.equal(row.number, 79, 'the string number is a number')
  assert.equal(row.url, 'https://gitcode.com/cann/cann-local-lm/issues/79')
  assert.equal(row.repo, 'cann/cann-local-lm')
  assert.equal(row.updatedAt, '2026-11-30T14:23:41.000Z', '+08:00 times are UTC')
  assert.deepEqual(row.labels, [{ name: 'bug-report', color: 'DB2828' }])
  assert.deepEqual(row.assignees, ['me'])
})

test('a mention whose link spells the repository in another case still matches its item\'s row', async () => {
  const mentions = [mentionOf(PULL_URL('openhitls/OpenHiTLS', 1881)), mentionOf(ISSUE_URL('CANN/Cann-Local-LM', 79))]
  const { adapter } = await setup({ requests: account({ mentions, issues: [assignedIssue('cann/cann-local-lm', 79)] }) })
  assert.deepEqual(respond(await adapter.fetch()), [
    'gitcode:pr:openHiTLS/openhitls#1881 conflict',
    'gitcode:issue:cann/cann-local-lm#79 assigned-to-you',
  ])
})

test('an assigned issue GitCode returns for state=open is listed whatever its state says, unless closed or rejected', async () => {
  const issues = [
    assignedIssue('cann/ops-nn', 1, { state: 'progressing' }),
    assignedIssue('cann/ops-nn', 2, { state: 'closed' }),
    assignedIssue('cann/ops-nn', 3, { state: 'rejected' }),
    assignedIssue('cann/ops-nn', 4, { state: undefined }),
  ]
  const { adapter } = await setup({ requests: account({ issues }) })
  assert.deepEqual(rowsOf(await adapter.fetch()).filter((row) => row.kind === 'issue').map((row) => row.number).sort(), [1, 4])
})

test('an issue "in progress" is listed whatever workflow fields its row carries: that is issue_state, while state stays open (#70)', async () => {
  const inProgress = assignedIssue('cann/cann-local-lm', 80, { issue_state: '进行中', issue_state_detail: { title: '<redacted>', serial: 1, id: 288 } })
  const { adapter } = await setup({ requests: account({ issues: [inProgress] }) })
  assert.ok(respond(await adapter.fetch()).includes('gitcode:issue:cann/cann-local-lm#80 assigned-to-you'))
})

test('an issue row whose link names a pull request is skipped; one whose link GitCode\'s parser does not know keeps the repository it names', async () => {
  const misfiled = assignedIssue('cann/ops-nn', 5, { html_url: PULL_URL('cann/ops-nn', 5) })
  const elsewhere = assignedIssue('cann/ops-nn', 6, { html_url: 'https://code.example.com/cann/ops-nn/issues/6' })
  const { adapter } = await setup({ requests: account({ issues: [misfiled, elsewhere] }) })
  const rows = rowsOf(await adapter.fetch()).filter((row) => row.kind === 'issue')
  assert.deepEqual(rows.map((row) => [row.id, row.url]), [['gitcode:issue:cann/ops-nn#6', 'https://code.example.com/cann/ops-nn/issues/6']])
})

test('an issue and a pull request with the same number in the same repository stay two rows', async () => {
  const issue = assignedIssue('openHiTLS/openhitls', 1881)
  const { adapter } = await setup({ requests: account({ issues: [issue] }) })
  assert.deepEqual(respond(await adapter.fetch()), [
    'gitcode:pr:openHiTLS/openhitls#1881 conflict',
    'gitcode:issue:openHiTLS/openhitls#1881 assigned-to-you',
  ])
})

test('mentions come from unread type=mention notifications of the look-back window; the link names the item, the HTML text becomes plain', async () => {
  const mentions = [
    mentionOf(ISSUE_URL('cann/ops-nn', 12), { actor: 'user-b' }),
    mentionOf(`${PULL_URL('atomgit-cli/cli', 600)}#note_123`, { actor: 'user-c', createdAt: '2026-11-29T09:00:00+08:00' }),
  ]
  const { api, adapter } = await setup({ requests: account({ mentions }) })
  const result = await adapter.fetch()
  assert.deepEqual(api.errors, [])
  const since = new Date(NOW - MENTION_WINDOW_DAYS * 86_400_000 + 8 * 3_600_000).toISOString().slice(0, 19) + '+08:00'
  assert.equal(since, '2026-11-01T08:00:00+08:00')
  assert.ok(api.seen.includes(`/notifications?type=mention&state=unread&since=${encodeURIComponent(since)}&per_page=50&page=1`))
  const rows = rowsOf(result).filter((row) => row.reason === 'mentioned')
  assert.deepEqual(rows.map((row) => [row.id, row.kind, row.number, row.repo]), [
    ['gitcode:pr:atomgit-cli/cli#600', 'pull', 600, 'atomgit-cli/cli'],
    ['gitcode:issue:cann/ops-nn#12', 'issue', 12, 'cann/ops-nn'],
  ])
  const issueRow = rows.find((row) => row.kind === 'issue')
  assert.equal(issueRow.title, 'user-b mentioned you: please look')
  assert.equal(issueRow.author.login, 'user-b', 'the row names who mentioned me')
  assert.equal(issueRow.updatedAt, '2026-11-30T02:00:00.000Z')
  assert.equal(issueRow.url, ISSUE_URL('cann/ops-nn', 12))
})

test('an unread mention by a bot stays a row with the bot marked; one by a bot named in meLogins is mine; a mention carries no comments to weigh', async () => {
  const mentions = [
    mentionOf(ISSUE_URL('cann/ops-nn', 13), { actor: 'ci-bot' }),
    mentionOf(ISSUE_URL('cann/ops-nn', 14), { actor: 'helper-robot' }),
  ]
  const { adapter } = await setup({ requests: account({ mentions }), config: { meLogins: ['helper-robot'] } })
  const result = await adapter.fetch()
  const facts = result.facts.sources.flatMap((source) => source.mentions)
  assert.deepEqual(facts.map((fact) => [fact.number, fact.author.isBot, fact.comments]), [[13, true, []], [14, true, []]],
    'a notification is the mention itself: GitCode marks its actor as its other reads do, and no comments are read after it')
  const rows = rowsOf(result).filter((row) => row.reason === 'mentioned')
  assert.deepEqual(rows.map((row) => [row.id, row.author.login, row.author.isBot]), [['gitcode:issue:cann/ops-nn#13', 'ci-bot', true]],
    'a bot\'s mention asks me as a person\'s does, as on GitHub; a bot that acts for me does not')
})

test('read notifications, mentions older than the window, links that are no issue or pull request, and my own mentions are not rows, without a warning', async () => {
  const old = mentionOf(ISSUE_URL('cann/ops-nn', 1), { createdAt: '2026-10-01T10:00:00+08:00' })
  const entries = [
    mentionOf(ISSUE_URL('cann/ops-nn', 2), { unread: false }),
    old,
    mentionOf('https://gitcode.com/org/my-org/setting/member'),
    mentionOf('https://gitcode.com/cann/ops-nn/commit/0123abc'),
    mentionOf('https://example.com/cann/ops-nn/issues/3'),
    mentionOf('not a link'),
    { ...mentionOf(ISSUE_URL('cann/ops-nn', 4)), html_url: undefined },
    mentionOf(ISSUE_URL('cann/ops-nn', 5), { actor: 'me' }),
    null,
    mentionOf(ISSUE_URL('cann/ops-nn', 6)),
  ]
  // GitCode filters by state and since itself; this answer ignores both, so the adapter must too.
  const { adapter } = await setup({
    override: (path, query) => (path === '/notifications' && query.get('type') === 'mention' ? { status: 200, headers: { total_count: '10', total_page: '1' }, body: { total: entries.length, list: entries } } : undefined),
  })
  const result = await adapter.fetch()
  assert.deepEqual(rowsOf(result).filter((row) => row.reason === 'mentioned').map((row) => row.id), ['gitcode:issue:cann/ops-nn#6'])
  assert.deepEqual(result.warnings, [])
})

test('script and style blocks, tags and entities leave a mention\'s text; a mention without text is named by its item', async () => {
  const html = '<script>alert(1)</script><style>a{}</style><p>user-a&nbsp;在 <a href="x">!12 &lt;Fix&gt;</a> 中@了你 &#x4f60;&#22909; &amp;&bogus; &#0;</p>\n\t<img src=x onerror=alert(2)>'
  const entries = [mentionOf(ISSUE_URL('cann/ops-nn', 7), { content: html }), mentionOf(ISSUE_URL('cann/ops-nn', 8), { content: '<br/>' })]
  const { adapter } = await setup({ requests: account({ mentions: entries }) })
  const rows = rowsOf(await adapter.fetch())
  assert.equal(rows.find((row) => row.number === 7).title, 'user-a 在 !12 <Fix> 中@了你 你好 &&bogus; &#0;')
  assert.equal(rows.find((row) => row.number === 8).title, 'cann/ops-nn#8')
  const long = mentionOf(ISSUE_URL('cann/ops-nn', 9), { content: 'x'.repeat(500) })
  const emoji = mentionOf(ISSUE_URL('cann/ops-nn', 10), { content: 'y'.repeat(198) + '😀'.repeat(5) })
  const tagCut = mentionOf(ISSUE_URL('cann/ops-nn', 11), { content: 'hello ' + ' '.repeat(19_990) + '<a href="https://gitcode.com/user-a">user-a</a>' })
  const cutRows = rowsOf(await (await setup({ requests: account({ mentions: [long, emoji, tagCut] }) })).adapter.fetch())
  const cut = cutRows.find((row) => row.number === 9)
  assert.ok(cut.title.length <= 200 && cut.title.endsWith('…'), 'a long text is cut')
  const emojiTitle = cutRows.find((row) => row.number === 10).title
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(emojiTitle), 'no character is cut in half')
  assert.equal(cutRows.find((row) => row.number === 11).title, 'hello', 'a tag cut by the length bound leaves no markup')
})

test('a mention on an item that already needs my action adds no second row; several mentions of one item are one row at the newest', async () => {
  const mentions = [
    mentionOf(PULL_URL('openHiTLS/openhitls', 1881)),
    mentionOf(ISSUE_URL('cann/cann-local-lm', 79), { createdAt: '2026-11-28T10:00:00+08:00' }),
    mentionOf(ISSUE_URL('cann/ops-nn', 3), { createdAt: '2026-11-20T10:00:00+08:00' }),
    mentionOf(ISSUE_URL('cann/ops-nn', 3), { actor: 'user-d', createdAt: '2026-11-25T10:00:00+08:00' }),
  ]
  const { adapter } = await setup({ requests: account({ mentions, issues: [assignedIssue('cann/cann-local-lm', 79)] }) })
  const result = await adapter.fetch()
  assert.deepEqual(respond(result), [
    'gitcode:pr:openHiTLS/openhitls#1881 conflict',
    // The assigned issue keeps its own row, title and labels; its mention adds nothing.
    'gitcode:issue:cann/cann-local-lm#79 assigned-to-you',
    'gitcode:issue:cann/ops-nn#3 mentioned',
  ])
  const assigned = rowsOf(result).find((row) => row.number === 79)
  assert.equal(assigned.title, '<redacted>')
  assert.deepEqual(assigned.labels, [{ name: 'bug-report', color: 'DB2828' }])
  const three = rowsOf(result).find((row) => row.number === 3)
  assert.equal(three.author.login, 'user-d')
  assert.equal(three.updatedAt, '2026-11-25T02:00:00.000Z')
})

for (const [status, name] of [[404, 'pull-reviews-not-found'], [403, 'error-forbidden']]) {
  test(`a ${status} from the notifications endpoint hides mentions with a warning and keeps every other GitCode row`, async () => {
    const { adapter } = await setup({
      requests: account({ issues: [assignedIssue('cann/cann-local-lm', 79)] }),
      override: (path, query) => (path === '/notifications' && query.get('type') === 'mention' ? { status, headers: {}, body: recorded(name).body } : undefined),
    })
    const result = await adapter.fetch()
    assert.deepEqual(respond(result), ['gitcode:pr:openHiTLS/openhitls#1881 conflict', 'gitcode:issue:cann/cann-local-lm#79 assigned-to-you'])
    assert.deepEqual(classify(result.facts, { me: result.me, ...RULES }, NOW).merge.map((row) => row.id), ['gitcode:pr:atomgit-cli/cli#646'])
    assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.kind]), [['mentions-unavailable', undefined]], 'a non-limit warning: GitCode is incomplete')
    assert.match(result.warnings[0].message, /^GitCode mentions are hidden: /)
  })
}

test('a failed assigned-issue read loses only the issues, with a warning; mentions and pull requests stay', async () => {
  const { adapter } = await setup({
    requests: account({ mentions: [mentionOf(ISSUE_URL('cann/ops-nn', 12))], issues: [assignedIssue('cann/cann-local-lm', 79)] }),
    override: (path) => (path === '/user/issues' ? { status: 502, headers: {}, body: null } : undefined),
  })
  const result = await adapter.fetch()
  assert.deepEqual(respond(result), ['gitcode:pr:openHiTLS/openhitls#1881 conflict', 'gitcode:issue:cann/ops-nn#12 mentioned'])
  assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.kind]), [['request-failed', undefined]])
  assert.match(result.warnings[0].message, /^GitCode assigned issues: /)
})

test('a 403 on assigned issues names the issue permission as the token page does', async () => {
  for (const name of ['error-scope-issue', 'error-forbidden']) {
    const { adapter } = await setup({ override: (path) => (path === '/user/issues' ? { status: 403, headers: {}, body: recorded(name).body } : undefined) })
    const result = await adapter.fetch()
    assert.match(result.warnings[0].message, /lacks a permission: read-only access to issues \(read_issue\)/, `${name}: from the body, else from the endpoint`)
  }
})

test('the organization filter and the personal toggle apply to issues and mentions before their cap of 50', async () => {
  const busy = Array.from({ length: 60 }, (_, index) => assignedIssue(`busy-org/repo${index}`, index + 1, { updated_at: `2026-11-${String(10 + (index % 18)).padStart(2, '0')}T10:00:00+08:00` }))
  const selected = assignedIssue('cann/ops-nn', 900, { updated_at: '2026-10-01T10:00:00+08:00' })
  const personal = assignedIssue('me/dotfiles', 7)
  const mentions = [mentionOf(ISSUE_URL('busy-org/repo1', 5)), mentionOf(ISSUE_URL('hf_mirrors/Qwen/Qwen3-0.6B', 2)), mentionOf(PULL_URL('me/dotfiles', 3))]
  const requests = account({ issues: [...busy, selected, personal], mentions })

  const filtered = await (await setup({ requests, config: { orgs: ['cann', 'hf_mirrors/Qwen'], includePersonal: false } })).adapter.fetch()
  assert.deepEqual(respond(filtered), ['gitcode:issue:hf_mirrors/Qwen/Qwen3-0.6B#2 mentioned', 'gitcode:issue:cann/ops-nn#900 assigned-to-you'])
  assert.deepEqual(filtered.warnings, [])

  const everything = await (await setup({ requests })).adapter.fetch()
  const issueRows = rowsOf(everything).filter((row) => row.reason === 'assigned-to-you')
  assert.equal(issueRows.length, MAX_ITEMS)
  assert.ok(issueRows.some((row) => row.id === 'gitcode:issue:me/dotfiles#7'), 'the newest are kept')
  assert.ok(!issueRows.some((row) => row.number === 900), 'the oldest is cut')
  assert.deepEqual(everything.warnings.map((warning) => [warning.code, warning.kind, warning.params]),
    [['prs-truncated', 'limit', { list: 'assignedIssues', read: MAX_ITEMS, total: 62 }]])
  assert.deepEqual(everything.sources.map((source) => `${source.kind}:${source.login}`).slice(0, 1), ['user:me'], 'the personal source first')
  assert.ok(everything.sources.some((source) => source.login === 'hf_mirrors'), 'a nested owner\'s top namespace is its source')
})

test('mentions past one page are read as total_page announces them, with a limit past the page bound', async () => {
  const mentions = Array.from({ length: 230 }, (_, index) => mentionOf(ISSUE_URL(`org${index}/app`, index + 1)))
  const { adapter, api } = await setup({ requests: account({ mentions }) })
  const result = await adapter.fetch()
  const pages = api.seen.filter((entry) => entry.startsWith('/notifications?type=mention')).map((entry) => new URLSearchParams(entry.split('?')[1]).get('page'))
  assert.deepEqual(pages, ['1', '2', '3', '4'])
  assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.params.list, warning.params.read, warning.params.total]), [
    ['prs-truncated', 'mentions', 200, 230],
    ['prs-truncated', 'mentions', MAX_ITEMS, 200],
  ])
})

test('a cut mention list without total_count takes the total from the answer\'s body', async () => {
  const mentions = Array.from({ length: 230 }, (_, index) => mentionOf(ISSUE_URL(`org${index}/app`, index + 1)))
  const { adapter } = await setup({
    requests: account(),
    override: (path, query) => {
      if (path !== '/notifications' || query.get('type') !== 'mention') return undefined
      const page = Number(query.get('page'))
      return { status: 200, headers: { total_page: '5' }, body: { total: 230, list: mentions.slice((page - 1) * 50, page * 50) } }
    },
  })
  const result = await adapter.fetch()
  assert.deepEqual(result.warnings.find((warning) => warning.params.list === 'mentions').params, { list: 'mentions', read: 200, total: 230 })
})

test('without a filter one page of assigned issues is read, since it holds the 50 newest; with one, further pages are read for the filter', async () => {
  const issues = Array.from({ length: 230 }, (_, index) => assignedIssue(`org${index}/app`, index + 1, { updated_at: `2026-11-${String(1 + (index % 28)).padStart(2, '0')}T10:00:00+08:00` }))
  const pagesOf = (api) => api.seen.filter((entry) => entry.startsWith('/user/issues')).map((entry) => new URLSearchParams(entry.split('?')[1]).get('page'))
  const plain = await setup({ requests: account({ issues }) })
  const result = await plain.adapter.fetch()
  assert.deepEqual(pagesOf(plain.api), ['1'])
  assert.equal(rowsOf(result).filter((row) => row.reason === 'assigned-to-you').length, MAX_ITEMS)
  assert.ok(rowsOf(result).every((row) => row.kind !== 'issue' || row.updatedAt >= '2026-11-22'), 'the newest 50 (days 28 to 22), as GitCode orders them')
  assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.params.list, warning.params.read, warning.params.total]), [
    ['prs-truncated', 'assignedIssues', MAX_ITEMS, 230],
  ])
  const filtered = await setup({ requests: account({ issues }), config: { orgs: ['org229'] } })
  const found = await filtered.adapter.fetch()
  assert.deepEqual(pagesOf(filtered.api), ['1', '2', '3', '4', '5'])
  assert.deepEqual(respond(found), ['gitcode:issue:org229/app#230 assigned-to-you'])
  assert.deepEqual(found.warnings, [])
})

test('the issue and mention reads share the 4-at-a-time queue with every other request', async () => {
  const { adapter, api } = await setup({
    requests: account({ issues: [assignedIssue('cann/ops-nn', 1)], mentions: [mentionOf(ISSUE_URL('cann/ops-nn', 2))] }),
    delay: tick,
  })
  await adapter.fetch()
  assert.equal(api.state.maxInFlight, CONCURRENCY)
  assert.deepEqual(api.seen.slice(0, 7).map((entry) => entry.split('?')[0]), ['/user', '/user/pulls', '/user/pulls', '/user/pulls', '/user/issues', '/notifications', '/notifications'])
})

test('no token and no email from an issue author, an assignee or a mention\'s actor reaches a fact or a row', async () => {
  const issue = assignedIssue('cann/ops-nn', 1)
  issue.user = { ...issue.user, email: 'author@example.com' }
  issue.assignees = issue.assignees.map((person) => ({ ...person, email: 'me@example.com' }))
  const mention = mentionOf(ISSUE_URL('cann/ops-nn', 2))
  mention.actor = { ...mention.actor, email: 'actor@example.com' }
  const { adapter } = await setup({ requests: account({ issues: [issue], mentions: [mention] }) })
  const result = await adapter.fetch()
  const text = JSON.stringify({ result, rows: classify(result.facts, { me: result.me, ...RULES }, NOW) })
  assert.ok(!text.includes('@example.com'))
  assert.ok(!text.includes(FAKE_TOKEN))
})

test('in one snapshot, GitCode\'s assigned issue and mention join GitHub\'s Needs your action, counted, each naming its forge', async () => {
  const { snapshot } = await mixedSnapshot({ now: NOW, gitcode: account({ issues: [assignedIssue('cann/cann-local-lm', 79)], mentions: [mentionOf(ISSUE_URL('cann/ops-nn', 12))] }) })
  assert.equal(snapshot.status, 'ok')
  const respondSection = snapshot.sections.find((section) => section.id === 'respond')
  assert.deepEqual(respondSection.items.map((item) => [item.id, item.kind, item.forge]), [
    ['gitcode:pr:openHiTLS/openhitls#1881', 'pull', 'gitcode'],
    ['gitcode:issue:cann/cann-local-lm#79', 'issue', 'gitcode'],
    ['gitcode:issue:cann/ops-nn#12', 'issue', 'gitcode'],
  ])
  assert.equal(snapshot.counts.respond, 3)
  assert.equal(snapshot.meta.forges.gitcode.outcome, 'complete')
  assert.equal(snapshot.meta.forges.gitcode.rateLimit.cost, 13, '/user, three pull lists, issues, mentions, pull request notifications, and two pull requests\' detail, runs and comments')
})

test('a scan without the time to start the mention window from fails at once with a clear error', async () => {
  const settings = normalizeSettings({}).forges.gitcode
  const client = { requests: 0, get: () => assert.fail('no request without a time') }
  await assert.rejects(scanGitcode({ settings, client }), (error) => error instanceof TypeError && /now/.test(error.message))
})
