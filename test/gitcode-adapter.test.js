/**
 * The GitCode adapter's review requests, read through the fake GitCode API
 * over the recorded fixtures: which pull requests are awaiting the viewer,
 * the organization filter before the cap, the 429 wait, the request plan,
 * and that no token or email ever leaves the adapter.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify } from '../classify.js'
import { ForgeError } from '../forges/contract.js'
import { createGitcodeAccount, createGitcodeAdapter } from '../forges/gitcode/index.js'
import { CONCURRENCY, MAX_PENDING_LOGS, MAX_PULLS } from '../forges/gitcode/scan.js'
import { normalizeSettings } from '../settings.js'
import { FAKE_CREDENTIAL, FAKE_TOKEN, assignedIssue, fakeGitcode, lookedUp, mentionOf, notificationOf, recorded, requestsOf, reviewRequests, syntheticRow, withViewer } from './fixtures/fake-gitcode.js'
import { fixedClock } from './helpers/forge-contract.js'
import { tick, ticks } from './helpers/ticks.js'

const NOW = Date.parse('2026-12-01T00:00:00.000Z')
const credential = FAKE_CREDENTIAL

/** The adapter over the fake, its account finding `found`; `wrap(transport)` may change requests on their way. */
async function setup({ fake = {}, config = {}, clock = fixedClock(NOW), found = credential, wrap = (transport) => transport } = {}) {
  const api = fakeGitcode(fake)
  const account = createGitcodeAccount({ lookup: async () => lookedUp(found), clock })
  await account.refresh()
  const settings = normalizeSettings({ forges: { gitcode: config } })
  const adapter = createGitcodeAdapter({ settings, transport: wrap(api.transport), clock, account })
  return { api, adapter, account, clock }
}

const review = (result) => classify(result.facts, { me: result.me, includeBotReviews: false, requireGreenChecks: true }, NOW).review
// The `page` of a request as `seen` lists it.
const pageOf = (entry) => new URLSearchParams(entry.split('?')[1]).get('page')

test('review requests the viewer has not accepted are awaiting review, each reason naming the role', async () => {
  const { adapter, api } = await setup()
  const result = await adapter.fetch()
  assert.deepEqual(api.errors, [])
  const rows = review(result)
  assert.deepEqual(rows.map((row) => [row.id, row.reasonDetail]).sort(), [
    // Listed in both scopes and named in no role by its detail: shown, not lost (#84).
    ['gitcode:pr:atomgit-cli/cli#646', 'direct approval request'],
    ['gitcode:pr:openHiTLS/openhitls#1968', 'direct approval request'],
  ])
  assert.ok(!rows.some((row) => row.id === 'gitcode:pr:openHiTLS/openhitls#1881'), 'a request the viewer already accepted is not awaiting them')
  assert.equal(result.facts.sources.flatMap((facts) => facts.pulls).length, 3, 'the accepted one is a fact; the classifier closes it')
  assert.deepEqual(result.sources.map((source) => `${source.kind}:${source.login}`).sort(), ['org:atomgit-cli', 'org:openHiTLS'])
})

test('where the detail names the viewer nowhere, each scope stands in with the role it lists: need_my_review approval, need_my_approve review', async () => {
  const rows = { need_my_review: [syntheticRow('cann/ops-nn', 1)], need_my_approve: [syntheticRow('cann/ops-nn', 2)] }
  const details = { 'cann/ops-nn#1': rows.need_my_review[0], 'cann/ops-nn#2': rows.need_my_approve[0] }
  const result = await (await setup({ fake: { requests: { rows, details } } })).adapter.fetch()
  assert.deepEqual(review(result).map((row) => [row.number, row.reasonDetail]).sort(), [[1, 'direct approval request'], [2, 'assigned to you for review']])
})

test('a read is one /user, the two review scopes and created_by_me newest first, assigned issues, mentions, pull request notifications, one detail per review request, the log and comments of the one I accepted, and the log of the one pending', async () => {
  const { adapter, api } = await setup()
  await adapter.fetch()
  const lists = api.seen.filter((entry) => entry.startsWith('/user/pulls'))
  assert.deepEqual(lists, [
    '/user/pulls?state=open&sort=updated&direction=desc&scope=need_my_review&per_page=50&page=1',
    '/user/pulls?state=open&sort=updated&direction=desc&scope=need_my_approve&per_page=50&page=1',
    '/user/pulls?state=open&sort=updated&direction=desc&scope=created_by_me&per_page=50&page=1',
  ])
  assert.equal(api.seen[0], '/user')
  assert.deepEqual(api.seen.filter((entry) => /^\/(user\/issues|notifications)\?/.test(entry)), [
    '/user/issues?filter=assigned&state=open&sort=updated_at&direction=desc&per_page=50&page=1',
    '/notifications?type=mention&state=unread&since=2026-11-01T08%3A00%3A00%2B08%3A00&per_page=50&page=1',
    '/notifications?type=pull_request&state=all&since=2026-11-01T08%3A00%3A00%2B08%3A00&per_page=50&page=1',
  ])
  assert.deepEqual(api.seen.filter((entry) => entry.startsWith('/repos/')).sort(), [
    '/repos/atomgit-cli/cli/pulls/646',
    '/repos/openHiTLS/openhitls/pulls/1881',
    // Accepted by the viewer: what followed the acceptance decides re-review.
    '/repos/openHiTLS/openhitls/pulls/1881/comments?direction=desc&per_page=50&page=1',
    '/repos/openHiTLS/openhitls/pulls/1881/operate_logs?per_page=50&page=1',
    '/repos/openHiTLS/openhitls/pulls/1968',
    // Pending: whether a push reset the viewer's acceptance (one page without a reset of theirs).
    '/repos/openHiTLS/openhitls/pulls/1968/operate_logs?per_page=50&page=1',
  ], 'a pull request listed in both scopes is read once')
  assert.ok(api.tokens.every((token) => token === FAKE_TOKEN))
})

test('a nested owner is read with its namespace in one %2F-encoded segment', async () => {
  const row = syntheticRow('hf_mirrors/Qwen/Qwen3-0.6B', 3)
  const { adapter, api } = await setup({ fake: { requests: requestsOf([row]) } })
  const result = await adapter.fetch()
  assert.ok(api.seen.includes('/repos/hf_mirrors%2FQwen/Qwen3-0.6B/pulls/3'))
  assert.deepEqual(result.sources.map((source) => source.login), ['hf_mirrors'])
})

test('the organization filter and the personal toggle apply before the cap, so every selected request is shown', async () => {
  const others = Array.from({ length: 70 }, (_, index) => syntheticRow(`busy-org/repo${index}`, index + 1, `2026-11-${String(10 + (index % 18)).padStart(2, '0')}T10:00:00+08:00`))
  const selected = [1, 2, 3].map((number) => syntheticRow('cann/ops-nn', 900 + number, '2026-10-01T10:00:00+08:00'))
  const personal = syntheticRow('me/dotfiles', 7, '2026-10-02T10:00:00+08:00')
  const requests = requestsOf([...others, ...selected, personal])

  const filtered = await (await setup({ fake: { requests }, config: { orgs: ['cann'], includePersonal: false } })).adapter.fetch()
  assert.deepEqual(review(filtered).map((row) => row.number).sort(), [901, 902, 903])
  assert.deepEqual(filtered.warnings, [], 'no cap warning: only 3 pass the filter')

  const all = await setup({ fake: { requests } })
  const everything = await all.adapter.fetch()
  assert.equal(review(everything).length, MAX_PULLS)
  assert.equal(all.api.seen.filter((entry) => /^\/repos\/[^?]+\/pulls\/\d+$/.test(entry)).length, MAX_PULLS, 'one detail read per shown request, no more')
  assert.equal(all.api.seen.filter((entry) => entry.includes('/operate_logs?')).length, MAX_PENDING_LOGS, 'and one log page for each of the first MAX_PENDING_LOGS pending ones')
  assert.deepEqual(everything.warnings.map((warning) => [warning.code, warning.kind, warning.params]),
    [['prs-truncated', 'limit', { list: 'reviewRequested', read: MAX_PULLS, total: 74 }]])

  const withPersonal = await (await setup({ fake: { requests }, config: { orgs: ['cann'] } })).adapter.fetch()
  assert.deepEqual(review(withPersonal).map((row) => row.number).sort((a, b) => a - b), [7, 901, 902, 903])
  assert.deepEqual(withPersonal.sources.map((source) => `${source.kind}:${source.login}`), ['user:me', 'org:cann'], 'the personal source comes first')
})

test('detail reads run at most CONCURRENCY at a time', async () => {
  const rows = Array.from({ length: 12 }, (_, index) => syntheticRow('cann/ops-nn', index + 1))
  const { adapter, api } = await setup({
    fake: { requests: requestsOf(rows), delay: tick },
  })
  await adapter.fetch()
  assert.equal(api.state.maxInFlight, CONCURRENCY)
})

test('a failed detail read keeps the row with its scope\'s role and makes the read incomplete', async () => {
  const { adapter } = await setup({
    fake: { override: (path) => (path === '/repos/openHiTLS/openhitls/pulls/1881' ? { status: 500, headers: {}, body: null } : undefined) },
  })
  const result = await adapter.fetch()
  assert.ok(review(result).some((row) => row.id === 'gitcode:pr:openHiTLS/openhitls#1881'), 'unknown acceptance shows the row')
  assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.kind]), [['request-failed', undefined]])
})

test('a pull request closed or deleted since it was listed is dropped', async () => {
  const requests = reviewRequests()
  requests.details['openHiTLS/openhitls#1968'] = recorded('pull-detail-merged').body
  delete requests.details['atomgit-cli/cli#646']
  const result = await (await setup({ fake: { requests } })).adapter.fetch()
  assert.deepEqual(review(result), [])
  assert.deepEqual(result.warnings, [])
})

test('after a 429 with Retry-After no request is sent before that time, and the read is incomplete', async () => {
  let now = NOW
  const clock = { ...fixedClock(NOW), now: () => now }
  const { adapter, api } = await setup({
    clock,
    fake: {
      override: (path) => (path === '/repos/atomgit-cli/cli/pulls/646'
        ? { status: 429, headers: { 'retry-after': '120' }, body: { error_code: 429, error_code_name: 'UN_KNOW', error_message: 'Limited', trace_id: 't' } }
        : undefined),
    },
  })
  const result = await adapter.fetch()
  const warning = result.warnings.find((entry) => entry.code === 'rate-limit')
  assert.ok(warning && warning.kind === undefined, 'a non-limit warning: the forge is incomplete')
  assert.equal(warning.params.retryAt, '2026-12-01T00:02:00.000Z')
  const sent = api.seen.length
  now = NOW + 60_000
  await assert.rejects(adapter.fetch(), (error) => error instanceof ForgeError && error.code === 'rate-limit' && error.retryAt === '2026-12-01T00:02:00.000Z')
  assert.equal(api.seen.length, sent, 'nothing was sent before the retry time')
  now = NOW + 120_000
  await adapter.fetch()
  assert.ok(api.seen.length > sent, 'requests resume at the retry time')
})

test('the request budget stops a read under half of GitCode\'s per-user limits', async () => {
  const rows = Array.from({ length: 50 }, (_, index) => syntheticRow('cann/ops-nn', index + 1))
  const { adapter, api } = await setup({ fake: { requests: requestsOf(rows) } })
  await adapter.fetch()
  await adapter.fetch()
  const result = await adapter.fetch()
  // Each read is 1 + 5 + 50 requests (/user, five lists, 50 details) plus the logs of the pending requests
  // not read before, MAX_PENDING_LOGS (20) a read: 76, 76, then 66; the fixed clock never moves, so the
  // 200-a-minute budget runs out in the third.
  assert.equal(api.seen.length, 200)
  assert.deepEqual(result.warnings.map((warning) => warning.code), ['scan-budget'])
  await assert.rejects(adapter.fetch(), (error) => error.code === 'rate-limit' && error.reason === 'budget')
})

test('no token and no email reaches a result, a warning or an error', async () => {
  const leaky = (detail) => {
    const copy = structuredClone(detail)
    copy.user = { ...copy.user, email: 'author@example.com' }
    for (const person of copy.approval_reviewers || []) person.email = 'reviewer@example.com'
    return copy
  }
  const requests = reviewRequests()
  requests.details['openHiTLS/openhitls#1968'] = leaky(withViewer(recorded('pull-detail-approval-required').body, 'approval_reviewers', false))
  for (const rows of Object.values(requests.rows)) for (const row of rows) row.user = { ...row.user, email: 'row@example.com' }
  const { adapter } = await setup({
    fake: {
      requests,
      override: (path) => (path === '/repos/openHiTLS/openhitls/pulls/1881'
        ? { status: 500, headers: {}, body: { error_code: 500, error_message: `failed for author@example.com with ${FAKE_TOKEN}` } }
        : undefined),
    },
  })
  const result = await adapter.fetch()
  const text = JSON.stringify({ result, review: review(result) })
  assert.ok(!text.includes('@example.com'), 'no email')
  assert.ok(!text.includes(FAKE_TOKEN), 'no token')

  const failing = await setup({ fake: { override: () => ({ status: 401, headers: {}, body: { error_message: `token ${FAKE_TOKEN} of me@example.com not found` } }) } })
  await assert.rejects(failing.adapter.fetch(), (error) => {
    assert.ok(!JSON.stringify({ message: error.message, reason: error.reason }).includes('@example.com'))
    assert.ok(!error.message.includes(FAKE_TOKEN))
    return error.code === 'credential-rejected'
  })
})

test('no part of the token survives a cut message: one across the 200-character cut, one GitCode cut short itself, in warnings, errors and stacks', async () => {
  // Eight characters of the token are enough to call it leaked.
  const leaked = (text) => [FAKE_TOKEN, FAKE_TOKEN.slice(0, 8), FAKE_TOKEN.slice(-8)].some((part) => text.includes(part))
  const bodies = [
    // The token starts at character 190, so a cut at 200 keeps ten of its characters.
    { error_message: `${'x'.repeat(190)}${FAKE_TOKEN} was refused` },
    // GitCode's own text ends inside the token.
    { error_message: `token ${FAKE_TOKEN.slice(0, 12)}` },
    // Or cuts it short with an ellipsis, in quotes.
    { error_message: `invalid token '${FAKE_TOKEN.slice(0, 12)}...'` },
  ]
  for (const body of bodies) {
    const { adapter } = await setup({ fake: { override: (path) => (path === '/repos/openHiTLS/openhitls/pulls/1881' ? { status: 500, headers: {}, body } : undefined) } })
    const result = await adapter.fetch()
    assert.ok(result.warnings.some((warning) => warning.code === 'request-failed'))
    assert.ok(!leaked(JSON.stringify(result.warnings)), JSON.stringify(result.warnings))

    const failing = await setup({ fake: { override: () => ({ status: 403, headers: {}, body }) } })
    await assert.rejects(failing.adapter.fetch(), (error) => {
      assert.ok(!leaked(`${error.message} ${error.code} ${error.reason} ${error.stack}`), error.message)
      return error.code === 'forbidden'
    })
  }
})

test('an aborted read starts no further request and returns what it read', async () => {
  const controller = new AbortController()
  const rows = Array.from({ length: 10 }, (_, index) => syntheticRow('cann/ops-nn', index + 1))
  const { adapter, api } = await setup({
    fake: {
      requests: requestsOf(rows),
      delay: (path) => {
        if (path.startsWith('/repos/')) controller.abort(new Error('deadline'))
        return Promise.resolve()
      },
    },
  })
  const result = await adapter.fetch({ signal: controller.signal })
  assert.ok(api.seen.filter((entry) => entry.startsWith('/repos/')).length <= CONCURRENCY)
  assert.equal(review(result).length, 10, 'rows without a detail are still shown')
})

test('further pages are read as total_page announces them, at most four per scope, with a limit warning past that', async () => {
  const rows = Array.from({ length: 210 }, (_, index) => syntheticRow(`org${index}/app`, index + 1))
  const { adapter, api } = await setup({ fake: { requests: requestsOf(rows) } })
  const result = await adapter.fetch()
  const pages = api.seen.filter((entry) => entry.includes('scope=need_my_approve')).map(pageOf)
  assert.deepEqual(pages, ['1', '2', '3', '4'])
  assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.params.read, warning.params.total]), [
    ['prs-truncated', 200, 210],
    ['prs-truncated', MAX_PULLS, 200],
  ])
})

// Three review lists past one page: need_my_review three pages, need_my_approve four (the bound) of five.
const pagedRequests = () => {
  const reviews = Array.from({ length: 120 }, (_, index) => syntheticRow(`org${index}/app`, index + 1, `2026-11-${String(1 + (index % 28)).padStart(2, '0')}T10:00:00+08:00`))
  const approvals = Array.from({ length: 210 }, (_, index) => syntheticRow(`team${index}/app`, index + 1, `2026-11-${String(1 + (index % 28)).padStart(2, '0')}T11:00:00+08:00`))
  return { rows: { need_my_review: reviews, need_my_approve: approvals }, details: { ...requestsOf(reviews).details, ...requestsOf(approvals).details } }
}

test('a list\'s further pages start as soon as its first page announces them, while other first pages are still out, at most CONCURRENCY at a time', async () => {
  const { adapter, api } = await setup({
    // The pull request notifications, the last first page, answer slowly.
    fake: { requests: pagedRequests(), delay: (path) => ticks(path === '/notifications' ? 30 : path.startsWith('/repos/') ? 0 : 1) },
  })
  await adapter.fetch()
  const lastFirst = api.events.findIndex((event) => event.startsWith('end /notifications?type=pull_request'))
  const secondPage = api.events.findIndex((event) => event.startsWith('start /user/pulls') && event.includes('scope=need_my_approve') && pageOf(event) === '2')
  assert.ok(secondPage !== -1 && secondPage < lastFirst, 'need_my_approve page 2 started before the first round ended')
  assert.equal(api.state.maxInFlight, CONCURRENCY)
  assert.deepEqual(api.errors, [])
})

test('a first page that comes back last still has its further pages read CONCURRENCY at a time, not one by one', async () => {
  const { adapter, api } = await setup({
    fake: {
      requests: pagedRequests(),
      // need_my_approve's first page answers after every other first page.
      delay: (path) => ticks(path === '/user/pulls' ? 1 : 0),
      override: async (path, query) => {
        if (path === '/user/pulls' && query.get('scope') === 'need_my_approve' && query.get('page') === '1') await ticks(30)
      },
    },
  })
  await adapter.fetch()
  const approvals = api.events.filter((event) => event.includes('scope=need_my_approve') && pageOf(event) !== '1')
  assert.deepEqual(approvals.slice(0, 3).map((event) => event.split(' ')[0]), ['start', 'start', 'start'], `pages 2 to 4 together: ${approvals.join(', ')}`)
})

test('whichever answer comes back first, a read sends the same requests, none twice, within the page bounds, and shows the same result', async () => {
  const run = async (delay) => {
    const { adapter, api } = await setup({ fake: { requests: pagedRequests(), delay } })
    const result = await adapter.fetch()
    return { api, result }
  }
  const listReads = (api) => api.seen.filter((entry) => !entry.startsWith('/repos/')).sort()
  const kinds = (api) => api.seen.reduce((count, entry) => {
    const kind = entry.split('?')[0].replace(/^\/repos\/[^/]+\/[^/]+\/pulls\/\d+/, 'pull')
    return { ...count, [kind]: (count[kind] || 0) + 1 }
  }, {})
  const scopePages = (api, scope) => api.seen.filter((entry) => entry.includes(`scope=${scope}`)).map(pageOf)
  const baseline = await run()
  assert.deepEqual(scopePages(baseline.api, 'need_my_review'), ['1', '2', '3'])
  assert.deepEqual(scopePages(baseline.api, 'need_my_approve'), ['1', '2', '3', '4'], 'MAX_PAGES, not the fifth')
  assert.deepEqual(scopePages(baseline.api, 'created_by_me'), ['1'])
  // /user, 3 + 4 + 1 pull request list pages, assigned issues, mentions, notifications, one detail per shown request, MAX_PENDING_LOGS logs.
  assert.equal(baseline.api.seen.length, 1 + 8 + 3 + MAX_PULLS + MAX_PENDING_LOGS)
  let step = 0
  const orders = {
    'first pages in reverse': (path) => ticks(path === '/user' ? 9 : path === '/user/pulls' ? 6 : 1),
    'mixed': () => ticks([3, 1, 4, 1, 5, 9, 2, 6][step++ % 8]),
    'one at a time': () => ticks(1),
  }
  for (const [name, delay] of Object.entries(orders)) {
    const { api, result } = await run(delay)
    // Which pending requests get one of the MAX_PENDING_LOGS logs follows the order their details come back.
    assert.deepEqual(listReads(api), listReads(baseline.api), `${name}: the same list requests`)
    assert.deepEqual(kinds(api), kinds(baseline.api), `${name}: as many requests of each kind`)
    assert.ok(api.state.maxInFlight <= CONCURRENCY, `${name}: in flight ${api.state.maxInFlight}`)
    assert.deepEqual(result.facts, baseline.result.facts, `${name}: the same facts, in the same order`)
    assert.deepEqual(result.warnings, baseline.result.warnings, `${name}: the same warnings`)
  }
})

test('no further page starts once the read is bound to fail: the viewer unread, or every pull request list', async () => {
  const userFails = await setup({
    fake: {
      requests: pagedRequests(),
      delay: (path) => ticks(path === '/user' ? 0 : 3),
      override: (path) => (path === '/user' ? { status: 500, headers: {}, body: null } : undefined),
    },
  })
  await assert.rejects(userFails.adapter.fetch(), (error) => error.code === 'server')
  assert.deepEqual(userFails.api.seen.map((entry) => entry.split('?')[0]), ['/user', '/user/pulls', '/user/pulls', '/user/pulls'], 'only the reads already started')

  const listsFail = await setup({
    fake: {
      delay: (path) => ticks(path === '/notifications' ? 3 : 0),
      override: (path, query) => {
        if (path === '/user/pulls') return { status: 500, headers: {}, body: null }
        if (path === '/notifications' && query.get('type') === 'mention') return { status: 200, headers: { total_page: '3' }, body: { total: 150, list: [] } }
        return undefined
      },
    },
  })
  await assert.rejects(listsFail.adapter.fetch(), (error) => error.code === 'server')
  assert.deepEqual(listsFail.api.seen.filter((entry) => pageOf(entry) !== null && pageOf(entry) !== '1'), [], 'no mention page past the first')
})

test('a further page that failed before a 429 is still told; one failing after it is not, and no further page starts', async () => {
  const at = (query, scope, page) => query.get('scope') === scope && query.get('page') === page
  const { adapter, api } = await setup({
    fake: {
      requests: pagedRequests(),
      delay: (path) => ticks(path.startsWith('/repos/') ? 0 : 1),
      override: async (path, query) => {
        if (path !== '/user/pulls') return undefined
        if (at(query, 'need_my_approve', '2')) return { status: 500, headers: {}, body: null }
        if (at(query, 'need_my_review', '2')) {
          await ticks(5)
          return { status: 429, headers: { 'retry-after': '60' }, body: null }
        }
        if (at(query, 'need_my_approve', '3')) {
          await ticks(10)
          return { status: 500, headers: {}, body: null }
        }
        return undefined
      },
    },
  })
  const result = await adapter.fetch()
  assert.deepEqual(result.warnings.filter((warning) => warning.params.read === 'list').map((warning) => [warning.code, warning.params.scope]), [
    ['rate-limit', 'need_my_review'],
    ['request-failed', 'need_my_approve'],
  ], 'in list order, need_my_approve once')
  const limitedAt = api.events.findIndex((event) => event.startsWith('end /user/pulls') && event.includes('scope=need_my_review') && pageOf(event) === '2')
  assert.ok(limitedAt !== -1 && !api.events.slice(limitedAt).some((event) => event.startsWith('start /user/pulls')), 'no list page started after the 429')
  assert.ok(api.seen.some((entry) => entry.includes('scope=need_my_approve') && pageOf(entry) === '3'), 'need_my_approve page 3 was out, and failed after it')
})

test('a 429 without Retry-After holds requests back for a minute and says until when', async () => {
  const { adapter } = await setup({ fake: { override: (path) => (path === '/user' ? { status: 429, headers: {}, body: { error_message: 'Limited' } } : undefined) } })
  await assert.rejects(adapter.fetch(), (error) => error.code === 'rate-limit' && error.retryAt === '2026-12-01T00:01:00.000Z')
  await assert.rejects(adapter.fetch(), (error) => error.code === 'rate-limit' && error.retryAt === '2026-12-01T00:01:00.000Z')
})

test('a Retry-After too large to be a wait (an overflow, a Unix time, a far date) holds requests back for at most an hour; an HTTP date is read', async () => {
  const cases = [
    ['99999999999999999999', '2026-12-01T01:00:00.000Z'],
    ['1796083200', '2026-12-01T01:00:00.000Z'],
    ['Fri, 01 Jan 2100 00:00:00 GMT', '2026-12-01T01:00:00.000Z'],
    ['Tue, 01 Dec 2026 00:05:00 GMT', '2026-12-01T00:05:00.000Z'],
  ]
  for (const [header, retryAt] of cases) {
    let now = NOW
    const clock = { ...fixedClock(NOW), now: () => now }
    const { adapter, api } = await setup({ clock, fake: { override: (path) => (path === '/user' && now === NOW ? { status: 429, headers: { 'retry-after': header }, body: { error_message: 'Limited' } } : undefined) } })
    await assert.rejects(adapter.fetch(), (error) => error instanceof ForgeError && error.code === 'rate-limit' && error.retryAt === retryAt, header)
    const sent = api.seen.length
    now = Date.parse(retryAt)
    await adapter.fetch()
    assert.ok(api.seen.length > sent, `requests resume at ${retryAt} after Retry-After: ${header}`)
  }
})

test('a /user/pulls row without state, or with its number as a string, is still listed', async () => {
  const bare = syntheticRow('cann/ops-nn', 5)
  delete bare.state
  const stringly = syntheticRow('cann/ops-nn', 6)
  stringly.number = '6'
  const requests = requestsOf([bare, syntheticRow('cann/ops-nn', 6)])
  requests.rows.need_my_review = [bare, stringly]
  const { adapter, api } = await setup({ fake: { requests } })
  const result = await adapter.fetch()
  assert.deepEqual(review(result).map((row) => row.id).sort(), ['gitcode:pr:cann/ops-nn#5', 'gitcode:pr:cann/ops-nn#6'])
  assert.ok(api.seen.includes('/repos/cann/ops-nn/pulls/6'))
})

test('with organizations selected, older pages are followed further, so a selected organization\'s few requests past 200 newer ones are shown', async () => {
  const newer = Array.from({ length: 250 }, (_, index) => syntheticRow(`busy-org/repo${index}`, index + 1, '2026-11-25T10:00:00+08:00'))
  const selected = [1, 2, 3].map((number) => syntheticRow('cann/ops-nn', 900 + number, '2026-10-01T10:00:00+08:00'))
  const { adapter, api } = await setup({ fake: { requests: requestsOf([...newer, ...selected]) }, config: { orgs: ['cann'] } })
  const result = await adapter.fetch()
  assert.deepEqual(review(result).map((row) => row.number).sort(), [901, 902, 903])
  assert.equal(api.seen.filter((entry) => entry.includes('scope=need_my_approve')).length, 6, 'all six pages, none past the last')
  assert.deepEqual(result.warnings, [])
})

test('without a total_page header, a full last page still reports that later requests were not read', async () => {
  const rows = Array.from({ length: 210 }, (_, index) => syntheticRow(`org${index}/app`, index + 1))
  const { adapter, api } = await setup({ fake: { requests: requestsOf(rows), pagingHeaders: false } })
  const result = await adapter.fetch()
  assert.equal(api.seen.filter((entry) => entry.includes('scope=need_my_approve')).length, 4)
  assert.deepEqual(result.warnings.map((warning) => [warning.code, warning.params.read, warning.params.total]), [
    ['prs-truncated', 200, null],
    ['prs-truncated', MAX_PULLS, 200],
  ])
  const short = await (await setup({ fake: { requests: requestsOf(rows.slice(0, 120)), pagingHeaders: false } })).adapter.fetch()
  assert.deepEqual(short.warnings.map((warning) => warning.params.read), [MAX_PULLS], 'a last page that is not full means the list ended')
})

test('with a self-hosted GC_HOST that names a port, issues, mentions and notified pull requests linking to that host:port are read; another port is not that host', async () => {
  const host = 'git.corp.example:8443'
  const selfHosted = { ...FAKE_CREDENTIAL, host, source: { file: 'gc' } }
  const link = (path) => `https://${host}/${path}`
  const requests = reviewRequests()
  requests.rows = {}
  requests.issues = [{ ...assignedIssue('team/app', 3), html_url: link('team/app/issues/3') }]
  requests.mentions = [mentionOf(link('team/app/issues/5')), mentionOf('https://git.corp.example:9000/team/app/issues/6')]
  requests.notified = [notificationOf(link('team/app/pull/7'))]
  requests.details['team/app#7'] = withViewer({ ...syntheticRow('team/app', 7), html_url: link('team/app/merge_requests/7'), assignees: [] }, 'assignees', false)
  const { api, adapter } = await setup({
    fake: { requests },
    found: selfHosted,
    // The fake answers at GitCode's API; the self-hosted one is at api.<host>.
    wrap: (transport) => ({ get: (url, options) => transport.get(url.replace(`https://api.${host}/`, 'https://api.gitcode.com/'), options) }),
  })
  const result = await adapter.fetch()
  assert.deepEqual(api.errors, [])
  const respond = classify(result.facts, { me: result.me, includeBotReviews: false, requireGreenChecks: true }, NOW).respond
  assert.deepEqual(respond.map((row) => row.id).sort(), ['gitcode:issue:team/app#3', 'gitcode:issue:team/app#5'])
  assert.deepEqual(review(result).map((row) => row.id), ['gitcode:pr:team/app#7'])
})

test('a self-hosted GC_HOST that names the default port of https reads links without it, as a browser writes them', async () => {
  const host = 'git.corp.example:443'
  const requests = { ...reviewRequests(), rows: {}, mentions: [mentionOf('https://git.corp.example/team/app/issues/5'), mentionOf('http://git.corp.example/team/app/issues/6')] }
  const { adapter } = await setup({
    fake: { requests },
    found: { ...FAKE_CREDENTIAL, host, source: { file: 'gc' } },
    wrap: (transport) => ({ get: (url, options) => transport.get(url.replace(`https://api.${host}/`, 'https://api.gitcode.com/'), options) }),
  })
  const result = await adapter.fetch()
  const respond = classify(result.facts, { me: result.me, includeBotReviews: false, requireGreenChecks: true }, NOW).respond
  assert.deepEqual(respond.map((row) => row.id), ['gitcode:issue:team/app#5'], 'http on port 80 is another server')
})

test('with a self-hosted GC_HOST the adapter parses links as its launch module does, so the snapshot marks that host\'s rows as not launchable', async () => {
  const { adapter } = await setup({ found: { ...FAKE_CREDENTIAL, host: 'git.example.com', source: { file: 'gc' } } })
  assert.equal(adapter.parseUrl('https://git.example.com/team/app/merge_requests/4'), null)
  assert.equal(adapter.parseUrl('https://gitcode.com/team/app/merge_requests/4').number, '4')
})
