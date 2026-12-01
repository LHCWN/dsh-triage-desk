/**
 * `mixedSnapshot(options)`: one snapshot read from the snapshot store over
 * the production GitHub and GitCode forges, GitHub answering from the fake
 * `gh` and GitCode from the fake GitCode API, on a `manualClock` at `now`.
 * `gitcode` is the fake GitCode's `requests`; `prs` are the fake `gh`'s pull
 * requests (one review request, acme/app#7, when absent); `config` is the
 * saved config (`cwd: '/work'` unless given). Returns the snapshot and the
 * normalized settings.
 */
import { githubForge } from '../../forges/github/index.js'
import { createGitcodeAccount, gitcodeForge } from '../../forges/gitcode/index.js'
import { createSnapshotStore } from '../../host/snapshot.js'
import { normalizeSettings } from '../../settings.js'
import { manualClock } from '../fixtures/fake-forge.js'
import { fakeCtx, pr } from '../fixtures/fake-gh.js'
import { FAKE_CREDENTIAL, fakeGitcode, lookedUp } from '../fixtures/fake-gitcode.js'

export async function mixedSnapshot({ now, gitcode, prs = [pr({ number: 7, headOid: 'h7', requested: true })], config = {} }) {
  const clock = manualClock(now)
  const github = fakeCtx({ prs: () => prs })
  const api = fakeGitcode({ requests: gitcode })
  const account = createGitcodeAccount({ lookup: async () => lookedUp(FAKE_CREDENTIAL), clock })
  const settings = normalizeSettings({ cwd: '/work', ...config })
  const store = createSnapshotStore({
    forges: [
      githubForge({ settings, transport: github.ctx.subprocess, clock }),
      gitcodeForge({ settings, transport: api.transport, clock, account }),
    ],
    settings,
    log: () => {},
    clock,
  })
  return { snapshot: await store.cache.read(false), settings }
}
