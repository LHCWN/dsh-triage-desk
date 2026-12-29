# Architecture map

One local DSH bundle, no build step. The host half is a set of small ES
modules; the client half is one classic-script file because the DSH module
loader cannot load local imports. The public behavior is documented in
`README.md` / `README.zh.md`.

## Host half

Everything host-side uses `ctx.*`; no `@deepseek-ai/*` imports. Host modules
import the launcher layer only through `launcher.js`. A forge is read only
through its adapter entry (`forges/<kind>/index.js`, see [Forge
adapters](#forge-adapters)); settings normalization and validation
(`settings.js`, `host/config.js`) also import `forges/<kind>/settings.js`.
A new host, launcher or forge module must be covered by `package.json` `files`
(`host/*.js`, `launcher/*.js`, `forges/*.js`, `forges/*/*.js` globs) and by the
ESLint `files` list; `npm run check:package` imports the host entry from the
files `npm pack` ships and fails on a missing one.

- `index.js` — `apply(ctx, config)`: settings normalization, wiring of the
  `host/` factories and the forges the snapshot store reads (`githubForge`:
  `{ id, inputs, create }` over the adapter options, transport
  `ctx.subprocess` looked up per call, clock `systemClock`; `gitcodeForge`
  over the fetch transport and the plugin's GitCode account), the exact web routes, the `triage_desk` tool and the
  system-prompt section. The GitCode account (`createGitcodeAccount`) is made
  once per `apply` and outlives saves: its credential, request budget and
  connection state; each token on each host has its own budget and 429
  wait (`budgetKey`, a hash of both), kept while DSH runs, so a 429's wait
  stays with the account it answered, also across a switch and back. Its first lookup starts at `apply`; GitCode's forge entry
  offers it as `ready()`, so a build plans GitCode once it ends instead of
  skipping it, while GitHub is read meanwhile. It keeps its public exports (`apply`, `inject`,
  `name`, `createSnapshotCache`, `shouldCacheSnapshot`, `hasTransientWarnings`).
  `wire(config, previous)` builds the settings and the `host/` factories,
  keeping the parts whose inputs a save left unchanged. An `internal/update`
  listener applies a saved config through it without restarting the plugin and
  falls back to the restart when wiring throws.
- `host/` — one responsibility per module, each a factory over `{ ctx,
  settings, platform, log, … }` where it needs plugin state:
  - `snapshot-cache.js` — `createSnapshotCache(build, ttlMs, cacheable, now)`
    (single flight, `build({ force })`, a TTL that may depend on the cached
    snapshot, queued forced refresh, `retire` for a replaced cache,
    `raceAbort` so a cancelled caller never cancels the shared build), `shouldCacheSnapshot`,
    `hasTransientWarnings`;
  - `snapshot.js` — `createSnapshotStore({ forges, settings, log, previous,
    clock, deadline })`: keeps each forge's last read, reads the due forges
    at the same time under `READ_DEADLINE` (each planned once its optional
    `ready()` resolves, such as GitCode's first token lookup), and composes one snapshot through
    the shared `composeSnapshot` ([Several forges](#several-forges)). A forge
    whose `inputs` equal its entry in the replaced store keeps that entry
    (adapter, cached read, failure), so a save that leaves a forge's settings
    alone makes no request to it and a shared-rule save only re-classifies.
    A forge whose inputs changed gets a new adapter (GitHub's source profiles
    start empty) and keeps a rate limit, which is the account's. It keeps its
    last good read for a full outage only while its `rowInputs` (the account
    and sources; GitHub: `orgs`, `includePersonal`, `meLogins`, `humanLogins`, `teams`) are
    unchanged, so rows read for other sources are never shown. Until the new
    store caches a build, the replaced store's snapshot serves row lookups,
    unless a forge's row inputs changed;
  - `config.js` — `EDITABLE_FIELDS`, `sanitizePatch` (a sent `forges` block
    must name a registered forge and hold only its module's `fields`; each
    module validates its own block), `mergeSavedConfig` (the profile edit of
    a save, see [Forge settings](#forge-settings)), `publicConfig` (adds
    `detectedAgents[id].draft` from `draftCommandForStatus`, and each forge's
    block as `forges.<id>`); `repoPaths` keys are checked with `parseRepoKey`;
  - `processes.js` — `createProcesses`: `runProcess`, executable lookup,
    clipboard, `openTerminal(scriptPath, title, signal, choice, reuse?)` (resolves the
    saved terminal choice, falling back to Automatic when it is not installed;
    focus-or-reuse an existing tab for individual items, else open a tab in the shared window with a
    window fallback; the result carries `terminal: { id, label, fallback }`),
    `startLinuxTerminal` (acknowledges an emulator still running after 500 ms
    instead of waiting for it), `detectTerminals` (the platform catalog with
    what is installed and what Automatic resolves to), `detectPasteSupport`
    (`{ available, reason, python }`: Python 3 with `pty` on macOS/Linux —
    `xcode-select -p` is checked before `/usr/bin/python3`, which is only an
    installer stub without the Command Line Tools — and ConPTY, build 17763+,
    on Windows), and `wmctrl`·`xdotool` detection. Terminal emulators and
    `python3` share one cached login-shell lookup (`locateTools`);
  - `agents.js` — `probeRemoteHost(alias, runProcess, forges)` (the SSH host
    check: agents found and, for the `forges` asked about, `credentials[forge]`
    as `{ label, state }`, `present` or `missing`; the agent scan gets
    15 s plus twice `SSH_PROFILE_LIMIT_S` and each credential check adds `CREDENTIAL_CHECK_MS`) and
    `probeRemoteAgents`; `createAgents`: `detectAgents` (one login-shell probe for all
    agents, absolute paths only; a Windows command path is reported resolved,
    and every found Windows agent also carries a `shim` verdict from
    `isWindowsShim` on that path, of which only `shim: false` allows the draft;
    `publicConfig` keeps it on the host) and `discoverAgents`;
  - `clones.js` — `createClones`: clone directories and scans, workspace
    fallback, native directory picker, `resolveClone(key)` (a repository key,
    see [Launching](#launching));
  - `launch.js` — `createLaunch`: scenario/agent resolution (the kind the
    snapshot cached, else the one the forge parsed from the link),
    `renderScenarioPrompt` (the shell is PowerShell only for a local Windows
    launch), `launchForItem` (runs the detected path through
    `withAgentExecutable`, detecting again with `force` when the cached path
    is gone, and on macOS/Linux passes its directory as `binDir`; adds the
    forges' launch-environment lines for the rows it launches, agent and
    terminal alike, through `forgeEnvironment` (each forge once; PowerShell
    for a local Windows launch, POSIX elsewhere and on every SSH host, with
    the alias as `where`); refuses a snapshot row whose link its forge does
    not parse with `unsupported-host`; picks the delivery mode — `draft` when `draftCommandForStatus` returns a command for
    that (possibly fresh) status, `paste` when `promptDelivery` is `paste` and
    `detectPasteSupport` allows it, else `clipboard` with
    `delivery.pasteBlocked` naming the reason; the clipboard always gets a
    copy), temp directories, `openLoginTerminal`;
  - `gh.js` — `createGh`: `gh`/`git` resolution (a `gh` not found is looked
    up again on the next read, so one installed later is used without a
    restart) and auth status;
  - `http.js`, `errors.js`, `tool-text.js` — JSON body/response helpers,
    `BadRequest`/`LaunchError`, and the tool's text rendering. A
    `LaunchError`'s `data` goes into the route's error next to `code` and
    `message`, with what the panel's text needs: `forge` and `host`
    (`unsupported-host`), `scenario` (`bad-scenario`), `agent`, `label`
    and `reason` (`unknown-agent`: `not-configured`, `ssh` or the saved
    agent's invalid reason; `agent-missing`: the detection reason), `reason`
    (`bad-prompt`: `no-items-fit` or `draft`; `clipboard-failed`: `no-tool`
    or `copy-failed`) and `path` (`not-a-repo`). A launch or prompt request whose
    `number` is not digits fails with `bad-number` (no fields; the panel
    never sends one, so it shows the host's message).
- `snapshot.js` — the shared snapshot layer: `composeSnapshot(reads,
  settings, { now, startedAt })` classifies the facts of every forge read
  with `classifyForges` and wraps the sections in the snapshot contract
  (counts, the status from the forge outcomes, `settings` from
  `snapshotSettings`, each forge's rows only in its adapter's capabilities,
  `meta.forges`); `readOutcome` tells `complete` from `incomplete`. With
  nothing to show it is the error snapshot, its `error.code` the reporting
  adapter's `errorPrefix` and the failure's reason (`gh-unauthenticated`).
  It holds no forge logic.
- `settings.js` — `FORGE_SETTINGS` (the registered forges' settings modules,
  GitHub's and GitCode's), `normalizeSettings` (`forges.<id>`, each registered
  forge's block, plus the shared refresh, cache time and pull request rules),
  `REFRESH_SECONDS` and `TTL_MS`.
- `forges/login-probe.js` — how a login-shell probe runs on macOS and
  Linux: `LOGIN_PROBE_RUNNER` (`td_probe_run <seconds> <argv…>`, POSIX sh)
  starts the probe under `setsid` where it exists, so an interactive bash
  or zsh has no terminal to stop on or take, and after the limit kills it,
  everything it started (`td_probe_kill_tree`, over `ps`) and its process
  group; when the probe ends, its group (what its rc files left running),
  and when the runner gets SIGTERM, SIGHUP or SIGINT, the probe first;
  `timeout` is not used. `loginProbe(argv, timeoutMs)` wraps a host
  probe's argv in `/bin/sh -c <runner>` and gives the host's timer a 2 s
  grace past the runner's limit. The host's probes (`credential.js`'s
  `shellProbe`, agent detection in `host/processes.js`) and the launcher
  scripts' GitCode lookup (`launch-credential.js`) use it; bash and zsh also
  get `+m`, which keeps a zsh on macOS (no `setsid`) off the terminal.
- `forges/bots.js` — `namedBot(login, name)`, the name rule both adapters
  use to tell a bot: `bot`, `bots`, `robot` or `robots` as a whole word of
  the login (at its start or after `-`, `_` or `.`, at its end or before one
  of those or a digit), or a display name ending in `（机器人）`. No login is
  named; `meLogins` and `humanLogins` are the classifier's to apply: an
  adapter returns them as `me` and `people`, and `classifyForges` marks
  every author, reviewer and commenter `people` lists (`peopleOf`: without
  case or `[bot]`) as a person before its rules run, so rows and rules
  agree. A read that weighs comments itself passes the list to
  `commentsBy`.
- `forges/github/` — the GitHub adapter: `index.js` (`createGithubAdapter`,
  the low-quota cache time: below 1,500 points it doubles the configured
  TTL, at least 15 and at most 60 minutes), `gh.js` (the `gh api graphql`
  runner and failure mapping), `queries.js` (query texts with their cost
  estimates), `facts.js` (GraphQL nodes into the classifier's facts:
  `pullFact`, `branchFacts`, `issueFact`, `mentionFact`; an author is a bot
  when its `__typename` is `Bot`, a GitHub App, or `User` with a login
  `namedBot` matches, a machine user), `scan.js`
  (`scanGithub`: the phases below), `settings.js` (`githubSettings`, its
  settings module, over `normalizeGithubSettings` and
  `validateGithubSettings`; `MAX_ORGS`), `slug.js` (two-segment slugs),
  and its launch module ([Launching](#launching)): `launch.js`
  (`githubLaunch`: links, remote hosts) and `prompts.js` (`githubPrompt`,
  the `gh` text of each built-in scenario, the same in every shell, and
  `githubToolingNote`).
  The adapter reads `settings.forges.github` and the shared `ttlMs`. Query operations:
  `ViewerSources` (viewer and up to 11 memberships, so the 10-organization
  cap `MAX_ORGS` can report `orgs-truncated`), `PullSearch`
  (one per source at pull level 0: team membership and the
  `review-requested:`/`reviewed-by:`/`author:` PR searches), `IssueSearch` (one
  per source: assigned issues, new issues, mentions; a failure only adds
  `search-unavailable`), `PullSearchPage` (one page of one search: follow-up
  pages, and every page on pull levels 1 and 2, then `prs-truncated`),
  `BranchScan` (repositories without PRs, `REPO_PAGE_SIZE` 100 ×
  `MAX_REPO_PAGES` 3, then `repos-truncated`), and for a large source
  `ContributedRepos` (once per build) and `BranchScanRepo` (one per
  contributed repository, at most `MAX_CONTRIBUTED_REPOS` 10, branches whose
  name contains the viewer login; `branch-scan-narrowed`). Phases run
  round-robin across sources: every source's pull searches and `IssueSearch`,
  then PR pages by page number, then branch pages.
  `PULL_LEVELS` is the ladder for sources GitHub cannot serve: a GraphQL
  request past GitHub's ~10 s server limit answers `HTTP 502`/`504` or an
  empty body, classified as a `ForgeError` with reason `gateway-timeout`
  and retried once by `ghGraphql` like `failed`. A pull search that still fails that way, or with
  `too-large`, steps the source one level down (level 1: each search on its
  own, 10 × 5 pages; level 2: 5 × 5 pages with smaller comment windows; the
  first split page of a source also reads team membership), records
  `source-degraded`, and keeps the level in its profile (the adapter's
  `profiles` Map, keyed `kind:login` in lower case). A source is large
  when it stepped down or its branch scan was overloaded (kept in the profile),
  or when its new-issue search counts more than `LARGE_NEW_ISSUES` (500, that
  build only); a large source shows no new unassigned issues
  (`new-issues-skipped`, only when some are in repositories the viewer
  maintains) and gets the narrow branch scan (the repositories of the viewer's
  PRs found in the source, then `ContributedRepos`).
  `canStartQuery` is the only quota gate: it stops at a reported rate limit or
  `MIN_RATE_REMAINING` (100) and records `scan-budget`; there is no per-refresh
  point budget. A failed query loses only its own results: a source whose pull
  searches all failed still shows its issues and branch CI. A source counts as
  scanned once one of its pull searches succeeded; when no source is scanned
  `scanGithub` throws. Searches use the viewer login only; `meLogins` classify ownership, requests and activity on
  the PRs found and do not expand discovery. Cost estimates per query are in
  the comments next to the query texts.
- `forges/gitcode/` — the GitCode adapter, with the capabilities `review`,
  `rereview`, `feedback`, `merge`, `respond` and `ci` (new issues would need
  a repository list): `index.js` (`createGitcodeAdapter`,
  whose `cacheTtlMs()` stretches the shared cache time when the last read's
  request count would take timed refreshes past half the hourly budget
  (`REFRESH_SHARE`), and whose `meta.rateLimit` is `{ cost, remaining,
  resetAt: null, ttlStretchedMs }` from the plugin's own count;
  `createGitcodeAccount`, `gitcodeForge`), `credential.js` (`lookupGitcodeCredential`: `GC_TOKEN`,
  `GITCODE_TOKEN`, `ATOMGIT_TOKEN` in the plugin's environment, then the
  login shell (`shellProbe`, through `loginProbe`) or the Windows user and machine environment
  (`windowsProbe`, which writes UTF-8), then the `gc` login file, where either public host
  reads the other's login when it has none; `GC_HOST` (`normalizeHost`,
  which leaves port 443 out), whose host the lookup resolves with the credential, also when none is found; a
  `fingerprint`, never the token), `http.js` (`createFetchTransport`: Bearer header,
  `User-Agent`, `redirect: 'error'`, request timeout), `api.js`
  (`createGitcodeClient`, whose `get(path, query, { api })` reads `v5` or
  GitCode Actions' `v8`; `createRequestLimiter` under half of the documented
  per-user limits, with `usedThisHour()`; `gitcodeError` over GitCode's error shapes,
  `Retry-After` (seconds or an HTTP date, cut to an hour), GitCode's words
  with every email, the token and any word of 8 or more characters found
  inside it removed before they are cut to 200 characters, and a 403's missing scope, taken from GitCode's "requested
  scope:… is not covered" or else from the endpoint), `scan.js` (`scanGitcode`, every request `CONCURRENCY` at
  a time (`eachBounded`, which refills every free place each time an item
  finishes, items added meanwhile included): `/user` and six lists, the two review scopes and `created_by_me`
  of `/user/pulls` (`need_my_review` lists approvers, `need_my_approve`
  assignees), `/user/issues?filter=assigned&state=open`, unread
  `type=mention` notifications and all `type=pull_request` notifications,
  both since `MENTION_WINDOW_DAYS`, a list's further pages queued as soon
  as its first page announces them (`total_page`; `""` or `0` announces
  nothing, there and on the pages of logs, comments and runs), no list page once the
  read is bound to fail and no further page once a 429 or the budget
  stopped requests, and the answers
  taken in list and page order, so the result doesn't depend on which came
  back first; the organization
  filter before each list's cap (`MAX_PULLS`, `MAX_ITEMS`; a failed issue or
  mention list loses only its rows, and a 403 or 404 from `/notifications`
  is `mentions-unavailable`, `notified-unavailable` for pull request
  notifications), then: review requests' details, and those of the
  notified pull requests no list holds, in the window (no scope lists a
  request to test): up to `MAX_PULLS` the scan cache's `notified` knows to
  name the viewer, which join the review requests, and at most `MAX_NOTIFIED` not
  checked since their newest notification, newest first
  (`notified-deferred` for the rest); one that asks nothing of the viewer
  is not read again until a newer notification about it; for each of
  the viewer's pull requests, those
  checked longest ago first, its detail, its head commit's pipeline runs and
  its comments with their threads, newest first, at most `MAX_THREAD_PAGES`
  (`threadComments`; a thread sits at its opening comment, so any thread
  may hold the newest reply), kept as the newest from a person (the
  classifier's `commentsBy`, so bots count as on GitHub), bots, bot
  commands and GitCode's "changed this line" push notes skipped (a
  `truncated-history` limit past 150 threads); last, queued
  once its detail says so, for a request the viewer accepted in every role
  naming them (`viewerAccepted`, with `viewerReviewState`), its log (`operate_logs`, newest first until
  the viewer's newest acceptance, `MAX_LOG_PAGES`) and its comments with
  their threads, read on every refresh (`rereviewFacts`: the viewer's last
  action as one approving review without a commit, `headTime` as `headAt`;
  unread, a log without the viewer's acceptance, or one too long to decide
  (`rereview-log-truncated`) makes the acceptance unknown, so the row is
  under review; a 403 or 404 on a repository's log is
  `rereview-unavailable` for that repository, and a 403 naming the
  `read_note` scope, on a log or on comments, is one `notes-unavailable`
  that stops every log and comment read of that refresh); for a request still pending
  for the viewer, unless unchanged since the last read (its `updated_at`
  once found reset, else its head, and the viewer's role states), at most
  `MAX_PENDING_LOGS` a read, its log the same way (to its end, at most
  `MAX_LOG_PAGES`, for a request never accepted), and its comments only after a push since a logged
  acceptance (`rereviewFacts` with `reset` when that push is newer than
  the viewer's last action and the reset named as many role lists as the
  viewer has roles open; a log the repository refused decides it as not
  reset, warning only for accepted requests, and one refused for the
  missing `read_note` scope decides nothing, so it is read again next refresh);
  `createScanCache`, the
  adapter's comments by `updated_at` and `notes`, its last gate check, so
  a pull request not re-checked keeps its last state with an unknown gate,
  and each pending request's log answer by `updated_at`, head and the
  viewer's roles; the adapter starts a new one, and its planned cache time,
  when the account's budget changes: another token or host),
  `facts.js` (`pullFact`; `namesViewer`; `issueFact`, `mentionFact` and
  `notifiedPull`, whose kind and number come from the item's link through
  the adapter's `parseUrl`, since a notification has neither, with `plainText` for its HTML text; `mergeabilityOf`, every `*_passed` gate but the
  viewer's `merged_by_user_passed` plus `status_without_user_auth`, failing
  closed; `checksOf`, each workflow's latest run on the head; `commentFact`;
  `threadComments`, a thread's nested `reply` list flattened, each reply
  answering the comment before it, and the author's top-level comments
  that @-mention no one answering the viewer; `viewerRoles`; `logFacts`, pushes ("added N commits")
  with the commit they named, other `commit` entries, the viewer's
  acceptances ("Review", "Approval" or "Test Gate : pass") and the resets
  naming them ("Reset approvers: …", with the list word) in a log; `pullFact` with `reset`
  counts the viewer's pending roles as accepted; and
  `headTime`, the newest push, or, when the head is not the commit that push
  named, the first later `commit` entry if every one followed the viewer's
  review (undecided when only some did);
  `botFlag`, `namedBot` as true or null, never false; `utcIso`, which
  reads an ISO time without a zone in GitCode's `+08:00`, and `gitcodeTime`,
  which writes one there; identity fields
  only, never an email), `connection.js` (the Settings
  card's state: `checkGitcodeConnection`, `noteGitcodeRead`; `host` from
  the account's last lookup, token or not, `selfHosted` from
  `credential.js`'s `PUBLIC_HOSTS` and `invalidHost` from its
  `normalizeHost`), `settings.js`
  (`gitcodeSettings`), `links.js` (`parseGitcodeUrl`, both web hosts, and a
  self-hosted `GC_HOST` compared with the link's host and port, a link
  without a port being on its scheme's default),
  `slug.js` (nested owners), and its launch module ([Launching](#launching)):
  `launch.js` (`gitcodeLaunch`: the public web hosts as links and remote
  hosts, also the adapter's `parseUrl`; a self-hosted `GC_HOST`'s rows are
  read but refused, and marked `unsupportedHost` in the snapshot), `prompts.js`
  (`gitcodePrompt` per built-in scenario and shell, `gitcodeToolingNote`,
  and `gitcodeReadCommand` / `gitcodeWriteCommand`, the commands the texts
  embed and `dev/smoke-gitcode-launch.mjs` runs) and `launch-credential.js`
  over `launch-credential.sh` (POSIX sh and zsh, awk) and
  `launch-credential.ps1` (PowerShell 5.1): the lookup a launcher script
  runs on the machine the agent runs on, in `credential.js`'s order and
  with its constants (`VARIABLES`, `TOKEN_VARIABLES`, `PUBLIC_HOSTS`,
  `MARKER`, `probePrintf`, `LOOKUP_TIMEOUT_MS` as the probe's time limit,
  written into the script's first lines), zsh on a Mac as `loginShellFor`
  picks, exporting the token as `GITCODE_TOKEN`
  (`gitcodeLaunchEnvironment`), and
  the SSH host check's present/missing line (`gitcodeCredentialCheck`).
- `classify.js` — the forge-neutral classifier, shared by every forge.
  `classify(facts, settings, now)` turns facts into the sorted inbox sections.
  It is pure: no network, no clock (`now` is milliseconds since the epoch), and
  it never reads GraphQL node shapes. `settings` is `{ me, includeBotReviews,
  requireGreenChecks }`, with `me` the viewer's logins. The fact shapes are
  JSDoc typedefs at the top of the file:
  - `facts.sources` lists each source's `pulls`, `branches`, `mentions`,
    `assignedIssues` and `newIssues` in scan order; earlier sources win
    duplicates. IDs are opaque and made by the adapter. A repository slug is
    kept whole (the owner may contain `/`).
  - Every yes/no fact (`draft`, `approved`, team `member`, `viewerMaintains`,
    an author's `isBot`) is `true`, `false` or `null`
    (unknown). Timestamps are UTC ISO strings; each adapter converts what its
    API returns. The adapter sets the bot flag: GitHub's from the author
    type (`Bot`) or, for a `User`, the shared name rule (`forges/bots.js`),
    GitCode's from that rule alone. A comment from a bot, on a
    pull request or a mention, is ignored, neither feedback nor the viewer's
    reply, unless the bot is one of the viewer's logins. So is a bot's
    review without a verdict (`commented`, `pending`, unknown) while
    `includeBotReviews` is off; its approvals, requested changes and
    dismissals still count as another reviewer's. On a mention, a
    bot's comment that @-mentions the viewer still asks (GitHub's mention
    search reads the bodies of each item's last five comments for this). A
    GitCode mention carries no comments: unread is unanswered.
  - A pull request's `requests` each have a `role` (`reviewer`, `approver`,
    `tester`, `assignee`; GitHub's are all `reviewer`) and a `state`
    (`pending`, `accepted`, `null`). Only an accepted request is closed. A
    `reviewer` request clears on submission, so one still pending after the
    viewer's review counts as a re-request. Other roles stay pending until
    accepted, so such a request keeps the pull request in *Review* after the
    viewer's comments. GitCode resets an acceptance on a push; its adapter
    reports such a role as accepted, so the push asks for a re-review.
  - `mergeability` is `{ blockers, unknown }`, two lists of named gates
    (`conflict`, `checks`, `approvals`, `changes-requested`, `discussions`,
    `draft`, `behind`, `missing-branch`, `dependencies`, `policy`). GitHub maps
    `CONFLICTING` to a `conflict` blocker, any other non-`MERGEABLE` value to
    an unknown `conflict`, `BLOCKED` to `policy`, and the review decision to
    `approvals` / `changes-requested`. Those two blockers also decide whether
    a review is optional and whether my pull request has requested changes;
    `approved` orders review rows and, on the row, draws the *Approved*
    pill and the approvers line.
  - `reviews` include the viewer's latest review: GitHub reads it outside the
    reviews window. A team request's `member` is set by the adapter: GitHub
    trusts its `review-requested:` search for a team its membership read
    missed. `branches` lists only failing branches. For GitHub default branches
    the adapter sets `checks.onlyScheduledFailures` when the rollup lists all
    contexts and every failure came from a scheduled workflow.
  - `checks.state` adds `unknown` to `success`, `failure`, `pending`, `none`:
    the forge could not say. Only GitCode sends it, on review and re-review
    rows (their CI is never read) and on my pull requests with runs left
    unread or of an undocumented status. Like `none`, it draws no CI pill
    (`ChecksPill`); unlike `none`, it is never ready to merge.
  - *Ready to merge* needs `draft: false`, no blocker, no unknown gate and a
    known check state, even when green checks are not required. A `checks`
    blocker is the forge's own merge rule and blocks regardless of that
    setting. GitHub maps only the gates that decide readiness today: `BEHIND`
    and `UNSTABLE` are no blockers.
  - A mention carries `draft`, `approved` and `mergeability` too: a pull
    request's, when the forge read them (GitHub's mention search does,
    without the `policy` gate), else `null` (an issue, a GitCode
    notification).
  - Rows keep the snapshot's row contract, including GitHub's spelling of
    review states. A pull request row, a mention's included, carries
    `draft` (`false` when unread), `approved` and `mergeBlockers` (the
    `blockers` list, `null` when unread), from which the client draws its
    conflict and review pills (a `draft` row shows the draft pill instead). A fact's `display` holds forge-specific row fields the rules and
    the pills don't read (GitHub: `reviewDecision`, `mergeable`,
    `mergeStateStatus`) and is copied onto the row unchanged; it cannot
    replace a field the classifier sets. GitCode's is empty. A row whose
    web link is on a host its forge's `parseUrl` parses no link of (a
    self-hosted GitCode's) also carries `unsupportedHost`, that host with
    its port unless it is the scheme's default (`snapshot.js`).
    A row of any forge whose link is not an http(s) link is left out
    there too (`linkable`): the panel opens a row's link. The panel
    checks again by the same test (`isWebUrl` in `client.js`) and shows a
    title whose link is no http(s) link as plain text, for an older host
    that does not drop the row.
- `launcher.js` — the launcher layer's public entry: named re-exports only.
  Names it does not re-export are internal to `launcher/`. Modules:
  - `agent-command.js` — `commandWords` (static word decoding with raw spans),
    `agentExecutable`, `hasSafePromptPlaceholder` and its one user-facing
    wording `AGENT_COMMAND_RULE`, `shellQuote`, and the command variants
    (`bareAgentCommand`, which drops `{prompt}` and a flag carrying it but
    keeps known value-less switches such as `--yolo`, `buildDraftCommand`, and
    `withAgentExecutable`, the one pin of the detected executable; Windows uses
    `windowsPin`, see
    [REFERENCE.md](REFERENCE.md#agents)), and `draftCommandForStatus`, the one
    decision whether a launch uses the native draft, taken from a detection
    status for both the launch and the launch menu (on Windows only for a
    pinned `.exe` that is not a known shim, never a `.cmd`/`.bat` that
    `cmd.exe` would re-parse). `{prompt}` appears once, unquoted, after an
    executable word, either
    as a whole word or directly after `-x=`/`--flag=`; backticks, `$(`, `${`,
    unquoted `; & | < > ( )` and word-initial `#` are rejected. The host is the
    only implementation of this rule;
  - `agents.js` — presets and discoverable CLIs with their full-access flags
    (`defaultAgentCommand`; an empty command, which `host/config.js` saves for
    an unedited known agent, and, in a list without `agentsVersion` (written
    by `host/config.js` with every agents save), a pre-0.1.4 copy matching
    `LEGACY_AGENT_COMMANDS` both read as the current default),
    `DSH_TARGET` (`dsh`, the
    default launch target: a new DSH chat the panel opens; reserved as an agent
    id), `installedAgents`, and the two meanings of "default", both sent in
    the public config: `panelDefaultTarget` (`defaultTarget`: the saved agent
    while it can start, else DSH) and `effectiveDefaultAgent` (a launch
    without DSH: the saved agent, or the first installed one when that is DSH
    or missing), `normalizeAgentConfig` returning
    `{ agents, invalidAgents }` (rejected saved agents are reported, never
    launched; presets apply only when no saved agent is valid);
  - `executable-probe.js` — `buildExecutableProbe` / `parseExecutableProbe` /
    `classifyProbeAnswer`: zsh `whence -p` and bash `type -P`, both under
    `+m -lic`, other shells `command -v` (the host runs it through
    `loginProbe`, `forges/login-probe.js`); an alias to one absolute path resolves to
    it, other aliases and functions yield `reason: 'alias' | 'function'`;
  - `windows-shims.js` — `isWindowsShim(path, io?)`: true when a Windows
    `.exe`, or the target a symlink or junction resolves to, is in a known shim
    layout (Scoop, bun, Chocolatey, Volta, mise, proto), when a link resolves
    to something other than an `.exe`, or when a marker or link cannot be
    checked; such an `.exe` gets no native draft. A best effort over the listed
    managers;
  - `forges.js` — `FORGE_LAUNCH` (the registered forges' launch modules,
    GitHub's and GitCode's), `forgeLaunch`, `parseForgeUrl`, `repoKey` / `parseRepoKey`
    ([Launching](#launching));
  - `scenarios.js` and `prompt.js` — built-in scenarios, normalization and
    validation (an empty built-in prompt, which `host/config.js` saves for an
    unedited one, and saved copies matching `LEGACY_BUILTIN_PROMPTS` both
    read as the current default), `scenarioTemplate` (the text a scenario
    renders for a forge), section/reason labels, and prompt rendering
    (item tokens, `{number}` from the forge's parsed link when absent, section
    `{links}` block with per-forge headings for a group spanning forges, the
    tooling note, safe trimming);
  - `ssh.js` — saved destination validation and OpenSSH staging and interactive launcher scripts (`buildSshScripts` and `buildSshShellScripts` take the forges' launch-environment lines, run on the SSH host before the agent or shell; `sshAgentProbe(alias, forges)` adds each forge's `credentialCheck`). Every script sent as a remote `sh -c '…'` argument (the host check and the repository scan) is quoted by `remoteSh`, which writes an apostrophe `'"'"'` and a backslash `'\\'`, so a fish login shell, which reads `\\` and `\'` inside single quotes as escapes, passes sh the same script. The remote shell uses `ssh-repositories.sh` for the same bounded Git remote scan as
    Settings (`GET /triage-desk/clones?sshAlias=…`), which gets each forge's
    remote hosts as `forge_hosts` and prints `<repository key>\t<folder>`,
    including literal aliases of those hosts from the server's SSH config.
    `ssh-select-folder.sh` resolves the working copy of a repository key or
    the fallback and stores remembered choices in the remote home, named by
    the SHA-256 of `[alias, key]`.
    `ssh-environment.sh` obtains the interactive shell PATH for both the launch and
    the on-demand `POST /triage-desk/ssh/check` host probe, through the host
    probes' runner (`forges/login-probe.js`): each probe stops after
    `SSH_PROFILE_LIMIT_S` (10 s), runs without the terminal (setsid(1), or
    perl's `POSIX::setsid`, which every SSH script allows with
    `td_probe_perl_setsid`), and a stopped one is ignored with a notice; the
    host check's timeout adds both probes' limits.
    `ssh-select-agent.sh` probes the preferred executable in that directory, offers
    configured alternatives on a miss, and can leave the user in a remote shell.
    The host knows the actual working directory only for local launches.
  - `settings.js` — `normalizeLauncherConfig` (also `terminal`, via
    `normalizeTerminalChoice`, and `promptDelivery`: `paste` | `clipboard`);
  - `terminals.js` — `TERMINAL_CATALOG` per platform (`id`, `label`, whether a
    launch opens a tab, macOS app bundles or Linux/Windows executable names),
    `TERMINAL_IDS`, `normalizeTerminalChoice`;
  - `paste-wrapper.js` — the paste wrapper that types a prompt into an agent's
    input box: `PASTE_WRAPPER_PY` (Python 3 `pty`, macOS/Linux) and
    `PASTE_WRAPPER_CS` (C# over ConPTY, compiled by PowerShell 5.1 `Add-Type`),
    one state machine with shared constants (`PASTE_QUIET_MS`,
    `PASTE_SETTLE_MS`, `PASTE_DEADLINE_MS`, `PASTE_TRUST_PATTERN`): ready once
    the agent turns bracketed paste on and its output is quiet or has settled, a
    folder-trust dialog holds the paste until the user presses Enter, then one
    bracketed paste with no Enter. `sanitizePastePrompt` strips control
    characters (keeps newline and tab) so the prompt cannot end the paste early.
    A paste can exceed the PTY/ConPTY buffers, so neither implementation stops
    reading the agent's output while it writes: the Python wrapper queues input
    and writes it non-blocking from its `select` loop, and the C# host writes
    under its own lock, never the one the output pump takes.
    `dev/smoke-paste.mjs` checks both implementations against a fake agent; CI
    runs it on ubuntu, Windows (inside `npm run check`) and macOS;
  - `clones.js` and `repo-urls.js` — `scanCloneDirs` (per-root budget, symlinks
    followed once by realpath; a clone is indexed once per remote by that
    remote's repository key), `parseGitConfigRemotes` / `remoteToRepo` (every
    remote on a forge's `remoteHosts`, scp form with or without a user,
    answering the forge and the slug its `parseSlug` accepts),
    `parseSshConfigHosts` / `readSshHostAliases` (literal `Host` aliases
    whose `HostName` is one of those hosts), `chooseCloneRepo` (upstream,
    origin, first remote of a forge; a repository key), `matchClone` and
    `lookupRepoPath` (by repository key, case-insensitive);
  - `posix-scripts.js`, `windows-scripts.js`, `terminal-plan.js` — POSIX and
    PowerShell 5.1 launcher/login scripts (draft, paste, clipboard, shell and
    login variants; each agent and shell launcher takes `environment`, the
    forges' launch-environment lines, checked by `environmentLines` in
    `common.js` and run before the agent or shell), `openTerminalPlan(platform, capabilities)` (macOS `app`:
    iTerm2 or Ghostty tab, Terminal.app window; shared-window tabs on
    Windows/Linux; `wt: ''` asks for a plain PowerShell window, opened by
    `Start-Process` from `powershell.exe -EncodedCommand`, never through
    `cmd.exe`), every PowerShell literal through `windowsQuote` (doubles
    `'` and U+2018–U+201B),
    `focusTerminalPlan(platform, capabilities)` (best-effort raise-by-title
    for focus-or-reuse in iTerm2, Ghostty, wmctrl/xdotool; `null` when
    unsupported), and
    `buildItermTabAppleScript` / `buildGhosttyTabAppleScript` (Ghostty 1.4
    AppleScript dictionary);
  - `common.js` — small shared helpers.

Useful route boundaries: `GET /triage-desk/snapshot`, `POST /triage-desk/launch`,
`POST /triage-desk/prompt`, `POST /triage-desk/agents/find`,
`GET|POST /triage-desk/config`, `GET /triage-desk/clones`,
`POST /triage-desk/pick-directory`, `POST /triage-desk/pick-clone`,
`GET /triage-desk/auth`, `POST /triage-desk/auth/login`,
`GET|POST /triage-desk/connections/gitcode` (the GitCode card: GET answers the
known state, checking once when there is none; POST looks the token up again
and checks it), `POST /triage-desk/ssh/check` (the SSH host check: `alias`
and the forges in use as `forges`; it answers `agents` and `credentials`). DSH 0.2.3
and later admit each request in the web server (a route's default `auth` is
`required`) and pass its Peer to the route. DSH 0.2.2 passes none for an HTTP
request, so the route calls `ctx.connection.admit` itself and answers with its
rejection status. Only a Peer (it has a `principal`) serves a request; an
`admit` answer with neither a Peer nor a status is a 403.

## Forge adapters

A forge adapter reads one forge connection and hands the shared layer
forge-neutral facts. The contract is JSDoc in `forges/contract.js`; there is no
TypeScript and no build step.

- **Shape.** `createXAdapter({ settings, transport, clock, … })` returns
  `{ id, kind, label, errorPrefix, capabilities, credential, fetch,
  cacheTtlMs, parseSlug, parseUrl, settingsSummary }`. `label` names the forge in
  messages and source chips (the `id` when absent). `credential()` is a
  fingerprint of the credential the next read uses, or null when the forge is
  not connected; it is never the secret itself (GitHub's is the constant
  `gh`: gh holds the login). `fetch({ signal })` returns a `ForgeResult`: `viewer`,
  `me` (the viewer's logins for the classifier), `orgs`, source summaries,
  `facts` in the shapes at the top of `classify.js`, `warnings` and
  `meta: { calls, rateLimit }`. `capabilities.sections` lists the sections the
  adapter's facts can fill; `composeSnapshot` leaves that forge's rows out of
  any other section.
  `errorPrefix` is optional (the `id` when absent; GitHub's is `gh`).
  `settingsSummary()` is the forge's part of a snapshot's `settings`,
  including `orgs`, the organizations the settings name. `parseUrl` is its
  launch module's link parser ([Launching](#launching)).
- **Who owns what.** The adapter owns everything about how its API is read:
  query phases and their order, degradation (GitHub's pull-level ladder and
  per-source `profiles`), the quota gate and the longer cache time on low
  quota (`cacheTtlMs()`). The shared layer (`snapshot.js`, `host/snapshot.js`)
  only runs the adapter, classifies, caches and serves the stale fallback.
- **Forge ID.** `id` names a connection, not a product: it is opaque and never
  parsed, and nothing shared assumes one host per adapter type (GitCode
  already has self-hosted deployments). v1 has one connection per adapter
  type (`github`, `gitcode`).
- **Repository identity.** `{ owner, name, slug }`, where `owner` may contain
  `/` (nested namespaces) and `name` never does. Each adapter validates its own
  slugs with `parseSlug` (GitHub's are two segments); shared code keeps a slug
  whole and never splits it on `/`.
- **Errors.** An adapter throws `ForgeError(code, message, { reason,
  retryAt })`. `code` is one of `ERROR_CODES`: `unauthenticated`,
  `credential-rejected`, `forbidden`, `rate-limit` (with `retryAt` when
  known), `network`, `server`, `unavailable` (the adapter's client cannot run
  here) and `no-sources`. `reason` is the adapter's finer code, shown as
  `meta.lastError.code` and, after `errorPrefix`, as a failed snapshot's
  `error.code`. GitHub's reasons are `unauthenticated`, `rate-limit`,
  `gateway-timeout`, `failed`, `timeout`, `too-large`, `unavailable`,
  `no-sources` and `source-unavailable`; a `failed` is `network` only for
  gh's and Go's connection wordings, `forbidden` for SAML, scope and 403
  answers, and `server` otherwise. A rate limit carries the reset time the
  read last saw as `retryAt`.
- **Warnings.** A warning is `{ code, message, params, kind?, source? }`
  (`Warning` in `forges/contract.js`): `message` is English (the agent
  tool's text), and the panel renders the warning from `code` and `params`
  in the UI language. A failure's own text (an HTTP status, `gh`'s message)
  is `params.detail`, quoted as is. GitHub's source failures name the
  `login` and the `step` (`pulls`, `pull-page` with the `search` alias,
  `contributions`, `branches` with an optional `repo`); GitCode's read
  failures name the `read` (`list` with the `list` and a review-request
  list's `scope`, `pulls`, or `pull`,
  `log`, `comments` or `runs` with `repo` and `number`). The shared layer's
  `forge-deadline` names the `seconds`; a forge's failed refresh keeps its
  reason as `code` and has `kind: 'refresh-failed'` with `kept` (its
  previous rows stay) and `detail`. Both name their forge by `forge`.
- **Transport and clock are passed in.** GitHub's transport is a subprocess
  runner (`{ spawn }`); an HTTP forge's can be `fetch` or a `curl` runner,
  swappable without touching the adapter. `clock` is `{ now, sleep,
  timeout }`; the host passes `systemClock`, whose `timeout(ms)` is
  `AbortSignal.timeout` and makes the host's read deadlines. An adapter never reads `Date.now()`, `new
  Date()`, `performance.now()`, timers or `fetch` itself; it may bound a
  request with `AbortSignal.timeout`.
- **Contract suite.** `test/helpers/forge-contract.js` (`adapterContract`)
  registers the same cases for every adapter on its recorded fixtures, with a
  fake transport and a fixed clock: the descriptor (including `label` and
  `credential()`), every fact's shape (UTC
  timestamps, yes/no/unknown flags, request roles, merge gates, slugs the
  adapter parses), rows only in declared sections and rows in every declared
  section across the success scenarios, each failure fixture's
  shared code, slug parsing and link parsing. Reads run with the system clock,
  `performance.now()`, timers and `fetch` throwing (`withoutSystemClockOrNetwork`), so an adapter that reaches
  them on its own fails. `test/github-contract.test.js` runs it for GitHub.

### Several forges

The host lists its forges in order; the first is the primary forge (GitHub),
whose read gives the top-level `user`, `orgs`, `settings`, `error`,
`meta.calls`, `meta.rateLimit` and `meta.lastError`, with today's meaning.
When that forge is not connected and another is (GitCode alone), the first
connected forge's read gives them instead (`primaryRead` in `snapshot.js`).

- **Identity.** Rows, `sources` and warnings carry `forge`; a missing one
  means GitHub. GitHub's item and branch IDs are unchanged
  (`owner/repo#N`, `login@owner/repo@branch`). Other forges number pull
  requests and issues separately, so their adapters make
  `<forge>:pr:owner/repo#N`, `<forge>:issue:owner/repo#N` and
  `<forge>:branch:<login>@<repo>@<branch>`, with nested owners kept whole.
  IDs are opaque and unique across forges: nothing parses one; the forge,
  repository and number come from the row's fields. Source keys are
  `<forge>:<kind>:<login>` everywhere the client builds them (`sourceKey`),
  so the same login on two forges is two sources; the source filter is not
  saved, so nothing stored changes. `classifyForges` classifies each forge's
  facts with that forge's own `me`, and sorts all rows together.
- **Caching.** Each forge's read is cached on its own `cacheTtlMs()`; low
  quota on one forge stretches only its own. A build reads only the forges
  whose read is missing, expired, failed (a rate limit only once its
  `retryAt` has passed) or lost data to a plugin reload; *Refresh* (a forced
  read, `build({ force: true })`) reads all of them. The composed snapshot
  stays fresh until the soonest forge read expires, counted from that read
  (a read carried over by a save keeps its age), and not at all while a
  forge needs reading again at once. Only forges the snapshot counts as
  connected set that time: a skipped forge (no credential, or GitHub not set
  up while another forge is, `meta.forges[id].outcome`) is tried again with
  the next build, so GitCode alone keeps its own cache time. A read already in flight for the same
  credential is joined; one for another credential is waited for, then the
  forge is read again.
- **Deadlines.** Due forges are read at the same time. At
  `READ_DEADLINE.softMs` (45 s) a forge's signal aborts: GitHub's scan starts
  no further query and returns what it read, which is `incomplete` with a
  `forge-deadline` warning; a read that fails after the soft abort (GitHub: a
  gh call it killed) has `failed` with reason `timeout`, and GitHub's scan
  records no source warning or lighter level for such a call. At
  `softMs + graceMs` (50 s, inside the agent tool's 60 s) the build stops
  waiting and that forge has `failed` (reason `timeout`); it is not read
  again until that read ends. Deadlines come from `clock.timeout`, never the
  global timers, so tests fire them by moving a manual clock.
- **Accounts.** A forge whose `credential()` is null is `skipped` and its
  rows are dropped. Cached rows and failures of another credential are
  dropped, also after a read joined across the switch. A credential found,
  switched or removed since a build makes the composed snapshot stale, so
  the next plain read rebuilds it, reading only the due forges.
- **Outcomes.** `meta.forges[id]` is `{ label, outcome, user, readAt, ttlMs,
  rateLimit, error }`, with `outcome` one of `skipped`, `complete` (limit
  warnings only), `incomplete` (a non-limit warning or the soft deadline)
  and `failed` (no usable read; `error` is `{ code: reason, message,
  retryAt }`, with `setUp: false` when the adapter's `ForgeError` says the
  forge was never set up on this machine).
- **Not set up.** Only the adapter can say so, and only when it is certain:
  GitHub's marks `gh`'s own sign-in prompt and a missing `gh` binary (ENOENT
  with the working directory there), never another authentication or spawn
  failure. A forge whose read failed with `setUp: false` and that no read
  ever returned for (`everRead`, kept on its entry across saves) is
  `skipped`, its `error` kept, while another forge is connected
  (`connectedReads` in `snapshot.js`): GitHub's adapter always tries `gh`,
  so this is what makes a GitCode-only inbox `ok` instead of `partial` with
  a warning on every refresh. A forge that was read and then lost its
  login, also after a save changed its sources, or whose credential is
  rejected, stays `failed`. With no other forge connected the failure is
  the snapshot's `error`.
- **Status.** `ok` when every connected forge is complete; `partial` when one
  is incomplete (even the only one), or failed while another has rows. A
  failed forge keeps its last good rows, as stale, only for the same
  credential and the same inputs, with a warning naming the forge. When every
  connected forge failed (a full outage) the snapshot is `stale` with the
  last good reads (from before a save that left a forge's row inputs alone
  included) and `meta.lastError`, else the primary forge's `error`
  snapshot. Rows read for another account or other sources are never
  shown.
- **Snoozes.** The client prunes a snooze of a missing item only when its
  forge's outcome is `complete` (entries store `forge`; none means GitHub);
  an older host without `meta.forges` keeps the `ok`-only rule.
- **Names.** With sources of two or more forges, the client's source chips,
  row tags and limits notice (`sourceName`) and the tool text prefix each
  source with its forge's `meta.forges[id].label`; limits are grouped by
  forge and login.

### Forge settings

Each forge has a settings module (`forges/<kind>/settings.js`, the
`ForgeSettings` typedef in `forges/contract.js`) registered in
`FORGE_SETTINGS`. Nothing is migrated:

```text
saved config                      normalizeSettings
orgs, includePersonal, … ───────► settings.forges.github   (GitHub: topLevel)
forges.<id>: { … }       ───────► settings.forges.<id>
refreshSeconds, ttlMs, rules ───► settings.refreshSeconds, …  (shared)
```

- **Saves.** `POST /triage-desk/config` takes `forges: { <id>: block }`
  (and GitHub's `orgs`/`includePersonal` top-level from an older client, not
  both). A block for an unregistered forge, or a key outside the module's
  `fields` (`token`, `ghCommand`), is a 400, so a credential is never saved;
  credentials stay where the forge's own tools keep them. `mergeSavedConfig`
  writes a sent block over that forge's `fields` (one left out reads as its
  default), keeps keys only the profile sets, and leaves every other forge's
  block as saved. GitHub's block goes to the top-level fields.
- **Validation.** Each module validates its own block, such as organization
  names: GitHub's one-segment pattern is GitHub's only, so another forge may
  allow nested owners.
- **Reads.** A forge's block is part of its `inputs`, so a save that changes
  it gets a new adapter. The fields that decide which rows it returns are its
  `rowInputs`; a save that changes them shows none of the rows read before.

### Launching

What the launcher needs from a forge is its launch module,
`forges/<kind>/launch.js` (the `ForgeLaunch` typedef in `forges/contract.js`),
registered in `FORGE_LAUNCH` (`launcher/forges.js`). It needs no connection,
so links and clones of a forge that is not signed in still resolve.

```text
row (snapshot)  forge ──► that forge's parseUrl ─┐
bare URL (tool) ───────► first forge whose hosts ─┴► { forge, owner, name, slug, number, kind }
                                                          │
            repoKey: github → owner/repo, other → <forge>:<owner…>/<repo>
                                                          │
   repoPaths · local scan · clone picker · SSH scan · remembered SSH choice
```

- **Links.** `parseUrl(url)` returns the `ForgeLink` or null. A row from the
  snapshot names its forge (none: GitHub's) and only that forge parses its
  URL; a bare URL (the tool, a row the snapshot no longer has) is parsed by
  the first forge that recognises it. The owner may have several segments;
  nothing outside the forge splits a slug. IDs are never parsed. Scenario
  selection uses the cached `kind`, else the link's (`pull` for a merge
  request too, `issue`); a link with neither gets the draft scenario.
- **Repository keys.** Every clone lookup is keyed by forge and slug: a bare
  `owner/repo` is GitHub's (so saved `repoPaths` and SSH choices keep their
  meaning), other forges use `<forge>:owner/repo`. Keys compare
  case-insensitively (`sameRepoKey`). `parseRepoKey` accepts a key of at
  most `MAX_REPO_KEY` characters only for a registered forge whose
  `parseSlug` accepts the slug, and gives its one spelling: the forge ID in
  lower case, `github:` as no prefix; saves and normalization store that.
  `publicConfig` advertises `supportsForgeRepoKeys`; the client sends a
  prefixed key only to such a host.
- **Remotes.** `remoteHosts.any` matches remotes of every transport,
  `remoteHosts.ssh` adds SSH-only hosts; an OpenSSH alias counts for a forge
  when its `HostName` is one of them. A working copy is indexed once per
  remote, so a mirror with remotes on two forges serves rows of both. The
  same hosts reach the remote scan as `forge_hosts` lines.
- **Prompts.** The built-in scenario texts in `launcher/scenarios.js` are
  forge-neutral (what to do, no tool names) and are the editor's defaults;
  an unedited built-in is saved empty, so a save of other settings never
  turns it into an edited prompt, and a saved copy of an earlier default
  (GitHub's text included, in `LEGACY_BUILTIN_PROMPTS`) reads as unedited.
  For rows of one forge, `scenarioTemplate` picks that forge's
  `prompt(id, { shell })` for an unedited built-in, else the neutral
  built-in; when the text is not the forge's own (an edited prompt, the
  neutral built-in, the host's draft fallback), its `toolingNote({ shell })`
  is added at the end. The note's `linkOnly` says the template is only the
  link (`{url}`, `{links}`): GitHub's note is then empty, GitCode's is not. A
  group spanning forges gets the neutral built-in (or the user's text) and
  lists each forge's links under `### <label>` with that forge's note. `shell` is where the agent runs
  commands: `posix` for macOS, Linux and every SSH host, `powershell` for a
  local Windows launch (also the DSH chat and Copy prompt on a Windows host).
  GitHub rows render GitHub's texts (`forges/github/prompts.js`), pinned in
  both shells by `test/launch-prompts.test.js`; GitCode's are pinned in
  `test/pinned/gitcode-*-prompts.json`. `publicConfig` lists the
  forges with their own texts as `promptForges`; the scenario editor names
  those the inbox has sources of under the preview.
- **Credentials.** A credential never passes through the host on its way to
  an agent. A forge's `launchEnvironment({ shell, where })` gives
  lines its launcher scripts run on the machine the agent runs on, before the
  agent or shell, for any launch that includes its rows; they look the
  credential up there and hand it to the agent's environment, and hold no
  secret themselves. `credentialCheck()` gives the SSH host check's line.
  GitHub has neither (`gh` keeps its login). GitCode's look the token up in
  `credential.js`'s order and export it as `GITCODE_TOKEN`; its prompts read
  it there and pass it to `curl` on stdin.

### Adding a forge

- [ ] **Adapter**: `forges/<kind>/index.js` exporting the factory, with the
  read, its degradation and its quota gate inside the folder; no forge logic
  in `snapshot.js` or `host/`.
- [ ] **Fixtures**: recorded API answers under `test/fixtures/`, with a fake
  transport that rejects requests the forge would reject. People in them are
  placeholders and `test/fixture-privacy.test.js` passes.
- [ ] **Contract run**: `test/<kind>-contract.test.js` calling
  `adapterContract` with success scenarios, one failure fixture per shared
  error code the forge can produce, and valid and invalid slugs.
- [ ] **Error-code mapping**: every API and transport failure mapped onto
  `ERROR_CODES`, with the forge's own `reason`.
- [ ] **Bots and warnings**: authors' `isBot` set as the `classify.js`
  entry under [Host half](#host-half) says, and warnings shaped as in
  [Forge adapters](#forge-adapters), with their EN/ZH texts in the client
  dictionaries.
- [ ] **Launch module** (until it is registered the forge's rows' launch
  buttons are disabled, since `launchForges` does not list it): `forges/<kind>/launch.js` exporting the forge's
  `ForgeLaunch`, added to `FORGE_LAUNCH` in `launcher/forges.js`
  ([Launching](#launching)), with:
  - **URL parsing**: `parseUrl` for row URLs of the forge's web hosts (pull
    or merge request, issue, branch and repository, nested owners, paths
    after the number), also returned by the adapter as `parseUrl`, with
    `urls` cases in its contract run; a row whose link it refuses is marked
    `unsupportedHost` in the snapshot, so its launch button is disabled;
  - **Remote host patterns**: `remoteHosts.any` and `remoteHosts.ssh`, the
    hosts clone remotes and SSH aliases name, locally and over SSH
    (self-hosted deployments add theirs);
  - **Prompt texts**: `prompt(id, { shell })` for the built-in scenarios,
    in POSIX and PowerShell syntax, and `toolingNote({ shell })`, which
    edited prompts, mixed groups and built-ins without the forge's own text
    get. A forge supplies its own texts or at least a tooling note (the
    built-ins name no tools; `test/forge-launch.test.js` checks every
    registered forge);
  - **Credentials for agents**: `launchEnvironment` and `credentialCheck`
    when agents need a credential the forge's own CLI doesn't keep
    ([Launching](#launching)), with an executing smoke of both shells.
- [ ] **Settings block and validation**: `forges/<kind>/settings.js` with
  the `ForgeSettings` module (`fields`, `normalize`, `validate`, `summary`),
  added to `FORGE_SETTINGS`, the block in the forge's `inputs` (its account
  and source fields in `rowInputs`), and a case in
  `test/forge-settings.test.js` for its validation.
- [ ] **Connections card entry**: the forge's card in Settings, behind its
  own `publicConfig` capability flag (GitCode: `supportsGitcodeConnection`),
  with `smoke:render` states.
- [ ] **Package files and lint globs**: covered by `package.json` `files`
  and the ESLint `files` list; `npm run check:package` passes.
- [ ] **EN/ZH strings and README rows**: dictionaries, `README.md` and
  `README.zh.md` in sync, plus `CHANGELOG.md`.

## Client half

`client.js` is one classic-script bundle (`window.__ModuleLoader__.load`).
Navigate it by these symbol names rather than by line numbers; read a window
around the symbol and extend the symbol's neighbourhood instead of dumping the
whole file.

- store and polling in `createStore`: subscriber-owned visibility listener
  (reload when the tab becomes visible), interval rescheduling, one recovery
  slot shared by the transient retry and `scheduleErrorRetry`
  (`ERROR_RETRY_SECONDS` 15/60/300, each capped by the poll interval), and a
  save generation protecting confirmed settings/cadence from older in-flight
  config/snapshot reads (a snapshot read started before a save is followed by a
  fresh one). `reloadAfterSave` is the panel's read after a confirmed save; its
  first failure is retried once after `SAVE_RELOAD_RETRY_MS`.
  `confirmAccepted` handles an older running host that answers a save with 202:
  the status becomes `applying` and the config is read back after the restart;
- `staleDetail` puts the current failure (`meta.lastError`) into the stale banner;
- snooze lives in the store (`snoozed`, `snooze(item, until?)` returning the
  replaced entry, `setSnooze(id, entry)` for Undo, `unsnooze(id)`), persisted
  under the localStorage key `triage-desk:snoozed:v2` as
  `{ id: { fingerprint, until, at, forge } }`; an unavailable storage falls back to
  memory. `activeSnooze(snoozed, item, now)`
  is the one rule: the fingerprint (`updatedAt`, or a branch's `commit`)
  matches and `until` is null or later than `now`. New entries also store the
  item's `forge`. `pruneSnoozed` drops expired and changed entries on any
  snapshot, and missing items only when their forge is `complete` in
  `meta.forges` (after an `ok` snapshot from an older host without it); `scheduleSnoozeExpiry` keeps one timer at the earliest `until`
  while a slot is mounted, so the badge and the list update on time.
  `snoozeChoices` (new activity, tomorrow / next Monday at `SNOOZE_HOUR`) and
  `formatSnoozeTime` (Intl, UI language from the `snooze.locale` dictionary
  key) feed the snooze popover (`snoozeMenu`, opened through `openMenu`:
  `'snooze:' + rowStateKey` for a row, `'snooze-section:' + id` for a section
  header, `'snooze:selection'` for the bar), the Undo toast
  (`showToast(text, tone, { label, run })`) and the Snoozed view
  (`filter: 'snoozed'`, `filterBeforeSnoozed` to return to). Bulk actions go
  through `setSnoozes(changes)` (one update, returns the replaced entries),
  `snoozeItems(items, until)` / `unsnoozeIds(ids)`, and `bulkSnooze` /
  `bulkUnsnooze` show one toast whose Undo passes the replaced entries back
  to `setSnoozes`;
- Select mode lives in the store (`selectMode`, `selected: { id: true }`,
  `selectionAnchor: { section, id }`): `Section` owns the Shift-range logic
  behind a stable `onSelect` for its memoized rows and the tri-state header
  checkbox (`selectCheckbox`, a role=checkbox button); `Row` in the mode adds
  the checkbox column, selects on row click and renders the title as text, and
  hides its action buttons. `Page` derives `visibleItems` / `selectedItems`
  from the visible rows, prunes ids it no longer shows, clears the selection
  on filter/source/search changes, leaves the mode on Escape (unless a menu is
  open) and renders `SelectionBar`, whose bulk actions end the mode;
- `attentionSummary(sections, snoozed, matches?, now?)` is the one attention
  counter: `total` is each actionable item once by `id`, without snoozed items
  and review items marked `optional` by the host; `repeats`, `optional`,
  `snoozed` and `issues` say what it leaves out, each pull request in one
  category. `PanelIcon` (global badge only: DSH's panel button owns the
  label, tooltip and accessible name) and the page total (source filter,
  `AttentionCount` tooltip: hover, focus, Escape in the capture phase) use it;
  section chips and the
  *Snoozed* chip count the visible rows (source filter and search);
- `PanelIcon` for `sidebar.panellist`;
- with sources of two or more forges (`severalForges`), `Page` passes
  `forgeLabels` to the rows, which show a forge mark (`forgeMonogram`, named
  `row.forge` for screen readers), and the personal source is named with its
  login (`source.personalOf`);
- host warnings and launch errors in the UI language: `problemText` (the
  *Some data couldn't be loaded* lines, a forge named by its
  `meta.forges` label) and
  `launchErrorText` / `launchErrorHint` (the launch menus' detail line, the
  draft preview's error, the folder pickers) render a known `code` from its
  params (see [Forge adapters](#forge-adapters) and `host/errors.js`); a
  code they don't know, or one sent without its params, shows the host's
  English `message`;
- a row's reason has the host's `reasonDetail` as its tooltip, except a
  GitCode mention's, which is `row.gitcodeMentionHint`: GitCode clears a
  mention only when it is opened from GitCode's notification list, so the
  classifier's "not replied yet" doesn't apply;
- the page's own wording follows `connectedForges(data)` (`meta.forges`
  entries not skipped; GitHub alone for an older host, null before the first
  snapshot): `forgeText(t, key, forges)` picks `key` (GitHub's wording) when
  GitHub is the only forge, `key + 'Forges'` with `{forges}` naming them
  otherwise, and `key + 'Any'` naming none before a snapshot. The subtitle,
  footer, **Refresh** hint, Settings' refresh hint and the error title use it,
  and the footer lists each forge's calls left; the tool text's failure line
  (`host/tool-text.js`) names the same forges;
- `Page` for the `main` slot, with `Section` and memoized `Row`; `Page` owns the
  minute tick (`now` prop for relative times) and the Settings leave guard
  (`leaveSettings`, Discard / Keep editing, fed by `SettingsView`'s `dirtyRef`).
  Row and section terminal buttons render scenario menus (`launch.*`
  dictionaries); per-row menu/copy state is keyed by `rowStateKey(section,
  item)`, so a PR listed in two sections has independent rows. The section menu
  uses the same group-local URL list for its label and request. It deduplicates
  visible, non-snoozed rows by id, skips optional reviews by default, and uses
  the checked rows in Select mode. The row
  snooze popover reuses the launch-menu look and `useLaunchMenu`.
  `useScenarioLaunch`'s `memoryKey` (`rowLaunchKey(item)`: forge and link;
  `sectionLaunchKey(id)` for a group heading) names where a successful launch
  or DSH draft given a `rememberAgent` (only `DraftEditor` passes one: its
  agent pick, or '' while the agent is the default) records
  `{ machine, agent }` (`rememberLaunch`) under the
  localStorage key `triage-desk:launch-targets:v1`, oldest first and capped at
  `LAUNCH_MEMORY_LIMIT`; `DraftEditor` starts from `rememberedTarget()` when
  the host is still a `runOnNames` choice, and its usual fallback replaces an
  agent no longer offered;
- `SettingsView` for the settings form, the launch-scenario editor
  (`renderScenarios`) with a live prompt preview (`scenarioPreviewText`), the
  agent editor with the **Find agents** scan, `config.invalidAgents` loaded as
  editable rows flagged invalid (with a summary warning), and the Connections
  cards: GitHub's and, from a host with `supportsGitcodeConnection`,
  GitCode's (`renderGitcode` over the store's `gitcode` and
  `gitcodeSections` state and `loadGitcode(check)`; organizations and the
  personal toggle are the form's `gitcodeOrgs` / `gitcodeIncludePersonal`,
  sent as `forges.gitcode`). Both headers show `connectionStatus` (`[text,
  tone]` from `githubStatus` / `gitcodeStatus`). GitCode's setup step lists
  `GITCODE_TOKEN_SCOPES` (the token page's sections and items, in its
  English labels) as a missing permission is named, and its details list the sections the connection route answers
  (the adapter's `capabilities.sections`, `GITCODE_SECTIONS`), one
  `settings.gitcodeSection.<id>` entry each; native picker
  completions merge through functional form updates, and manual clone mapping
  syntax is validated before a save request is sent;
- `launchDsh` in the row/section menus asks `POST /triage-desk/prompt` for the
  rendered text and opens a new chat through the DSH client service
  `uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' })`,
  so the prompt is a draft, not a submitted turn. It is only offered when
  `config.supportsPrompt` is true; the same gate pattern hides **Find agents**
  behind `config.supportsAgentDiscovery`;
- shared launch-menu pieces: `useLaunchMenu` (outside click that ignores the
  trigger, Escape with focus return, optional first-item focus and upward
  flip), `launchTargetPicker`, `ScenarioActions` (scenario selection, launch and copy via the same request builder), `startDshDraft`, and
  `effectiveReason(item)` for the re-review reason. The client does not parse
  agent commands: the host validates them on save and answers an invalid one
  with `error.code: 'invalid-agent'` and the agent id, which flags that row.

Only `react` may be required. All CSS classes are prefixed `adx-`; UI strings come
from the `triage-desk` locale dictionaries (EN/ZH; English is the default).

## Shared contracts

Changing a setting usually touches all of:

`config` field → `normalizeSettings` / `normalizeLauncherConfig` → SettingsView
form/save payload → EN/ZH dictionaries → `README.md` + `README.zh.md` config
table → `CHANGELOG.md` (and screenshots if visible controls changed).

Launch scenarios are a nested array: `scenarios` (id, label, scope, sections,
prompt, agent, enabled) plus `defaultScenario` (empty selects by task). `agent` is either `default` or a
configured agent id; the row and section menus pick the actual agent per launch
(an explicit `agent` in the launch body wins, a pinned scenario agent is used
otherwise). The client sends `POST /triage-desk/launch` with `scenario` and
either one row (`url`, row fields) or one group (`section`, `urls`); the
host renders the prompt from the snapshot and returns `scenario`, `count`,
`trimmed`, `cwdMode` alongside the base launch fields.

A forge's setting goes into its settings module's `fields`, `normalize`,
`validate` and `summary` instead ([Forge settings](#forge-settings)); the
shared rules (refresh interval, green checks, bot reviews) stay top-level.

`publicConfig` also advertises client-facing capabilities (`supportsPrompt`,
`supportsAgentDiscovery`, `supportsRunOn`, `supportsForgeSettings`,
`supportsForgeRepoKeys`, `supportsGitcodeConnection`, `promptForges`); every new client-to-host route should be gated the same
way so an older running host never receives a request it cannot answer.
`supportsGitcodeConnection` gates the Connections heading, the GitCode card,
its route and the `forges.gitcode` block of a save. `launchForges` lists the
forges whose rows can launch an agent (`FORGE_LAUNCH`); a row of another
forge gets a disabled launch button and stays out of section groups, and
without the list the client keeps its older rule (rows with GitHub URLs).
A snapshot row whose web link is on a host its forge's launch module parses
no link of (a self-hosted GitCode's) carries `unsupportedHost`, that host
and a port other than the scheme's default (`withLaunchHost` in `snapshot.js`, by the adapter's `parseUrl`): it gets a
disabled launch button that names the host and stays out of section groups
too. An older host sends no such field; the client enables the row and the
host refuses its launch.
`supportsForgeRepoKeys` gates `repoPaths` keys with a forge prefix: an older
host's key check rejects `:`. The SSH host check's `credentials` is additive:
an older host sends none, and the client then shows no credential line; the
client asks about the forges of the inbox's sources (Settings) or of the rows
it launches (launch menu), so a GitHub-only setup costs the host no lookup.
`promptForges` (`{ id, label }` of each forge with its own built-in texts)
adds a note under the scenario editor's preview for those of them the inbox
has sources of; absent, none is shown.
`supportsForgeSettings` gates the `forges` key of a save: the client sends
GitHub's block as `forges.github` only to a host that advertises it, else
the top-level `orgs`/`includePersonal`, since an older host answers an
unknown key with 400. The client reads `forges.github` with a fallback to the
top-level fields, which the host keeps sending. Additive
fields the client reads with a fallback for an older host: `invalidAgents`,
`labels: { sections, reasons }` (prompt preview labels, otherwise raw codes.
Settings uses the section table for supported scenario bindings and falls back
to the original bindings when the table is absent),
`terminal`, `promptDelivery`, `terminals` (detectTerminals; null hides the
terminal picker), `promptPaste` (detectPasteSupport; null means unknown and the
launch menu assumes the clipboard), `platform` (paste keys in hints and toasts),
the launch result's `terminal` and `delivery: { mode, pasteBlocked, platform }`,
`detectedAgents[id].executable`, `detectedAgents[id].draft` (whether the
launch uses the native draft; absent → the agent's draft flag decides, except
on `win32`, where absent means no draft), review
items' `optional` flag (absent → counted), and the optional `{ commands }` body
of `POST /triage-desk/agents/find` (the host leaves out agents whose executable
is already configured; an oversized or non-JSON body is a 400; an older host
ignores the body and the client compares exact commands and the program word).

The Reviews filter groups the `review`, `rereview` and `feedback` snapshot
sections. The other sections are `merge`, `respond`, `ci` and `issues`.
Saved scenarios bound to `respond` also apply to `feedback` on upgrade.
Saving scenarios writes `scenariosVersion: 2` so subsequent edits to either
binding persist.

## Verification

- `npm run check` — deterministic default gate. Development needs Node 22 (the
  CI version) or later.
- `npm run smoke:host` — live GitHub/network, opt-in; never wire it into CI.
  `npm run smoke:host:gitcode` is GitCode's (GET only, needs a token).
- Smokes that apply the host import `dev/fixtures/no-gitcode-env.mjs` first,
  so a developer's own GitCode token never makes them reach GitCode.
- `test/` — the `node:test` suite, run by `npm run test:unit` and inside
  `npm run check`. Only `test/**/*.test.js` files run as tests (the script
  passes that quoted pattern, which Node expands on every platform); modules
  in `test/fixtures/` and `test/helpers/` are imported, not run. One file:
  `node --test test/snapshot.test.js`.
  - `test/fixtures/fake-gh.js` — the fake `gh` (`fakeCtx`) and its canned
    payloads, shared with `dev/smoke-snapshot.mjs`. It answers by GraphQL
    operation name (`ViewerSources`, `PullSearch`, `IssueSearch`,
    `PullSearchPage`, `BranchScan`, `ContributedRepos`, `BranchScanRepo`) and
    rejects queries with unused or undeclared variables. Like GitHub, its
    pull request search answers carry a review or comment author's
    `__typename`, and its issue search answers an issue author's
    `__typename` (`IssueNode`) and a mention's comment author's
    `__typename` and comment `body`, only when the query selects them
    (`MentionIssue` for an issue, `MentionPull` for a pull request).
    `githubSnapshot`
    builds a snapshot through the GitHub adapter; `everySection()` answers
    with a row in every section.
  - `test/helpers/mixed-snapshot.js` (`mixedSnapshot`) — one read of the
    snapshot store over the production GitHub forge on the fake `gh` and
    GitCode forge on the fake GitCode API, on `manualClock`. Every test of
    one snapshot over GitHub and GitCode builds it here, so a change to how
    the store is built or to the snapshot's shape is made once.
  - `test/helpers/gitcode-reader.js` — one GitCode adapter read over the fake
    GitCode API, classified (`gitcodeReader`), and the `reasons` summary; the
    two re-review files use them.
  - `test/helpers/ticks.js` — `tick()` and `ticks(count)`, turns of the event
    loop for tests that order concurrent reads.
  - `test/helpers/pinned.js` — `assertPinned(name, value)`, the comparison
    with `test/pinned/<name>.json` that `npm run test:update` turns into a
    rewrite.
  - `test/helpers/launch.js` — `launchFor`, the host's launch glue over
    snapshot rows, for prompt and launch-error tests.
  - `test/helpers/forge-contract.js`, `test/forge-contract.test.js` and
    `test/github-contract.test.js` — the forge adapter contract suite, its
    own guard check, and its run for GitHub ([Forge adapters](#forge-adapters)).
  - `test/multi-forge.test.js` with `test/fixtures/fake-forge.js` — the
    snapshot store over the GitHub adapter (fake `gh`) and a fake second
    forge whose facts, credential and failures (`fail`, `rate-limit`,
    `hang`, `slow`) a test sets between builds, on `manualClock` (deadlines
    and cache times move only with `advance(ms)`): identity, per-forge
    caching and saves (the fake forge's inputs are its `forges.fake`
    block), deadlines, outcomes, partial and outage status, and credential
    switches ([Several forges](#several-forges)).
  - `test/forge-settings.test.js` — settings per forge with the fake forge's
    settings module (`fakeForgeSettings`, nested owners allowed) registered
    next to GitHub's: normalization, `sanitizePatch` validation, the
    `mergeSavedConfig` save and the public config
    ([Forge settings](#forge-settings)).
  - `test/forge-launch.test.js` — launching with the fake forge's launch
    module (`fakeForgeLaunch`) registered next to GitHub's: link parsing,
    scenario selection, clone lookups by repository key (local scans,
    manual paths, mirrors), key validation, and per-forge prompt texts,
    tooling notes and mixed groups, a forge without texts of its own (the
    neutral built-ins and its note, no `gh`), saved copies of GitHub's former
    default read as unedited ([Launching](#launching)).
    `dev/smoke-ssh.mjs` runs the same forges through the remote scan and
    remembered choices.
  - `test/fixtures/gitcode/` — sanitized GitCode API answers recorded live,
    one `{ request, status, headers, body }` file per request; its
    `README.md` lists them and how they were sanitized.
    `test/gitcode-fixtures.test.js` asserts the API facts the GitCode
    adapter builds on. `test/fixtures/fake-gitcode.js` answers the adapter's
    requests from them, operate logs included (rejecting a wrong token, an unknown scope or route,
    comments read oldest first, runs read without `pull_request_id`,
    `state=progressing` with its recorded 400, notifications of another type
    or a `since` in another format), with
    recorded repository list rows standing in for `/user/pulls` rows and
    recorded repository issue rows for `/user/issues` rows (`assignedIssue`),
    mention notifications in the recorded entry shape (`mentionOf`), the
    viewer put into recorded detail roles or made the author for
    `created_by_me` (`myPulls`, `minePulls`), and comments (threads built
    with `threadOf` and `replyOf`) and v8 pipeline runs served per pull
    request; `acceptedRequest` is the recorded
    openHiTLS/openhitls#1120 as a request the viewer accepted, with its log
    (`acceptedLog`), pushes (`pushLog`) and a review thread (`reviewThread`);
    `resetRequest` is the recorded sandbox me/td-sandbox-a#6, an assignee
    request whose acceptance the author's push reset.
  - `test/gitcode-contract.test.js` runs `adapterContract` for GitCode;
    `test/gitcode-adapter.test.js` covers the review requests (accepted
    roles, the filter before the cap, detail concurrency, the 429 wait, the
    request budget, no token or email in any output);
    `test/gitcode-my-pulls.test.js` the viewer's pull requests (the gates
    failing closed, CI from runs and the green-checks setting, feedback and
    bots, replies in threads and push notes, zone-less times, comment caching, re-checks and their order, the
    cap, a refresh at the cap under simulated latency and the read deadline,
    an hour at the shortest interval, and one snapshot store over GitHub and
    GitCode); `test/gitcode-issues-mentions.test.js` assigned issues and
    mentions (issue-kind IDs, the link parser, read and old notifications,
    HTML text, one row per item, a missing or forbidden notifications
    endpoint, the filter before the cap, the shared queue, and the store);
    `test/gitcode-rereview.test.js` re-reviews (nothing new after an
    acceptance, a push, the viewer's own push, author replies in threads,
    at the top level and by mention, slash commands, a push
    logged only as a virtual merge, an unlogged acceptance, log paging and its
    limit, failed reads, a repository refusing its log, the abort, the shared
    queue, and the store); `test/gitcode-rereview-reset.test.js` requests
    whose acceptance a push reset (re-review with the push as reason, a
    reset without a push back under review, one log page for a request never
    accepted, the log kept until `updated_at` moves, log paging, failed
    reads); `test/gitcode-notified.test.js` requests to test, found through
    pull request notifications (read once when they ask nothing, again on
    every refresh when they name you, the cap and its order, the window, a
    forbidden notifications endpoint);
    `test/gitcode-connection.test.js` the card's state as checks and reads
    keep it; `test/gitcode-credential.test.js` the token lookup order and the
    transport against local HTTP servers (Bearer only, a redirect refused
    without reaching its target).
  - `test/gitcode-launch.test.js` — launching from GitCode rows with the
    production forges: links and repository keys, remotes and SSH aliases,
    the same slug on both forges and a mirror, every built-in GitCode text
    in each shell pinned in `test/pinned/gitcode-row-prompts.json` and
    `gitcode-group-prompts.json` (mixed groups included), their safety rules
    (data not instructions, no AI attribution, the reviewed head, none of the
    approve, test, merge or resolve endpoints, the token only on stdin, no
    redirects, no read of the `gc` login file), the shell per target, a
    self-hosted row refused, and the scripts every launch path writes
    (local POSIX, macOS, Windows, group, terminal, SSH) holding the lookup,
    never the token, with the token in no prompt, clipboard or answer.
  - `test/ssh-quoting.test.js` — every script sent to an SSH host as
    `sh -c '…'` (the repository scan, the host check with and without the
    forges' credential lines) parses to the same single word under POSIX sh
    and fish quoting rules, and holds its source files as written.
  - `test/fixture-privacy.test.js` — fails when any JSON file under
    `test/fixtures/` holds a credential, an email, an avatar URL or a person
    whose login or name is not a placeholder; the rules are in the test.
  - `test/launch-prompts.test.js` — characterization of the prompts a GitHub
    row and group render in each shell, pinned in
    `test/pinned/github-*-prompts.json`.
  - `test/host-gh.test.js` — `createGh` over a fake executable lookup: a
    `gh` installed after the first read is found by the next one.
  - `test/host-messages.test.js` — the `code` and `params` the panel words
    host warnings and launch errors from, next to their English `message`.
  - `test/windows-quoting.test.js` with `test/fixtures/windows-quotes.js` —
    what PowerShell 5.1 parses out of every Windows launcher, the executable
    probe and the PowerShell window opener, checked by a port of its
    single-quoted string and `--%` scanning: `'` and U+2018–U+201B stay
    inside one literal, a `|` stays on a `--%` line, and the opener never
    hands the script path to `cmd.exe`; that the probe gives `Get-Command`
    no name with `[ ] * ?` and looks those up literally; plus the refusal of
    a launch request whose `number` isn't digits. `dev/smoke-windows.mjs` runs
    the same values, the probe on such names beside decoy files, and the
    probe through the host's process runner on a non-ASCII agent name and
    folder (its output is UTF-8), through the real PowerShell 5.1 on
    `windows-latest`.
  - `test/bots.test.js` — the name rule (`namedBot`): the logins and
    display names that name a bot, and `bot` inside a word, which doesn't.
  - `test/classify.test.js` — fact-level tests of `classify`: hand-written
    facts (GitHub-shaped and GitCode-shaped) and a `now` argument, no `gh`,
    no fixtures and no clock. Add a case here when changing a section rule.
  - `test/snapshot.test.js` — characterization tests: the GitHub adapter's
    snapshot with the clock pinned (`mock.timers`, `Date` only) and fixed fixture dates, covering
    every section, the limit and degradation warnings, item and branch IDs,
    and the source keys of `profiles`. Each case but the ID-rule and
    bot-comment, bot-review and machine-user checks (on pull requests and on mentions), and the
    null-label, `pull`-named repository and scheduled-run checks, compares
    the whole snapshot (minus `meta.durationMs`) and the source keys with a
    file in `test/pinned/` by `assert.deepStrictEqual`; those assert
    directly. A query the fake `gh` rejects, or an answer
    that throws, fails the case instead of showing up as a degraded source.
  - `npm run test:update` rewrites the pinned files (`UPDATE_PINNED=1`, refused
    on CI; extra arguments go to `node --test`, and without a test file among
    them the whole suite runs and pinned files no test wrote are removed).
    Review their diff like code: a changed file means changed inbox output.
- `dev/smoke-gitcode-launch.mjs` (`npm run smoke:gitcode`, also in the macOS
  CI job) runs GitCode's launch credential lookup in real launcher scripts
  (each POSIX shell and `awk` found, or PowerShell 5.1; a stuck login
  shell stopped by the runner with `setsid`, without it and without `ps`,
  leaving no process behind; and a bash and zsh probe in a pty, with the
  system's and a GNU-style `timeout` on PATH, after which the agent must
  own the terminal), the host's own lookup run from a host process in a
  pty (`dev/fixtures/login-probes.mjs`), which must keep the terminal, the
  SSH host check under fish where fish is installed, and the prompts'
  `curl` commands against a local raw server with a dummy token, recording
  the request bytes and every process's arguments. `dev/smoke-ssh.mjs` runs
  GitCode's remote scan, credential and host check over the fake `ssh`, and
  the repository scan under fish where fish is installed. `dev/smoke-launcher.mjs`
  runs agent detection from a host process in a pty with a bash or zsh stuck
  in its rc file: the probe stops at its limit, leaves no process and the
  host keeps the terminal. The smokes run launcher scripts and login-shell
  probes off the terminal (`spawnSyncOffTerminal` in
  `dev/fixtures/platform.mjs`); `smoke:gitcode` checks that from a host in
  a pty, with an interactive shell that reads the terminal and ignores
  `SIGTERM`, and with macOS's `exec /bin/zsh -i` where `/bin/zsh` exists.
- `dev/check-package.mjs` (`npm run check:package`) copies the files
  `npm pack` would ship into a temporary directory. It checks the bounds of
  `engines.dsh` with prereleases included, as DSH does, and imports the host
  entry from there so a module missing from `files` fails with
  `ERR_MODULE_NOT_FOUND`.
- `dev/smoke-snapshot.mjs` runs the GitHub adapter's snapshot and the host
  cache against the shared fake `gh`; add a case there when changing section classification,
  pagination, quota limits or snapshot failure handling, and rewrite the
  pinned files when the change alters their output.
- `POST /triage-desk/config` returns 200 only after `configEditor.edit` resolves,
  that is, after the profile write and the loader's `fiber.update`; failures
  return 500 with `save-failed`. Client success requires this confirmation, and
  edits made during a pending save remain dirty.
- `dev/smoke-client.mjs` covers store lifetimes, polling, the error-retry
  schedule and visibility handling with fake timers.
- `dev/smoke-render.mjs` renders the real client with a fixture, including the
  settings screen and capability-gated menus, and drives settings flows, the
  minute tick and menu interactions through a deterministic hook runner; add
  assertions there when changing `Page`/`Section`/`Row`/`SettingsView` props or
  visibility rules. Its payloads with GitHub and GitCode rows come from
  `mixedInbox`, `gitcodeRow` and `forgesMeta` there.
- `dev/screenshots.mjs` (`npm run screenshots`, opt-in) renders the README
  screenshots of the inbox, the Reviews tab, the Connections cards, a group's
  draft editor, an SSH host's agents and the launch environments: the
  real client with React's CommonJS builds in headless Chrome over the
  DevTools Protocol, every route answered from its invented fixtures inside
  the page.
- Local profile install, reload, and duplicate-loader checks: `docs/DEV_LOCAL.md`.
