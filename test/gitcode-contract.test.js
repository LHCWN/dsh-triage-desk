/**
 * The shared forge adapter contract, run against the GitCode adapter on the
 * fake GitCode API (`test/fixtures/fake-gitcode.js`), whose answers are the
 * recorded fixtures in `test/fixtures/gitcode/`.
 */
import assert from 'node:assert/strict'
import { ForgeError } from '../forges/contract.js'
import { createGitcodeAccount, createGitcodeAdapter } from '../forges/gitcode/index.js'
import { normalizeSettings } from '../settings.js'
import { ACCEPTED, FAKE_TOKEN, acceptedLog, acceptedRequest, assignedIssue, commenter, fakeGitcode, mentionOf, myPulls, pushLog, recorded } from './fixtures/fake-gitcode.js'
import { adapterContract } from './helpers/forge-contract.js'

const credential = { token: FAKE_TOKEN, host: 'gitcode.com', source: { variable: 'GITCODE_TOKEN', where: 'process' }, fingerprint: 'fp-test' }
/** One recorded answer for every request to `path`. */
const answering = (path, status, body, headers = {}) => ({ fake: { override: (pathname) => (pathname === path ? { status, headers, body } : undefined) } })
const failing = (path, name) => answering(path, recorded(name).status, recorded(name).body, recorded(name).headers)
const throwing = (error) => ({ fake: { override: () => { throw error } } })

/** My pull requests with a person's comment on #646 and a failed pipeline run on #646's head. */
function feedbackAndRedCi() {
  const requests = myPulls()
  const key = 'atomgit-cli/cli#646'
  requests.comments[key] = [{ ...recorded('pull-comments-commands').body[1], body: 'please rename this', user: commenter('user-a') }]
  requests.runs[key] = requests.runs[key].map((run) => ({ ...run, status: 'FAILED' }))
  return requests
}

/** The recorded request I accepted (openHiTLS/openhitls#1120), with a push by its author since. */
function acceptedThenPushed() {
  const sha = 'c0ffee00d15ea5e0000000000000000000000001'
  const head = { ...acceptedRequest().details[ACCEPTED].head, sha }
  return acceptedRequest({ logs: [pushLog('2026-11-30T09:30:00+08:00', sha), ...acceptedLog()], detail: { head } })
}

adapterContract({
  name: 'GitCode',
  now: Date.parse('2026-12-01T00:00:00.000Z'),
  create: ({ fake = {}, found = credential, config = {} }, clock) => {
    const api = fakeGitcode(fake)
    const settings = normalizeSettings({ forges: { gitcode: config } })
    // `create` is synchronous, so the account answers the credential its lookup would find.
    const account = { ...createGitcodeAccount({ lookup: async () => found, clock }), current: () => found }
    const adapter = createGitcodeAdapter({ settings, transport: api.transport, clock, account })
    return { adapter, done: () => assert.deepEqual(api.errors, [], 'the fake GitCode accepted every request') }
  },
  scenarios: [
    { name: 'review requests', fixture: {} },
    { name: 'an account without review requests', fixture: { fake: { requests: { rows: {}, details: {} } } } },
    { name: 'my pull requests: ready, in conflict, with CI', fixture: { fake: { requests: myPulls() } } },
    { name: 'my pull requests: feedback and failing CI', fixture: { fake: { requests: feedbackAndRedCi() } } },
    { name: 'a review request I accepted, with a push since', fixture: { fake: { requests: acceptedThenPushed() } } },
    {
      name: 'assigned issues and mentions of an issue and a pull request',
      fixture: {
        fake: {
          requests: {
            ...myPulls(),
            issues: [assignedIssue('cann/cann-local-lm', 79), assignedIssue('hf_mirrors/Qwen/Qwen3-0.6B', 4)],
            mentions: [mentionOf('https://gitcode.com/cann/ops-nn/issues/12'), mentionOf('https://atomgit.com/atomgit-cli/cli/merge_requests/600')],
          },
        },
      },
    },
  ],
  failures: [
    { name: 'no token found', code: 'unauthenticated', fixture: { found: null } },
    { name: 'a made-up or expired token', code: 'credential-rejected', fixture: failing('/user', 'error-invalid-token') },
    { name: 'a token without the pull request permission', code: 'forbidden', fixture: failing('/user/pulls', 'error-forbidden') },
    { name: 'a 429', code: 'rate-limit', fixture: answering('/user', 429, { error_code: 429, error_code_name: 'UN_KNOW', error_message: 'Limited account', trace_id: 'x' }, { 'retry-after': '30' }) },
    { name: 'an unreachable host', code: 'network', fixture: throwing(new ForgeError('network', 'GitCode could not be reached (ENOTFOUND)', { reason: 'network' })) },
    { name: 'a refused redirect', code: 'server', fixture: throwing(new ForgeError('server', 'redirect refused', { reason: 'redirect' })) },
    { name: 'a server error', code: 'server', fixture: answering('/user', 502, null) },
    { name: 'an unknown route', code: 'server', fixture: failing('/user', 'pull-reviews-not-found') },
  ],
  slugs: {
    valid: [['atomgit-cli/cli', 'atomgit-cli', 'cli'], ['hf_mirrors/Qwen/Qwen3-0.6B', 'hf_mirrors/Qwen', 'Qwen3-0.6B'], ['my_group/a.b', 'my_group', 'a.b']],
    invalid: ['cli', '/cli', 'acme/', 'acme//cli', '-x/cli', 'acme/c li', ''],
  },
  urls: {
    valid: [
      ['https://gitcode.com/atomgit-cli/cli/merge_requests/646', { owner: 'atomgit-cli', name: 'cli', slug: 'atomgit-cli/cli', number: '646', kind: 'pull' }],
      ['https://atomgit.com/atomgit-cli/cli/merge_requests/646/diffs', { owner: 'atomgit-cli', name: 'cli', slug: 'atomgit-cli/cli', number: '646', kind: 'pull' }],
      ['https://gitcode.com/cann/ops-nn/pull/17258/files', { owner: 'cann', name: 'ops-nn', slug: 'cann/ops-nn', number: '17258', kind: 'pull' }],
      ['https://gitcode.com/cann/cann-local-lm/issues/12', { owner: 'cann', name: 'cann-local-lm', slug: 'cann/cann-local-lm', number: '12', kind: 'issue' }],
      ['https://gitcode.com/hf_mirrors/Qwen/Qwen3-0.6B/merge_requests/3', { owner: 'hf_mirrors/Qwen', name: 'Qwen3-0.6B', slug: 'hf_mirrors/Qwen/Qwen3-0.6B', number: '3', kind: 'pull' }],
      ['https://gitcode.com/hf_mirrors/Qwen/Qwen3-0.6B', { owner: 'hf_mirrors/Qwen', name: 'Qwen3-0.6B', slug: 'hf_mirrors/Qwen/Qwen3-0.6B', number: '', kind: '' }],
      ['https://gitcode.com/atomgit-cli/cli.git', { owner: 'atomgit-cli', name: 'cli', slug: 'atomgit-cli/cli', number: '', kind: '' }],
      ['https://gitcode.com/atomgit-cli/cli/tree/main', { owner: 'atomgit-cli', name: 'cli', slug: 'atomgit-cli/cli', number: '', kind: '' }],
    ],
    invalid: ['https://github.com/acme/app/pull/1', 'https://gitcode.com/me', 'https://api.gitcode.com/api/v5/user', 'file:///etc/passwd', 'not a url'],
  },
})
