# Triage Desk

[![check](https://github.com/LHCWN/dsh-triage-desk/actions/workflows/check.yml/badge.svg)](https://github.com/LHCWN/dsh-triage-desk/actions/workflows/check.yml)
[![npm version](https://img.shields.io/npm/v/dsh-triage-desk.svg)](https://www.npmjs.com/package/dsh-triage-desk)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[![Listed on DSH 1024Store](https://img.shields.io/badge/DSH_1024Store-listed-0969da.svg)](https://deepseek1024.com/plugins/LHCWN/dsh-triage-desk)
[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/lhcwn/dsh-triage-desk)
[![Open Plugin Market](https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.org%2Fbadge%2Fdsh-triage-desk.json%3Flang%3Den)](https://dshopen.org/plugins/dsh-triage-desk/)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com/p/LHCWN/dsh-triage-desk/)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH)
plugin that answers one question every morning: **what needs me right now?** It
turns GitHub and GitCode activity into a single inbox panel: reviews
waiting on you, your merge-ready PRs, threads that need an answer, failing CI,
and new or assigned issues. Copy a scenario prompt or open it as a draft in
DSH, a local agent or a named SSH host. Use it with GitHub, with GitCode, or
with both: the inbox reads GitHub through the signed-in local CLI and GitCode
through its API with a token you add.

<img src="docs/screenshots/inbox.png" width="900" alt="The triage inbox with a GitHub and a GitCode source: review requests, re-reviews, feedback, merge-ready pull requests, a mention and failing CI, each row marked GH or GC">

[简体中文](README.zh.md) · [Reference](docs/REFERENCE.md) · [Architecture](docs/ARCHITECTURE.md) · [Changelog](CHANGELOG.md)

## What it shows

- **Reviews** shows whose turn it is on a PR. **Awaiting my review** lists direct or team requests for PRs you have yet to review. **Awaiting my re-review** offers a pass over changes and replies since your review when the author re-requests you (even on the same commit), pushes new commits, or replies to you. A pending team request follows the PR into re-review after new commits. **Feedback on my PRs** lists comments and requested changes on your PRs, including drafts; comments from bots (GitHub Apps, and on both forges accounts whose login has `bot` or `robot` as a word, such as `ci-bot`, but not `abbott`) don't count, nor do a bot's reviews that only comment, unless *Count bot reviews as mine* is on. A login you list in `meLogins`, such as your agent's bot account, is always you, even one that looks like a bot. A person whose login reads as a bot, such as `bot-smith`, counts as a person once you list the login in `humanLogins` ([reference](docs/REFERENCE.md#configuration)). Open the PR from its title or use the agent button to draft a reply. Requested changes also link to the changed files.
- **Ready to merge** lists your mergeable PRs that have approval or need none. By default, checks must pass or be absent. A PR with failing checks appears under *CI is failing*. Once its checks pass, it enters *Ready to merge* on the next refresh if otherwise eligible.
- **Needs your action**: merge conflicts, assigned issues, and unanswered mentions. A bot's comment after your reply doesn't bring a mention back unless it @-mentions you.
- **CI is failing** shows red checks on your PRs, on default branches you maintain, and on branches whose latest commit you authored in the last week. A GitHub default branch shows *scheduled run failed* when GitHub lists all checks on the head commit and every failure comes from a scheduled workflow. Mixed or incomplete results keep the *red branch* label.
- **New in your repositories**: unassigned issues from the last 30 days, kept out of the attention counter.
- **Snooze**: per row, per section, or a selection, until new activity, tomorrow, or next week.
- **Launch scenarios**: editable prompts for individual rows or groups. After you upgrade and restart the DSH host, saved scenarios for **Needs your action** also apply to **Feedback on my PRs**. You can edit either binding in Settings.
- **Agent tool**: `triage_desk` gives a DSH agent the same snapshot and can open a terminal on request.
- **Sources and languages**: personal repositories plus up to 10 organizations; the panel, including its warnings and launch errors, follows the DSH language (English or Chinese).
- **Large organizations**: organizations as big as `llvm` load in a lighter mode instead of failing ([details](docs/REFERENCE.md#large-sources)).
- **GitCode (AtomGit)**, alone or next to GitHub: review requests from GitCode appear under **Awaiting my review**, those you accepted that got new commits or a reply from the author since under **Awaiting my re-review**, your own GitCode pull requests under **Feedback on my PRs**, **Ready to merge**, **Needs your action** (merge conflicts) and **CI is failing**, and issues assigned to you and unread mentions under **Needs your action**. Agents launch from GitCode rows too ([setup](#gitcode-atomgit)).

<img src="docs/screenshots/reviews.png" width="900" alt="Reviews tab with GitHub and GitCode rows: review requests, re-reviews after new commits or a re-request, and feedback on my own pull requests">

The count next to *Triage* is what needs you; hover or focus it to see what it
leaves out.

Each feature is described in full in the [reference](docs/REFERENCE.md#inbox).

## Requirements

- DeepSeek Harness `0.2.2-rc.2` through `0.4.x`, including `0.4.0-rc.1`.
- An account on **GitHub**, on **GitCode (AtomGit)**, or on both. Connect
  either one or both under Settings → **Connections**; the inbox and its
  wording follow what you connected. GitLab, Bitbucket, Gitea, and other code
  hosts are not supported.
  - **GitHub**: the GitHub CLI installed and signed in (`gh auth login`).
    Private repositories need the `repo` scope that `gh auth login` normally
    grants. Settings shows the connection and has a **Sign in to GitHub**
    button.
  - **GitCode**: a personal access token with read-only access
    ([three steps](#gitcode-atomgit)). It needs no `gh`: with only GitCode
    connected, GitHub is left out without a warning.
- Optional, for typing prompts into agents other than Claude Code: Python 3 on
  macOS and Linux, Windows 10 version 1809 or later on Windows (see
  [prompt delivery](docs/REFERENCE.md#prompt-delivery)).

## Install

Triage Desk is a DSH **bundle**: DSH installs it into a profile and loads it as a
plugin. There is no build step.

### From npm

```sh
dsh plugin --profile <profile> add dsh-triage-desk
```

Use `web` for `<profile>` if you run `dsh web`. In the Desktop app, open
**Plugins → Add plugin** and enter `dsh-triage-desk`.
Restart DSH, refresh the page, and open the **Triage** entry in the
sidebar. The first run auto-detects your organizations; the gear in the header
changes them.

DSH 0.4.x requires Triage Desk 0.3.1 or later. If Triage
or Settings shows **HTTP 400** on DSH 0.2.3 or 0.3.x, upgrade Triage Desk to
0.3.0 or later.

To update in Desktop, remove and reinstall Triage Desk in **Plugins**. For
`dsh web`, run the command below. Then restart DSH and refresh the page.

```sh
dsh plugin --profile <profile> add dsh-triage-desk@latest
```

Removing the plugin (`dsh plugin --profile <profile> remove dsh-triage-desk`,
or **Remove** in Plugin Manager) keeps your saved settings in the profile, and
a reinstall picks them up again. To start from the defaults, see
[uninstall and saved settings](docs/REFERENCE.md#uninstall-and-saved-settings).

### From a local checkout (development)

1. Clone the repository.
2. In DSH open **Plugins → Add plugin** and pick the repository directory, or run
   `dsh plugin --profile <profile> add ./dsh-triage-desk` from its parent folder.
3. Open the **Triage** entry in the sidebar.

After editing the host half, quit and reopen DSH, then refresh the page; see
[local development](docs/DEV_LOCAL.md) for the reload rules.

## Launching agents

Open the terminal button on a row or section. The **Prompt** field contains the
configured template filled in for this task. First reviews, re-reviews and issues
use their respective templates. Change reusable instructions in **Settings →
Agents → Prompt templates**. You can edit the draft for this launch without changing its template.
The built-in templates name no tools: on a GitHub row an unedited one becomes
GitHub's own text with `gh` commands, on a GitCode row GitCode's. An edited
template, or a group that mixes forges, gets a short note on each forge's tools;
on a GitHub row, a template that is only the link gets none.
Choose the local computer or an SSH host, then an agent. Switching machines keeps
your edits. **Open** delivers the draft without sending it. **Copy prompt** copies
your edited text and the row's **Copy link** copies the URL. An inbox refresh keeps
your open draft and its original items. Reopen the editor to use the updated list.

Choose **Terminal** in the **Agent** list to open a shell on **This computer** or
the selected SSH host. A single-repository task opens in its working copy when
available. The shell opens with an empty command line and preserves your
clipboard. Switching back to an agent before opening restores your edited draft.

If no local working copy matches or a group spans repositories, local shells
and agents open in the workspace. On DSH 0.4 they use the main folder of the
workspace's default environment.

<img src="docs/screenshots/group-prompt.png" width="400" alt="Codex on This computer with an editable prompt to draft replies to feedback on two PRs">

Opening the first-review group includes its visible first reviews, even in **All**.
Re-reviews have their own action. Their group prompt gives the reason for each
PR and directs the agent to read author replies even when the diff is empty.
In **Feedback on my PRs**, use the terminal button on a row to draft a reply for
one PR, or the button in the group heading to prepare replies for several PRs.
The count follows your source filter and search, skips snoozed items and counts
each PR once. Rows marked **Optional review** are excluded by default. When a
PR has new commits since your review, another reviewer's approval must cover
the current head for the re-review to be optional. To pick
individual PRs, including optional ones, click **Select**, check the rows you
want, then open that group's terminal button. Its count shows how many you
picked in that group. If the prompt size limit drops any items, the draft and
notification show how many fit. If even the first item exceeds the limit, the
panel shows an error before opening a draft. Each terminal batch opens a fresh
tab or window. If the included PRs all belong to one repository, the launcher
looks for a matching working copy, locally or on the selected SSH server.

Once you send it, the review scenarios post one GitHub review of inline comments
tagged `[P1]`–`[P3]` on the head commit they reviewed, and never approve. On a
GitCode row they post single comments instead, since GitCode has no batched
review, starting with a summary that names the commit they reviewed. The fix and reply scenarios wait for your
OK before pushing or posting; triage only reports back. None of them add AI
attribution.

**GitHub settings.** Expand **GitHub** for the connection, organizations and personal
repositories; its organizations hint names only GitHub's sources. The refresh
interval and PR rules are under **Inbox**. A connected account starts collapsed
and shows its login in the heading. If a connection check fails, the heading shows
the error. Expand GitHub to retry. When sign-in is needed, GitHub starts expanded.

**Run on.** In **Settings → Agents**, below GitHub, choose **This computer** or an
SSH host. The same list is available when opening a draft, and the draft
remembers the machine and agent each row or group heading was last launched
with, in this browser's local storage. The list includes saved
destinations and named hosts from `~/.ssh/config`. Selecting a host checks its
installed agents. Use **Scan again** after installing an agent, or **Retry** if
the connection fails. Hosts requiring interactive SSH login also allow a manual
agent choice. **Add SSH host…** lets you enter an alias manually.
Triage Desk keeps the spelling and case of each alias. **Rename saved host…**
moves its agent preferences and repository folders to the new alias in Triage Desk.
If a scan finds no agents, you can still reset a saved default to **Automatic**.

Each machine has its own default agent. Viewing a host in Settings only changes
which preferences you edit. Prompt templates are shared across machines. For a
template with an existing local agent override, **Use machine default** clears it.

<img src="docs/screenshots/ssh-agents.png" width="680" alt="Agent settings for an SSH host with five detected agents, Claude Code selected as the default, and a GitCode token found on the host">

For a local repository with several working copies, open **Launch environments**,
select **This computer**, and expand **Repository overrides**. Add the repository
and the local folder to use. Choosing a Git working copy with **Repository**
empty fills in its repository: `owner/repo` for GitHub, `gitcode:owner/repo`
for GitCode. Save one folder per repository. For example,
`Acme/App` and `acme/app` refer to the same repository. The collapsed section
shows the number of overrides.

Under **Launch environments → Repository folders on**, select a host and enter one
folder per line, such as `~/projects` or `/srv/git`. Home paths resolve on the
server. Save the folders and use **Find repositories** to inspect its working copies.

At launch, Git remotes identify the working copy, including forks with an
`upstream` remote. When several copies match, choose one and optionally remember
it. When none match, the terminal asks for a folder and shows the path Enter
will accept. An unavailable agent prompts for recovery in the same session.
Opening an ordinary shell requires your choice.

A failed connection offers a retry in the same terminal with the same draft.
If you leave before the agent starts, the launcher tries to delete its private
staging file over SSH. If the server is unreachable or requires another
password prompt, the terminal prints the filename so you can remove it after
reconnecting. A force-closed launcher can also leave a staging file named
`.triage-desk-<uuid>.sh` in your remote home directory.

The local machine needs OpenSSH. The server needs a POSIX shell, a writable home
directory and Git for repository discovery. The probe and launcher read the PATH from your interactive shell. A shell profile that takes longer than 10 seconds is stopped, and agents are then looked for without it. Claude Code uses its native
`--prefill` flag, which puts the prompt in its command-line arguments. On a
shared server, users who can inspect that process can read the draft. To keep
it out of the process list, open Claude yourself and use **Copy prompt**.
Other remote agents need Python 3 and bracketed paste support. If an agent
doesn’t accept the draft within two minutes, choose **Copy prompt** in the panel
and then paste into the remote agent. Time spent at a recognized folder-trust dialog is excluded.
Remote agents start with their own default permissions. You can use **Copy prompt**
with any agent, including in an SSH session you already have open.

<img src="docs/screenshots/launch-environments.png" width="680" alt="Launch environments with Ghostty, automatic prompt entry, and a local repository search folder selected">

**Terminals.** Settings → *Launch environments* → **Open agents in** offers
*Automatic* or one of this platform's terminals; terminals that are not installed
are shown disabled.

| Platform | Terminals | Automatic |
|---|---|---|
| macOS | Terminal, iTerm2, Ghostty | iTerm2 when installed, otherwise Terminal |
| Linux | GNOME Terminal, Konsole, Xfce Terminal, Ghostty, kitty, Alacritty, xterm | `$TERMINAL`, then the first installed emulator |
| Windows | Windows Terminal, PowerShell window | Windows Terminal when installed |

iTerm2, Ghostty (macOS), GNOME Terminal, Konsole, Xfce Terminal, and Windows
Terminal open a fresh tab for each draft; the others open a window per launch. A saved terminal that
is not installed falls back to Automatic. The toast reports this for both local
and SSH launches.

**Prompt delivery.** Claude Code opens with the prompt as its native
`--prefill` draft. On Windows that needs Claude Code as an `.exe`: an npm
install (a `.cmd` shim) is handled like the other agents, because `cmd.exe`
would not pass the prompt intact. So is an `.exe` shim from Scoop, bun,
Chocolatey, Volta, mise or proto, which can start a `.cmd`
([prompt delivery](docs/REFERENCE.md#prompt-delivery)). For every other agent,
**Settings → Launch environments → Prompt delivery** offers these options.

- **Type into the agent** (default, recommended): a small paste wrapper waits
  until the agent's input box is ready, then pastes the prompt into it without
  pressing Enter. Needs Python 3 on macOS (`xcode-select --install`) and Linux,
  or Windows 10 1809 or later; without it, launches use the clipboard and
  Settings and the toast say how to fix it. For a local launch that times out,
  paste the prompt from the clipboard.
- **Copy to clipboard**: the agent opens empty and you paste the prompt
  (⌘V on macOS, Ctrl+Shift+V in Linux terminals, Ctrl+V on Windows).

The toast names the agent and the terminal, for example *Codex opened in Ghostty
(/path): the prompt will appear in its input box, not sent — review it and press
Enter*.

**Agents.** By default a launch opens a new DSH chat with the prompt, and the
menu lists the coding agents installed on this machine: Claude Code, Codex,
opencode, Gemini CLI, Cursor Agent, Antigravity (`agy`), pi, Aider, Amp, Droid,
Goose, and Crush. Pick another default in Settings, or add your own command. A
command must contain `{prompt}` exactly once, unquoted, as its own argument or
right after a `--flag=`.

Local agents start in **full access**, as Orca's default does: each built-in command
carries the agent's own flag for skipping permission prompts, such as
`codex --dangerously-bypass-approvals-and-sandbox` or
`agy --dangerously-skip-permissions`. A step a scenario asks the agent to
confirm first, such as pushing, then rests on the agent following its prompt. To
get the permission prompts back, remove the flag from the agent's command in
Settings ([flags per agent](docs/REFERENCE.md#agents)).

Details: [terminal launcher reference](docs/REFERENCE.md#terminal-launcher).

## GitCode (AtomGit)

gitcode.com and atomgit.com are one platform. Connecting it adds its review
requests to **Awaiting my review**, the requests you accepted that got new
commits or a reply from the author since to **Awaiting my re-review**, and
your own open GitCode pull requests to
**Feedback on my PRs** (comments after your last one, replies inside
discussion threads included), **Ready to merge**
(every merge gate GitCode reports passes), **Needs your action** (merge
conflicts) and **CI is failing** (the GitCode Actions runs of the head
commit). Open issues assigned to you, and mentions from the last 30 days that
are still unread on GitCode, go to **Needs your action**. An issue marked
"done" in a project's workflow but not closed stays listed, because GitCode's
list of assigned issues doesn't include the workflow state; snooze it. A GitCode mention
stays unread until you open it from GitCode's notifications (opening the
issue or pull request page doesn't mark it read), as its reason says on
hover; snooze one you answered elsewhere. GitHub keeps working as before, and a GitHub-only setup shows
nothing new apart from a collapsed GitCode line in Settings. GitCode also
works on its own: when `gh` isn't installed or was never signed in, GitHub
counts as not connected, the inbox shows GitCode alone and nothing warns
about GitHub. New issues come
from GitHub only for now, CI that an external bot reports only through
labels or comments isn't read, and GitCode requests don't go through
`HTTPS_PROXY`. GitCode keeps no list of reviews, so a
re-review comes from its log of pushes and acceptances and from the comments.
When the author pushes, GitCode resets your acceptance; the request then
goes to **Awaiting my re-review** with the new commits as its reason, as a
GitHub pull request does. A reset without new commits (such as a new target
branch) sends it back to **Awaiting my review**. Authors usually answer with
a new comment rather than inside your thread, so a comment of theirs after
your acceptance or your last comment counts as a reply unless it @-mentions
someone else. GitCode lists requests to test in none of its pull
request lists, so they are found through your GitCode pull request
notifications: a request to test shows up while its notification is less
than 30 days old.

Settings → **Connections** → **GitCode (AtomGit)** walks you through the
same three steps:

1. **Create a token on GitCode.** On the
   [token page](https://atomgit.com/setting/token-classic), under **Select
   scopes**, set these to **Read-only** and leave everything else Forbidden:
   - **Users** (`read_user`);
   - **Organizations** (`read_groups`);
   - under **Repositories**: **PR** (`read_pr`), **Issue** (`read_issue`),
     **Notes** (`read_note`, comments and logs) and **Action** (CI runs).

   Mentions need nothing more. GitCode's refusal of a pipeline read names no
   scope, so it isn't confirmed that Action set to Read-only covers it: if
   the inbox warns that it can't read GitCode Actions runs, give **Action**
   more access on the token page.
2. **Add it to your shell profile**, such as `~/.zshrc`:
   `export GITCODE_TOKEN=<token>`. DSH finds it even when started from the
   dock or start menu. On Windows, run `setx GITCODE_TOKEN "<token>"`.
3. Press **Check again**. No restart is needed.

<img src="docs/screenshots/connections.png" width="680" alt="Settings, Connections: the GitHub card with its account in the header, and the GitCode (AtomGit) card not connected yet, with its status, the three numbered steps and the folded details">

The card's header always shows the status: not connected, connected (with
the account), a missing permission, a rejected or expired token, a rate
limit, an unreachable GitCode, and the host of a self-hosted GitCode. A
broken connection opens the card and says what to do; a missing permission
is named as the token page names it. With a self-hosted GitCode (`GC_HOST`),
the header names that host, and instead of the steps above the card says
self-hosted GitCode isn't fully supported yet: the token variables don't
count there, only a `gc` login to that host does. A `GC_HOST` that isn't a
host name (such as `localhost:8080`) is named as such.

**Other ways to connect and details**, folded at the bottom of the card:

- instead of a variable, sign in with the [`gc` CLI](https://gitcode.com/atomgit-cli/cli):
  `gc auth login` (on Windows `gitcode auth login`, since `gc` is
  PowerShell's `Get-Content` alias);
- `GC_TOKEN` and `ATOMGIT_TOKEN` work too. The variables are checked in the
  order `GC_TOKEN`, `GITCODE_TOKEN`, `ATOMGIT_TOKEN`, as the `gc` CLI does,
  so the inbox and `gc` use the same account; the card shows which one was
  used;
- the token stays on your computer: DSH never saves it, and it is sent only
  to the GitCode API;
- what GitCode adds to each section, listed from the sections the GitCode
  adapter fills.

Once connected, the steps fold away: the card shows where the token came
from with **Check again**, an organization filter (none checked means every
organization) and the personal repositories toggle. GitCode
has no bot flag, so bots are recognised by their login, as on GitHub, or by
a display name ending in `（机器人）`, and slash commands
such as `/retest` are neither feedback nor a reply. With
sources of both forges, source chips read "GitCode · cann" and rows show a small
forge mark.

**Agents on GitCode rows.** GitCode rows launch agents, terminals and DSH chats
like GitHub's, and a group may mix both forges. The built-in templates have a
GitCode version that calls the GitCode API with `curl` and uses plain `git`, so
no GitCode CLI is needed while a token is set. Review templates post single
comments and never approve, mark tests passed, resolve discussions or merge. The token never passes
through DSH: the launch script looks it up on the machine the agent runs on
(this computer, or the SSH host with its own token), in the same order as
above, and gives it to the agent as `GITCODE_TOKEN`. Without one it says so
and still starts the agent. To post comments, that token needs write access to pull requests and issues. The agent passes the token to `curl` on stdin,
never as a command argument. In a DSH chat or a copied prompt the agent uses
`GITCODE_TOKEN` or `GC_TOKEN` from its own environment, and otherwise calls
the API through `gc api` (`gitcode api` on Windows), so it never reads the
`gc` login file. Selecting an SSH host for a GitCode row tells whether that
host has a token. Commands use PowerShell syntax for agents on a local Windows
computer and POSIX syntax everywhere else, including SSH hosts. Rows of a self-hosted
GitCode (`GC_HOST`) can't launch agents yet: their launch button is disabled
and says why, and a group launch leaves them out. Details and limits:
[reference](docs/REFERENCE.md#gitcode-atomgit).

## Settings

The gear in the panel header opens Settings. **Connections** has one card
for GitHub and one for GitCode, each with its account and its sources;
**Inbox** below them has what both share: the refresh interval and the pull
request rules. A save usually applies to the
running plugin without restarting it, so the `triage_desk` tool stays
available while you save. Saving the PR rules (`requireGreenChecks`,
`includeBotReviews`) sorts the last GitHub and GitCode reads again without a new request;
saving sources, `gh` settings, or a refresh interval that changes the cache
time (the interval, at least 10 minutes) reads GitHub again. If the read
after a sources change fails, the panel shows the error rather than rows read
for the old sources. The most used fields:

| Field | Default | Meaning |
|---|---|---|
| `orgs` | `[]` | Organizations to scan (at most 10); empty auto-detects them |
| `includePersonal` | `true` | Include your personal repositories |
| `forges` | `{}` | Settings of other forges, one block per forge (`forges.<id>`); GitHub's fields stay top-level. `forges.gitcode`: `orgs` (GitCode organizations to include; empty: all) and `includePersonal` (default `true`). Never a token |
| `refreshSeconds` | `1200` | Auto-refresh interval, 15–3600 s |
| `requireGreenChecks` | `true` | Turn off to allow otherwise eligible PRs with pending or failing checks in *Ready to merge*. PRs GitHub marks `BLOCKED`, and GitCode PRs whose required pipeline hasn't passed, are excluded with either setting. |
| `defaultAgent` | `dsh` | Default for **This computer**. Choose `dsh` for a new DSH chat or a local agent ID. Each SSH host has its own preference. |
| `defaultScenario` | empty | Choose by task, or save an applicable row scenario ID |
| `sshServers` | `[]` | SSH alias, preferred `agent`, optional `alternatives` and ordered remote `folders` (absolute or `~/…`). An existing `cwd` is read as one folder. |
| `terminal` | `auto` | Terminal for launches: `auto` or a terminal id |
| `promptDelivery` | `paste` | `paste` (type into the agent) or `clipboard` |

All fields, including agents, scenarios, and clone search, are in the
[configuration reference](docs/REFERENCE.md#configuration).

## Development

```sh
npm install     # dev dependencies and the pre-commit hook
npm run check   # lint, docs links, the node:test suite, and all offline smokes
```

`npm run smoke:host` is a live check against GitHub that spends quota, and
`npm run smoke:host:gitcode` one against GitCode (GET only, needs a token), so
neither is part of `npm run check`. Smokes, layout, and releasing:
[reference](docs/REFERENCE.md#development); module map:
[architecture](docs/ARCHITECTURE.md).

## License

[MIT](LICENSE)
