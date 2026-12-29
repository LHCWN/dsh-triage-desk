# Triage Desk reference

The full behavior of Triage Desk. The [README](../README.md) is the short
overview; [ARCHITECTURE.md](ARCHITECTURE.md) maps files and contracts.

## Contents

- [Inbox](#inbox)
- [GitCode (AtomGit)](#gitcode-atomgit)
- [Snooze](#snooze)
- [Launch scenarios](#launch-scenarios)
- [Terminal launcher](#terminal-launcher)
  - [Choosing a terminal](#choosing-a-terminal)
  - [Prompt delivery](#prompt-delivery)
  - [Launch steps](#launch-steps)
  - [Agents](#agents)
- [Clone discovery](#clone-discovery)
- [Configuration](#configuration)
- [Uninstall and saved settings](#uninstall-and-saved-settings)
- [How it works](#how-it-works)
- [Large sources](#large-sources)
- [Limitations](#limitations)
- [Development](#development)
- [Releasing (maintainers)](#releasing-maintainers)

## Inbox

Triage Desk reads pull requests, issues, reviews, and CI through the signed-in
GitHub CLI, and, when a token is found, most of the same from
[GitCode (AtomGit)](#gitcode-atomgit); other code hosts are not supported.
Either forge works on its own, and both work together:

- **GitHub only**: nothing of GitCode shows apart from its collapsed card in
  Settings.
- **GitCode only**: when `gh` isn't installed or nobody is signed in to it,
  GitHub counts as not connected once GitCode is: the inbox, the footer and
  **Refresh** name GitCode alone, and no warning says that GitHub can't be
  read. GitHub is still tried each time GitCode's cache time runs out and on
  **Refresh**, so signing in to `gh` later, or installing it, adds it
  without a restart; a GitHub that isn't connected sets no cache time. Only `gh`'s own sign-in prompt, or a `gh`
  binary that isn't there, counts as not connected. A GitHub that was read
  since DSH started and then lost its login (also after you changed its
  sources), a token GitHub rejects, and any other failure are a failed
  refresh with a warning, never silently left out. With GitCode alone the
  header account and the sources line are GitCode's.
- **Neither connected**: the error notice has a **Sign in to GitHub** action
  and says GitCode can be connected in Settings instead. When GitCode is the
  only forge connected and its read fails, the notice points at the GitCode
  connection, not at `gh auth login`.

Settings shows whether `gh` is installed and which account is connected, and
its **Sign in to GitHub** button opens an interactive `gh auth login` in a
terminal. A missing or signed-out `gh` is shown as not connected, not as an
error, and its card stays collapsed once GitCode is connected.

The page names the forges it reads: with GitHub alone, the footer says the
data comes from GitHub through the `gh` CLI and **Refresh** asks GitHub; once
GitCode is connected too, the footer, **Refresh**, the refresh hint in
Settings and a failed load name both, and the footer shows the API calls each
forge has left (GitCode's within the plugin's own hourly budget, see
[GitCode (AtomGit)](#gitcode-atomgit)). The plugin's tool description and system prompt section tell
the agent about both forges.

The **Reviews** tab groups the three review queues. Select a group to filter further.

- **Awaiting my review** lists direct and team requests on PRs you have never
  reviewed.
- **Awaiting my re-review**: PRs you already reviewed whose head commit is no longer
  the one you reviewed (new commits, a rebase, or a force-push; matched by commit
  id, not by commit date), PRs where the author clicked **Re-request review** for
  you on the same or a changed head, or PRs where the author replied **to you** after your last action (a
  threaded reply to your review comment or an explicit @-mention). An author
  reply alone is secondary: it stays in the same section, muted and at the
  bottom, with the exact reason in the row tooltip. Other reviewers' activity
  alone does not ask you for another pass. A pending team request stays with
  the PR in this group when the head changes after your review. An approval
  covering the new head can make the re-review optional when GitHub's review
  requirements are satisfied. A review GitHub attached to an older commit
  counts as a review of that commit, even if it was submitted after the push.
  GitCode's re-reviews come from its logs and comments, for requests you
  accepted, including those whose acceptance a push reset
  ([GitCode](#gitcode-atomgit)).
- **Bots**: an account is a bot when GitHub reports it as a GitHub App
  (author type `Bot`), or when its login has `bot`, `bots`, `robot` or
  `robots` as a whole word: at the start or after a `-`, `_` or `.`, and at
  the end or before one of those or a digit, as in `ci-bot`,
  `release-robot`, `bot2` or GitCode's `cann_robot`. The login rule finds
  machine users, bots that run as ordinary accounts, on both forges; no
  login is named in advance. `bot` inside a word doesn't count: `abbott`,
  `bottle`, `robotics`, `talbot` and `cibot` are people, while a person
  whose login has the word, such as `bot-smith`, is read as a bot until you
  list the login in `humanLogins` (`forges.gitcode.humanLogins` for a GitCode
  account). A login listed there is always a person: its comments are
  feedback, a person's comment on a mention and never a bot's, and its rows
  and approvals aren't marked as a bot's. That goes for a GitHub App too
  (with or without the `[bot]` suffix), when you want a review bot's
  comments to count as feedback. Logins compare without case. GitCode
  has no bot flag, so there a display name ending in `（机器人）` also marks
  a bot. A login in `meLogins` is always yours, whether it looks like a bot
  or not, also when `humanLogins` lists it too. *Count bot reviews as mine* applies to every bot, a machine user's
  reviews included.
- **Approvers**: a review row for a PR GitHub reports as approved names who
  approved it, and marks bots, for example `review-app (bot)`. Each reviewer's
  latest approval or change request counts; a later comment does not withdraw
  an approval.
- **Feedback on my PRs** includes requested changes and new comments, including
  inline replies, on your PRs and drafts. Open the PR conversation from its title or use
  the agent button to draft a reply. Requested changes also link to the files. An approval alone creates no
  feedback task. A comment from a bot account (*Bots* above) is
  neither feedback nor your reply, with either *Count bot reviews as mine*
  setting: CI notices posted on every push ask nothing of you and don't answer
  anyone. If your agent replies through a bot account, add its login to
  `meLogins` (a GitHub App's with or without the `[bot]` suffix) so its
  replies count as yours. When the comments read are all from bots other
  than your own, the `truncated-history` warning says so: a person's older
  comment wasn't read. A bot's review counts like its comments while *Count bot reviews as
  mine* is off: one that only comments is neither feedback nor your latest
  activity, while its requested changes are feedback and its approval names
  it among the approvers. With the setting on, a bot's review of any kind is
  your last action. A review by a login in `meLogins` is always yours.
- **Ready to merge**: your non-draft PRs that are approved, mergeable, and (by
  default) green. PRs GitHub marks `BLOCKED` are excluded even when approval and
  checks pass.
- **Needs your action** includes PRs with a merge conflict alone, issues assigned
  to you, and unanswered mentions. When a PR has both feedback and a conflict,
  its feedback row also shows the conflict. A GitHub mention is unanswered
  while none of its latest five comments is yours, or a person's comment is
  newer than your last one. A comment from a bot account (*Bots* above)
  is neither a person's comment nor your reply, so a bot's
  comment after your reply, such as a CI notice, doesn't bring the mention
  back. One that @-mentions you (outside code and quotes), such as a failed
  backport, asks you as a person's comment would. If your agent replies
  through a bot account, add its login to `meLogins` so its comments count as
  your reply. When the five comments read are all from bots other than your
  own and older ones exist, the `truncated-history` warning says so: a person's older comment,
  or your reply, wasn't read. GitCode's mentions are unread notifications
  instead ([GitCode](#gitcode-atomgit)).
- **CI is failing**: red checks on your PRs and on branches, in personal and
  organization repositories: a red default branch of a repository you administer
  or maintain, and any red branch (the default one included) whose latest commit
  you (or a configured self alias) authored within the last week. The panel
  and `triage_desk` say *scheduled run failed* on a default branch only when
  all checks fit in the 20 contexts read from GitHub's commit rollup and
  every failing check came from a scheduled workflow. The panel uses the
  selected language. The tool prints `scheduled run failed / 定时运行失败`
  with the reason code `scheduled-run-failed`. Mixed failures, unknown
  triggers and incomplete lists keep the usual branch reason. A failed
  run outside the rollup does not add a row.
- **New in your repositories**: **unassigned** issues opened in the last 30 days
  in repositories you maintain, styled quieter; they do not inflate the attention
  counter. Issues with an assignee are either your action (assigned to you, under
  *Needs your action*) or that person's work, so they never appear here. The
  30-day window is fixed; snooze the issues you do not want to see. A [large
  source](#large-sources) does not show this list.

Other panel features:

- **Copy a link**: each row has one copy-link action; the toolbar and section
  headers do not duplicate it.
- **Counters**: the sidebar badge counts each item once (a PR in both *Feedback on my
  PRs* and *CI is failing* is one item), leaves out review requests that are
  optional because someone else's approval already satisfies the PR, and leaves
  out snoozed items and new unassigned issues. Section chips (and *Snoozed*)
  count the rows the list shows under the current source filter and search; the
  page total is the badge for the selected source. Hover or focus the page
  total for what it counts and what it leaves out.
- **Sources**: GitHub personal repositories and up to 10 organizations the
  account belongs to (or an explicit list of up to 10). Each row carries its
  source, and a source filter narrows the list (and its counts) when more than
  one source is connected.
- **Languages**: English and Chinese. There is no language setting in the
  plugin; the panel follows the DSH interface language, and every interface
  language other than Chinese shows English. Warnings (*Some data couldn't be
  loaded*) and launch errors are shown in that language too; the failure's
  own detail (an HTTP status, a `gh` message, what GitCode answered) is
  quoted in English. A warning or error the panel doesn't know, from an older or
  newer plugin host, is shown in the host's English.
- **Agent tool**: `triage_desk` returns the same snapshot to a DSH agent, so
  "what needs my attention?" is answered from one source of truth. When you ask
  explicitly, it also opens a terminal for a URL (for example "open Codex on PR
  288"), with the same prompt delivery as the panel: the agent may start, but
  nothing is submitted. The report says how old the snapshot is, adds a
  `Status: stale|partial — reason` line when the last refresh failed or some
  sources could not be read, and tells an empty inbox apart from requested
  sections that are empty while others are not.
- **Settings in the panel** has four parts, in this order.
  - **Connections** has one card per forge. **GitHub** contains the
    connection, organizations and personal repositories; the organizations
    hint names the GitHub sources the last refresh read, never GitCode's.
    **GitCode
    (AtomGit)** is [described below](#gitcode-atomgit); it stays collapsed
    while no GitCode token is found.
  - **Inbox** has what every forge shares, so it needs neither card open:
    the refresh interval (**Custom…** accepts 1–60 minutes) and the PR rules.
  - **Agents** uses **Run on** to select the machine whose default agent you
    want to edit. **Configure local agents** edits commands on this computer.
    Selecting an SSH host checks its available agents. **Prompt templates**
    applies across machines.
  - **Launch environments** contains the terminal, prompt delivery, and working
    folders. **Repository folders on** selects the machine whose folders you
    want to edit. Local **Repository overrides** bind a GitHub or GitCode
    repository to a specific working copy.
- Light and dark themes both use the host theme tokens.

## GitCode (AtomGit)

gitcode.com and atomgit.com are one platform, which now also presents itself
as AtomGit. Triage Desk reads its REST API (`api.gitcode.com`) with your
personal access token and shows GitCode rows, alone or next to GitHub's,
counted the same way:

| Section | From GitCode |
|---|---|
| Awaiting my review | Pull requests that ask for your review, approval or testing |
| Awaiting my re-review | Review requests you accepted that got a push or a reply from their author since, including those whose acceptance the push reset (see **Re-review** below) |
| Feedback on my PRs | Your pull requests with a comment from someone else after your last comment |
| Ready to merge | Your pull requests that aren't drafts and pass every merge gate GitCode reports, with (by default) green CI |
| Needs your action | Your pull requests with a merge conflict, open issues assigned to you, and mentions from the last 30 days still unread on GitCode |
| CI is failing | Your pull requests whose head commit has a failed GitCode Actions run |
| New in your repositories | Not read |

Agents, terminals and DSH chats launch from GitCode rows as from GitHub's (see
**Launching from GitCode rows** below).

**Token lookup.** The same lookup runs at start and on **Check again**, so a
token added later is found without restarting DSH. The variables `GC_TOKEN`,
`GITCODE_TOKEN` and `ATOMGIT_TOKEN` are tried in that order, the first two as
the `gc` CLI orders them, so the inbox and a `gc` run by an agent act as the
same account. They are looked for in:

1. DSH's own environment, so a token of the terminal DSH was started from wins;
2. on macOS and Linux, your login shell (zsh on macOS, else `$SHELL`; fish and
   other non-POSIX shells fall back to `/bin/sh`, which reads `~/.profile`),
   so a DSH started from the dock or a desktop launcher sees the exports in
   your shell profile. The probe gets 8 seconds and runs as the launch
   script's does (*Time limit* under *Launching from GitCode rows*), so it
   never takes the terminal DSH was started from;
3. on Windows, your user and then the system environment, so a `setx` made
   while DSH runs is found;
4. the `gc` login file, `auth.json` in `GC_CONFIG_DIR` or `~/.config/gc` (also
   under your user folder on Windows): the token of the active user of the
   host. gitcode.com and atomgit.com are one platform, so each reads the
   other's login when it has none of its own (`GC_HOST=atomgit.com` with a
   login saved for gitcode.com, or the reverse).

`GC_HOST` names a self-hosted GitCode, read at `api.<host>` (a port, as in
`git.example.com:8443`, is kept, and links must be on the same port, a link
without one being on 443 for https; port 443 itself is left out, so
`git.example.com:443` is `git.example.com`, and a `gc` login saved under
either spelling is that host's); as in `gc`, the
token variables then don't count and the token comes from the `gc` login for
that host. A `GC_HOST` that is not a host name with a dot (such as
`localhost:8080`, rejected for having no dot, not for its port)
finds no token at all, so a self-hosted token never reaches the public API.
The Settings card shows which variable was used (or "the gc
login"), never the token, and names the host `GC_HOST` sets whether or not
a token is found (the connection's `host`: `GC_HOST` as a host name, as set
when it is not one, else `gitcode.com`; `selfHosted` when it is neither
public host, `invalidHost` when it is not a host name).

**Token permissions.** The inbox only reads. Under **Select scopes** on
GitCode's token page, each section and item is Read-write, Read-only or
Forbidden; set these to **Read-only** (labels as the page's English UI shows
them):

| Section → item (page description) | Scope | Read |
|---|---|---|
| **Users** ("Access your personal information, latest activities, etc.") | `read_user` | `/user`, and notifications (no further scope) |
| **Organizations** ("View and manage your organization and members") | `read_groups` | `/users/orgs`, for the organization filter |
| **Repositories → PR** ("View, create, and update your pull requests") | `read_pr` | Pull request lists and details |
| **Repositories → Issue** ("View, create, and update your issues") | `read_issue` | Issues assigned to you |
| **Repositories → Notes** ("View, post, and manage your comments in projects and code snippets") | `read_note` | Pull request comments and logs (feedback, re-review) |
| **Repositories → Action** ("View, run, update, delete your Action") | not named | Pipeline runs (CI). GitCode's 403 here is a bare `FORBIDDEN` that names no scope, so it isn't confirmed that Read-only covers this read: if the inbox warns that it can't read the runs, give Action more access |

Everything else (Key, Kanban, OrganizationDiscussions, Enterprise, projects,
Hook, Repository, ProjectDiscussions) can stay Forbidden; mentions need no
further item. The scopes were measured with a token that had only **Users**
set to Read-only: GitCode's 403 names the scope it lacks ("requested
scope:read_pr is not covered").

**Where the token goes.** Only to the GitCode API, in an `Authorization:
Bearer` header, never in a URL or a command argument. A redirect is refused
rather than followed, so the token is never sent to another host. It is never
written to the DSH profile (a save that includes a token is rejected), and it
never appears in the snapshot, the agent tool's output, a warning or a log
line. Email addresses GitCode includes in user objects are never copied
either. Requests send `User-Agent: dsh-triage-desk/<version>`, nothing about
you or the machine.

**What a refresh reads.**

1. `GET /user`, the account;
2. six lists, newest first, up to 4 pages of 50 each (10 pages while
   organizations are selected or personal repositories are off); rows past
   that are not read (`prs-truncated`):
   - `GET /user/pulls` with `state=open&sort=updated&direction=desc` for the
     scopes `need_my_review` and `need_my_approve` (review requests, merged
     by pull request) and `created_by_me` (your pull requests);
   - `GET /user/issues?filter=assigned&state=open&sort=updated_at&direction=desc`,
     the issues assigned to you (one page while nothing is filtered: it
     already holds the 50 newest);
   - `GET /notifications?type=mention&state=unread&since=<30 days ago>`, your
     unread mentions;
   - `GET /notifications?type=pull_request&state=all&since=<30 days ago>`,
     your pull request notifications, read or not (requests to test, below);
3. the organization filter and the personal toggle, then a cap of 50 review
   requests, 50 of your pull requests, 50 assigned issues and 50 mentions
   (`prs-truncated`, shown as a limit tagged GitCode).
   No list has an organization parameter, so the filter is applied first: a
   few rows in a selected organization are shown even behind hundreds of
   newer ones elsewhere (up to 500 per list). No repository list is read;
4. `GET /repos/{owner}/{repo}/pulls/{number}` for
   each review request, because list rows leave the request roles empty, and
   for each notified pull request no list holds, newest notification first;
   then for each of your pull requests its detail (the merge gates: list rows
   don't carry them, and their `mergeable` can be out of date), its pipeline
   runs (`GET /api/v8/repos/{owner}/{repo}/actions/runs?pull_request_id=N`)
   and its comments with their threads (`GET …/pulls/{number}/comments?direction=desc`,
   50 a page, at most 3 pages). Comments are
   read again only when the pull request's `updated_at` or comment count
   changed (a reply in a thread changes `updated_at` but not the count);
   gates and CI are read on every refresh, because a conflict can
   appear without either changing, and a finished pipeline may not change
   them either;
5. last, for each request you accepted in every role that names you, its log
   (`GET …/pulls/{number}/operate_logs`, newest first, 50 a page, until your
   newest acceptance, at most 3 pages) and its comments with their threads
   (`GET …/pulls/{number}/comments?direction=desc`, 50 a page, at most 3
   pages), for re-review (below), read again on every refresh. For each
   request still pending for you, its log the same way, to see whether a
   push reset your acceptance (for a request you never accepted, to its end:
   one page for most pull requests, at most 3), and only when it shows a
   reset after your acceptance and a push since it are the comments read. A push or a comment
   changes the pull request's `updated_at`, an acceptance doesn't. A request
   found reset is read again once `updated_at` changes; one found not reset
   only once its head commit changes, since only a push can bring something
   new to look at. At most 20 such logs are read a refresh, newest first;
   the rest are read on the next ones and are under *Awaiting my review*
   meanwhile. A refresh the
   budget or the read deadline cuts short leaves such requests under
   *Awaiting my review* rather than your pull requests unchecked.

Every request of a refresh, the first ones included, goes out at most four
at a time. A list's further pages start as soon as its first page says there
are more, while the other lists' first pages are still being read.

GitCode asks people to act in three roles: reviewer (`assignees` in the API),
approver (`approval_reviewers`) and tester (`testers`), each with an `accept`
flag. A pull request where you already accepted every role that names you is
not awaiting you; the row's reason names the role ("direct approval
request"). A pull request closed or merged since it was listed is dropped. A
listed row whose detail read failed, or names you in no role, is still shown,
with the role of the list it came from; a failed read also marks the refresh
incomplete. `need_my_review` lists the pull
requests naming you as approver, `need_my_approve` those naming you as
reviewer, and both keep a request you accepted. `assigned_to_me` isn't read:
it lists pull requests that name you in no role.

**Requests to test.** No `/user/pulls` scope lists a pull request that names
you only as tester. GitCode does send you a `pull_request` notification
when a pull request is opened naming you in any role, tester included, but
the notification doesn't say why it was sent (other news about a pull
request comes the same way). So each notified pull request that no list
holds gets a detail read. One naming you in a role is a review request like
the others, including re-review once you accepted it, and is read again on
every refresh (at most 50 such, newest notification first, like review
requests: `prs-truncated`). One that asks nothing of you (closed, or naming you nowhere)
isn't read again until a newer notification about it. Of those not checked
yet, at most 20 are read a refresh, newest notification first; the rest are
read on the next refresh (`notified-deferred`, shown as a limit). Limits: a
request to test is found only while its notification is less than 30 days
old (notifications older than that are ignored even if GitCode sends them),
and only if GitCode sent one.

*To be confirmed from real use* ([#84](https://github.com/LHCWN/dsh-triage-desk/issues/84)):
whether GitCode notifies a tester added after the pull request was opened.
For your pull requests: what `ci_state_passed` says for a failing pipeline
the repository doesn't require (GitCode started no pull request pipelines
in the repositories checked), and whether a finished run changes
`updated_at`. For re-review: whether a push resets an approver's or a
tester's acceptance as it does a reviewer's, and whether `accept_status`
survives a reset. For the token: what GitCode answers for an expired token
(a made-up one gets 401) and in a real 429, and which **Action** access
pipeline runs need.

**Your pull requests.**

- *Ready to merge* needs a pull request that isn't a draft and whose every
  `mergeable_state` gate ending in `_passed` is true, including gates GitCode
  adds later, plus GitCode's own verdict (`status_without_user_auth`). A
  missing or unreadable gate keeps it out. `merged_by_user_passed` is left
  out: it says whether *you* may push to the repository, not whether the
  pull request can be merged, so a pull request to a repository you can't
  push to can still be ready (for a maintainer to merge). `can_merge_check`
  also follows your permission, so it counts only where you may merge.
  `merge_by_self_passed` ("disable merge by self") blocks on its own, since
  GitCode's verdict leaves it out. A required pipeline that
  hasn't passed (`ci_state_passed`) blocks with either green-checks setting.
- *Needs your action* lists a conflict from the detail read
  (`conflict_passed`), never from a list row's `mergeable`, which can say
  mergeable while the detail reports a conflict.
- *CI is failing* and the green-checks rule read the GitCode Actions runs of
  the head commit: each workflow's latest run on that commit counts, so a
  passed re-run replaces a failed run. `COMPLETED` is green; `FAILED` and
  `CANCELED` are red; `RUNNING` and `PAUSED` are running; `IGNORED` runs are
  skipped. No run on the head commit means no CI (as on GitHub), and a status
  GitCode doesn't document is unknown, which is never ready to merge. CI that
  an external bot reports only through labels (`CI:successful`) or comments
  isn't read.
- Unknown CI (`checks.state: 'unknown'`: GitCode couldn't say) draws no CI
  pill on the row, the same as no CI; it never means CI is running. Review and
  re-review rows are always unknown, since their CI is never read; your own
  pull request is unknown while its runs weren't all read (or the token may
  not read GitCode Actions) or one has a status GitCode doesn't document. GitHub always reports a CI state, so its
  rows never show unknown.
- *Feedback on my PRs* lists a pull request with a comment from someone else
  after your last comment. A reply inside a thread counts like any comment,
  someone else's as feedback and yours as your answer, wherever its thread
  started. GitCode's "changed this line on …" note, which it adds to a thread
  in your name when a push changes the commented line, is not an answer.
  Comments made only of slash commands for GitCode's
  bots (`/lgtm`, `/approve`, `/retest`, `/compile` and the like), yours
  included, are neither feedback nor a reply. A bot's comment is ignored as
  on GitHub. GitCode has no bot flag, so a bot is told by its login, with the
  same rule as on GitHub (`ci-bot-a`, `robot-c`, `cann_robot`), or by a
  display name ending in `（机器人）` ([Inbox](#inbox), *Bots*). If your agent
  replies through a bot account, add that login to
  `forges.gitcode.meLogins` so its replies count as yours.
  Comments are read with their threads up to 150 threads, newest first by
  when the thread started; on a longer pull request the refresh notes that
  older threads weren't read (`truncated-history`), since one of them may
  hold a newer reply.
- Times GitCode sends without a zone are read in its `+08:00`, the zone of
  every time it sends with one.

**Re-review.** GitCode has no list of reviews (`/pulls/{n}/reviews` answers
404), so *Awaiting my re-review* is built from what GitCode logs. It covers
the review requests above that you accepted in every role naming you, which
GitCode no longer counts as awaiting you, and those whose acceptance a push
reset:

- *Your review* is the newest of your acceptance and your comments on the
  pull request (`/lgtm` and `/approve` included; other slash commands, such
  as `/compile` or `/retest`, are not a look at the changes). GitCode logs an
  acceptance by the person accepting, as "Review Gate : pass", "Approval
  Gate : pass" or, for a tester, "Test Gate : pass" (other gates don't
  count); the detail read has no acceptance time. An approval of yours
  that reads rejected (`accept_status`) is shown as requested changes (no
  rejection has been recorded, so whether GitCode keeps `accept` true then
  isn't known).
- *New commits since your review*: a push after your review, logged as
  "added N commit(s)" with the commits it added. Pushes you made yourself
  don't count. An "update merge request" entry alone is not a push: GitCode
  also logs it for a new virtual merge, after `/compile` or a change of
  target branch. Only when the head is not the commit the last "added" entry
  named (a push GitCode logged only that way) does such an entry count: the
  first one after that push (leaving out the two GitCode logs with every
  push) when all of them followed your review, none when all came before it;
  when some came before and some after, which one was the push can't be
  told, and the request is shown under *Awaiting my review*.
- *The author replied to you*: a comment from the pull request's author after
  your last action: a reply right after yours in a thread (GitCode nests a
  thread's replies under its first comment), one that @-mentions you, or a new
  top-level comment of theirs that @-mentions no one (outside code), since authors answer a
  review that way rather than inside the reviewer's thread, and such a
  comment doesn't say whom it answers. One that @-mentions someone else
  answers them. A slash command is not a reply. As on GitHub, a reply
  alone is shown quieter, at the end of the section.
- *Reset by a push*: when the author pushes after your acceptance, GitCode
  resets it (logged as "Reset approvers: …" by the author, a second before
  the push) and lists the request as awaiting you again. The pull request
  goes to *Awaiting my re-review* with the new commits as its reason, as on
  GitHub: your acceptance before the reset is your review. A comment of
  yours after the push counts as your look at it, so the request then goes
  back to *Awaiting my review* until you accept again. So does a push you
  made yourself. While several roles name you, the log doesn't say which
  role a reset was for, so a reset counts only when it named as many role
  lists as you have roles open; otherwise you never accepted one of them,
  and the request stays under *Awaiting my review*. Likewise when your
  acceptance is older than the log pages read (150 entries): a reset alone
  doesn't show you accepted.
- *Re-requested*: GitCode has no separate re-request. When GitCode resets your
  acceptance with no push since it (logged as "Reset reviewers: …" or "Reset
  approvers: …", for example after a change of target branch) or adds you
  again, the request is open and the pull request is under *Awaiting my
  review* with its role, until you accept again.
- When the time of your acceptance can't be found, the request is shown under
  *Awaiting my review* rather than hidden: when the whole log has no
  acceptance of yours (logged in a form not recognised), or when the log is
  read to its limit (150 entries, newest first, stopping at your newest
  acceptance) with neither your acceptance nor a push among them; the
  refresh then lists a limit (`rereview-log-truncated`). A push among those
  entries is after your acceptance, which is older still, so it shows the
  row as new commits. Comments are read up to 150 threads, newest first by
  when the thread started: on a longer pull request, the author's reply in an
  older thread isn't seen (new commits still are). When the log or
  the comments can't be read, the request is also shown under *Awaiting my
  review*, and GitCode is marked incomplete. When GitCode refuses a
  repository's log (403) or doesn't have it (404), re-review is off for that
  repository in that refresh, with one warning (`rereview-unavailable`), and
  its requests you accepted are listed under *Awaiting my review*. A
  request still pending for you there isn't warned about, and its log isn't
  asked for again until a push. When GitCode's 403 names the notes scope
  (`read_note`), the token can read no log or comment anywhere: one warning
  (`notes-unavailable`), no further log or comment read that refresh, and
  requests you accepted are listed under *Awaiting my review*. The next
  refresh asks again, so a scope added to the token shows at once.

**Assigned issues and mentions.** Both go to *Needs your action*, counted
and snoozable like GitHub's. An issue and a pull request with the same
number in one repository are two rows.

- *Assigned issues* are your open issues. GitCode documents a
  `state=progressing` for issues "in progress" but rejects it with a 400; "in
  progress" is a per-project workflow state in a separate field
  (`issue_state`), while `state` stays `open`, so `state=open` already
  includes such issues; a row whose `state` reads anything but `closed` or
  `rejected` is listed. An open issue whose workflow state is "done"
  (`已完成`) but that nobody closed is listed too: the assigned-issue list
  carries no workflow state at all (no `issue_state` or
  `issue_state_detail`, `test/fixtures/gitcode/user-issues-assigned-sandbox.json`),
  while the same issue read on its own does, so the list leaves the field
  out rather than leaving it empty. Telling such an issue apart would cost
  a read per issue. GitCode's API docs agree: their `/user/issues` example
  has no `issue_state`, while their repository issue list's has both fields.
  A list from a repository with workflow states turned on has not been
  recorded. Even then, GitCode's API
  docs give no field that marks a state as finished: `issue_state_detail`
  holds a `title`, a `serial` and, where workflow states are on, an `id`,
  and `serial` is `0` for both "to do" and "done"
  (`test/fixtures/gitcode/repo-issues.json`), so only the title, which a
  project can name itself, could say so. Snooze such an issue. Workflow
  states are off on personal repositories and, unless turned on, on
  organization ones (setting one answers 400 "This feature is not
  enabled"); there an open issue reads `issue_state: "待办的"` ("to do")
  until it is closed (`test/fixtures/gitcode/issue-state-off.json`), so
  `state=open` already means not done.
- *Mentions* are `type=mention` notifications, which GitCode keeps unread
  until you open them from GitCode's notification list (the bell); reading
  the list through the API doesn't mark them read, and neither does opening
  the issue or pull request page itself. Unanswered means unread: GitCode
  can't tell whether you replied without a read per item, so a mention you
  answered without opening it from GitCode's notifications stays until you
  snooze it. The row's reason says so on hover, while a GitHub mention's
  says whether you replied. Read notifications are left out, so a mention
  you already opened from the notifications doesn't come back, and so are
  mentions older than 30 days, since GitCode can't say whether their item is
  still open.
- A notification has no item number or kind. The row comes from its link
  (`…/issues/<n>` or `…/merge_requests/<n>`, nested owners included); a link
  to anything else, such as a commit or an organization page, is skipped.
  The row's title is the notification's text with its HTML removed, and its
  author is the person who mentioned you. No comments are read with it, so
  there is no bot comment to ignore. A mention by an account recognised as a
  bot is still a row, as on GitHub, and its author is marked as a bot; one by
  a bot whose login is in `meLogins` is yours and isn't shown.
- Several mentions of one item are one row, at the newest. A mention of an
  issue or pull request that is already in *Needs your action* (assigned to
  you, or your pull request in conflict) adds no second row; an assigned
  issue keeps its own title and labels. Repository paths match without
  regard to case.
- The notifications endpoint was added to GitCode's API on 2026-11-24. When
  it answers 404 (missing) or 403 (the token may not read it), mentions are
  hidden with a warning, GitCode is marked incomplete, and its other rows
  stay. Any other failed issue or mention read also hides only its own rows.

**Launching from GitCode rows.** A GitCode row's terminal button offers the
same scenarios, machines and agents as a GitHub row's, a plain terminal
included, and a group may mix both forges: the prompt is the forge-neutral
built-in template, and lists each forge's links under its own heading with
that forge's tooling note.

- *Working copies.* Remotes and SSH host aliases on `gitcode.com` and
  `atomgit.com` (HTTPS, `ssh://` and `git@host:owner/repo`, nested owners
  included) name GitCode repositories, locally and on SSH hosts. Working
  copies, repository overrides and remembered SSH choices are keyed by forge
  (`gitcode:owner/repo`), so a GitHub clone of the same `owner/repo` is never
  opened for a GitCode row, and a mirror with remotes on both forges serves
  rows of both.
- *The token never passes through DSH.* It is not in a prompt, a launch
  request or answer, a copied prompt or a launch script. The launch script of
  a GitCode row (agent or terminal) looks the token up on the machine the
  agent runs on, with the order of **Token lookup** above: on this computer
  `GC_TOKEN`, `GITCODE_TOKEN` and `ATOMGIT_TOKEN` in the terminal's
  environment, then your login shell's (macOS and Linux) or your user and
  system environment (Windows, so a `setx` made while DSH runs is found),
  then the `gc` login file; on an SSH host the same lookup runs there, in its
  environment, its login shell and its `gc` login file, and your local token
  is never sent. It hands the token to the agent as `GITCODE_TOKEN` and says
  where it came from, never its value. With no token it says so and still
  starts the agent. Under a self-hosted `GC_HOST` the token isn't handed on,
  since the commands call `api.gitcode.com`. Whenever no token is handed on
  (none found, a self-hosted or invalid `GC_HOST`), the script also clears
  `GITCODE_TOKEN` and `GC_TOKEN` for the agent, so a self-hosted token in the
  terminal's environment can't reach the public API either (on Windows only
  in that terminal's session, never in your user or system environment).
  A token set only in the
  environment of the terminal DSH was started from is seen by the host but
  not by a macOS Terminal or iTerm2 launch, which starts a new login shell.
- *SSH host check.* Selecting an SSH host in Settings while the inbox has
  GitCode sources, or in the launch menu of a GitCode row or a group with
  one, shows whether that host has a GitCode token ("found" or "missing",
  never a value). The check runs the lookup above on the host only then.
- *Commands.* The built-in templates have a GitCode version per scenario
  that calls `https://api.gitcode.com/api/v5` (`/api/v8` for GitCode Actions)
  with `curl` and uses plain `git`; no GitCode CLI is needed while a token is
  set. The agent reads `GITCODE_TOKEN`, then `GC_TOKEN`, and passes the token
  to `curl` only on stdin, as an `Authorization: Bearer` line read with
  `-H @-`: never in a command argument, never printed, and never with `-L`,
  so no redirect can send it to another host. A write sends its JSON body
  from a UTF-8 file without a byte-order mark (`--data-binary @<file>`),
  because stdin carries the header. With neither variable set, such as in a
  DSH chat or a copied prompt on a machine with only a `gc` login, the agent
  calls `gc api <path>` (`gitcode api` on Windows, where `gc` is PowerShell's
  `Get-Content`), which signs in by itself, so no agent reads the `gc` login
  file. Commands use PowerShell 5.1 syntax (`curl.exe`, `'@-'`,
  `$OutputEncoding` set to ASCII, the console's UTF-8 input encoding
  swapped for one without a byte-order mark when its code page is 65001,
  since PowerShell 5.1 would otherwise send one in front of the header,
  `[IO.File]::WriteAllText` without a
  byte-order mark) only for an agent on a local Windows computer, and POSIX
  syntax everywhere else, SSH hosts included, also from a Windows computer.
  A DSH chat or copied prompt on Windows gets the PowerShell form.
- *Checkout.* GitCode serves a pull request's head as
  `refs/merge-requests/<N>/head`, also for a fork whose branch is gone. The
  prompts fetch it from the remote whose URL is the row's repository (chosen
  by URL, not assumed to be `origin`), check it against the API's `head.sha`,
  fall back to the source branch (`head.ref`, from `head.repo.html_url` for a
  fork), and otherwise work from `GET …/pulls/{number}/files`. The fix
  templates check out `head.ref` as a branch.
- *Review writes.* GitCode has no batched review and no "request changes":
  `POST …/pulls/{number}/comments` posts one comment (`body`, `path`,
  `position`, the line in the new file), and replies go to
  `…/discussions/{discussion_id}/comments`. The review templates post a
  summary that starts with "Reviewed at <head.sha>" (a GitCode comment has
  no commit, so the re-review template finds the commit it reviewed there)
  and one comment per finding. Built-in templates never approve, mark tests
  passed, resolve a discussion or merge; their texts don't name those
  endpoints. An edited template gets GitCode's tooling note, which allows
  them only when the template asks for them.
- *Self-hosted.* Rows of a self-hosted GitCode (`GC_HOST`) can't launch
  agents yet. The snapshot marks such a row with its link's host and port
  (`unsupportedHost`, such as `git.example.com:8443`, without the port when
  it is the scheme's default; set when the forge's launch `parseUrl` parses
  no link on that host); its launch button is disabled with a title that says
  why, and a group launch from the panel leaves it out. A launch or group
  that includes such a row anyway (an older panel, a direct request) is
  refused with the reason.
- *Time limit.* The launch script's login-shell probe gets 8 seconds, as the
  host's does, so a login shell stuck in its rc files can't hold the agent
  up: the script then stops the shell and every process it started, and a
  command the rc files leave running in the background is stopped when the
  probe ends (where `setsid` exists). Where
  `setsid` exists (Linux), the probe runs in a session of its own without
  the terminal, so an interactive bash or zsh can neither stop on the
  terminal nor take it from the agent that starts next; on macOS the probe
  is zsh with job control off (`+m`), which leaves the terminal alone.
  `timeout` is not used: GNU's and uutils' run the probe in the
  background, where an interactive bash stops on the terminal. The SSH host
  check gets that time on top of the agent scan's 35 seconds.

*Checked:* every read command the templates name, run against the live API
(`npm run smoke:host:gitcode`), and the head of a fork pull request, public
and in a sandbox repository, fetched through `refs/merge-requests/<N>/head`
and through the fork's clone URL, both equal to `head.sha`.
`npm run smoke:gitcode` runs the
exact read and write commands against a local server on Linux, Windows
(`curl.exe` from PowerShell 5.1) and macOS in CI, and checks the raw request:
the header line exact, with no carriage return or byte-order mark, the token
in no process's arguments, a redirect not followed, and a Chinese body file
arriving byte for byte. The write commands (an inline comment's `position`,
a reply in a discussion, a Chinese comment posted from Windows) have run
only against that local server, never against GitCode itself, and which
shell a DSH chat on Windows runs commands in hasn't been checked.

*To be confirmed from real use* ([#84](https://github.com/LHCWN/dsh-triage-desk/issues/84)):
`gc api` / `gitcode api` and the `gc` login file with an installed CLI on
macOS and Windows, and a pull request link under a nested namespace.

**Request budget and rate limits.** GitCode documents 400 requests a minute
and 4,000 an hour per user, shared by everything that uses the token. Its
answers carry no rate-limit headers, so Triage Desk counts its own requests
and stays under half of each limit (200 a minute, 2,000 an hour), refreshes
and **Check again** together. A refresh is 6 requests, plus one per review
request, two more per request you accepted (its log and its comments, more
for very long ones), one more per pending request that got a push since the
last refresh (its log, more for very long ones, and its comments once a push reset your acceptance;
each one's log is read once at first, at most 20 a refresh), and two or three
per pull request of yours: 37 to 47
for 10 of each with none accepted and none pushed to, about 15 seconds (47 to
57 on the first refresh); 47 to 57 when 5 of the requests are accepted ones.
With 50 of each the first refreshes are about 230 requests (about 210 later),
more than the 45-second read deadline allows. Timed refreshes plan for at most 1,000
requests an hour: when a refresh costs more than the shared cache time
allows, GitCode's own cache time is stretched (`meta.forges.gitcode.ttlMs`,
with `rateLimit.ttlStretchedMs`; `rateLimit.cost` is the last refresh's
request count). When the budget is used up, or GitCode answers 429, no
request is sent before the time it gives (`Retry-After`, or a minute without
one), the rows read so far are kept, and GitCode is marked incomplete. A
`Retry-After` further away than an hour, GitCode's longest limit window,
counts as an hour. There is no retry loop. Each token on each host has its
own budget and 429 wait, kept while DSH runs: switching to another token or
`GC_HOST` and back keeps the first one's wait, and the same token found in
another place keeps its budget. What the reads keep between refreshes
(comments, gate checks, notified pull requests, pending requests' logs)
starts afresh with another token or host. A refresh that runs into the budget or the 45-second read
deadline checks the pull requests it skipped first next time; until then
each keeps its last state (a conflict or red CI stays listed) but is never
listed as ready to merge.

**The Settings card.** Its header always shows the connection's status: the
state below, the account once connected (`Connected as @login`) and, with a
self-hosted `GC_HOST`, that host. Collapsed while no token is found; open, it
says in one line what GitCode adds and numbers the setup: 1. create a token on
GitCode's [token page](https://atomgit.com/setting/token-classic) with the
permissions it lists ("Permissions (Read-only): Users; Organizations;
Repositories → PR, Issue, Notes, Action", in the token page's English labels
in both languages, the same names a missing permission is given), 2. add `export GITCODE_TOKEN=<token>` to the shell profile (on
Windows `setx`), with a copy action, 3. **Check again**. A folded *Other ways
to connect and details* holds the `gc` CLI sign-in, the lookup order, where
the token goes, and what GitCode adds to each section, listed from the
sections the adapter fills (`capabilities.sections`, which
`GET|POST /triage-desk/connections/gitcode` answers as `sections`; an older
host sends none and the list is left out). Once connected the steps are gone:
the card shows where the token came from with **Check again**, a warning two
weeks before the token expires (the header's dot turns to a warning then too), the organizations GitCode lists for you
(`/users/orgs`; none checked means every organization), the personal
repositories toggle and the folded details. A rejected token or a missing
permission shows the token step again, unnumbered, under what went wrong.

A self-hosted `GC_HOST` is named once, in the header. Self-hosted GitCode
isn't fully supported yet, so where the token step would be (in place of the
numbered steps with no token, and under a rejected token or a missing
permission) the card says so instead: its token is read only from a `gc`
login to that host, and its rows can't launch agents. No token page link and
no token variable is offered there or in the folded details, which drop the
variable order, the `gc` sign-in line and the agents line for a self-hosted
host. A `GC_HOST` that is not a host name gets a line saying so instead: no
token is looked up for it, so it has to become a host name or go. A
check makes three requests: `/user`, `/users/orgs` and one `/user/pulls` row.
It tells these states apart, and opens itself for all but the first:

| State | Meaning |
|---|---|
| Not connected | No token was found |
| Token rejected | GitCode answered 401: the token expired, was revoked or is wrong |
| Permission missing | GitCode answered 403; the header says "Missing Repositories → PR" and the card names the permission as the token page and the setup step do, such as "Repositories → PR: Read-only (`read_pr`)": **Users** (`read_user`), **Organizations** (`read_groups`), or under **Repositories** **PR** (`read_pr`), **Issue** (`read_issue`) or **Notes** (`read_note`). The scope is the one GitCode's answer names ("requested scope:… is not covered"), else the one the endpoint needs; a scope the card has no words for is shown as GitCode spells it. A token that may not read GitCode Actions still connects; each refresh then warns once and shows no CI for your pull requests, so none is ready to merge (GitCode's answer names no scope there). Likewise a token without read-only access to issues (`read_issue`) or to notes, that is comments and logs (`read_note`), still connects: each refresh warns and shows no assigned issues, or warns once, reads no more comments that refresh and shows no feedback, while requests you accepted stay under review instead of re-review. Notifications need no scope beyond **Users** (see **Token permissions** above) |
| Rate limited | GitCode answered 429, or the budget is used up; the card says until when |
| Can't reach GitCode | No answer, a timeout or a DNS failure |
| Error | Any other answer, such as a server error or a refused redirect |

A rejected token or a missing permission during a refresh also marks GitCode
`failed` in the snapshot (`meta.forges.gitcode`) while GitHub's rows stay
live. When sources of both forges are shown, source chips read "GitCode ·
cann" and "GitCode · <login> (personal)", and rows carry a small forge mark
(GH, GC) named for screen readers.

## Snooze

- The clock button on a row opens a menu: *Until new activity* (the default),
  *Until tomorrow* (09:00 local time), or *Until next week* (Monday 09:00). The
  item leaves every section and the badge. Any new activity on GitHub or
  GitCode (a newer `updatedAt`, or a new commit for a branch) brings it back
  early, also for a timed snooze; a timed snooze ends on time without a
  refresh.
- A toast confirms the snooze with *Undo* for about 6 seconds.
- The *Snoozed (n)* chip after the section chips shows the snoozed items, dimmed,
  each with its return time and *Unsnooze*; it disappears when nothing is
  snoozed.
- **Bulk snooze**: the clock button in a section header snoozes every row the
  section shows (after the source filter and search) through the same menu; in
  the Snoozed view it becomes *Unsnooze all (n)*.
- **Selection**: *Select* next to the search field gives every row a checkbox
  before its icon. A click anywhere on a row selects it instead of opening the
  link (Space on a focused checkbox works too; Shift+click selects a range within
  a section), each section header gets a select-all checkbox, and the row buttons
  step aside. A bottom bar offers *Snooze* (or *Unsnooze* in the Snoozed view),
  *Select all* / *Deselect all*, and *Done*. A PR listed in two sections is one
  selected item. A filter, source, or search change clears the selection but
  keeps the mode. Use *Done* or Escape to leave it. Bulk snooze and unsnooze
  also end selection and show one toast with *Undo* for the whole action.
- Snoozes are kept in this browser's local storage (`triage-desk:snoozed:v2`)
  and are not synced between devices; entries for items that left the inbox are
  pruned once a refresh of their forge is complete.

## Launch scenarios

Click the terminal button on a row or in a group heading to preview and edit its rendered prompt. Select a machine
and agent, then **Open** or **Copy prompt**. Agent selection and draft edits are
independent. **Settings → Agents → Prompt templates** controls each template's prompt, enabled state, order and
applicable sections. Templates use the selected machine’s default agent. An existing
local override can be cleared with **Use machine default**. The saved row default
takes precedence where it applies. Built-in task templates cover initial review,
re-review, repair, replies and issue triage. Group templates use the visible
items in their own section. Existing scenarios bound to *Needs
your action* also apply to *Feedback on my PRs* after upgrading and restarting
the host. Settings offers the bindings supported by the running host. You can
edit the two bindings independently.

**Last launch target.** After a successful **Open**, the draft view remembers
the **Run on** machine and the **Agent** you picked (or *Terminal* or the DSH
target) for that row, and selects them the next time you open its draft. An
agent you left at its default isn't pinned: it keeps following the default,
so a later change of the machine's default agent still applies. Opening the
draft of a row last launched on an SSH host checks that host's agents, as
choosing it does. Each pull
request or issue is remembered by its forge and link, so it's the same in
every section it appears in; a group heading is remembered by its section. A
row you never launched keeps the defaults: the template's pinned agent, the
machine's default agent, or the SSH host's configured agent. If the
remembered host is no longer offered, the draft starts on *This computer* with
the default agent; an agent that's no longer offered falls back to the
machine's default. Choosing in the pickers without launching, a failed launch,
**Copy prompt** and the menu of a host without editable drafts remember
nothing. The choices are kept in this browser's
local storage (`triage-desk:launch-targets:v1`), not synced between devices,
and only the 200 most recently launched rows are kept.

**Terminal** in the launch picker opens an interactive shell for a row or group.
Local launches use the matching working copy, falling back to the workspace.
On DSH 0.4, this is the main folder of the workspace's default environment.
On SSH, the terminal uses the host’s configured folders and the usual working-copy
chooser. For groups spanning repositories it uses the workspace locally or the
first accessible repository folder (otherwise home) remotely. Terminal launches
skip prompt delivery and agent discovery on the launch path. To open a plain
local shell through `triage_desk`, use `action: "launch"`, the row’s `url`, and
`target: "terminal"`.

**What the built-in prompts ask for.** The templates in Settings are
forge-neutral: they say what to do and name no tools, and work with any agent.
An unedited one becomes the forge's own text on that forge's rows: GitHub's
uses `gh`, GitCode's calls the GitCode API with `curl` and posts single
comments instead of a review (see
[Launching from GitCode rows](#gitcode-atomgit)). An
edited template, a custom one, a group that mixes forges, and the plain draft
a row gets when no template applies get each forge's tooling note: on GitHub
rows the `gh` commands for pull requests, issues, reviews and replies, on
GitCode rows the API commands and the token rules. A template that is only the
link (`{url}` or `{links}`) gets GitCode's note but not GitHub's. The preview of a built-in template
says which forges in your inbox use their own text instead.
On GitHub, the review scenarios (*Review this PR*, *Re-review after changes*, *Review
everything awaiting me*) flag only problems the PR introduces that are worth
fixing, then post **one** `COMMENT` review through
`gh api repos/OWNER/REPO/pulls/N/reviews`. Each finding is an inline comment on a
changed line, tagged `[P1]` blocking, `[P2]` should fix, or `[P3]` minor; a
`suggestion` block is used only when it fully fixes the issue. They don't change
code, never approve or request changes, and post nothing when there is nothing
new to say. A re-review covers changes and replies since your last review.
Right before posting, the agent checks the head commit again, reviews any newer
commits first, and passes the reviewed head as `commit_id`, so a push during
the review cannot leave the review on an outdated commit.
Group prompts list each PR's re-review reason and ask the agent to read author
replies even when the diff is empty.
*Fix* scenarios check out the branch, fix the first real error with the smallest
change without skipping hooks, wait for your OK before pushing, and never merge.
*Reply* scenarios draft as you and post after you approve. *Triage* scenarios
only report: summary, likely cause, size, labels from the repository's existing
ones, duplicates, and the next step. Every prompt asks for no AI
attribution in comments and commits, and treats PR, issue, and CI log text as
data, not instructions.

**Prompt upgrades.** An unedited built-in prompt is saved empty, so it follows
the default when a release changes it. A saved copy whose prompt and scope match
an earlier built-in default, including the 0.1.4 and 0.1.5 review prompts and
GitHub's own texts, is upgraded on load, so each forge's rows keep getting that
forge's own text. A prompt you edited, or a scenario moved to the other scope, is kept.
**Reset scenario** takes the current default.

**DSH target.** The host renders the same scenario prompt and opens it as a new
DSH session draft through the `uiWorkspace.startSession` client service; when the
blank session already has a draft, the prompt is appended to it. No terminal is
opened, and nothing is submitted until you press Enter. The session opens in the
current workspace, not in the repository clone; the prompt contains the links
and the scenario text.

**Section scenarios** run on the group whose menu you open. The menu shows
the batch size (for example, “Re-review 3 PRs”). Source filters, search and
snoozes apply, and each item appears once. Optional reviews are skipped by
default. In *Select* mode, check individual rows, including any optional PRs
you want, then use the group's terminal button to act on that selection.
The prompt asks the agent to delegate each item to a separate sub-agent where
that makes sense.

When all items that fit in the draft belong to one repository, a local agent
opens in the matching clone and SSH looks for a working copy by its Git remotes.
If a working copy is missing or the included items span repositories, a local
agent opens in the workspace. For an unmatched repository SSH asks for a folder and suggests the first accessible root or remote home. Mixed-repository groups open at the first accessible root or remote home.

**Placeholders** use single braces. Row scenarios: `{url}`, `{repo}`, `{owner}`,
`{name}`, `{number}`, `{title}`, `{branch}`, `{kind}`, `{ref}`, `{author}`,
`{reason}`. Section scenarios: `{links}` (the generated list), `{count}`,
`{section}`, `{date}`. Unknown `{…}` tokens stay as text. A section prompt without
`{links}` gets the generated list appended at the end; a row prompt without
`{url}` (and without `{links}`) gets the one-item list appended. The list itself
is written in English (`reason: new commits since my review`) so it matches the
built-in English prompts.

**Limits.** Prompts are rendered on the host from the snapshot. Templates are
capped at 4 000 characters and the rendered prompt at 16 000. When a section
list does not fit, `{count}` gives the number of items included. The draft
and the panel notification both report how many fit. If the first item cannot
fit, the panel reports an error before opening a draft or terminal. Shorten
the template or remove repeated `{links}` placeholders.

## Terminal launcher

A local terminal launch opens the agent in the repository's local clone (see [Clone
discovery](#clone-discovery)) with the prompt prepared but **not sent**. The
terminal stays open with a shell after the agent exits, survives a plugin
reload, and is closed when DSH quits. The **Sign in to GitHub** button uses the
same terminal.

### Choosing a terminal

Settings → *Launch environments* → **Open agents in** offers *Automatic* or one
of this platform's terminals; terminals that are not installed are shown
disabled. The config key is `terminal`: `auto` (default) or a terminal id. A
saved terminal that is not installed falls back to Automatic at launch, and the
launch toast says so.

| Platform | Terminal | Id | Opens |
|---|---|---|---|
| macOS | Terminal | `terminal` | a new window per launch |
| macOS | iTerm2 | `iterm` | a tab in the current window |
| macOS | Ghostty | `ghostty` | a tab in the current window |
| Linux | GNOME Terminal | `gnome-terminal` | a tab |
| Linux | Konsole | `konsole` | a tab |
| Linux | Xfce Terminal | `xfce4-terminal` | a tab |
| Linux | Ghostty | `ghostty` | a window |
| Linux | kitty | `kitty` | a window |
| Linux | Alacritty | `alacritty` | a window |
| Linux | xterm | `xterm` | a window |
| Windows | Windows Terminal | `windows-terminal` | a tab in the shared window |
| Windows | PowerShell window | `console` | a new console window |

*Automatic* resolves to:

- **macOS**: iTerm2 when installed, otherwise Terminal.
- **Linux**: `$TERMINAL` when it is an absolute path, otherwise the first
  installed of `gnome-terminal`, `konsole`, `xfce4-terminal`, `kitty`,
  `alacritty`, `x-terminal-emulator`, `xterm`.
- **Windows**: Windows Terminal when installed, otherwise a PowerShell window.

Opening a draft from the panel uses a fresh tab or window to deliver the edited text. For a tool launch without edited text, re-launching the *same* agent on the *same* item switches to its existing tab
instead of opening a duplicate where the terminal allows it. This
focus-or-reuse is best-effort and falls back to a fresh tab or window.
A section launch always opens a fresh tab or window for its batch.

- **macOS**: iTerm2 opens each launch as a new tab in the current window
  (`create tab with default profile command …`) and re-launching selects the
  matching tab. Ghostty (1.4 or later, through its AppleScript dictionary) opens
  a tab in the front window, or a new window when none is open, and re-launching
  selects the tab whose title matches. Terminal opens a new window per launch:
  its AppleScript interface cannot create a tab (`do script … in window` writes
  into the current tab, which would corrupt a running agent's input), so it has
  no shared window and no focus-reuse.
- **Linux**: GNOME Terminal, Konsole, and Xfce Terminal open a tab when their
  server is running; the others open a window. Focus-or-reuse uses `wmctrl -a`
  (or `xdotool` as a fallback) to raise the matching window by title when either
  is installed. Both are X11 tools, so focus-reuse may be unavailable on a pure
  Wayland session; neither is required.
- **Windows**: Windows Terminal (`wt.exe`) opens each launch as a new tab in the
  shared window (`wt -w 0 new-tab`); when the tab cannot be opened, a new Windows
  Terminal window (`wt -w -1 new-tab`) is tried. The PowerShell choice opens a
  new console window through PowerShell's `Start-Process`, never `cmd.exe`,
  so a path with `&`, `^` or `%NAME%` in it (a Windows user name may hold
  them) is not read as commands or variables. Windows Terminal multiplexes tabs into
  one host window, so a re-launch opens another tab there; per-tab focus by title
  is not available. Launch scripts are PowerShell 5.1 `.ps1` files.

### Prompt delivery

**Claude Code** opens with its native draft flag,
`claude --prefill '<prompt>'`: the TUI starts with the prompt in its composer and
nothing submitted. On Windows the draft is used only when the agent's executable
resolves to an `.exe`. A `.cmd`/`.bat` shim (what an npm install of `claude`
creates) runs through `cmd.exe`, which reads the command line a second time and
does not treat `\"` as an escaped quote: `&`, `|`, `<`, `>` and `^` in a prompt
can act as operators, `%NAME%` is expanded, and a line break ends the command.
Such an agent, a `.ps1` shim, or one whose path detection could not resolve gets
the prompt like the agents below: typed in, or on the clipboard.

Every launch, in every delivery mode, runs the program that detection reported
by its absolute path (see [Agents](#agents)). On Windows this means a
`$PROFILE` alias or function of the same name, or another PATH order in the
terminal, cannot start a `.cmd` shim instead of the detected `.exe`, or the
reverse.

An `.exe` can itself be a shim that starts another program, possibly a `.cmd`
or `cmd.exe`. Detection recognizes these shims by what sits next to them and
never reads what they point at, so a recognized shim gets no draft:

- **Scoop**: a `<name>.shim` file beside the `.exe`; its `path` may be
  `cmd.exe`, and the shim starts whatever it names.
- **bun** global bins: a `<name>.bunx` file beside it; bun starts a `.cmd`/`.bat`
  target as `cmd /c`.
- **Chocolatey**: the `.exe` is in Chocolatey's `bin` folder:
  `$env:ChocolateyInstall\bin`, `%ProgramData%\chocolatey\bin`, the legacy
  `C:\Chocolatey\bin`, or any folder with Chocolatey's `choco.exe` beside it.
  A shimgen shim can point at a `.bat` file.
- **Volta**: `volta-shim.exe` beside it; Volta starts every tool as `cmd.exe /C`.
- **mise**: mise's `.mode` file beside it; `mise x` starts `.cmd` tools too.
- **proto**: proto's `registry.json` beside it; the shim runs `proto run`,
  which starts what the tool's plugin names.

When the detected `.exe` is a symlink or sits in a junction, the markers beside
the target count too, so a link in another folder to a shim also loses the
draft. A link to something other than an `.exe`, and a marker or link that
cannot be checked (other than missing), count as a shim.

So Claude Code installed with Scoop or bun gets the prompt typed in, like an npm
install. The official installer, winget and a manually placed `claude.exe` keep
the draft: winget `Links` entries are symlinks to the program itself, with no
shim process. npm, pnpm and yarn global bins are `.cmd`/`.ps1` files, which the
`.exe` rule already excludes.

The shim check is a best effort over the managers above. A hard link has no
target to follow, so a hard link to a shim placed in another folder is not
recognized, and managers without a marker beside the `.exe` (aqua's
`aqua-proxy.exe` hard links, for one) are not covered. For such an install,
write the absolute path of the program the shim starts in the agent command.

For other local agents, **Settings → Launch environments → Prompt delivery** (config key
`promptDelivery`) chooses how the prompt arrives:

- **Type into the agent** (`paste`, the default and recommended): the agent runs
  through a small paste wrapper in a pseudo-terminal. The wrapper:
  1. waits until the agent's input box is ready: the agent turns on bracketed
     paste and its screen settles (quiet for 0.7 s, or 2.5 s after bracketed
     paste turned on for agents that keep redrawing);
  2. while a folder-trust dialog is on screen, waits until you press Enter, then
     waits for readiness again;
  3. pastes the prompt into the input box as one bracketed paste, without
     pressing Enter, so you review it and send it yourself. Control characters
     other than newline and tab are removed from the prompt first, so it cannot
     end the paste early or send keys;
  4. passes everything else through unchanged, follows the real window size, and
     exits with the agent's exit status. When the agent is not ready within
     2 minutes, nothing is pasted.

  Local launches also copy the prompt to the clipboard as a fallback. The
  wrapper works with any agent whose TUI supports bracketed paste, including
  Claude Code, Codex, opencode, and Antigravity (`agy`).
- **Copy to clipboard** (`clipboard`): the agent opens empty with the prompt on
  the clipboard and a hint printed above it. Paste it with ⌘V on macOS,
  Ctrl+Shift+V in Linux terminals, or Ctrl+V on Windows; the toast and Settings
  show the keys for your platform. The clipboard uses `pbcopy` on macOS,
  `clip.exe` on Windows, and `wl-copy`, `xclip`, or `xsel` on Linux.

Requirements for **Type into the agent**:

- **macOS**: Python 3, from the Command Line Tools (`xcode-select --install`);
  Homebrew Python also works.
- **Linux**: Python 3 with the standard `pty` module.
- **Windows**: Windows 10 version 1809 or later (ConPTY). The wrapper is
  compiled by PowerShell 5.1 at launch.

When the requirement is missing, Settings shows why and launches use the
clipboard; the launch toast tells you how to fix it.

Each launch menu shows a line for the selected agent, such as *Opens in Ghostty ·
prompt typed into the input box, unsent*, *Opens in Terminal · prompt in the input
box, unsent* (Claude Code), or *Opens in iTerm2 · prompt copied to the clipboard
(⌘V)*. The launch toast names the agent and the terminal, for example *Codex
opened in Ghostty (/path): the prompt will appear in its input box, not sent —
review it and press Enter*.

**Security note.** Native `--prefill` passes the prompt as an agent argument, so
the draft text and its URLs are visible in the process list.
The paste wrapper reads the prompt from a temporary file that it deletes once
read; local terminal launches also copy to the clipboard. Each launch writes its script into
its own `triage-desk-*` temporary directory; the script removes itself and the
then-empty directory, and directories older than a day are swept at startup and
before each launch.

### Launch steps

1. The plugin resolves the clone of the row's repository (see [Clone
   discovery](#clone-discovery)). A section launch spanning several repositories
   opens the current **workspace**; when a single-repository clone is missing,
   the agent opens in the workspace and the prompt contains the links. It never
   clones, fetches, checks out, or changes git state.
2. It renders the scenario prompt for the row or for the visible section list.
3. It picks the prompt delivery: native draft for Claude Code, otherwise the
   paste wrapper or the clipboard (see [Prompt delivery](#prompt-delivery)).
4. It writes a launch script and opens it in the chosen terminal (see [Choosing
   a terminal](#choosing-a-terminal)), or focuses the existing tab for the same
   agent and item.

### Agents

For **This computer**, open **Settings → Agents → Configure local agents** to edit
a display name or launch command. The agent ID stays the same when you rename it.
The built-in commands are listed below.

| Agent id | Launch command | Prompt delivery |
|---|---|---|
| `claude` | `claude --dangerously-skip-permissions {prompt}` | native `--prefill` (input box, unsent) |
| `codex` | `codex --dangerously-bypass-approvals-and-sandbox {prompt}` | Prompt delivery setting |
| `opencode` | `opencode --prompt {prompt}` | Prompt delivery setting |
| `gemini` | `gemini --yolo {prompt}` | Prompt delivery setting |
| `cursor-agent` | `cursor-agent --yolo {prompt}` | Prompt delivery setting |
| `agy` | `agy --dangerously-skip-permissions {prompt}` | Prompt delivery setting |
| `pi` | `pi {prompt}` | Prompt delivery setting |

**Full access.** Like Orca's *Full access* mode, every agent with such a flag
starts without permission prompts: the flags in the table above, plus Aider
`--yes-always`, Amp `--dangerously-allow-all`, Droid `--auto high`, and Crush
`--yolo`. opencode and pi have none; Goose's is an environment variable
(`GOOSE_MODE=auto`) that a Windows launch cannot set. The agent then edits files,
runs commands, and posts to GitHub without asking, so a step a scenario asks it
to confirm first, such as pushing, rests on the agent following the prompt.
Delete the flag from an agent's command in Settings to get the prompts back. An
unedited command is saved empty, so it follows the default when a release
changes it; a profile whose agents were last saved before 0.1.4 has its old
defaults (`codex {prompt}`) upgraded on load. An edited command is kept, and so is
a flag you removed: saving agents marks them `agentsVersion: 2`, which ends the
upgrade.

**Find agents** in Settings scans the login environment for known CLIs (Claude
Code, Codex, opencode, Gemini CLI, Cursor Agent, Antigravity, pi, Aider, Amp,
Droid, Goose, and Crush) and adds the installed ones without touching the agents
you already configured. Edits, additions, and removals made while the scan runs
are preserved.

**Detection** is best-effort and asks the login environment once for all
configured commands, because the DSH app often starts with a minimal `PATH`:

- **macOS**: an interactive login zsh (`/bin/zsh -lic`, `whence -p`), so PATH
  setup in `~/.zshrc` (such as nvm) counts.
- **Linux**: the login shell from `$SHELL` when it is a POSIX-family shell,
  otherwise `/bin/sh`; bash is asked as an interactive login shell (`-lic`,
  `type -P`), so PATH setup in `~/.bashrc` (such as nvm) counts.
- On both, the probe runs without the terminal DSH may have been started
  from (in a session of its own where `setsid` exists, with job control off)
  and is stopped, with the commands its rc files started, at its time limit.
- **SSH hosts**: the host check and the launch ask the host's `$SHELL` as an
  interactive shell, then as an interactive login shell, for the PATH and
  for aliases or functions named like an agent. Each probe is stopped after
  10 seconds; a stopped probe counts for nothing, and the launch says which
  profile didn't finish and looks for agents without it. The probes run without the SSH terminal,
  in a session of their own (`setsid`, or perl's `setsid` where there is no
  `setsid`, as on macOS and the BSDs), so a bash stopped there can't keep
  the terminal from the agent; with neither, it can.
- **Windows**: PowerShell `Get-Command`, limited to applications and scripts.
  A command name with `[`, `]`, `*` or `?` is looked up literally in the same
  order instead (each `PATH` folder, the name as written when it has an
  extension, then with `.ps1` and each `PATHEXT` extension, then a name
  without an extension as written),
  because `Get-Command` reads those characters as wildcards. Windows file names
  can't hold `*` or `?`, so a name with them is *not installed*. The probe
  writes its answers as UTF-8, so a name or folder outside the console's code
  page (such as `C:\Users\O’Brien`) is found.

Only absolute paths count. An alias whose value is one absolute executable
resolves to that executable; any other alias or a shell function is reported as
unavailable (the menu says *shell alias or function — use a path*), because the
launch shell does not have your aliases. Configured binaries that are not found
are shown as *not installed* and cannot be launched.

A launch runs the detected absolute path, so the terminal starts the same
program Settings reports even when its own aliases, functions or `PATH` differ:

- **macOS and Linux**: the command's executable is replaced by the detected
  path, unless the command already names a path. The launcher also adds the
  path's directory to `PATH` when it is missing, so `#!/usr/bin/env node` shims
  (nvm) find their runtime.
- **Windows**: the command's first word is replaced by the detected path, with a
  drive letter or a UNC root. This also applies when the command names a path:
  detection checks and reports it resolved, so `\tools\claude.exe` becomes
  `C:\tools\claude.exe` on the current drive. The first word is the program
  even when it looks like `VAR=value`, because PowerShell has no such prefix:
  detection looks for a program of that name and reports the agent as not
  installed. `PATH` is not changed. Every Windows launcher runs the path as a
  PowerShell literal, so a backtick or `$(` in it is not expanded, and a
  typographic single quote (`‘ ’ ‚ ‛`, which PowerShell reads like `'`) is
  doubled like `'`; working copies, titles and launch files are written the
  same way. A
  `.cmd`/`.bat` agent runs through `cmd.exe` (a batch file needs `cmd.exe /c`),
  as it would when found by name, so static arguments in its configured command
  are parsed by `cmd.exe`. They are your own configuration, and prompts never go
  on that command line. When PowerShell 5.1 can't pass a static argument itself (an
  empty one, or one with spaces only inside quotes), the launcher passes the
  command line verbatim (`--%`), which ends at a `|` outside double quotes:
  such an argument is quoted, and one whose own quotes leave a `|` outside
  them is refused. A `.ps1` agent runs under the same execution policy as
  when found by name. Launch windows start PowerShell with
  `-ExecutionPolicy Bypass`, which sets the Process scope for that session and
  its child sessions (the paste host's nested `powershell.exe` inherits it
  through `$Env:PSExecutionPolicyPreference`), and only a Group Policy setting
  overrides that, for the bare name as well.

When detection could not run (the probe failed), the launch runs the command as
written and the terminal resolves it; the config response reports this as
`detectedAgents[id]` with `available: null` and `reason: 'probe-failed'`. On
Windows that is the only launch that does not run a detected path: any other
agent either runs by its detected path or is refused with the detection reason
(*not installed*, *not executable*).

Detection results are reused for two minutes. Before a launch runs a detected
path it checks that the file is still there; when it is gone (the agent was moved
or reinstalled), the launch detects again once and uses the fresh answer.

**Command rules.** An agent command must contain `{prompt}` exactly once,
unquoted and unescaped, after the executable word: either as its own argument
(`codex {prompt}`) or directly after a `--flag=` (`aider --message={prompt}`).
Quoted or otherwise embedded placeholders, command substitutions (`$( )`,
`${ }`, backticks), comments, and shell operators (`; & | < > ( )`) are rejected;
use a wrapper executable for complex shell setup. Quoted executable paths and
static arguments are supported, as are POSIX environment assignments before the
executable (including quoted values with spaces). Paste and clipboard launches
run the command without its `{prompt}` argument and preserve the remaining
quoting and argument spacing; on Windows, quoted paths and arguments stay single
words. Prompt text is quoted as data, but the configured command itself is
trusted code, not a sandbox.

**Invalid saved agents** (for example, written by hand into the profile) are not
dropped silently: the valid agents stay usable, the invalid ones appear in
Settings as editable rows marked invalid (fix the command or remove the row
before saving), and a scenario pinned to such an agent fails with an explanation
until it is fixed. When no saved agent is valid, the built-in presets are used
and the warning lists the rejected ones.

## Clone discovery

- Manual repository folder overrides (`repoPaths`) win; the repository name is
  matched case-insensitively. Clones, overrides and remembered SSH choices
  are kept per forge: a key without a prefix, such as `acme/app`, is a GitHub
  repository, so the same `owner/repo` on another forge never opens this
  checkout. Then the configured clone directories
  (`cloneDirs`) are searched. Without configured directories the plugin
  searches the typical folders that exist (`~/Projects`, `~/Developer`,
  `~/Documents/GitHub`, …) together with project roots detected in your home.
- Under **Launch environments**, select **This computer** and expand **Repository
  overrides** to add, edit, or remove a repository and its local folder. The
  collapsed heading shows the number of overrides. Existing mappings appear here.
  When editing overrides, enter each repository once, regardless of case: a
  GitHub repository as `owner/repo`, a GitCode one as `gitcode:owner/repo`.
- **Choose folder…** opens the native picker. If the repository field is empty,
  choosing a working copy fills it from its remotes (upstream, then origin,
  then another remote of a known forge; a GitCode remote gives a
  `gitcode:` key). You can also enter both fields by hand.
- Each saved SSH destination searches its own folders, including each folder itself
  and three levels of visible subdirectories (up to 1,500 directories per root).
  Nested directory symlinks are skipped. Discovery reads GitHub and GitCode
  fetch URLs from Git on the server and resolves literal SSH aliases of their
  hosts from the
  server's `~/.ssh/config`. Selecting **Find repositories** for a saved server needs
  non-interactive SSH authentication. Interactive launches can prompt for login.
  When several paths match, the terminal can save your choice under
  `~/.triage-desk/working-copies/` on the server and uses it only while it matches.
- **Find repositories** in Settings shows what the search finds.
- The local search goes three levels deep, with an independent 400-directory budget per
  root, and skips hidden and heavy directories. Symlinked directories are
  followed, each real directory once.
- All Git remotes that point to GitHub or GitCode (`gitcode.com`,
  `atomgit.com`) count, so a fork with `origin` and
  `upstream` serves either repository. A working copy counts once per remote,
  so a mirror with remotes on two forges serves rows from both. HTTPS, `ssh://`, and scp-style remotes
  (with or without `git@`) are recognized, as are SSH host aliases from
  `~/.ssh/config` whose `HostName` is `github.com`, `ssh.github.com`,
  `gitcode.com` or `atomgit.com`. Both
  searches read literal `Host` names from the configuration on their own machine.
  Local discovery reads literal patterns only. The remote lookup also checks
  applicable wildcard patterns when choosing a literal alias's `HostName`.
  `Match` and `Include` are outside both lookups.
- Worktrees and submodules are found when their git config can be read;
  otherwise add a `repoPaths` override.

## Configuration

The settings form writes the plugin row's `config` into the active DSH profile.
The same fields can be set manually in `cordis.patch.yml`. The first **Save**
in Settings adds an override for the plugin's row to the profile's own patch
file, `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (`DSH_HOME` defaults to
`.dsh` in your home folder on macOS, Linux and Windows):

```yaml
- id: triage-desk
  name: dsh-triage-desk
  config:
    orgs:
      - acme
    refreshSeconds: 600
    # … the other fields Settings saved
```

Turning the row off in Plugin Manager writes `disabled: true` into the same
override (or adds one if Settings has not saved yet).

Fields:

| Field | Default | Meaning |
|---|---|---|
| `orgs` | `[]` | Organizations to scan, at most 10; empty auto-detects memberships, of which the first 10 are scanned (an `orgs-truncated` warning names the cap) |
| `includePersonal` | `true` | Include the account's personal repositories as a source |
| `refreshSeconds` | `1200` | Panel auto-refresh interval, 15–3600 s (the form's **Custom…** option takes minutes, 1–60) |
| `ttlMs` | `max(refreshSeconds, 600)` s, capped at 1 h | Host snapshot cache lifetime |
| `requireGreenChecks` | `true` | List under "Ready to merge" only with green checks or no checks (pending/red are excluded). A GitCode pull request whose required pipeline hasn't passed (`ci_state_passed`) is excluded with either setting |
| `includeBotReviews` | `false` | Count reviews from bot accounts (GitHub Apps and accounts whose login names a bot, see *Bots* under [Inbox](#inbox)) as yours on the PRs your searches return. Off, a bot's review that only comments is ignored like its comments, and its approvals and requested changes count as another reviewer's. GitCode has no reviews. Comments from bot accounts are ignored with either setting |
| `agents` | installed agents | Agent list (up to 12): `{ id, label, command }`; an empty `command` on a known agent id means its current default; otherwise `command` contains exactly one unquoted `{prompt}` after the executable, as its own word or after `--flag=` (see [Agents](#agents)). Unset, the menu shows the known CLIs that are installed; editing the list in Settings saves it |
| `defaultAgent` | `dsh` | What a launch opens unless another target is picked: `dsh` (a new DSH chat) or an agent id. An agent that cannot start opens a DSH chat instead, and Settings says so. Launches the host runs (the agent tool) cannot open DSH and use the first installed agent |
| `terminal` | `auto` | Terminal for launches: `auto` or one of `terminal`, `iterm`, `ghostty`, `gnome-terminal`, `konsole`, `xfce4-terminal`, `kitty`, `alacritty`, `xterm`, `windows-terminal`, `console` (see [Choosing a terminal](#choosing-a-terminal)) |
| `promptDelivery` | `paste` | How agents without a native draft get the prompt: `paste` (typed into the input box, unsent) or `clipboard` (see [Prompt delivery](#prompt-delivery)) |
| `cloneDirs` | `[]` | Optional base directories for clone discovery, up to 8 (under *Launch environments*); empty searches the typical dirs that exist (`~/Projects`, `~/Developer`, …) plus project roots detected in your home |
| `repoPaths` | `{}` | Optional `owner/repo` → absolute clone path exceptions, up to 50, matched case-insensitively (under *Launch environments*). A key without a forge prefix is a GitHub repository |
| `scenarios` | built-in set | Named launch scenarios: `{ id, label?, scope: 'item' \| 'section', sections, prompt, agent: 'default' \| <agent id>, enabled }`; array order resolves competing templates; an empty `prompt` on a built-in scenario means its current default |
| `defaultScenario` | empty string | Task-based preselection, or an enabled row scenario ID where applicable |
| `sshServers` | `[]` | Remote destinations. Each entry has a case-sensitive OpenSSH `alias`, preferred built-in `agent` ID (empty uses the first detected agent), optional built-in `alternatives` and ordered remote `folders` (absolute or `~/…`) (up to eight). A legacy `cwd` supplies one folder |
| `ghCommand` | `gh` | Path to the GitHub CLI |
| `timeoutMs` | `30000` | Timeout of one `gh` invocation |
| `meLogins` | `[]` | Extra self logins: decide ownership, direct review requests, your activity, and recent branch authors on the items the signed-in account's searches find. PRs that involve only an alias are not found; aliases add no sources or team memberships |
| `humanLogins` | `[]` | GitHub logins that are always people, though their name or account type reads as a bot (see *Bots* under [Inbox](#inbox)): a teammate such as `bot-smith`, or a GitHub App whose comments should count as feedback. Edited in the profile only; compared without case, with or without `[bot]` |
| `teams` | `[]` | Reviewer teams, if `gh` cannot read team membership |
| `forges` | `{}` | Settings of forges other than GitHub, one block per forge ID (`forges.<id>`). GitHub's fields above stay top-level. `forges.gitcode` ([GitCode](#gitcode-atomgit)) has `orgs` (organization or nested group paths, at most 20; empty: every organization), `includePersonal` (default `true`) and, edited in the profile only, `meLogins` (other GitCode logins that count as you) and `humanLogins` (GitCode logins that are always people, though they read as bots). A save rejects a block of an unregistered forge. A save replaces only the forge block it sends: a field the block leaves out returns to its default (unlike GitHub's top-level fields, which a save sets one by one), and other forges' blocks stay. Keys a forge does not define, such as a token, are rejected; tokens are never saved here |

There is intentionally no `export const Config`: the row config is validated by
the settings endpoint and read with defaults in code, so the bundle needs no
`@deepseek-ai/*` dependency (a linked local bundle cannot resolve them).

## Uninstall and saved settings

Updating, removing and reinstalling the plugin never edit the profile's
`cordis.patch.yml`. The [saved override](#configuration), including a
`disabled: true` row, stays and applies again when the plugin is reinstalled.
While the plugin is not installed, DSH logs
`patch: entry triage-desk not found` each time it loads the profile (its offline
config dump quotes the id: `patch: entry "triage-desk" not found`); the warning
is harmless.

To start from the defaults, quit DSH and delete the whole `- id: triage-desk`
override (the line and everything indented under it) from the profile's
`cordis.patch.yml`. Deleting it also stops the warning. Leave the rows of other
plugins as they are. If it was the only entry, leave `[]` on a line of its
own: the file must stay a YAML list, and DSH does not start the profile when it
holds only comments.

This section was checked against DSH 0.2.2-rc.5; the plugin supports
`>=0.2.2-rc.2 <0.5.0-0`.

## How it works

- **Host half** (`index.js`, `host/`, `forges/`, `snapshot.js`, `classify.js`): collects a snapshot through
  the signed-in `gh` CLI. Sources are the personal account (`user:<login>`) and
  each organization (`org:<login>`). For every source one GraphQL request reads
  your team memberships and runs three searches for open pull requests in
  non-archived repositories, most recently updated first:
  `review-requested:<you>` (which also matches requests to your teams),
  `reviewed-by:<you>`, and `author:<you>`. A second query searches for issues
  assigned to you, new unassigned issues, and mentions. Each PR search reads 25
  results per page and follows up to 4 pages (100 PRs); a PR found by several
  searches is listed once.
- **Branch CI** comes from a separate repository scan without pull requests: 100
  repositories per page, newest pushed first, up to 3 pages (300 repositories)
  per source, reading each repository's default-branch checks and up to 100
  branch heads.
- **Fair scheduling**: every source gets its first request before any source
  reads a second page, so one large organization cannot use up the refresh.
- **Cache and route**: results are cached (single-flight, `ttlMs`) and served to
  the panel over `GET /triage-desk/snapshot` on the Host's own web server; the
  route is fenced with the browser-trust check.
- **Aliases**: the searches run for the signed-in account only. `meLogins`
  aliases decide ownership, review requests, and activity on the PRs those
  searches return, and `includeBotReviews` applies to the same PRs; a PR that
  involves only an alias is not found.
- **Teams**: team review requests are matched against the teams you belong to
  (`teams(userLogins:)`), not against every team in the organization. When that
  membership cannot be read (for example, without the `read:org` scope or for
  nested teams), a PR that GitHub's `review-requested:` search returned is
  attributed to the first team among its requested reviewers.
- **Client half** (`client.js`): a plain-JavaScript DSH client bundle. It
  registers the sidebar panel and the page, polls the snapshot, and renders it
  with the host theme tokens. Returning to a hidden browser tab immediately
  rechecks the snapshot through the host cache; changing the interval restarts
  the timer; relative times ("updated 3 min ago") advance every minute. After a
  failed load the panel retries after 15 s, 60 s, and 5 min (each capped by the
  refresh interval), then waits for the regular poll. A stale snapshot's banner
  shows the current failure. Delayed recovery is cancelled when the last view
  unmounts or the plugin is disposed, including when an older response arrives
  afterward. No build step, no external network calls.
- **Settings** are saved through DSH's config editor into the profile patch and
  applied to the running plugin without a restart: the `triage_desk` tool and
  the routes stay registered, so an agent calling the tool during a save is
  answered (with the settings it started under). A save that leaves the GitHub
  settings (sources, refresh interval, green checks, bot reviews) unchanged
  keeps the cached snapshot; otherwise the next read builds a new one, and if
  that first build fails the previous snapshot is served marked stale, unless
  the save changed the sources (`orgs`, `includePersonal`, `meLogins`,
  `teams`): rows read for the old sources are never served. A config
  that cannot be applied live falls back to a plugin restart. The host answers
  only after the profile write and the loader applied the config, and only then
  does the panel show **Saved** and read the snapshot: a read already running
  is followed by a fresh one, and a failed first read (a restarted plugin whose
  routes are not back yet) is retried once after 1.5 s before it is shown. A
  failed write keeps the form open with the error and the edits available for
  retry. Settings reads started before a confirmed save cannot overwrite its
  values or status. Leaving Settings with unsaved edits (Back, Cancel, or the
  gear) asks whether to discard them or keep editing.
- **Launches**: scenarios are normalized and their prompts rendered in
  `launcher.js` (pure helpers: tokens, the item list block, trimming).
  `POST /triage-desk/launch` validates the scenario and URLs, resolves the clone,
  agent, terminal, and prompt delivery on the host, and only then asks the OS to
  open the terminal. `GET /triage-desk/clones` powers **Find repositories** in
  Settings.
- **Failures**: transient network failures are retried once. A failed query
  loses only its own results and makes the snapshot partial: a source whose PR
  searches fail is reported as unavailable but still shows its issues and branch
  CI, and a failed issue search or branch scan keeps the source's pull requests.
  When GitHub times out on a query (see [large sources](#large-sources)), the
  pull searches retry lighter instead of repeating it. When a refresh cannot scan any source (network down,
  rate limit, plugin reload), the panel and the agent tool keep the previous
  snapshot, marked stale with the reason, instead of showing an empty inbox;
  without a previous snapshot the error is reported explicitly. A permission
  denial (HTTP 403) on one source does not stop the other sources; an explicit
  rate-limit error or HTTP 429 stops further requests. A cancelled agent tool
  call stops waiting but does not cancel the shared refresh.

## Large sources

When GitHub can't serve an organization in full, Triage Desk reads it in a
lighter mode instead of failing, and says so in a **Limited view** notice above
the inbox.

**When it starts.** GitHub stops a GraphQL request after about 10 seconds and
answers HTTP 502 or 504. A request that fails that way twice, or returns more
than 12 MB, switches its source to the lighter mode. A source with more than
500 new unassigned issues in the last 30 days gets the same issue and branch
limits for that refresh.

**What changes**

| | Normal | Lighter mode |
|---|---|---|
| Pull requests per list | the 100 most recently updated | 50, or 25 if GitHub still times out |
| History read per pull request | last 30 comments, 10 review threads × 5 | at 25: last 15 comments, 5 threads × 3 |
| New unassigned issues | listed | not listed; the notice gives the count |
| Branch CI | the 300 most recently pushed repositories | up to 10 repositories you work in, only branches with your login in the name (such as `users/<login>/…`) |

"Repositories you work in" are those with your open pull requests and those you
committed to or opened pull requests in during the last year. Their red default
branches are still checked.

**How long it lasts.** Until DSH restarts or the GitHub settings change. The
issue count is checked on every refresh.

**Where it shows.** Limits appear in the collapsed *Limited view* notice and do
not mark the snapshot as partial. The amber *Some data couldn't be loaded*
banner is only for requests that failed. The agent tool lists limits on a
separate `Limits:` line. Warning codes: `source-degraded`,
`new-issues-skipped`, `branch-scan-narrowed`.

## Limitations

- **Coverage per refresh**: at most 10 organizations (`orgs-truncated` warning),
  100 open PRs per search and source (`prs-truncated`; fewer for a [large
  source](#large-sources)), and 300 repositories per source for branch CI
  (`repos-truncated`). The limits keep the most recently
  updated PRs and the most recently pushed repositories, which is not a
  guarantee that older ones have no pending work.
- **Quota**: a refresh has no fixed point budget. It stops starting queries only
  when GitHub reports a rate limit or 100 or fewer points remaining; fetched
  results are kept and a `scan-budget` warning marks the snapshot partial. By
  GitHub's documented cost formula (an estimate, not a measurement) a source
  costs about 20 points in a typical refresh and about 69 when every search and
  repository page is followed; the returned costs are recorded in the snapshot
  metadata.
- **Forges**: GitHub is read by a forge adapter in `forges/github/` and
  GitCode by one in `forges/gitcode/`; each turns its answers into
  forge-neutral facts, and the section rules in `classify.js` read only those
  facts. GitCode supplies review requests, re-reviews, your pull requests'
  feedback, ready to merge, conflict and CI rows, and assigned issues and
  mentions; it shows no new issues. Rows of a self-hosted GitCode (`GC_HOST`)
  can't launch an agent yet; a group that includes one is refused with the
  reason (use **Select** to leave it out).
- **GitCode network**: requests use Node's `fetch`, which does not use
  `HTTPS_PROXY`; behind a proxy that GitCode needs, the card shows "Can't
  reach GitCode". Whether DSH's bundled Node and a corporate certificate
  authority work is to be confirmed from real use
  ([#84](https://github.com/LHCWN/dsh-triage-desk/issues/84)).
- **PR history windows**: re-review uses `viewerLatestReview` for your own last
  review, so the review window cannot hide it. Other PR history is read in
  bounded windows: the last 50 reviews, the last 30 comments, and the last 10
  review threads with their last 5 comments each (smaller for a [large
  source](#large-sources)). An @-mention counts only outside code, quoted
  lines and HTML comments. When GitHub reports more, the
  snapshot carries a `truncated-history` warning instead of silently dropping
  them. New commits are always detected: the head commit id is compared with the
  commit your latest review was attached to. A mention reads its item's last
  5 comments; it warns only when those are all from bots.
- **Terminal tabs**: Terminal on macOS has no scripting API for creating tabs, so
  it opens a new window per launch; choose iTerm2 or Ghostty for tabs and
  focus-reuse. Ghostty tabs need Ghostty 1.4 or later. Windows tabs need Windows
  Terminal 1.5 or later. Focus-reuse works with iTerm2 and Ghostty on macOS and
  with `wmctrl` or `xdotool` on Linux (X11); Windows opens another tab in the
  shared window.
- **Paste wrapper**: it needs an agent TUI that turns on bracketed paste; an
  agent that never does, or is not ready within 2 minutes, gets no paste. For
  local launches, paste the prompt from the clipboard. For SSH launches, choose
  **Copy prompt** in the panel and then paste into the remote agent. A
  folder-trust dialog is recognized by its text (the wording used by Claude
  Code, Codex, Antigravity, and Gemini CLI).
- **Windows**: PowerShell scripts are written as UTF-8 with a BOM and draft
  prompt files are read explicitly as UTF-8; a `;` in the tab title or script
  path is escaped as `\;` for Windows Terminal; double quotes in the prompt are
  escaped for PowerShell 5.1's native argument passing. `npm run smoke:windows`
  runs the draft, paste and clipboard launchers for real on Windows in CI: a
  drive-letter clone path with non-ASCII characters and `;`, draft prompts with
  quotes and a trailing backslash or with `"`, `&`, `|`, `<`, `>`, `^`,
  `%PATH%` and a line break (one intact argument to an `.exe` agent), the latter
  typed into an npm-style `.cmd` shim and into an `.exe` shim in Scoop's layout
  that starts a `.cmd`, and paste launches of an `.exe`, `.cmd` and `.ps1` agent
  started by their detected paths (the `.ps1` marked as downloaded, and run
  under the launch window's inherited `Bypass`). A `.cmd`/`.bat` agent never
  gets the prompt as an argument ([Prompt delivery](#prompt-delivery)); static
  arguments in its configured command still go through `cmd.exe` and are
  trusted configuration ([Agents](#agents)).
- **Linux launch errors**: launches observe immediate startup errors for 500 ms
  and then report success; the emulator keeps running without a lifetime
  timeout. Failures after that window are not reported.

## Development

Layout:

```
index.js     host plugin entry: wires host/ modules, routes, the agent tool
host/        host modules: snapshot cache and store, config, processes and terminals, agents, clones, launch
forges/      forge adapters: the contract (contract.js), the shared bot-name rule (bots.js), GitHub (github/: GraphQL, gh runner, facts, scan, launch and prompt texts) and GitCode (gitcode/: REST client, credential lookup, connection, facts, scan, launch, prompt texts and the agents' credential scripts)
snapshot.js  shared snapshot layer: runs an adapter, classifies its facts, builds the snapshot
settings.js  settings normalization: the forge connection's fields and the shared rules
classify.js  forge-neutral classifier: facts to inbox sections
launcher.js  launcher entry: re-exports launcher/ (agent commands, presets, scenarios and prompts, clone discovery, terminals, paste wrapper, scripts, terminal plans)
launcher/    launcher modules, pure helpers and platform scripts
client.js    client bundle: sidebar panel + page + settings form + scenario menus
locale/      Plugin Manager display metadata (en, zh)
icon.svg     plugin icon
docs/        this reference, the architecture map and shared contracts, the local dev workflow
dev/         smoke scripts and fixtures used while developing (not shipped in npm)
test/        node:test suite, the fake gh and fake GitCode API, recorded GitCode answers and pinned output (not shipped in npm)
```

Setup and the default gate:

```sh
npm install           # installs ESLint + React for the render smoke and sets .githooks
npm run check         # lint + docs links + packed-package load + node:test suite + all offline smokes
npm test              # alias for npm run check
```

Development needs Node 22 (the CI version) or later. The pre-commit hook runs `npm run check`; it is enabled by the `prepare` script
(`git config core.hooksPath .githooks`). CI (`.github/workflows/check.yml`) runs
the same command with `npm ci` on ubuntu and Windows (`check` and
`check (windows-latest)`, which include `smoke:paste`, `smoke:windows` and
`smoke:gitcode`), and runs `smoke:paste` and `smoke:gitcode` on macOS as
`paste (macos-latest)`.
Checks that need a POSIX shell, macOS, or symlink rights run only where those
exist; each such skip is commented in the smoke. Pull requests from organization members also get an automated review
from the DeepSeek review bot (`.github/workflows/deepseek-review.yml`); it reads
the diff through the GitHub API and never checks out or runs pull request code.
The local install and reload rules are in [DEV_LOCAL.md](DEV_LOCAL.md).

Checks:

- `npm run test:unit`: runs the `node:test` suite (`test/**/*.test.js`). Its
  characterization tests build snapshots from a fake `gh` with the clock pinned
  and compare them with the files in `test/pinned/`; after an intended change
  to the inbox output, `npm run test:update` rewrites those files (and removes
  ones no test pins) for review. Details:
  [architecture](ARCHITECTURE.md#verification).
- `npm run check:docs`: verifies that relative links, images and `[ref]:`
  definitions in every shipped Markdown file (both READMEs, the changelog, and
  `docs/`) resolve from the linking file's directory with exact case, and that
  `#section` anchors name a heading or `<a id>` anchor in the target file.
  Links in fenced or indented code blocks and code spans are skipped.
- `npm run smoke:client`: registers the client bundle against a fake module
  loader, checks the slot registrations, validates EN/ZH dictionary parity (key
  sets, placeholders, literal `t()` keys), and tests polling, retries, and
  visibility handling with fake timers.
- `npm run smoke:render`: renders the real `Page` and the settings screen with a
  fixture snapshot (catches components that read missing props/state and
  capability-gated controls that should be hidden), and drives settings flows,
  the minute tick, and launch-menu interactions through a deterministic hook
  runner (not a browser DOM). It also checks, in English and Chinese, that a
  GitHub-only inbox never names GitCode outside its Connections line, that
  with both forges no page text names GitHub alone, and that warnings and
  launch errors are worded from their code (the host's message for an unknown
  one).
- `npm run smoke:launcher`: checks scenario prompts and tokens, clone
  discovery and matching, terminal plans, the native draft launcher
  (`--prefill`), and the paste and clipboard launch scripts.
- `npm run smoke:routes`: exercises the host routes, fencing, clone scanning,
  native-picker routes, launch success and failure paths, the launch tool
  action with a fake subprocess layer (never opens a terminal), and GitCode's
  connection route and snapshot part with a fake `fetch` (each card state, no
  token in any response, URL, log line or argument).
- `npm run smoke:cache`: checks snapshot-cache behavior: success is cached,
  failures are retried, a forced refresh during an in-flight build is queued
  (and its failure rejects nothing unhandled),
  and the TTL can be supplied dynamically.
- `npm run smoke:snapshot`: runs the real snapshot builder and host cache
  against a fake `gh` that answers by GraphQL operation name (`ViewerSources`,
  `PullSearch`, `IssueSearch`, `PullSearchPage`, `BranchScan`) and rejects
  queries with unused or undeclared variables: section classification, search
  pagination and truncation, branch CI, quota stops, partial and failed sources,
  the previous snapshot kept as stale (also across a refresh interval save, not across a sources save), and
  a cancelled tool call not cancelling the build.
- `npm run smoke:paste`: end-to-end check of the paste wrapper against a fake
  agent (the Python pty wrapper on macOS and Linux, the ConPTY host on Windows):
  the prompt arrives as one bracketed paste with no Enter, a folder-trust dialog
  holds the paste until Enter, an agent that never stops redrawing still gets
  the paste, a 16k-character prompt reaches an agent that echoes while it reads
  (more than the terminal buffers hold) and Ctrl+C still gets through after it,
  and the agent's exit status is passed through.
- `npm run smoke:windows`: runs the generated PowerShell 5.1 launchers on
  Windows with a recording agent and checks the exact arguments and working
  directory it receives, and that each launcher removes its per-launch
  directory, and runs the agent detection probe on names and relative paths
  with `[`, `]`, `*` and `?`, each next to a file its wildcard reading would
  match; skipped on other platforms.
- `npm run smoke:gitcode`: launching from GitCode rows on the machine it runs
  on: a GitCode launch script's credential lookup under each shell and `awk`
  found (POSIX) or PowerShell 5.1 (Windows), in the host's order, never
  printing the token and starting the agent without one; and the read and
  write commands GitCode's prompts give an agent, against a local raw TCP
  server with a dummy token (the header exact, no carriage return or
  byte-order mark, the token in no process's arguments, a redirect not
  followed, a UTF-8 body byte for byte). CI also runs it on macOS.
- `npm run smoke:host`: **live, opt-in only**. Runs the host half against a fake
  Cordis context and the real `gh` CLI (requires `gh auth login`); it spends
  GitHub quota, so it is not part of `npm run check` or CI.
- `npm run smoke:host:gitcode`: **live, opt-in only**. Looks the GitCode token
  up as the host does, checks the connection as Settings does and reads the
  review requests, your pull requests, assigned issues and mentions once, then
  runs the read commands GitCode's prompts give an agent on a public pull
  request and issue and compares `refs/merge-requests/<N>/head` with
  `head.sha` (GET only). It prints the connection state, where the
  token came from and counts, never the token, the login or an email, and
  fails when the token or an email reaches the result. Not part of
  `npm run check` or CI.
- `npm run screenshots`: **opt-in**. Rewrites `docs/screenshots/inbox.png`,
  `reviews.png`, `connections.png`, `group-prompt.png`, `ssh-agents.png` and
  `launch-environments.png` by running the real client in headless Chrome
  against the invented accounts, rows, SSH host and folders in
  `dev/screenshots.mjs`; every route is answered inside the page, so no host,
  network or account is used. `CHROME` names the browser binary when none is on PATH, and
  `CHROME_NO_SANDBOX=1` starts it without its sandbox where the OS refuses
  one. Not part of `npm run check` or CI.

## Releasing (maintainers)

```sh
npm run check        # full gate; prepublishOnly runs it again on publish
npm pack --dry-run   # inspect what goes into the tarball
npm publish          # unscoped public package
```

Keep the version in `package.json` and `package-lock.json` in sync and add a
matching dated section to `CHANGELOG.md`.

A release candidate (`X.Y.Z-rc.N`) is published under the `next` dist-tag so
`latest` stays on the stable version: `npm publish --tag next`, with the GitHub
release marked as a prerelease. Testers install it with
`dsh plugin --profile <profile> add dsh-triage-desk@next` (`dsh plugin` passes
its arguments to pnpm). The stable release is a new version `X.Y.Z` published
to `latest`; then point `next` at it too
(`npm dist-tag add dsh-triage-desk@X.Y.Z next`), so `@next` is never older
than `@latest`.
The package ships the host and client halves, launch presets, locale metadata,
both READMEs, the changelog, the license, and `docs/REFERENCE.md`,
`docs/ARCHITECTURE.md`, and `docs/DEV_LOCAL.md`; development smokes and the
contributor docs (`AGENTS.md`, `CODING_STANDARDS.md`) stay out.

The GitHub release for the version (with the notes from the changelog) should
exist before the npm package is announced, so the `repository`, `homepage`, and
`bugs` links resolve. To list the plugin in the community market, open a pull
request against
[awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)
that adds one `data/plugins/<owner>__<repo>.yml` entry (category `git`); the
curated list feeds [dsh-market](https://github.com/dsh-market/dsh-market) and the
DSH Discover index. The npm mapping is picked up from the published `repository`
field. `npm pack --dry-run` is a good final check that the tarball contains both
READMEs, both locale files, and the three docs.
