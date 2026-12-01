# Changelog

## Unreleased

### Changed

- A GitHub bot that runs as an ordinary account (a machine user such as `ci-bot` or `release-robot`) is now recognised by its login, as on GitCode, so its comments and comment-only reviews on your pull requests and mentions count as a bot's instead of a person's, and its approvals and pull requests are marked as a bot's. An account counts as a bot when its login has `bot`, `bots`, `robot` or `robots` as a whole word: at the start or after a `-`, `_` or `.`, and at the end or before one of those or a digit. `bot` inside a word doesn't count, so `abbott`, `bottle`, `robotics` and `talbot` stay people. GitHub Apps are still bots by their type, GitCode's `（机器人）` display names still mark bots, and a login in `meLogins` is always yours. A person whose login has the word, such as `bot-smith`, is read as a bot. *Count bot reviews as mine* now also counts a machine user's reviews as yours. Issue rows on GitHub also mark a bot author, which they never did. When the newest comments read on a pull request or mention are all from your own bot account in `meLogins`, the history warning no longer calls them a bot's. Both forges share the one rule.
- The built-in prompt templates in Settings are forge-neutral: they say what to do and name no tools. GitHub rows still get exactly the same `gh` prompts as before, and GitCode rows GitCode's own. A group that mixes GitHub and GitCode now gets the neutral template with a short note on each forge's tools under its heading, instead of GitHub's `gh` text. An edited or custom template on a GitHub row, and the plain draft a GitHub row gets when no template applies, now end with a short note on the `gh` commands, as on a GitCode row they end with GitCode's. A template that is only the link (`{url}` or `{links}`) still gets no note on a GitHub row, and GitCode's note on a GitCode row. A saved template that still holds the former GitHub default counts as unedited. The preview of a built-in template says which forges in your inbox use their own text instead.
- A GitCode refresh reads a list's further pages as soon as that list's first page says there are more, rather than after every list's first page, so an account with long lists refreshes about one request (some 1.4 s) sooner. It sends the same requests, still at most four at a time.
- The GitCode (AtomGit) card in Settings → Connections is easier to follow. Its header always shows the status: not connected, connected with the account, a missing permission, a rejected token, a rate limit, an unreachable GitCode, or the host of a self-hosted GitCode. Open, it says in one line what GitCode adds and numbers the setup: create a token on GitCode's token page with what it lists set to Read-only, in the page's own labels (Users; Organizations; Repositories → PR, Issue, Notes, Action), add `export GITCODE_TOKEN=<token>` to your shell profile, then **Check again**. The `gc` CLI sign-in, the variable order, the privacy note and what GitCode adds to each section are folded under *Other ways to connect and details*. Once connected the steps are gone and the card shows where the token came from. A missing permission is named the same way, in the header ("Missing Repositories → Notes") and in the card ("Repositories → Notes: Read-only (read_note)"). The README and REFERENCE list the token page's sections and items as the page shows them, Action for CI runs included. The per-section list comes from the sections the GitCode adapter fills, which the connection route answers as `sections`. The GitHub card's header shows its status the same way.
- The README screenshots of a group's draft, an SSH host's agents and the launch environments are rendered by `npm run screenshots` from invented accounts, hosts and folders, like the others.
- The conflict and review pills on pull request rows (*Conflict*, *Approved*, *Changes*, *Review*) and the approvers line in the review groups come from the same forge-neutral facts on GitHub and GitCode: snapshot rows of pull requests carry `approved` and `mergeBlockers`, and GitCode rows no longer imitate GitHub's `reviewDecision` and `mergeable`. The pills look the same as before.

### Fixed

- A bot's review on your GitHub pull request that only comments, such as a review bot's summary, is no longer listed under *Feedback on my PRs* and isn't shown as its latest activity while *Count bot reviews as mine* is off, as the bot's comments aren't. A bot's requested changes are still feedback, and its approval still names it among the approvers. With the setting on, a bot's review of any kind still counts as your last action, and a review by a GitHub App whose login is in `meLogins` is always yours. A review row still names a bot's first pass, even one that only commented.
- With a self-hosted GitCode (`GC_HOST`) and no token found, the GitCode card in Settings names that host in its header and says self-hosted GitCode isn't fully supported yet, instead of suggesting `export GITCODE_TOKEN`, which doesn't count for that host: its token comes only from a `gc` login to it. A rejected token or a missing permission on a self-hosted host gets the same line instead of a token step, and the host is no longer named a second time in the card's body. A `GC_HOST` that isn't a host name, such as `localhost:8080`, is named as such, since no token is looked up for it. The connection route's `host` is now set also without a token (`gitcode.com` when `GC_HOST` is unset), with `invalidHost` for a `GC_HOST` that isn't a host name.
- Rows of a self-hosted GitCode have a disabled launch button whose title says why, and a group launch leaves them out, instead of offering a launch that is then refused. Their snapshot rows carry `unsupportedHost`, the host of their link.
- A bot's comment, such as a CI notice, no longer brings a GitHub mention you already answered back to *Needs your action*, and isn't shown as the mention's latest activity. A bot's comment that @-mentions you, such as a failed backport, still does. A comment from a GitHub App whose login is in `meLogins` counts as your reply. When a mention's five latest comments are all from bots and older ones exist, the history warning says so. The issue search no longer reads comments of assigned and new issues, which it never used, so a source's refresh costs about one point less. A GitCode mention is an unread notification with no comments to weigh; one written by an account recognised as a bot is still listed, as on GitHub.
- A GitHub mention of a draft pull request under *Needs your action* shows *Draft* instead of its review pill, as the pull request's other rows do. Its snapshot row carries `draft` (`false` for a GitCode mention, whose notification doesn't say how its pull request stands).
- In the Chinese interface, the *Some data couldn't be loaded* warnings and launch errors (in a launch menu, the draft preview and the folder pickers) are now in Chinese instead of English, for GitHub and GitCode alike. The failure's own detail, such as an HTTP status, a `gh` message or what GitCode answered, is still quoted in English. Each host warning now carries `params` in the snapshot, a forge's failed refresh has `kind: 'refresh-failed'`, and launch errors carry the fields their text needs; a warning or error the panel doesn't know shows the host's English message.
- A GitCode mention's reason says, on hover, that it stays unread on GitCode until you open it from GitCode's notifications: opening the issue or pull request page doesn't mark it read on GitCode. GitHub mentions still say whether you replied.
- A comment from a GitHub App's bot on your GitHub pull request, such as a CI notice, is no longer listed under *Feedback on my PRs* and doesn't count as your reply, as on GitCode. If your agent replies through a GitHub App, add its login to `meLogins`, with or without the `[bot]` suffix. When the newest comments read on a pull request are all from bots, the history warning says so.
- GitCode requests to test now appear under *Awaiting my review*, and come back as re-reviews once you accepted them. GitCode lists them in none of its pull request lists, so the inbox finds them through your GitCode pull request notifications of the last 30 days: each notified pull request that no list holds is read to see whether it names you (up to 20 new ones a refresh, the rest on the next), and one that asks nothing of you isn't read again until a newer notification about it. A request to test whose notification is older than 30 days isn't shown.
- A GitCode review request whose details can't be read names the role its list was measured to hold: approval for GitCode's `need_my_review` list, review for `need_my_approve`.
- A GitCode review request you accepted now comes back under *Awaiting my re-review* when the author pushes new commits, as a GitHub pull request does. GitCode resets your acceptance on a push, so the request used to show up again under *Awaiting my review* as if you had never looked at it. A reset without new commits, such as a new target branch, still sends it back to *Awaiting my review*. To tell them apart, the inbox reads the log of each GitCode request awaiting you once (at most 20 a refresh), and again only after a push to it (or, once a push reset your acceptance, a comment).
- A GitCode author's new comment after your acceptance or your last comment counts as a reply to you, unless it @-mentions someone else. GitCode authors answer a review with a new comment rather than inside your thread, so such replies used to go unnoticed.
- A reviewer's reply inside a discussion thread on your own GitCode pull request now counts as feedback, and your own reply in a thread as your answer. Only top-level comments used to be read, and GitCode lists a thread at its first comment, so a reply in an older thread went unnoticed. Replies from accounts recognised as bots, and the "changed this line" notes GitCode adds in your name when a push changes a commented line, count as neither. Comments are still read again only after a pull request changed: a reply changes its update time.
- A GitCode token without a permission is told which one to add, as GitCode's token page names it: **Users** or **Organizations** set to Read-only, or read-only access to pull requests (`read_pr`), issues (`read_issue`) or notes (`read_note`, comments and logs). The scope is the one GitCode's 403 names, no longer an `all_*` name the token page doesn't show, and a forbidden comment or log read names notes rather than pull requests. A token that may not read comments or logs warns once a refresh and stops reading them, instead of failing one read per pull request or repository. The README lists the permissions the inbox needs.

## [0.2.0](https://github.com/LHCWN/dsh-triage-desk/releases/tag/v0.2.0) — 2026-12-01

### Added

- GitCode (AtomGit) review requests. With a GitCode token in `GC_TOKEN`, `GITCODE_TOKEN` or `ATOMGIT_TOKEN` (in DSH's environment, your shell profile, or on Windows your user or system environment) or a `gc auth login` (`gitcode auth login` on Windows), pull requests that ask for your review, approval or testing on GitCode appear under *Awaiting my review* next to GitHub's. A request you already accepted is not awaiting you there; it comes back as a re-review. The token needs read access to your user, organizations, pull requests, issues, notifications and Actions. It is never saved or shown, and is sent only to the GitCode API.
- Your own GitCode pull requests: new comments from others under *Feedback on my PRs*, *Ready to merge* once every merge gate GitCode reports passes (with green GitCode Actions runs on the head commit, unless you turned green checks off), merge conflicts under *Needs your action*, and failing runs under *CI is failing*. A pull request to a repository you can't push to can still be ready to merge. Comments from accounts recognised as bots, and slash commands such as `/lgtm` or `/retest`, are neither feedback nor your reply. Gates and CI are checked on every refresh; comments are read again only when a pull request changed. GitCode keeps its requests under half of its documented limit and waits longer between refreshes when a large account needs it.
- GitCode issues assigned to you and your unread GitCode mentions appear under *Needs your action*, counted and snoozable like GitHub's. A mention is listed while it is unread on GitCode, for up to 30 days. A mention of an issue or pull request already listed there adds no second row, and an issue and a pull request with the same number stay two rows. The organization filter and the personal toggle apply to both. If your GitCode doesn't offer notifications, or the token may not read them, mentions are hidden with a warning and the rest of GitCode keeps working.
- GitCode re-reviews: a GitCode review request you already accepted comes back under *Awaiting my re-review* when its author pushes new commits, or replies to you (right after your comment in a thread, or with an @-mention), after your acceptance or your last comment. GitCode keeps no list of reviews, so this reads the pull request's log of pushes and acceptances and its comments; a request whose acceptance GitCode reset is open again and goes back to *Awaiting my review*. If the log can't be read or doesn't show when you accepted, the request is shown under *Awaiting my review* rather than hidden.
- Settings has a **Connections** heading over the GitHub card and a GitCode (AtomGit) card. Without a token it is one collapsed line that explains how to set one; **Check again** finds a new token without a restart. Once connected, it shows the account, where the token came from, an organization filter and the personal repositories toggle, and it tells a rejected token, a missing permission, a rate limit and an unreachable GitCode apart. With a self-hosted GitCode (`GC_HOST`) it names that host.
- Each forge is read and cached on its own. If one forge can't be read, a warning names it, and its previous rows stay, marked stale, as long as its account and sources are unchanged; the other forge's rows stay current. If neither can be read, the whole previous inbox stays, marked stale.
- With sources from both GitHub and GitCode, source chips name the forge ("GitCode · cann"), the personal source names its login, rows carry a small forge mark, and a limit on a whole forge's refresh (such as GitCode's 50 pull requests or mentions) names that forge.
- Launch agents, terminals and DSH chats from GitCode rows, locally or over SSH, alone or in a group with GitHub rows. A GitCode row opens in its GitCode clone, never a GitHub clone of the same `owner/repo`, and a mirror whose `origin` is GitHub serves GitCode rows through its GitCode remote. Every built-in template has a GitCode version that calls the GitCode API with `curl` and uses plain `git`: the review templates fetch the pull request's head from GitCode, post single comments with a summary that names the reviewed commit, and never approve, mark tests passed, resolve discussions or merge. Rows of a self-hosted GitCode (`GC_HOST`) can't launch agents yet.
- Agents launched from GitCode rows get the GitCode token without it passing through DSH. The launch script looks it up on the machine the agent runs on (this computer, or the SSH host with its own token) in the same order as the inbox, and gives it to the agent as `GITCODE_TOKEN`; without one it says so, still starts the agent, and clears `GITCODE_TOKEN` and `GC_TOKEN` for it, so a self-hosted GitCode's token in the terminal's environment never reaches the public API. The agent passes the token to `curl` on stdin, never as a command argument, and never follows a redirect. In a DSH chat or a copied prompt without a token variable, the agent calls the API through `gc api` (`gitcode api` on Windows) and never reads the `gc` login file. Selecting an SSH host for a GitCode row shows whether that host has a GitCode token.
- `npm run test:unit`, a `node:test` suite inside `npm run check` that pins today's inbox output and the built-in prompts; `npm run test:update` rewrites the pinned files after an intended change.
- `npm run smoke:host:gitcode`, an opt-in live check of the GitCode connection and of the commands GitCode's prompts give an agent (GET requests only), and `npm run smoke:gitcode`, which runs GitCode's launch credential lookup and the agent's `curl` commands against a local server in `npm run check`.

### Changed

- The panel names the forges it reads. With GitHub alone, its footer, **Refresh** hint and error text stay as before; once GitCode is connected too, they name both, the footer shows the API calls each forge has left (GitCode's within the plugin's own hourly budget), and before the first snapshot they name neither. The `triage_desk` tool's description, its failure text, the system prompt section, the package description and keywords, and the plugin description in English and Chinese cover GitCode as well, and the README screenshots show a GitHub and GitCode inbox and the Connections cards.
- Saving the PR rules (green checks, bot reviews) re-sorts the last GitHub and GitCode reads without fetching, so it spends no quota. Saving sources, `gh` settings, or a refresh interval that changes the cache time (the interval, at least 10 minutes) still reads GitHub again.
- When GitHub reports a rate limit, the panel and the `triage_desk` tool keep showing the previous inbox and don't ask GitHub again until the limit resets. **Refresh** still tries at once.
- After you save new sources (organizations, personal repositories, extra logins or teams), a failed first read shows the error instead of the rows read for the old sources. Saving only the refresh interval or `gh` settings still keeps the previous rows, marked stale.
- Settings of forges other than GitHub get their own `forges.<id>` block in the saved config. GitHub's fields stay where they are, so existing settings load unchanged. A save rejects keys a forge does not define, such as a token.
- Launching knows which forge a row comes from. Local clones, repository overrides, the SSH working-copy search and remembered SSH working copies are kept per forge, and a clone with remotes on two forges serves rows from both. Existing overrides and remembered choices keep applying to their GitHub repositories, and GitHub prompts are unchanged.

### Fixed

- Review prompts check the head commit again right before posting, review newer commits first, and post against the head they reviewed. A force-push during a review no longer leaves the review on an outdated commit, which made the PR come back as *new commits since your review*.
- Review rows name who approved the PR and mark bots, so an approval from a review bot is no longer shown only as *already approved by others*.

## [0.1.5](https://github.com/LHCWN/dsh-triage-desk/releases/tag/v0.1.5) — 2026-11-22

### Added

- Choose **Terminal** in a row or group to open a plain shell locally or over SSH in the task’s working directory.
- Preview and edit the task prompt before opening a local or remote agent. Select the machine and agent separately. Copy the exact draft or the row URL.
- The GitHub section groups account, sources, refresh and PR rules above Agents. It collapses when signed in. The Run on picker lists this computer and named SSH hosts in both Settings and drafts. Selecting a host checks its agents. Machines have separate default agents and share prompt templates. Terminal and repository folders are configured in Launch environments.
- SSH folders accept `~/projects`. When a checkout is missing, choose a folder before opening the agent. Remote detection uses the interactive shell PATH.

### Changed

- Local repository overrides are grouped in a collapsed section with a count. Each override has separate repository and folder fields.
- Group actions show the number of visible items they will send, including in
  All. First reviews and re-reviews launch separately. Use Select to choose
  specific PRs or include optional reviews. Trimmed drafts report how many fit. If none fit,
  the panel reports an error before opening the draft.
- The Reviews tab groups first reviews, repeat reviews and feedback on your PRs.
  A direct re-request offers the re-review scenario on both unchanged and updated heads.
  The title opens the PR conversation. Only requested changes add a second link to the changed files.
  Saved scenarios for *Needs your action* also apply to the new feedback group.

### Fixed

- SSH host selection, saved settings, and launches preserve alias case. Renaming
  a saved host keeps its agent preferences and repository folders.
- A remote default agent can be reset to Automatic when a scan finds no agents.
- A failed GitHub connection check appears in the collapsed settings heading.
- Pending team requests move to re-review after you review and the head changes.
  After new commits, an approval must cover the current head for the re-review
  to be optional.
  Group re-review prompts distinguish new commits, re-requests and author replies.
- Unanswered reviewer feedback appears on draft PRs.
- Settings offers only the scenario bindings the running host accepts.
- Local and SSH group launches choose the working directory using the items
  that fit in the draft.
- SSH repository search and launch recognize literal GitHub host aliases on
  the server. The launch confirmation reports terminal fallback.
- The SSH paste timeout instructions direct you to copy the prompt in the panel
  before pasting into the remote agent.
- *Ready to merge* honors the green-check requirement for approved PRs even
  when GitHub reports their merge state as `UNSTABLE`.

## [0.1.4](https://github.com/LHCWN/dsh-triage-desk/releases/tag/v0.1.4) — 2026-11-20

### Changed

- Rewrote the built-in launch prompts to be shorter and more precise. The review
  scenarios now post one GitHub review of inline comments tagged `[P1]`–`[P3]`
  (never an approval), flagging only real problems the PR introduces. Fix
  scenarios wait for your OK before pushing and never merge, reply scenarios
  post only after you approve, triage only reports, and no prompt adds AI
  attribution. Built-in prompts you never edited
  are upgraded automatically; edited ones are kept.
- Agents start in full access, like Orca's default: Claude Code, Codex,
  Antigravity, Gemini CLI, Cursor Agent, Aider, Amp, Droid, and Crush launch
  with their own flag for skipping permission prompts (for example
  `codex --dangerously-bypass-approvals-and-sandbox`). Saved agents still on the
  old default command are upgraded; edited commands are kept. Delete the flag in
  Settings to get the prompts back.

### Fixed

- The sidebar count badge sits beside the new icon instead of covering its
  rows.
- `{number}` falls back to the number in the item's URL when the snapshot does
  not have it.

## [0.1.3](https://github.com/LHCWN/dsh-triage-desk/releases/tag/v0.1.3) — 2026-11-20

### Added

- Hover or focus the count next to *Triage* to see what it counts and what it
  leaves out, such as new issues and optional reviews.

### Changed

- New icon: a shell prompt that picks the one waiting item that needs you. The
  sidebar shows it in the DSH text colour.
- A new profile launches into a new DSH chat by default, and the launch menu
  lists only the coding agents installed on the machine. Choose another default
  in Settings; an agent that cannot start opens a DSH chat instead.
- Settings saves the agent list only when you change it.
- `dsh` now names the DSH launch target. A custom agent you named `dsh` gets
  a new id, and your default and scenarios keep pointing at it.

### Fixed

- Without Claude Code installed, launches no longer fail on the preset default.
- Large organizations: when the branch scan was narrowed partway through, a
  repository already read in full no longer hides your red branches in it.

## [0.1.2](https://github.com/LHCWN/dsh-triage-desk/releases/tag/v0.1.2) — 2026-11-20

### Fixed

- Very large organizations such as `llvm` no longer fail the refresh with
  HTTP 502: they load in a [lighter mode](docs/REFERENCE.md#large-sources).
- One failed search no longer hides a whole organization; its other results
  still show.
- Windows: dropdown lists such as the agent picker are readable in the dark
  theme.
- An @-mention inside code, a quote or an HTML comment no longer counts as a
  reply to you.

### Changed

- Coverage limits appear in a collapsed **Limited view** notice. The "Some data
  couldn't be loaded" banner now lists only failed requests, one per line.
- In a large organization the new-issue list is hidden, and branch CI checks
  only the repositories you work in, on branches with your login in the name.
- Agents that aren't installed are dimmed in the agent picker.
- The agent tool reports limits on a separate `Limits:` line.

## [0.1.1](https://github.com/LHCWN/dsh-triage-desk/releases/tag/v0.1.1) — 2026-11-20

### Launching agents

- **Prompts are typed into the agent.** Agents without a native draft flag no
  longer open empty with the prompt on the clipboard: a small paste wrapper runs
  the agent in a pseudo-terminal, waits until its input box is ready (bracketed
  paste on and the screen settled; a folder-trust dialog waits for your Enter),
  and pastes the prompt without sending it. macOS and Linux use Python 3's `pty`
  module, Windows uses ConPTY (Windows 10 1809+) through PowerShell 5.1. Claude
  Code keeps its native `--prefill` draft (on Windows only as an `.exe`, see
  below). Verified with Codex, opencode and Antigravity; the clipboard still
  gets a copy.
- **Windows: no prompt arguments for `.cmd` agents.** A native draft
  (`claude --prefill`) is used on Windows only when the agent resolves to an
  `.exe`. An npm install (a `.cmd`/`.bat` shim) runs through `cmd.exe`, which
  re-reads the command line: quotes, `& | < > ^`, `%NAME%` and line breaks in a
  prompt would not pass intact, and an item title could run a command. Such an
  agent gets the prompt typed in (or on the clipboard), and the launch menu says
  so.
- **Windows: `.exe` shims get no prompt argument either.** A Scoop, bun,
  Chocolatey, Volta, mise or proto shim can start a `.cmd` or `cmd.exe`, so
  Claude Code installed through one of them, or reached through a symlink to
  one, gets the prompt typed in, like an npm install.
- **Windows: launches run the detected agent.** Draft, paste and clipboard
  launches start the agent by the absolute path that detection reported, as on
  macOS and Linux. A `$PROFILE` alias or function, or a different PATH order in
  the terminal, cannot start another install or shim than the one Settings
  shows. Only when detection could not run does the command run as written. A
  command that names a path rooted on the current drive (`\tools\claude.exe`)
  is reported with its drive letter, and a leading `VAR=value` word, which
  PowerShell cannot run as a prefix, makes Settings show the agent as not
  installed (**Find agents** reads such a command the same way).
- **A moved agent is detected again.** Detection results are reused for two
  minutes; when the path a launch would run is gone (the agent was moved or
  reinstalled meanwhile), the launch detects once more and runs the new path,
  on every platform.
- **Prompt delivery setting.** *Type into the agent* (default) or *Copy to
  clipboard* (`promptDelivery`: `paste` | `clipboard`). When Python 3 or ConPTY
  is missing, Settings says what to install and launches use the clipboard.
- **Terminal choice.** *Open agents in* picks Automatic or an installed terminal
  of the current platform (`terminal`): Terminal, iTerm2 or Ghostty on macOS;
  GNOME Terminal, Konsole, Xfce Terminal, Ghostty, kitty, Alacritty or xterm on
  Linux; Windows Terminal or a PowerShell window on Windows. Ghostty on macOS
  opens tabs and re-launching the same agent on an item switches to its tab. A
  chosen terminal that is not installed falls back to Automatic.
- **Launch directories are removed.** Each launcher deletes its own
  `triage-desk-*` temporary directory once nothing else is left in it, instead
  of leaving it until the 24-hour sweep.
- **Clearer launch feedback.** The toast names the agent and terminal and says
  where the prompt is; the clipboard hint shows the right keys per platform
  (⌘V, Ctrl+Shift+V, Ctrl+V) instead of always Cmd+V; each launch menu shows
  where the selected agent opens and how it gets the prompt.

### Agent tool

- **Saving settings no longer interrupts the tool.** A save is applied to the
  running plugin instead of restarting it, so a `triage_desk` call made while
  settings are being saved is answered instead of failing with
  `unknown tool "triage_desk"`. A save that leaves the GitHub settings
  unchanged (for example only agents, terminal or scenarios) keeps the cached
  snapshot instead of scanning GitHub again; after a GitHub settings change, a
  failed first scan shows the previous snapshot marked stale instead of an
  error. A config that cannot be applied live still falls back to a restart.
  The panel reads the snapshot right after a confirmed save (again after a read
  that was already running, and once more 1.5 s later if that read fails while
  a restarted plugin comes back).
- **Stale and partial snapshots are reported.** The `triage_desk` report adds a
  `Status: stale|partial — reason` line, and its header says how old the
  snapshot is.
- **An empty filter is not an empty inbox.** When the requested sections are
  empty but others are not, the report says how many items are elsewhere
  instead of "Nothing needs your attention right now."

### Windows

- **The offline gate runs on Windows.** `npm run check` passes on Windows and CI
  runs it on `windows-latest`; checks that need a POSIX shell, macOS, or symlink
  rights skip with a comment where those are missing.
- **Windows launchers are exercised for real.** `smoke:windows` runs the
  PowerShell 5.1 draft, paste and clipboard launchers with a non-ASCII
  drive-letter clone path, a prompt ending in a backslash, an npm-style `.cmd`
  shim, and `.exe`, `.cmd` and `.ps1` agents started by their detected paths;
  the `.ps1` is marked as downloaded and must run under the launch window's
  inherited `Bypass`.

### Package

- **Shorter plugin description** in both locales.
- **Uninstall is documented.** The reference documents what removing the
  plugin leaves in the profile and how to reset it.

### Development

- **`check:docs` checks anchors.** It covers every shipped Markdown file,
  checks `#section` links against the target file's headings and `<a id>`
  anchors, and fails a link whose case differs from the file on disk.

## 0.1.0 — 2026-11-15

First public release.

### Inbox data

- **Pull requests are found by search.** Each source (personal account and every
  organization) runs three searches for open PRs in non-archived repositories,
  most recently updated first: `review-requested:` (including requests to your
  teams), `reviewed-by:`, and `author:` for the signed-in account. Each search
  reads 25 PRs per page and up to 100 per source, with a `prs-truncated` warning
  beyond that; a PR found by several searches is listed once. Reading only the
  open PRs of the first repositories per source would miss PRs elsewhere.
- **Branch CI has its own repository scan.** Repositories are read without
  their PRs, 100 per page and up to 300 per source, newest pushed first, with
  the default branch's checks and up to 100 branch heads each
  (`repos-truncated` beyond that). Personal repositories get branch CI as well.
  A red default branch is listed when you administer or maintain the
  repository, or when its latest commit is yours (or a `meLogins` alias's) from
  the last week, even if the branch is not among the scanned branch heads.
- **Quota handling without a point budget.** A refresh stops starting queries
  only when GitHub reports a rate limit or 100 or fewer remaining points, and
  records a `scan-budget` warning. Sources take turns, so one large
  organization cannot starve the others. By GitHub's cost formula (an estimate,
  not a measurement) a source costs about 21 points per typical refresh and
  about 70 at most.
- **At most 10 organizations.** Explicit and auto-detected organization lists
  share the cap; more memberships produce an `orgs-truncated` warning, and
  Settings rejects more than 10.
- **Bounded review-thread history.** The last 10 review threads with their last
  5 comments each are read; older threads or comments raise
  `truncated-history`.
- **Re-review by commit id and explicit re-requests.** A PR is listed for
  re-review when its head differs from the commit your latest review was
  attached to (a commit made before your review but pushed after it counts; an
  amended committer date alone does not), or when the author clicked
  *Re-request review* for you ("the author re-requested your review").
- **Merge policy blocks are respected.** PRs GitHub marks `BLOCKED` are not
  listed as ready to merge, even when reviews and checks pass or green checks
  are optional in Triage Desk.
- **Inline review replies need action.** New reviewer comments inside review
  threads appear under *Needs your action*, even after an earlier approval; a
  later reply from you clears the comment-only action.
- **Mentions on your own items.** Unanswered follow-ups on issues and PRs you
  authored appear under *Needs your action*; self-only and answered
  conversations stay excluded.
- **Extra self logins are applied consistently.** `meLogins` decide PR
  ownership, direct review requests, your activity, and recent branch authors
  on the items found. The searches use the signed-in account only, so a PR that
  involves only an alias is not found; aliases add no sources or team
  memberships. `includeBotReviews` applies to the same PRs.
- **Team request fallback.** When team membership cannot be read, a PR returned
  by the `review-requested:` search is attributed to the first requested team.
- **Failures keep the inbox.** When no source can be scanned (quota exhausted,
  network down, plugin reload), the previous snapshot is kept and marked stale
  with the reason instead of caching an empty result. A source whose PR search
  fails is reported as unavailable; a failed branch scan only makes the
  snapshot partial. An ordinary HTTP 403 on one source does not stop the
  others; explicit rate-limit messages and HTTP 429 do. A cancelled
  `triage_desk` tool call stops waiting without cancelling the shared refresh,
  and an oversized `gh` response is not fetched a second time.

### Launch scenarios and the DSH target

- **Launch scenarios.** Named, editable prompt templates for a single row or for
  a whole section. Built-ins: *Just the link*, *Review this PR* (only on rows
  awaiting review), *Re-review after changes* (re-review rows), *Fix this PR*,
  *Reply in the thread*, and *Triage this issue*; section-wide *Review
  everything awaiting me*, *Fix my PRs*, *Triage new issues*, and *Answer
  mentions*.
- **Launch menu.** One compact target picker (**DSH — this app** plus the
  installed terminal agents) and the scenarios that apply to the row. A section
  header button launches one agent with the visible list and asks it to isolate
  each item in a separate sub-agent; the menu shows the count. Scenarios can pin
  a preferred terminal agent and show it as a badge.
- **DSH target.** The scenario prompt is rendered on the host and opened as a
  new DSH session draft through `uiWorkspace.startSession`; a blank session's
  existing draft is appended to, and nothing is submitted until Enter is
  pressed.
- **Scenario editor.** Compact list, name, scope, bound sections, prompt, agent,
  order, enabled switch, reset one or all, default scenario, and a live prompt
  preview. *Just the link* is protected and keeps `{url}`.
- **Prompt tokens.** Row `{url}`, `{repo}`, `{owner}`, `{name}`, `{number}`,
  `{title}`, `{branch}`, `{kind}`, `{ref}`, `{author}`, `{reason}`; section
  `{links}`, `{count}`, `{section}`, `{date}`. Unknown tokens stay as text, and
  the generated item list is appended when `{links}` is absent. Built-in prompts
  are English and editable; built-in scenario names follow the UI language.
- **Limits.** 30 scenarios, 4 000-character templates, 16 000-character rendered
  prompts. A section list that does not fit is trimmed with an explicit
  `Items: first N of M` and a toast warning.

### Terminal launcher

- **One shared window with tabs and focus-or-reuse.** Launches group into a
  single Triage Desk terminal window and open as tabs where the terminal
  supports them, instead of a new window every time. Re-launching the same agent
  on the same item focuses its existing tab where the platform allows it
  (iTerm2 on macOS; `wmctrl` or `xdotool` on Linux) rather than opening a
  duplicate, keyed by the window title, which now includes the agent label;
  Windows Terminal opens another tab in the shared window, and Terminal.app
  opens a new window. Focus-or-reuse is best-effort and falls back to a fresh
  tab or window when it cannot run.
- **macOS prefers iTerm2.** When iTerm2 is installed, each launch opens a tab in
  the current iTerm window (`create tab with default profile command …`, verified
  against iTerm2's AppleScript documentation) and re-launches focus the matching
  tab. Without iTerm2 the fallback is unchanged — a new Terminal.app window per
  launch, because Terminal's AppleScript cannot create a tab safely. Windows
  tabs target the shared window (`wt -w 0 new-tab`); Linux focus-or-reuse raises
  the window by title with `wmctrl -a` (or `xdotool`) when either is installed,
  both being X11 tools.
- **Agent command rule.** A command contains exactly one unquoted `{prompt}`
  after the executable word, either as its own word or directly after
  `--flag=` (for example `aider --message={prompt}`); shell operators, comments,
  and command substitutions are rejected. The host is the only place that
  checks the rule: Settings sends the form and flags the agent row the host
  names in its answer, and the launch builders apply the same check. Saved
  agents that break the rule are not dropped silently: valid agents stay
  usable, invalid ones load into Settings as editable rows marked invalid (the
  presets apply when none is valid), a scenario pinned to one shows that agent
  instead of *Default* and fails at launch with an explanation, and saving is
  blocked with a message naming the row.
- **Detection follows the login environment.** macOS uses `whence -p` in an
  interactive login zsh (`-lic`), so `~/.zshrc` PATH setup such as nvm counts;
  bash is asked as an interactive login shell (`-lic`, `type -P`), so
  `~/.bashrc` PATH setup counts too; Windows uses `Get-Command` for
  applications and scripts. Only absolute paths count: an alias to one absolute
  executable resolves to it, while other aliases and shell functions are shown
  as unavailable (*shell alias or function — use a path*). A launch runs the
  detected path and adds its directory to `PATH` when missing, so nvm shims
  find their runtime.
- **Quoted launcher words stay intact.** Detection and discovery understand
  quoted executable paths and POSIX assignment values with spaces. Clipboard
  launches preserve static quoted argument bytes; Windows scripts pass quoted
  paths and arguments as whole words and do not confuse a static `$prompt` with
  prompt data.
- **Clone discovery covers more setups.** All git remotes that point to GitHub
  count, so a fork matches through `origin` or `upstream`; SSH host aliases
  from `~/.ssh/config` whose `HostName` is `github.com` or `ssh.github.com` and
  scp remotes without `git@` are recognized. `repoPaths` match
  case-insensitively. Without configured clone directories, the existing
  typical folders are searched together with detected project roots.
  Symlinked directories are followed once, each search root has its own visit
  budget, and the clone picker derives `owner/repo` from `upstream`, then
  `origin`, then the first GitHub remote. Folders can be added with the native
  system picker; manual mappings need `owner/repo = /absolute/path` and block
  saving with a line-specific error when malformed.
- **Windows launches.** PowerShell scripts are written with a UTF-8 BOM and
  draft prompts are read as UTF-8; `;` in the Windows Terminal title or script
  path is escaped as `\;`; the window fallback is `wt -w -1 new-tab`; double
  quotes in the prompt are escaped for PowerShell 5.1 argument passing.
- **Linux terminals.** An emulator that is running after 500 ms is
  acknowledged instead of being killed by a 20-second timeout; it survives
  plugin reloads and closes when DSH quits.
- **Draft and clipboard delivery.** Claude Code uses its native `--prefill`
  draft flag (the prompt sits in the composer unsent, with a clipboard
  fallback); other agents open bare and get the prompt through the clipboard.
  When no clone is found, the terminal opens in the current workspace instead
  of failing. The launcher never clones, fetches, checks out, or changes git
  state.
- **Agent presets.** Claude Code, Codex, opencode, Gemini CLI, Cursor Agent,
  Antigravity, and pi. Detection is best-effort through the login environment;
  missing binaries are shown as *not installed*. The **Find agents** scan looks
  for the known CLIs (including Aider, Amp, Droid, Goose, and Crush) and adds the
  installed ones. The agent editor shows a name and the launch command while the
  internal id stays stable.

### Panel and settings

- **Sidebar Triage panel and sections.** An attention inbox across the personal
  GitHub account and any number of organizations: waiting for your review,
  re-review needed, ready to merge, needs your action, failing CI, and new
  unassigned issues. New issues in your repositories form a quieter "New in your
  repositories" subgroup and do not inflate the attention counter; issues
  assigned to someone else are not listed.
- **Team review requests and reviewer comments.** Team review requests are
  matched against the teams the viewer actually belongs to. Reviewer comments on
  your PRs appear as "fixes expected" under *Needs your action*, and a newer
  approval is never treated as a reply request.
- **Re-review scope.** Re-review is limited to new commits after your last
  review or the author replying **to you** after your last action. An author
  reply without new commits stays muted at the bottom of the section; other
  reviewers' activity alone does not ask for another pass.
- **Snooze.** The clock button on a row opens a snooze menu: *Until new
  activity* (default), *Until tomorrow* (09:00) or *Until next week* (Monday
  09:00). New activity (GitHub `updatedAt`, or a branch's commit) ends every
  snooze early; timed snoozes end on time without a refresh, in the list and
  the badge. A toast offers *Undo*. A *Snoozed (n)* chip opens the snoozed
  items with their return time and *Unsnooze*. Snoozes live in the browser's
  local storage (`triage-desk:snoozed:v2`; in memory when storage is
  unavailable); missing items are pruned only after a complete
  refresh. Section launches leave snoozed items out.
- **Bulk snooze.** A clock button in each section header snoozes the rows the
  section shows (source filter and search applied); in the Snoozed view it is
  *Unsnooze all (n)*. An explicit *Select* mode (next to the search field)
  adds a checkbox column before the row icons, makes rows select instead of
  opening links (Shift+click for a range within a section), adds a tri-state
  select-all checkbox to section headers and hides the row buttons; a sticky
  bar offers *Snooze* / *Unsnooze*, *Select all* / *Deselect all* and *Done*.
  Selection is per item, survives refreshes for items still shown and clears
  on a filter, source or search change; Done, Escape or a bulk action end the
  mode. One toast with one *Undo* restores the whole bulk action.
- **Honest counters.** The sidebar badge counts each item once across
  sections and leaves out optional review requests (another approval already
  satisfies the PR; the host marks them `optional`) and snoozed items. Section
  chips follow the source filter and search; the page total follows the
  source filter.
- **New unassigned issues use a fixed 30-day window.** There is no setting for
  it.
- **Snapshot loading.** A failed load is retried after 15 s, 60 s, and 5 min
  (each capped by the refresh interval), then the regular poll takes over.
  Returning to a hidden tab reloads through the host cache, changing the
  interval restarts the timer, relative times advance every minute, and the
  stale banner shows the current failure. Delayed retries are cancelled when
  the last view unmounts or the plugin is disposed.
- **Snapshot cache.** Failures are retried instead of pinned; when the GitHub
  quota is low the TTL doubles automatically; forced refreshes during an
  in-flight build are queued; a snapshot interrupted by a plugin reload is not
  cached and the panel retries it once.
- **Confirmed saves.** The host answers a settings save only after the profile
  write and the plugin restart complete (200), or with the error (500). The
  panel shows **Saved** only then and keeps the edits on failure; older
  in-flight settings reads cannot overwrite a confirmed save. Against an older
  running host that answers 202, the panel shows that the settings are being
  applied and reads them back.
- **Unsaved edits are guarded.** Leaving Settings with unsaved edits (Back,
  Cancel, or the gear) asks *Discard* or *Keep editing*.
- **Settings edits survive asynchronous results.** Folder and clone picker
  results and *Find agents* merge into the current form without reverting
  edits, resurrecting removed agents, or duplicating agents added meanwhile.
- **Invalid manual clone mappings block saving.** A nonempty line missing `=`,
  a repository, or a path shows a localized, line-specific error instead of
  being silently removed; the text stays editable.
- **Settings form.** Organizations (auto-detected when empty), personal
  repositories, auto-refresh interval (a custom value is accepted), green-CI
  merge rule, bot reviews, terminal agents, launch scenarios, and clone search.
- **Launch menus on PRs listed in two sections.** Row menu and copy state are
  kept per section, so a PR in both *Needs your action* and *CI is failing* (or
  *Ready to merge*) opens one menu. Clicking the terminal button again closes
  its menu, Escape returns focus to the button, and menus near the bottom of
  the list open upwards.
- **GitHub connection card.** Settings shows the current connection, opens an
  interactive `gh auth login` in Terminal with the **Sign in to GitHub** button,
  and says explicitly when `gh` itself is not installed.
- **UI languages and Plugin Manager metadata.** The panel follows the DSH
  interface language: English and Chinese dictionaries ship with the plugin,
  together with the locale `meta` title and description. English is the default
  and the fallback.
- **Agent tool.** `triage_desk` exposes the same snapshot and, when asked
  explicitly, opens the same terminal window. A cancelled tool call stops
  waiting without cancelling the shared refresh.
- **Default auto-refresh.** 20 minutes (cache floor 10 minutes, capped at 1
  hour), keeping a full snapshot inside the GitHub GraphQL hourly quota.

### Development

- `npm run smoke:snapshot` runs the snapshot builder against a fake `gh` that
  answers by operation name and rejects queries with unused or undeclared
  variables; it is part of `npm run check`.
- `npm run smoke:render` drives settings flows, the minute tick, and menu
  interactions through a deterministic hook runner; `npm run smoke:client`
  covers polling, retries, and visibility handling with fake timers.
- The host half is split into small modules: `index.js` wires `host/`
  (snapshot cache and store, config, processes and terminals, agent detection,
  clones, launch), and `launcher.js` re-exports `launcher/` (agent commands,
  presets, scenarios and prompts, clone discovery, POSIX and Windows scripts,
  terminal plans). The client shares one launch-menu hook between rows and
  section headers and reads prompt-preview labels from the host instead of
  keeping its own copies.
- **Guardrail.** `npm run check` (ESLint, docs links, client, render, launcher,
  route, cache and snapshot smokes), a pre-commit hook, and a CI workflow.
