/*
 * Triage Desk — Client half.
 *
 * A global sidebar panel ("Triage") plus its page in the keyed `main` slot.
 * The page renders the triage inbox of the connected forges (GitHub, and
 * GitCode with a token); data comes from this bundle's Host half over the
 * same-origin exact route `/triage-desk/snapshot` (the same snapshot backs the
 * `triage_desk` tool).
 *
 * Plain JavaScript, no build step: loaded as a classic same-origin script by the
 * DSH client module system. Only `react` is required from the platform seed table.
 */
window.__ModuleLoader__.load({
  id: 'dsh-triage-desk',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useLayoutEffect, useRef, useMemo, useId } = React

    const PACKAGE_ID = 'dsh-triage-desk'
    const NS = 'triage-desk'
    const PANEL_ID = 'triage-desk'
    const SNAPSHOT_URL = '/triage-desk/snapshot'
    const CONFIG_URL = '/triage-desk/config'
    const AUTH_URL = '/triage-desk/auth'
    const AUTH_LOGIN_URL = '/triage-desk/auth/login'
    const GITCODE_CONNECTION_URL = '/triage-desk/connections/gitcode'
    /** GitCode's official guide to tokens and how the API takes them. */
    const GITCODE_TOKEN_DOC_URL = 'https://atomgit-api-doc.atomgit.com/en/guide/2.auth.html'
    /** GitCode's page for creating a personal access token, as its guide links it. */
    const GITCODE_TOKEN_PAGE_URL = 'https://atomgit.com/setting/token-classic'
    /**
     * What the inbox needs set to Read-only under "Select scopes" on GitCode's
     * token page, in its order: each section and item in the page's English
     * labels (its Chinese ones aren't known, so both languages show these),
     * with the scope a 403 names (`forges/gitcode/api.js`). Action, which CI
     * runs need, is named by no 403. The card's setup step lists them all, and
     * a missing scope is named the same way; any other scope is shown as
     * GitCode spells it.
     */
    const GITCODE_TOKEN_SCOPES = [
      { section: 'Users', scope: 'read_user' },
      { section: 'Organizations', scope: 'read_groups' },
      { section: 'Repositories', item: 'PR', scope: 'read_pr' },
      { section: 'Repositories', item: 'Issue', scope: 'read_issue' },
      { section: 'Repositories', item: 'Notes', scope: 'read_note' },
      { section: 'Repositories', item: 'Action', scope: null },
    ]
    /** A token page entry as the card names it: `Users`, `Repositories → PR`. */
    const tokenScopeName = ({ section, item }) => (item ? section + ' → ' + item : section)
    /** Step 1's list: `Users; Organizations; Repositories → PR, Issue, Notes, Action`. */
    const GITCODE_TOKEN_SCOPE_LIST = [...new Set(GITCODE_TOKEN_SCOPES.map(({ section }) => section))].map((section) => {
      const items = GITCODE_TOKEN_SCOPES.filter((entry) => entry.section === section && entry.item).map(({ item }) => item)
      return items.length > 0 ? section + ' → ' + items.join(', ') : section
    }).join('; ')
    /** The card warns this long before the token expires. */
    const GITCODE_EXPIRY_WARNING_MS = 14 * 24 * 3600 * 1000
    const LAUNCH_URL = '/triage-desk/launch'
    const PROMPT_URL = '/triage-desk/prompt'
    const CLONES_URL = '/triage-desk/clones'
    const AGENTS_FIND_URL = '/triage-desk/agents/find'
    const REVIEW_SECTIONS = ['review', 'rereview', 'feedback']
    const OTHER_SECTIONS = ['merge', 'respond', 'ci', 'issues']
    const SECTION_ORDER = [...REVIEW_SECTIONS, ...OTHER_SECTIONS]
    const REFRESH_PRESETS = [60, 300, 600, 1200, 1800, 3600]
    const MAX_SCENARIO_LABEL = 60
    const MAX_SCENARIO_TEMPLATE = 4000
    const SCENARIO_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/
    // Snapshot failure backoff; each step is capped by the poll interval.
    const ERROR_RETRY_SECONDS = [15, 60, 300]
    // Restart window before a 202 (older host) save is read back.
    const APPLY_CONFIRM_MS = 5000
    const APPLY_CONFIRM_ATTEMPTS = 2
    // A save that fell back to a restart leaves the routes briefly missing:
    // the first snapshot read after it gets one quiet retry this much later.
    const SAVE_RELOAD_RETRY_MS = 1500
    const MINUTE_MS = 60_000
    const SAVE_STATUSES = ['saving', 'applying', 'saved']

    // Set in apply(): lets both slot components reach the one store even if a
    // registration option is not propagated to a factory-rendered child.
    const runtime = { store: null }
    let agentRowSeq = 0
    function newAgentRowKey() {
      agentRowSeq += 1
      return 'agent-row-' + agentRowSeq
    }

    /* ------------------------------------------------------------------ i18n */

    const EN = {
      'panel.label': 'Triage',
      'page.title': 'Triage',
      'page.subtitle': 'GitHub triage',
      'page.subtitleForges': '{forges} triage',
      'page.subtitleAny': 'Triage inbox',
      'page.forgeList': '{first} and {last}',
      'page.listSep': ', ',
      'page.sources': 'Sources: {list}',
      'page.updated': 'updated {time}',
      'page.updatedAgo': '{age} ago',
      'page.never': 'not loaded yet',
      'page.refresh': 'Refresh data',
      'page.search': 'Find a PR, repository, or author',
      'page.searchClear': 'Clear search',
      'page.filterAll': 'All',
      'page.footer': 'Source: GitHub through the gh CLI · refreshes every {sec}s',
      'page.footerForges': 'Sources: {forges} · refreshes every {sec}s',
      'page.footerAny': 'Refreshes every {sec}s',
      'page.footerRate': ' · API calls left: {n}',
      'page.footerRateForges': ' · API calls left: {list}',
      'page.footerRateForge': '{forge} {n}',
      'page.loading': 'Reading the inbox…',
      'page.error': 'Could not read data from GitHub',
      'page.errorForges': 'Could not read data from {forges}',
      'page.errorAny': 'Could not load the inbox',
      'page.retry': 'Retry',
      'page.empty': 'Nothing needs your attention',
      'page.emptyHint': 'Close the panel and get back to work.',
      'page.filtered': 'Nothing in this section',
      'page.filteredHint': 'Try another section or clear the search.',
      'page.reset': 'Clear filter',
      'page.copy': 'Copy link',
      'page.copied': 'Link copied',
      'snooze.locale': 'en',
      'snooze.button': 'Snooze',
      'snooze.menu': 'Snooze',
      'snooze.activity': 'Until new activity',
      'snooze.activityHint': 'Returns when something changes',
      'snooze.tomorrowOption': 'Until tomorrow',
      'snooze.nextWeekOption': 'Until next week',
      'snooze.note': 'Any new activity brings it back sooner.',
      'snooze.today': 'Today, {time}',
      'snooze.tomorrow': 'Tomorrow, {time}',
      'snooze.on': '{day}, {time}',
      'snooze.toastActivity': 'Snoozed until new activity',
      'snooze.toastUntil': 'Snoozed until {when}',
      'snooze.undo': 'Undo',
      'snooze.unsnooze': 'Unsnooze',
      'snooze.chip': 'Snoozed',
      'snooze.returnsActivity': 'returns on new activity',
      'snooze.returnsAt': 'returns {when}',
      'snooze.menuMany': 'Snooze {n} items',
      'snooze.section': 'Snooze all ({n})',
      'snooze.unsnoozeAll': 'Unsnooze all ({n})',
      'snooze.toastManyActivity': 'Snoozed {n} items until new activity',
      'snooze.toastManyUntil': 'Snoozed {n} items until {when}',
      'snooze.toastUnsnoozed': 'Unsnoozed',
      'snooze.toastUnsnoozedMany': 'Unsnoozed {n} items',
      'select.row': 'Select “{title}”',
      'select.count': '{n} selected',
      'select.enter': 'Select',
      'select.done': 'Done',
      'select.hint': 'Select items to snooze or run a group scenario',
      'select.hintUnsnooze': 'Select items to unsnooze',
      'select.all': 'Select all',
      'select.none': 'Deselect all',
      'select.section': 'Select all in “{section}”',
      'select.bar': 'Selected items',
      'page.copyFailed': 'Copy failed — check clipboard access',
      'page.collapse': 'Collapse section',
      'page.expand': 'Expand section',
      'page.stale': 'Showing the snapshot from {time}: the last refresh failed.',
      'page.partial': 'Some data couldn’t be loaded',
      'count.title': '{n} need your action',
      'count.titleOne': '1 needs your action',
      'count.once': 'A pull request in several sections counts once.',
      'count.excluded': 'Not counted: {list}',
      'count.issues': '{n} new issues',
      'count.issuesOne': '1 new issue',
      'count.optional': '{n} optional reviews',
      'count.optionalOne': '1 optional review',
      'count.snoozed': '{n} snoozed',
      'page.partialMore': '+{n} more',
      'limits.title': 'Limited view of {sources}',
      'limits.titleGeneral': 'Some lists are shortened',
      'limits.leadLarge': '{sources} is too large to load in full, so Triage Desk reads a lighter version.',
      'limits.leadLargeMany': '{sources} are too large to load in full, so Triage Desk reads a lighter version.',
      'limits.lead': 'Some lists are longer than one refresh reads, so only the most recent part is shown.',
      'limits.show': 'What’s limited',
      'limits.hide': 'Hide',
      'limits.learnMore': 'How large organizations work',
      'limit.sourceDegraded': 'Pull requests: the {max} most recently updated in each list',
      'limit.prsTruncated': '{list}: the {read} most recently updated of {total}',
      'limit.prsTruncatedRecent': '{list}: the {read} most recently updated',
      'limit.notifiedDeferred': 'Pull request notifications: the {read} newest of {total} checked; the rest are checked on the next refresh',
      'limit.list.reviewRequested': 'Review requests',
      'limit.list.reviewedBy': 'Pull requests you reviewed',
      'limit.list.authored': 'Your pull requests',
      'limit.list.assignedIssues': 'Issues assigned to you',
      'limit.list.mentions': 'Mentions',
      'limit.list.notified': 'Pull request notifications',
      'limit.branchNarrowed': 'Branch CI: only branches with “{login}” in the name, in the {n} repositories you work in',
      'limit.branchNarrowedOne': 'Branch CI: only branches with “{login}” in the name, in the one repository you work in',
      'limit.branchNarrowedSome': 'Branch CI: only branches with “{login}” in the name, in {scanned} of the {total} repositories you work in',
      'limit.branchNarrowedNone': 'Branch CI: not checked, no recent pull requests or commits of yours here',
      'limit.newIssuesSkipped': 'New unassigned issues: not listed ({count} in the last {days} days)',
      'limit.reposTruncated': 'Branch CI: the {scanned} most recently pushed of {total} repositories',
      'limit.orgsTruncated': 'Organizations: only the first {max} are scanned. Choose them in Settings',
      'limit.history': 'Long pull requests and mentions: very old reviews and comments are not read; your latest review of a pull request always is',
      'limit.rereviewLog': 'Review requests you accepted: on {pulls}, the newest {entries} log entries show neither your acceptance nor a push, so they are listed under “Awaiting my review”',
      'problem.forgeFailed': '{forge}: refresh failed: {detail}',
      'problem.forgeFailedKept': '{forge}: refresh failed, showing its previous rows: {detail}',
      'problem.forgeDeadline': '{forge}: the read stopped at its {seconds} s deadline; some data was not read',
      'problem.githubAccount': 'Your GitHub account and organizations: {detail}',
      'problem.sourceError': '{source}: {detail}',
      'problem.sourceFailed': '{source}: {step} failed: {detail}',
      'problem.step.pulls': 'pull request search',
      'problem.step.pullsOf': 'pull request search ({search})',
      'problem.step.pullPage': 'a further page of pull request search ({search})',
      'problem.step.contributions': 'branch scan (your contributed repositories)',
      'problem.step.branches': 'branch scan',
      'problem.step.branchesOf': 'branch scan ({repo})',
      'problem.issueSearch': '{source}: issue search failed: {detail}',
      'problem.noRepos': '{source}: no repositories were returned',
      'problem.githubQuota': 'Scan stopped to protect API quota ({remaining} points left); some sources, searches or repositories were not scanned.',
      'problem.githubRateLimit': 'GitHub reported a rate limit; remaining pages, sources and searches were skipped.',
      'problem.read.list': '{list} on GitCode',
      'problem.read.listScope': '{list} on GitCode ({scope})',
      'problem.read.pulls': 'Pull request reads on GitCode',
      'problem.read.pull': 'Pull request {repo}#{number} on GitCode',
      'problem.read.log': 'Log of {repo}#{number} on GitCode',
      'problem.read.comments': 'Comments of {repo}#{number} on GitCode',
      'problem.read.runs': 'Pipeline runs on GitCode',
      'problem.read.runsOf': 'Pipeline runs of {repo}#{number} on GitCode',
      'problem.readFailed': '{what}: {detail}',
      'problem.gitcodeLimited': '{what}: GitCode is limiting requests; next request: {time}',
      'problem.gitcodeLimitedNow': '{what}: GitCode is limiting requests',
      'problem.gitcodeBudget': '{what}: the GitCode request budget is used up; next request: {time}',
      'problem.listHidden': '{list} on GitCode are hidden: {detail}',
      'problem.rereviewUnavailable': 'Re-review on GitCode is unavailable for {repo}: {detail}; review requests you accepted there are listed under “Awaiting my review”',
      'problem.notesUnavailable': 'Comments and logs on GitCode are hidden: {detail}; review requests you accepted are listed under “Awaiting my review”',
      'launchError.unsupportedHost': 'Launching from {forge} on {host} is not supported yet.',
      'launchError.scenarioMissing': 'The scenario “{scenario}” is not configured.',
      'launchError.badUrl': 'Choose a pull request or issue of a known forge.',
      'launchError.badDestination': 'Choose a saved destination or a named OpenSSH host.',
      'launchError.aborted': 'The launch was cancelled.',
      'launchError.agentUnknown': 'The agent “{agent}” is not configured.',
      'launchError.agentInvalid': 'The agent “{agent}” is disabled because its command is not accepted; fix it in Settings.',
      'launchError.sshAgent': 'Choose a supported SSH agent.',
      'launchError.agentDsh': 'The default opens a new DSH chat, which only the Triage panel can do, and no coding agent is installed; choose an agent in Settings.',
      'launchError.agentAlias': '“{agent}” is only a shell alias or function, which the launch shell does not have; point the command at the executable.',
      'launchError.agentNotExecutable': '“{agent}” is not an executable file.',
      'launchError.agentNotInstalled': '“{agent}” is not installed or not on PATH.',
      'launchError.promptNoFit': 'No item fits within the prompt limit. Shorten the scenario template or include {links} only once.',
      'launchError.draft': 'The draft is empty, longer than 16,000 characters or contains a null character.',
      'launchError.noClipboardTool': 'No clipboard tool was found: install wl-clipboard, xclip or xsel.',
      'launchError.clipboardFailed': 'Could not copy the prompt to the clipboard.',
      'launchError.notARepo': 'The folder {path} is not a git clone.',
      'launchError.pickerUnavailable': 'The system folder picker is not available here.',
      'launchError.badPath': 'The selected path is not a folder.',
      'launchError.noForgeRemote': 'The selected folder has no remote of a known forge.',
      'launchError.internal': 'The plugin host failed; its log has the details.',
      'page.unauthHint': 'gh does not look signed in. Run `gh auth login` in a terminal and refresh. To use GitCode instead, connect it in Settings.',
      'page.gitcodeHint': 'Check the GitCode connection in Settings.',
      'page.unavailableHint': 'gh was not found. Install the GitHub CLI and sign in with `gh auth login`. To use GitCode instead, connect it in Settings.',
      'section.reviews': 'Reviews',
      'section.review': 'Awaiting my review',
      'section.rereview': 'Awaiting my re-review',
      'section.feedback': 'Feedback on my PRs',
      'action.addressChanges': 'Address requested changes',
      'section.merge': 'Ready to merge',
      'section.respond': 'Needs your action',
      'section.ci': 'CI is failing',
      'section.issues': 'Issues',
      'issues.newHeading': 'New in your repositories',
      'reason.review-requested': 'you were requested as a reviewer',
      'reason.team-review-requested': 'team {team} is waiting for a review',
      'reason.changes-after-my-review': 'new commits since your review',
      'reason.author-replied': 'the author replied to you after your review',
      'reason.re-review-requested': 'the author re-requested your review',
      'reason.ready-to-merge': 'approved and ready to merge',
      'reason.approved-checks-failing': 'approved, but CI is red',
      'reason.changes-requested': 'changes requested',
      'reason.conflict': 'merge conflict with the base branch',
      'reason.review-feedback': 'new review feedback',
      'reason.mentioned': 'you were mentioned',
      'reason.checks-failing': 'checks are failing',
      'reason.branch-checks-failing': 'red branch',
      'reason.scheduled-run-failed': 'scheduled run failed',
      'reason.assigned-to-you': 'assigned to you',
      'reason.new-unassigned': 'new unassigned issue',
      'checks.success': 'CI green',
      'checks.failure': 'CI failed',
      'checks.pending': 'CI running',
      'review.approved': 'Approved',
      'review.changes-requested': 'Changes',
      'review.required': 'Review',
      'meta.draft': 'Draft',
      'meta.conflict': 'Conflict',
      'meta.branch': 'branch',
      'branch.title': 'Checks on branch {ref}',
      'meta.approvedByOthers': 'already approved by others',
      'meta.approvedBy': 'approved by {names}',
      'meta.approverBot': '{login} (bot)',
      'meta.approversMore': '{names} +{n}',
      'time.now': 'just now',
      'time.minutes': '{n}m',
      'time.hours': '{n}h',
      'time.days': '{n}d',
      'page.settings': 'Settings',
      'page.back': 'Back',
      'page.refreshHint': 'Ask GitHub for a fresh state, bypassing the cache',
      'page.refreshHintForges': 'Ask {forges} for a fresh state, bypassing the cache',
      'page.refreshHintAny': 'Read a fresh state, bypassing the cache',
      'page.orgAuto': 'Sources detected automatically: {list}',
      'page.orgAutoAction': 'Configure',
      'settings.title': 'Settings',
      'settings.subtitle': 'Organization, refresh cadence, section rules, and terminal agents.',
      'settings.connections': 'Connections',
      'settings.gitcodeTitle': 'GitCode (AtomGit)',
      'settings.gitcodeIntro': 'Show your GitCode pull requests and issues in the inbox.',
      'settings.gitcodeStepToken': 'Create a token on GitCode',
      'settings.gitcodeOpenTokenPage': 'Open token page',
      'settings.gitcodeStepPermissions': 'Permissions (Read-only): {list}',
      'settings.gitcodeStepEnv': 'Add it to your shell profile',
      'settings.gitcodeStepEnvWindows': 'Set it for your user in PowerShell',
      'settings.gitcodeDetails': 'Other ways to connect and details',
      'settings.gitcodeSetupGc': 'Instead of a variable, sign in with the gc CLI: {command}',
      'settings.gitcodeSetupOrder': 'GC_TOKEN, GITCODE_TOKEN and ATOMGIT_TOKEN are checked in that order, as gc does. The token stays on this computer: DSH never saves it.',
      'settings.gitcodeTokenHelp': 'How to create a token',
      'settings.gitcodeSectionsTitle': 'What GitCode adds to each section:',
      'settings.gitcodeSectionLine': '{section}: {what}',
      'settings.gitcodeSection.review': 'review requests',
      'settings.gitcodeSection.rereview': 'requests you accepted that got new commits or a reply from the author',
      'settings.gitcodeSection.feedback': 'new comments on your own pull requests',
      'settings.gitcodeSection.merge': 'your pull requests that pass every merge gate GitCode reports',
      'settings.gitcodeSection.respond': 'your pull requests with merge conflicts, issues assigned to you and unread mentions',
      'settings.gitcodeSection.ci': 'your pull requests whose GitCode Actions run failed',
      'settings.gitcodeAgents': 'Agents launched from GitCode rows get the GitCode token of the machine they run on.',
      'settings.gitcodeCopy': 'Copy',
      'settings.gitcodeCopied': 'Copied',
      'settings.gitcodeCheck': 'Check again',
      'settings.gitcodeConnected': 'Connected as @{login}',
      'settings.gitcodeSource': 'Token from {source}',
      'settings.gitcodeSelfHosted': 'Self-hosted GitCode (GC_HOST) isn’t fully supported yet: its token is read only from the gc CLI’s login to that host, and its rows can’t launch agents.',
      'settings.gitcodeInvalidHost': 'GC_HOST isn’t a host name, so no GitCode token is looked up. Set it to your GitCode’s host name, such as code.example.com, or remove it, then check again.',
      'settings.gitcodeWhere.process': '{variable} in DSH’s environment',
      'settings.gitcodeWhere.shell': '{variable} in your shell profile',
      'settings.gitcodeWhere.user': '{variable} in your user environment',
      'settings.gitcodeWhere.machine': '{variable} in the system environment',
      'settings.gitcodeSourceGc': 'the gc login',
      'settings.gitcodeExpiresSoon': 'The token expires on {date}. Create a new one before then.',
      'settings.gitcodeRejected': 'GitCode rejected the token. It may have expired or been revoked: create a new one, replace {source}, then check again.',
      'settings.gitcodeForbidden': 'The token lacks a permission: {permission}. Create a token that includes it, then check again.',
      'settings.gitcodePermissionReadOnly': '{name}: Read-only ({scope})',
      'settings.gitcodePermissionScope': 'the {scope} scope',
      'settings.gitcodePermissionUnknown': 'a permission GitCode did not name',
      'settings.gitcodeRateLimited': 'GitCode is limiting requests. Triage Desk sends none before {time}.',
      'settings.gitcodeUnreachable': 'GitCode can’t be reached. Check the network or proxy, then check again.',
      'settings.gitcodeError': 'GitCode answered with an error: {message}',
      'settings.gitcodeCheckFailed': 'The connection could not be checked: {message}',
      'settings.gitcodeStatus.no-token': 'Not connected',
      'settings.gitcodeStatus.connected': 'Connected',
      'settings.gitcodeStatus.rejected': 'Token rejected',
      'settings.gitcodeStatus.forbidden': 'Permission missing',
      'settings.gitcodeStatus.forbiddenNamed': 'Missing {name}',
      'settings.gitcodeStatus.rate-limited': 'Rate limited',
      'settings.gitcodeStatus.unreachable': 'Can’t reach GitCode',
      'settings.gitcodeStatus.error': 'Error',
      'settings.gitcodeStatusHost': '{status} · {host}',
      'settings.gitcodeOrgs': 'Organizations',
      'settings.gitcodeOrgsHint': 'Pull requests, issues and mentions from the checked organizations. None checked: every organization.',
      'settings.gitcodeOrgsNone': 'GitCode lists no organizations for this account.',
      'settings.gitcodePersonal': 'Personal repositories',
      'settings.gitcodePersonalHint': 'Pull requests, issues and mentions in your own repositories.',
      'settings.githubTitle': 'GitHub',
      'settings.connectionChecking': 'Checking the connection…',
      'settings.githubConnected': 'Connected as @{login}',
      'settings.githubConnectedNoLogin': 'Connected',
      'settings.githubNotLoggedIn': 'Not signed in to GitHub',
      'settings.githubGhMissing': 'GitHub CLI (gh) is not installed',
      'settings.githubInstall': 'Install: {command} — or download from {url}',
      'settings.githubLogin': 'Sign in to GitHub',
      'settings.githubOpening': 'Opening GitHub sign-in…',
      'settings.githubWaiting': 'Finish signing in in the browser or terminal, then press "Check connection".',
      'settings.githubLoginFailed': 'Could not start sign-in: {message}',
      'settings.githubAuthError': 'Could not check authorization: {message}',
      'settings.connectionCheck': 'Check connection',
      'settings.orgs': 'Organizations',
      'settings.orgsPlaceholder': 'my-org, another-org',
      'settings.orgsHint': 'Comma-separated, up to 10; empty auto-detects up to 10 organizations for the account.',
      'settings.sourcesEffective': 'Connected: {list}',
      'settings.refresh': 'Auto-refresh',
      'settings.refreshHint': 'How often the page polls the snapshot. The Refresh button in the header always asks GitHub for fresh data.',
      'settings.refreshHintForges': 'How often the page polls the snapshot. The Refresh button in the header always asks {forges} for fresh data.',
      'settings.refreshHintAny': 'How often the page polls the snapshot. The Refresh button in the header always reads fresh data.',
      'settings.green': 'Only green CI in "Ready to merge"',
      'settings.greenHint': 'Turn off when a repository allows merging with red checks.',
      'settings.bots': 'Count bot reviews as mine',
      'settings.botsHint': 'For example when your review agent runs under a separate bot account.',
      'settings.save': 'Save',
      'settings.cancel': 'Cancel',
      'settings.saving': 'Saving…',
      'settings.saved': 'Settings saved — applying and refreshing data…',
      'settings.error': 'Could not save settings',
      'settings.saveErrorTitle': 'The last settings save was not applied',
      'settings.saveErrorDetail': '{message}. Open Settings and save again.',
      'settings.invalidAgents': 'Check the agents: id uses latin letters/digits, label is set, and the command has exactly one {prompt} — as its own unquoted word or after --flag=, following the program name, with no ; | & > < ( ), # comments, or $( ), ${ }, backtick substitutions.',
      'settings.applying': 'The host accepted the settings and is restarting — checking that they were saved…',
      'settings.discardTitle': 'Discard unsaved changes?',
      'settings.discard': 'Discard',
      'settings.keepEditing': 'Keep editing',
      'settings.agentsUnusable': 'Saved agents that cannot be launched: {n}',
      'settings.agentsUnusableHint': 'The command needs exactly one {prompt}, as its own unquoted word or after --flag=. They are marked below: fix the command or remove the agent, then save.',
      'settings.agentUnusableRow': 'This command cannot be launched: fix it or remove the agent.',
      'settings.agentInvalidRow': 'Check this agent\'s name and command.',
      'settings.invalidAgent': 'Check the agent “{agent}”: it needs a name and a command.',
      'settings.invalidAgentCommand': 'The command of agent “{agent}” is not accepted: it needs exactly one {prompt}, as its own unquoted word or after --flag=, following the program name, with no ; | & > < ( ), # comments, or substitutions.',
      'settings.invalidScenarioAgent': 'Scenario “{scenario}” is pinned to an unknown agent “{agent}” — choose another agent.',
      'settings.scenarioAgentUnknown': 'Unknown agent ({agent})',
      'settings.unavailable': 'This profile cannot save settings from the panel — edit the plugin row config in cordis.patch.yml.',
      'settings.applyHint': 'Changes usually apply without restarting the plugin; the panel refreshes itself.',
      'settings.minutes': '{n} min',
      'settings.hours': '{n} h',
      'settings.minuteUnit': 'min',
      'settings.custom': 'Custom…',
      'settings.invalidRefresh': 'Auto-refresh must be between 15 and 3600 seconds.',
      'settings.done': 'Done',
      'settings.auto': 'auto',
      'settings.personal': 'Personal repositories',
      'settings.personalHint': 'Show your personal repositories as a separate source.',
      'source.personal': 'personal',
      'source.onForge': '{forge} · {source}',
      'source.personalOf': '{login} (personal)',
      'row.forge': 'From {forge}',
      'row.gitcodeMentionHint': 'Unread on GitCode until you open it from GitCode’s notifications; opening the issue or pull request itself doesn’t mark it read.',
      'launch.forgeUnavailable': 'Launching an agent is not available for {forge} rows',
      'launch.hostUnavailable': 'Launching an agent is not available yet for {forge} rows from {host}',
      'filter.allSources': 'All sources',
      'settings.loading': 'Reading settings…',
      'launch.title': 'Open task',
      'launch.terminalTarget': 'Terminal',
      'launch.shellOpened': 'Opened {terminal} in {cwd}',
      'launch.shellConnecting': 'Opening a terminal on {alias}',
      'launch.openWith': 'Open with',
      'launch.open': 'Open',
      'launch.chooseAgent': 'Choose an agent',
      'launch.tooLong': 'Shorten the draft to 16,000 characters.',
      'launch.prompt': 'Prompt',
      'settings.addSshHost': 'Add SSH host…',
      'settings.useHost': 'Use host',
      'settings.renameHost': 'Rename saved host…',
      'settings.applyRename': 'Rename',
      'settings.aliasInUse': 'A saved host already uses this alias.',
      'settings.localOverride': 'Local agent override · {agent}',
      'settings.useMachineDefault': 'Use machine default',
      'settings.foldersOn': 'Repository folders on',
      'settings.forgetHost': 'Remove saved host settings',
      'settings.scanAgain': 'Scan again',
      'settings.foundAgents': 'Agents found: {n}',
      'settings.autoAgent': 'Automatic (first detected agent)',
      'settings.manualSshAgent': 'Could not check installed agents: {error}. Choose an agent manually or retry.',
      'launch.machine': 'Run on',
      'launch.local': 'This computer',
      'settings.environments': 'Launch environments',
      'settings.inboxSection': 'Inbox',
      'settings.agentsSection': 'Agents',
      'settings.manageAgents': 'Configure local agents',
      'settings.ssh.connected': 'Connected. Available agents: {agents}',
      'settings.ssh.none': 'None found',
      'settings.ssh.credentialPresent': 'A {forge} token was found on this host, so agents launched here can call the {forge} API.',
      'settings.ssh.credentialMissing': 'No {forge} token on this host, so agents launched here can\'t call the {forge} API.',
      'settings.ssh.folderError': 'Line {n}: enter an absolute path or ~/projects.',
      'settings.ssh.folderLimit': 'Enter up to eight folders.',
      'launch.prepare': 'Prepare draft',
      'launch.copyPrompt': 'Copy prompt',
      'launch.promptCopied': 'Prompt copied',
      'launch.manualCopy': 'Copy the selected prompt manually',
      'settings.byTask': 'Choose by task',
      'launch.sshConnecting': 'Connecting to {alias} · {agent}. The terminal will show the working folder.',
      'settings.sshServers': 'SSH destinations',
      'settings.ssh.alias': 'SSH alias',
      'settings.ssh.cwd': 'Remote folder (absolute path)',
      'settings.ssh.folders': 'Repository folders (one path per line)',
      'settings.ssh.alternatives': 'Alternative agents',
      'settings.ssh.saveFolders': 'Save the destination and its folders to find repositories.',
      'settings.ssh.scanFailed': 'Could not search this server. Check that SSH can connect without a password prompt.',
      'settings.sshAdd': 'Add destination',
      'settings.sshRemove': 'Remove destination',
      'launch.default': 'default',
      'launch.notInstalled': 'not installed',
      'launch.agentShellAlias': 'shell alias or function — use a path',
      'launch.agentNotExecutable': 'not executable',
      'launch.opening': 'Opening…',
      'launch.failed': 'Could not open the terminal',
      'launch.cloneMissing': 'No local clone of {repo} found',
      'launch.cloneHint': 'Run the clone command, then try again.',
      'launch.copyClone': 'Copy clone command',
      'launch.copied': 'Copied',
      'launch.configure': 'Configure',
      'launch.agentMissing': 'Agent "{agent}" was not found on PATH',
      'launch.noAgents': 'No agents are configured',
      'launch.settingsHint': 'Agents, launch scenarios, and repository folders live in Settings.',
      'launch.retry': 'Retry',
      'settings.terminal': 'Terminal and agents',
      'settings.terminalHint': 'Choose where to open drafts from rows and sections.',
      'settings.defaultAgent': 'Default agent',
      'settings.defaultAgentFallback': '{missing} can’t be started ({reason}), so launches use {used}.',
      'settings.defaultDshUnavailable': 'This DSH version can’t open a chat from here, so launches use {used}.',
      'settings.agentsHint': 'The name is shown in menus; each agent keeps an internal id automatically. Launch command; {prompt} is replaced with the initial prompt. The binary is resolved through the interactive login-shell PATH. Use {prompt} exactly once: as its own unquoted word (claude {prompt}) or after --flag= (aider --message={prompt}).',
      'settings.agentName': 'Label',
      'settings.agentCommand': 'Command',
      'settings.agentAdd': 'Add agent',
      'settings.agentFind': 'Find agents',
      'settings.agentFinding': 'Scanning…',
      'settings.agentFound': 'Agents added: {n}. Remember to save.',
      'settings.agentFindNone': 'No new agents found',
      'settings.agentFindFailed': 'Could not scan the machine: {message}',
      'settings.agentRemove': 'Remove agent',
      'settings.advanced': 'Advanced: repository folders',
      'settings.advancedHint': 'Only needed when the terminal cannot find a clone automatically. The plugin searches for clones by itself by default.',
      'settings.cloneDirs': 'Repository folders',
      'settings.cloneDirsHint': 'The plugin searches for Git working copies. One path per line; empty auto-detects project roots in your home, then falls back to: {list}.',
      'settings.cloneDirsPlaceholder': '~/Projects',
      'settings.repoPaths': 'Repository overrides',
      'settings.overrideRepo': 'Repository',
      'settings.overrideFolder': 'Local folder',
      'settings.addRepoPath': 'Add override',
      'settings.removeRepoPath': 'Remove override',
      'settings.invalidRepoPaths': 'Override {n}: enter a repository (owner/repo) and a local folder.',
      'settings.duplicateRepoPath': 'Override {n}: this repository already has an override.',
      'settings.scan': 'Find repositories',
      'settings.pickFolder': 'Choose folder…',
      'settings.picking': 'Choosing…',
      'settings.pickFailed': 'Could not open the system folder picker.',
      'settings.scanning': 'Scanning…',
      'settings.scanResult': 'Repositories found: {n}',
      'settings.scanEmpty': 'No repositories found',
      'settings.scanFailed': 'Could not scan the directories',
      'settings.terminalNote': 'Launches share one Triage Desk window and open as tabs. macOS: an iTerm2 tab when installed, otherwise a new Terminal.app window; Windows: Windows Terminal (new tab) or PowerShell; Linux: the terminal from $TERMINAL (a tab where supported). Re-launching the same agent on the same item focuses its tab where the terminal supports it. After the agent exits, the window stays open with a shell.',
      'launch.draft': '{agent} opened in {terminal} ({cwd}): the prompt is in its input box, not sent — review it and press Enter',
      'launch.paste': '{agent} opened in {terminal} ({cwd}): the prompt will appear in its input box, not sent — review it and press Enter',
      'launch.clipboard': '{agent} opened in {terminal} ({cwd}): the prompt is on your clipboard — paste it with {keys}, then send',
      'launch.pasteBlocked.python-missing': ' · install Python 3 to have prompts typed in',
      'launch.pasteBlocked.python-clt': ' · run xcode-select --install to have prompts typed in',
      'launch.pasteBlocked.windows-old': ' · typing prompts in needs Windows 10 1809 or later',
      'launch.terminalFallback': ' · the chosen terminal is not installed',
      'launch.via.draft': 'Opens in {terminal} · prompt in the input box, unsent',
      'launch.via.paste': 'Opens in {terminal} · prompt typed into the input box, unsent',
      'launch.via.clipboard': 'Opens in {terminal} · prompt copied to the clipboard ({keys})',
      'settings.terminalApp': 'Open agents in',
      'settings.terminalAuto': 'Automatic — {app}',
      'settings.terminalAutoNone': 'Automatic',
      'settings.terminalMissing': '{app} (not installed)',
      'settings.terminalTabs': 'Each draft opens in a new tab in the current {app} window.',
      'settings.terminalWindows': 'Each launch opens a new {app} window.',
      'settings.promptDelivery': 'Prompt delivery',
      'settings.promptDeliveryHint': 'For agents without a native draft. Claude Code opens with the prompt as its own draft (on Windows only as an .exe that is not a package-manager shim; an npm .cmd install or a Scoop or bun shim gets the prompt this way).',
      'settings.deliveryPaste': 'Type into the agent',
      'settings.deliveryPasteHint': 'The prompt appears in the agent\'s input box, unsent. Review it, then press Enter.',
      'settings.deliveryRecommended': 'Recommended',
      'settings.deliveryClipboard': 'Copy to clipboard',
      'settings.deliveryClipboardHint': 'The agent opens empty; paste the prompt yourself with {keys}.',
      'settings.pasteUnavailable.python-missing': 'Needs Python 3 on this computer; until then prompts go to the clipboard.',
      'settings.pasteUnavailable.python-clt': 'Needs Python 3 from the Command Line Tools: run xcode-select --install. Until then prompts go to the clipboard.',
      'settings.pasteUnavailable.windows-old': 'Needs Windows 10 version 1809 or later; prompts go to the clipboard.',
      'launch.workspaceFallback': ' · no clone found, opened the workspace',
      'launch.scenarios': 'Scenarios',
      'launch.agent': 'Agent',
      'launch.dshTarget': 'DSH — this app',
      'launch.dshDraft': 'New DSH session opened: the prompt is in the input box and has not been sent — review it and press Enter',
      'launch.dshFailed': 'Could not open a DSH session',
      'launch.dshHostOutdated': 'The plugin host is still an older version: turn the plugin off and on, then refresh the page',
      'launch.sectionScenarios': 'Open group',
      'meta.optionalReview': 'Optional review',
      'launch.optionalHint': 'Use Select to choose specific PRs, including optional reviews.',
      'launch.replyFeedbackOne': 'Reply to feedback on {n} PR',
      'launch.replyFeedback': 'Reply to feedback on {n} PRs',
      'launch.reviewOne': 'Review {n} PR',
      'launch.review': 'Review {n} PRs',
      'launch.rereviewOne': 'Re-review {n} PR',
      'launch.rereview': 'Re-review {n} PRs',
      'launch.sectionTitle': 'Open a draft for this group',
      'launch.trimmed': ' · prompt trimmed: {shown} of {total}',
      'launch.countSuffix': ' · {n} items',
      'scenario.link.name': 'Just the link',
      'scenario.review-pr.name': 'Review this PR',
      'scenario.rereview-pr.name': 'Re-review after changes',
      'scenario.fix-pr.name': 'Fix this PR',
      'scenario.reply-thread.name': 'Reply in the thread',
      'scenario.triage-issue.name': 'Triage this issue',
      'scenario.review-all.name': 'Review everything awaiting me',
      'scenario.fix-mine.name': 'Fix my PRs',
      'scenario.triage-new.name': 'Triage new issues',
      'scenario.reply-mentions.name': 'Answer mentions',
      'settings.scenarios': 'Prompt templates',
      'settings.scenariosHint': 'Set the instructions for each task. The first enabled template for the task applies unless you set a default below.',
      'settings.scenarioAdd': 'Add scenario',
      'settings.scenarioRemove': 'Remove scenario',
      'settings.scenarioUp': 'Move up',
      'settings.scenarioDown': 'Move down',
      'settings.scenarioReset': 'Reset scenario',
      'settings.scenarioResetAll': 'Reset all scenarios',
      'settings.scenarioScope': 'Scope',
      'settings.scenarioScopeItem': 'Row',
      'settings.scenarioScopeSection': 'Section',
      'settings.scenarioSections': 'Sections',
      'settings.scenarioPrompt': 'Prompt',
      'settings.scenarioPromptHint': 'Placeholders: {url}, {repo}, {author}, {reason}, {links}, {count}, {section}, {date}. Unknown tokens stay as text.',
      'settings.scenarioAgent': 'Agent',
      'settings.scenarioAgentDefault': 'Default',
      'settings.scenarioEnabled': 'Enabled',
      'settings.scenarioProtected': '"Just the link" cannot be removed or disabled and must contain {url}.',
      'settings.scenarioPreview': 'Prompt preview',
      'settings.scenarioPreviewNote': 'On a GitHub row, an unedited built-in template uses GitHub\'s own text, with gh commands, and an edited one gets a short note on gh at the end.',
      'settings.scenarioPreviewNoteForges': 'On a row of {forges}, an unedited built-in template uses that forge\'s own text instead, and an edited one gets a short note on that forge\'s tools at the end.',
      'settings.scenarioDefault': 'Default scenario',
      'settings.invalidScenarios': 'Check the scenarios: ids, labels, sections, prompts, and agents.',
    }

    const ZH = {
      'panel.label': '分诊',
      'page.title': '分诊',
      'page.subtitle': 'GitHub 分诊',
      'page.subtitleForges': '{forges} 分诊',
      'page.subtitleAny': '分诊收件箱',
      'page.forgeList': '{first} 和 {last}',
      'page.listSep': '、',
      'page.sources': '来源：{list}',
      'page.updated': '更新于 {time}',
      'page.updatedAgo': '{age}前',
      'page.never': '尚未加载',
      'page.refresh': '刷新数据',
      'page.search': '搜索 PR、仓库或作者',
      'page.searchClear': '清除搜索',
      'page.filterAll': '全部',
      'page.footer': '数据来自通过 gh CLI 访问的 GitHub · 每 {sec} 秒自动刷新',
      'page.footerForges': '数据来自 {forges} · 每 {sec} 秒自动刷新',
      'page.footerAny': '每 {sec} 秒自动刷新',
      'page.footerRate': ' · 剩余 API 调用：{n}',
      'page.footerRateForges': ' · 剩余 API 调用：{list}',
      'page.footerRateForge': '{forge} {n}',
      'page.loading': '正在读取收件箱…',
      'page.error': '无法从 GitHub 读取数据',
      'page.errorForges': '无法从 {forges} 读取数据',
      'page.errorAny': '无法加载收件箱',
      'page.retry': '重试',
      'page.empty': '没有需要你关注的事项',
      'page.emptyHint': '可以关闭面板，继续工作。',
      'page.filtered': '此筛选下没有内容',
      'page.filteredHint': '试试其他分类，或清除搜索。',
      'page.reset': '清除筛选',
      'page.copy': '复制链接',
      'page.copied': '链接已复制',
      'snooze.locale': 'zh-CN',
      'snooze.button': '延后',
      'snooze.menu': '延后',
      'snooze.activity': '直到有新动态',
      'snooze.activityHint': '有变化时重新出现',
      'snooze.tomorrowOption': '延后到明天',
      'snooze.nextWeekOption': '延后到下周',
      'snooze.note': '有新动态时会提前重新出现。',
      'snooze.today': '今天 {time}',
      'snooze.tomorrow': '明天 {time}',
      'snooze.on': '{day} {time}',
      'snooze.toastActivity': '已延后，直到有新动态',
      'snooze.toastUntil': '已延后至 {when}',
      'snooze.undo': '撤销',
      'snooze.unsnooze': '取消延后',
      'snooze.chip': '已延后',
      'snooze.returnsActivity': '有新动态时重新出现',
      'snooze.returnsAt': '将于 {when} 重新出现',
      'snooze.menuMany': '延后 {n} 项',
      'snooze.section': '全部延后（{n}）',
      'snooze.unsnoozeAll': '全部取消延后（{n}）',
      'snooze.toastManyActivity': '已延后 {n} 项，直到有新动态',
      'snooze.toastManyUntil': '已延后 {n} 项至 {when}',
      'snooze.toastUnsnoozed': '已取消延后',
      'snooze.toastUnsnoozedMany': '已取消延后 {n} 项',
      'select.row': '选择“{title}”',
      'select.count': '已选 {n} 项',
      'select.enter': '选择',
      'select.done': '完成',
      'select.hint': '选择要延后或运行分类场景的条目',
      'select.hintUnsnooze': '选择要取消延后的项',
      'select.all': '全选',
      'select.none': '取消全选',
      'select.section': '选择“{section}”中的全部',
      'select.bar': '所选项操作',
      'page.copyFailed': '复制失败——请检查剪贴板权限',
      'page.collapse': '收起分类',
      'page.expand': '展开分类',
      'page.stale': '显示的是 {time} 的快照：上次刷新失败。',
      'page.partial': '部分数据未能加载',
      'count.title': '{n} 项需要你处理',
      'count.titleOne': '1 项需要你处理',
      'count.once': '同一拉取请求出现在多个分类中只计一次。',
      'count.excluded': '未计入：{list}',
      'count.issues': '{n} 个新议题',
      'count.issuesOne': '1 个新议题',
      'count.optional': '{n} 个可选审核',
      'count.optionalOne': '1 个可选审核',
      'count.snoozed': '{n} 个已延后',
      'page.partialMore': '另有 {n} 条',
      'limits.title': '{sources} 仅显示部分内容',
      'limits.titleGeneral': '部分列表已缩短',
      'limits.leadLarge': '{sources} 过大，无法完整加载，Triage Desk 改为读取精简内容。',
      'limits.leadLargeMany': '{sources} 过大，无法完整加载，Triage Desk 改为读取精简内容。',
      'limits.lead': '部分列表超出单次刷新可读取的长度，仅显示最近的部分。',
      'limits.show': '查看受限内容',
      'limits.hide': '收起',
      'limits.learnMore': '大型组织的处理方式',
      'limit.sourceDegraded': '拉取请求：每个列表显示最近更新的 {max} 个',
      'limit.prsTruncated': '{list}：显示 {total} 个中最近更新的 {read} 个',
      'limit.prsTruncatedRecent': '{list}：显示最近更新的 {read} 个',
      'limit.notifiedDeferred': '拉取请求通知：已检查 {total} 个中最新的 {read} 个，其余在下次刷新时检查',
      'limit.list.reviewRequested': '审核请求',
      'limit.list.reviewedBy': '你审核过的拉取请求',
      'limit.list.authored': '你的拉取请求',
      'limit.list.assignedIssues': '分配给你的议题',
      'limit.list.mentions': '提及',
      'limit.list.notified': '拉取请求通知',
      'limit.branchNarrowed': '分支 CI：仅检查名称包含“{login}”的分支，范围为你参与的 {n} 个仓库',
      'limit.branchNarrowedOne': '分支 CI：仅检查名称包含“{login}”的分支，范围为你参与的 1 个仓库',
      'limit.branchNarrowedSome': '分支 CI：仅检查名称包含“{login}”的分支，范围为你参与的 {total} 个仓库中的 {scanned} 个',
      'limit.branchNarrowedNone': '分支 CI：未检查，你在这里近期没有拉取请求或提交',
      'limit.newIssuesSkipped': '未分配的新议题：不列出（最近 {days} 天共 {count} 个）',
      'limit.reposTruncated': '分支 CI：检查 {total} 个仓库中最近推送的 {scanned} 个',
      'limit.orgsTruncated': '组织：仅扫描前 {max} 个，可在设置中选择',
      'limit.history': '较长的拉取请求和提及：不读取很早的审核和评论；你在拉取请求上最近的审核始终会读取',
      'limit.rereviewLog': '你已通过的审核请求：其中 {pulls} 个的最近 {entries} 条日志中既没有你的通过记录，也没有推送，因此列在“等待我审核”中',
      'problem.forgeFailed': '{forge}：刷新失败：{detail}',
      'problem.forgeFailedKept': '{forge}：刷新失败，显示上次读取的行：{detail}',
      'problem.forgeDeadline': '{forge}：读取在 {seconds} 秒时限处停止，部分数据未读取',
      'problem.githubAccount': '你的 GitHub 账号和组织：{detail}',
      'problem.sourceError': '{source}：{detail}',
      'problem.sourceFailed': '{source}：{step}失败：{detail}',
      'problem.step.pulls': '拉取请求搜索',
      'problem.step.pullsOf': '拉取请求搜索（{search}）',
      'problem.step.pullPage': '拉取请求搜索的后续页面（{search}）',
      'problem.step.contributions': '分支扫描（你参与的仓库）',
      'problem.step.branches': '分支扫描',
      'problem.step.branchesOf': '分支扫描（{repo}）',
      'problem.issueSearch': '{source}：议题搜索失败：{detail}',
      'problem.noRepos': '{source}：未返回任何仓库',
      'problem.githubQuota': '为保留 API 调用额度，扫描已停止（剩余 {remaining} 点）；部分来源、搜索或仓库未扫描。',
      'problem.githubRateLimit': 'GitHub 报告已达速率限制；其余页面、来源和搜索已跳过。',
      'problem.read.list': 'GitCode 上的{list}',
      'problem.read.listScope': 'GitCode 上的{list}（{scope}）',
      'problem.read.pulls': 'GitCode 拉取请求读取',
      'problem.read.pull': 'GitCode 拉取请求 {repo}#{number}',
      'problem.read.log': 'GitCode 上 {repo}#{number} 的日志',
      'problem.read.comments': 'GitCode 上 {repo}#{number} 的评论',
      'problem.read.runs': 'GitCode 上的 CI 运行',
      'problem.read.runsOf': 'GitCode 上 {repo}#{number} 的 CI 运行',
      'problem.readFailed': '{what}：{detail}',
      'problem.gitcodeLimited': '{what}：GitCode 正在限制请求，{time} 之前不会再发送请求',
      'problem.gitcodeLimitedNow': '{what}：GitCode 正在限制请求',
      'problem.gitcodeBudget': '{what}：GitCode 请求额度已用完，{time} 之前不会再发送请求',
      'problem.listHidden': 'GitCode 上的{list}已隐藏：{detail}',
      'problem.rereviewUnavailable': 'GitCode 上 {repo} 的复审不可用：{detail}；你在该仓库已通过的审核请求列在“等待我审核”中',
      'problem.notesUnavailable': 'GitCode 上的评论和日志已隐藏：{detail}；你已通过的审核请求列在“等待我审核”中',
      'launchError.unsupportedHost': '尚不支持从 {host} 上的 {forge} 启动。',
      'launchError.scenarioMissing': '场景“{scenario}”未配置。',
      'launchError.badUrl': '请选择已知平台的拉取请求或议题。',
      'launchError.badDestination': '请选择已保存的 SSH 目标或已命名的 OpenSSH 主机。',
      'launchError.aborted': '启动已取消。',
      'launchError.agentUnknown': '智能体“{agent}”未配置。',
      'launchError.agentInvalid': '智能体“{agent}”的命令不被接受，已停用；请在设置中修复。',
      'launchError.sshAgent': '请选择受支持的 SSH 智能体。',
      'launchError.agentDsh': '默认目标是新的 DSH 会话，只有分诊面板能打开，且未安装编程智能体；请在设置中选择智能体。',
      'launchError.agentAlias': '“{agent}”只是 shell 别名或函数，启动用的 shell 中没有它；请让命令指向可执行文件。',
      'launchError.agentNotExecutable': '“{agent}”不是可执行文件。',
      'launchError.agentNotInstalled': '“{agent}”未安装或不在 PATH 中。',
      'launchError.promptNoFit': '在提示长度上限内放不下任何条目。请缩短场景模板，或只包含一次 {links}。',
      'launchError.draft': '草稿为空、超过 16,000 个字符或包含空字符。',
      'launchError.noClipboardTool': '未找到剪贴板工具：请安装 wl-clipboard、xclip 或 xsel。',
      'launchError.clipboardFailed': '无法将提示复制到剪贴板。',
      'launchError.notARepo': '文件夹 {path} 不是 git 克隆。',
      'launchError.pickerUnavailable': '此处无法使用系统文件夹选择器。',
      'launchError.badPath': '所选路径不是文件夹。',
      'launchError.noForgeRemote': '所选文件夹没有已知平台的远程仓库。',
      'launchError.internal': '插件主机出错，详情见其日志。',
      'page.unauthHint': 'gh 似乎未登录。请在终端运行 `gh auth login` 后刷新。如果只使用 GitCode，请在设置中连接它。',
      'page.gitcodeHint': '请在设置中检查 GitCode 连接。',
      'page.unavailableHint': '未找到 gh。请安装 GitHub CLI 并运行 `gh auth login` 登录。如果只使用 GitCode，请在设置中连接它。',
      'section.reviews': '审核',
      'section.review': '等待我审核',
      'section.rereview': '等待我复审',
      'section.feedback': '我的 PR 收到的反馈',
      'action.addressChanges': '处理修改请求',
      'section.merge': '可以合并',
      'section.respond': '需要你处理',
      'section.ci': 'CI 失败',
      'section.issues': '议题',
      'issues.newHeading': '你仓库中的新议题',
      'reason.review-requested': '有人请求你审核',
      'reason.team-review-requested': '团队 {team} 正在等待审核',
      'reason.changes-after-my-review': '你审核后有新提交',
      'reason.author-replied': '作者回复了你',
      'reason.re-review-requested': '作者再次请求你审核',
      'reason.ready-to-merge': '已批准，可以合并',
      'reason.approved-checks-failing': '已批准，但 CI 失败',
      'reason.changes-requested': '有人要求修改',
      'reason.conflict': '与目标分支存在合并冲突',
      'reason.review-feedback': '有新的审核反馈',
      'reason.mentioned': '有人提到了你',
      'reason.checks-failing': '检查失败',
      'reason.branch-checks-failing': '分支检查失败',
      'reason.scheduled-run-failed': '定时运行失败',
      'reason.assigned-to-you': '分配给你',
      'reason.new-unassigned': '新的未分配议题',
      'checks.success': 'CI 通过',
      'checks.failure': 'CI 失败',
      'checks.pending': 'CI 进行中',
      'review.approved': '已批准',
      'review.changes-requested': '待修改',
      'review.required': '待审核',
      'meta.draft': '草稿',
      'meta.conflict': '冲突',
      'meta.branch': '分支',
      'branch.title': '分支 {ref} 的检查',
      'meta.approvedByOthers': '已被他人批准',
      'meta.approvedBy': '已由 {names} 批准',
      'meta.approverBot': '{login}（机器人）',
      'meta.approversMore': '{names} 及另外 {n} 位',
      'time.now': '刚刚',
      'time.minutes': '{n} 分钟',
      'time.hours': '{n} 小时',
      'time.days': '{n} 天',
      'page.settings': '设置',
      'page.back': '返回',
      'page.refreshHint': '向 GitHub 请求最新状态（绕过缓存）',
      'page.refreshHintForges': '向 {forges} 请求最新状态（绕过缓存）',
      'page.refreshHintAny': '读取最新状态（绕过缓存）',
      'page.orgAuto': '已自动检测到来源：{list}',
      'page.orgAutoAction': '配置',
      'settings.title': '设置',
      'settings.subtitle': '组织、刷新频率、分类规则与终端智能体。',
      'settings.connections': '连接',
      'settings.gitcodeTitle': 'GitCode（AtomGit）',
      'settings.gitcodeIntro': '在收件箱中显示你在 GitCode 上的拉取请求和议题。',
      'settings.gitcodeStepToken': '在 GitCode 上创建令牌',
      'settings.gitcodeOpenTokenPage': '打开令牌页面',
      'settings.gitcodeStepPermissions': '权限（均设为 Read-only，即只读）：{list}',
      'settings.gitcodeStepEnv': '添加到 shell 配置文件',
      'settings.gitcodeStepEnvWindows': '在 PowerShell 中为当前用户设置',
      'settings.gitcodeDetails': '其他连接方式和详细信息',
      'settings.gitcodeSetupGc': '也可以不设置变量，改用 gc CLI 登录：{command}',
      'settings.gitcodeSetupOrder': '按 GC_TOKEN、GITCODE_TOKEN、ATOMGIT_TOKEN 的顺序查找，与 gc 相同。令牌只保留在本机，DSH 从不保存它。',
      'settings.gitcodeTokenHelp': '如何创建令牌',
      'settings.gitcodeSectionsTitle': 'GitCode 在各分区中添加的内容：',
      'settings.gitcodeSectionLine': '{section}：{what}',
      'settings.gitcodeSection.review': '审核请求',
      'settings.gitcodeSection.rereview': '你已通过、之后又有新提交或作者回复的请求',
      'settings.gitcodeSection.feedback': '你自己的拉取请求收到的新评论',
      'settings.gitcodeSection.merge': '通过 GitCode 报告的所有合并门禁的你的拉取请求',
      'settings.gitcodeSection.respond': '有合并冲突的你的拉取请求、分配给你的议题和未读的提及',
      'settings.gitcodeSection.ci': 'GitCode Actions 运行失败的你的拉取请求',
      'settings.gitcodeAgents': '从 GitCode 的行启动的智能体使用其运行所在机器上的 GitCode 令牌。',
      'settings.gitcodeCopy': '复制',
      'settings.gitcodeCopied': '已复制',
      'settings.gitcodeCheck': '重新检查',
      'settings.gitcodeConnected': '已连接为 @{login}',
      'settings.gitcodeSource': '令牌来自{source}',
      'settings.gitcodeSelfHosted': '尚未完全支持自托管 GitCode（GC_HOST）：只从 gc CLI 对该主机的登录中读取令牌，其行也不能启动智能体。',
      'settings.gitcodeInvalidHost': 'GC_HOST 不是主机名，因此不会查找 GitCode 令牌。请把它设为你的 GitCode 主机名（如 code.example.com）或删除它，然后重新检查。',
      'settings.gitcodeWhere.process': ' DSH 环境中的 {variable}',
      'settings.gitcodeWhere.shell': ' shell 配置文件中的 {variable}',
      'settings.gitcodeWhere.user': '用户环境变量 {variable}',
      'settings.gitcodeWhere.machine': '系统环境变量 {variable}',
      'settings.gitcodeSourceGc': ' gc 登录',
      'settings.gitcodeExpiresSoon': '令牌将于 {date} 过期，请在此之前创建新令牌。',
      'settings.gitcodeRejected': 'GitCode 拒绝了该令牌，可能已过期或被撤销：请创建新令牌，替换{source}，然后重新检查。',
      'settings.gitcodeForbidden': '令牌缺少权限：{permission}。请创建包含该权限的令牌，然后重新检查。',
      'settings.gitcodePermissionReadOnly': '{name} 设为 Read-only（只读，{scope}）',
      'settings.gitcodePermissionScope': '{scope} 权限',
      'settings.gitcodePermissionUnknown': 'GitCode 未说明的权限',
      'settings.gitcodeRateLimited': 'GitCode 正在限制请求，{time} 之前 Triage Desk 不会再发送请求。',
      'settings.gitcodeUnreachable': '无法连接 GitCode。请检查网络或代理，然后重新检查。',
      'settings.gitcodeError': 'GitCode 返回错误：{message}',
      'settings.gitcodeCheckFailed': '无法检查连接：{message}',
      'settings.gitcodeStatus.no-token': '未连接',
      'settings.gitcodeStatus.connected': '已连接',
      'settings.gitcodeStatus.rejected': '令牌被拒绝',
      'settings.gitcodeStatus.forbidden': '缺少权限',
      'settings.gitcodeStatus.forbiddenNamed': '缺少 {name}',
      'settings.gitcodeStatus.rate-limited': '请求受限',
      'settings.gitcodeStatus.unreachable': '无法连接 GitCode',
      'settings.gitcodeStatus.error': '出错',
      'settings.gitcodeStatusHost': '{status} · {host}',
      'settings.gitcodeOrgs': '组织',
      'settings.gitcodeOrgsHint': '显示所勾选组织的拉取请求、议题和提及；不勾选则显示所有组织。',
      'settings.gitcodeOrgsNone': 'GitCode 未列出该账号的任何组织。',
      'settings.gitcodePersonal': '个人仓库',
      'settings.gitcodePersonalHint': '显示你自己仓库中的拉取请求、议题和提及。',
      'settings.githubTitle': 'GitHub',
      'settings.connectionChecking': '正在检查连接…',
      'settings.githubConnected': '已连接为 @{login}',
      'settings.githubConnectedNoLogin': '已连接',
      'settings.githubNotLoggedIn': '尚未登录 GitHub',
      'settings.githubGhMissing': '未安装 GitHub CLI（gh）',
      'settings.githubInstall': '安装：{command} — 或从 {url} 下载',
      'settings.githubLogin': '登录 GitHub',
      'settings.githubOpening': '正在打开 GitHub 登录…',
      'settings.githubWaiting': '请在浏览器或终端中完成登录，然后点击“检查连接”。',
      'settings.githubLoginFailed': '无法开始登录：{message}',
      'settings.githubAuthError': '无法检查授权：{message}',
      'settings.connectionCheck': '检查连接',
      'settings.orgs': '组织',
      'settings.orgsPlaceholder': 'my-org, another-org',
      'settings.orgsHint': '以逗号分隔，最多 10 个；留空会自动检测账号所属的最多 10 个组织。',
      'settings.sourcesEffective': '已连接：{list}',
      'settings.refresh': '自动刷新',
      'settings.refreshHint': '页面轮询快照的频率。标题栏的“刷新数据”按钮始终请求 GitHub 的最新数据。',
      'settings.refreshHintForges': '页面轮询快照的频率。标题栏的“刷新数据”按钮始终请求 {forges} 的最新数据。',
      'settings.refreshHintAny': '页面轮询快照的频率。标题栏的“刷新数据”按钮始终读取最新数据。',
      'settings.green': '“可以合并”中只显示 CI 通过的',
      'settings.greenHint': '如果仓库允许在检查失败时合并，请关闭此项。',
      'settings.bots': '将机器人的审核算作我的审核',
      'settings.botsHint': '例如你的审核机器人使用单独的机器人账号时。',
      'settings.save': '保存',
      'settings.cancel': '取消',
      'settings.saving': '正在保存…',
      'settings.saved': '设置已保存——正在应用并刷新数据…',
      'settings.error': '无法保存设置',
      'settings.saveErrorTitle': '上次设置未能应用',
      'settings.saveErrorDetail': '{message}。请打开设置并重新保存。',
      'settings.invalidAgents': '请检查智能体：ID 使用字母/数字，名称为必填，命令中必须恰好有一个 {prompt}——作为不带引号的独立单词或位于 --flag= 之后，且在程序名之后；不得包含 ; | & > < ( )、# 注释或 $( )、${ }、反引号替换。',
      'settings.applying': '主机已接受设置并正在重启——正在确认设置是否已保存…',
      'settings.discardTitle': '放弃未保存的更改？',
      'settings.discard': '放弃',
      'settings.keepEditing': '继续编辑',
      'settings.agentsUnusable': '无法启动的已保存智能体：{n}',
      'settings.agentsUnusableHint': '命令中必须恰好有一个 {prompt}，作为不带引号的独立单词或位于 --flag= 之后。这些智能体已在下方标出：请修正命令或删除该智能体，然后保存。',
      'settings.agentUnusableRow': '此命令无法启动：请修正或删除该智能体。',
      'settings.agentInvalidRow': '请检查此智能体的名称和命令。',
      'settings.invalidAgent': '请检查智能体“{agent}”：名称和命令均为必填。',
      'settings.invalidAgentCommand': '智能体“{agent}”的命令不被接受：必须恰好有一个 {prompt}，作为不带引号的独立单词或位于 --flag= 之后，且在程序名之后；不得包含 ; | & > < ( )、# 注释或替换。',
      'settings.invalidScenarioAgent': '场景“{scenario}”绑定了未知智能体“{agent}”——请选择其他智能体。',
      'settings.scenarioAgentUnknown': '未知智能体（{agent}）',
      'settings.unavailable': '此配置无法从面板保存设置——请编辑 cordis.patch.yml 中该插件的配置。',
      'settings.applyHint': '修改通常无需重启插件即可生效；面板会自动刷新。',
      'settings.minutes': '{n} 分钟',
      'settings.hours': '{n} 小时',
      'settings.minuteUnit': '分钟',
      'settings.custom': '自定义…',
      'settings.invalidRefresh': '自动刷新间隔必须在 15 到 3600 秒之间。',
      'settings.done': '完成',
      'settings.auto': '自动',
      'settings.personal': '个人仓库',
      'settings.personalHint': '将个人仓库作为单独来源显示。',
      'source.personal': '个人',
      'source.onForge': '{forge} · {source}',
      'source.personalOf': '{login}（个人）',
      'row.forge': '来自 {forge}',
      'row.gitcodeMentionHint': '在 GitCode 的通知中打开之前，它在 GitCode 上一直是未读；直接打开议题或拉取请求不会将其标为已读。',
      'launch.forgeUnavailable': '{forge} 的行不支持启动智能体',
      'launch.hostUnavailable': '暂不支持从来自 {host} 的 {forge} 行启动智能体',
      'filter.allSources': '所有来源',
      'settings.loading': '正在读取设置…',
      'launch.title': '打开任务',
      'launch.terminalTarget': '终端',
      'launch.shellOpened': '已在 {cwd} 打开 {terminal}',
      'launch.shellConnecting': '正在连接 {alias} 的终端',
      'launch.openWith': '打开方式',
      'launch.open': '打开',
      'launch.chooseAgent': '选择智能体',
      'launch.tooLong': '请将草稿缩短至 16,000 个字符。',
      'launch.prompt': '提示词',
      'settings.addSshHost': '添加 SSH 主机…',
      'settings.useHost': '使用主机',
      'settings.renameHost': '重命名已保存的主机…',
      'settings.applyRename': '重命名',
      'settings.aliasInUse': '已有主机使用此别名。',
      'settings.localOverride': '本机智能体例外 · {agent}',
      'settings.useMachineDefault': '使用机器默认设置',
      'settings.foldersOn': '仓库目录所在主机',
      'settings.forgetHost': '清除此主机的已保存设置',
      'settings.scanAgain': '重新扫描',
      'settings.foundAgents': '找到的智能体：{n}',
      'settings.autoAgent': '自动（首个检测到的智能体）',
      'settings.manualSshAgent': '未能检查已安装的智能体：{error}。请手动选择或重试。',
      'launch.machine': '运行位置',
      'launch.local': '本机',
      'settings.environments': '启动环境',
      'settings.inboxSection': '收件箱',
      'settings.agentsSection': '智能体',
      'settings.manageAgents': '配置本机智能体',
      'settings.ssh.connected': '已连接。可用智能体：{agents}',
      'settings.ssh.none': '未找到',
      'settings.ssh.credentialPresent': '此主机上有 {forge} 令牌，在这里启动的智能体可以调用 {forge} API。',
      'settings.ssh.credentialMissing': '此主机上没有 {forge} 令牌，在这里启动的智能体无法调用 {forge} API。',
      'settings.ssh.folderError': '第 {n} 行：请输入绝对路径或 ~/projects。',
      'settings.ssh.folderLimit': '最多可输入八个文件夹。',
      'launch.prepare': '准备草稿',
      'launch.copyPrompt': '复制提示',
      'launch.promptCopied': '已复制提示',
      'launch.manualCopy': '请手动复制已选中的提示',
      'settings.byTask': '按任务选择',
      'launch.sshConnecting': '正在连接 {alias} · {agent}。实际工作目录将显示在终端中。',
      'settings.sshServers': 'SSH 目标',
      'settings.ssh.alias': 'SSH 别名',
      'settings.ssh.cwd': '远程目录（绝对路径）',
      'settings.ssh.folders': '仓库文件夹（每行一个路径）',
      'settings.ssh.alternatives': '备选智能体',
      'settings.ssh.saveFolders': '请先保存 SSH 目标及其文件夹，再查找仓库。',
      'settings.ssh.scanFailed': '无法搜索此服务器。请检查 SSH 能否在无需输入密码的情况下连接。',
      'settings.sshAdd': '添加目标',
      'settings.sshRemove': '移除目标',
      'launch.default': '默认',
      'launch.notInstalled': '未安装',
      'launch.agentShellAlias': 'shell 别名或函数——请使用路径',
      'launch.agentNotExecutable': '不可执行',
      'launch.opening': '正在打开…',
      'launch.failed': '无法打开终端',
      'launch.cloneMissing': '未找到 {repo} 的本地克隆',
      'launch.cloneHint': '运行克隆命令后重试。',
      'launch.copyClone': '复制克隆命令',
      'launch.copied': '已复制',
      'launch.configure': '配置',
      'launch.agentMissing': 'PATH 中未找到智能体“{agent}”',
      'launch.noAgents': '尚未配置智能体',
      'launch.settingsHint': '智能体、启动场景与仓库文件夹在「设置」中配置。',
      'launch.retry': '重试',
      'settings.terminal': '终端与智能体',
      'settings.terminalHint': '选择从行和分类中打开草稿的位置。',
      'settings.defaultAgent': '默认智能体',
      'settings.defaultAgentFallback': '{missing} 无法启动（{reason}），启动时改用 {used}。',
      'settings.defaultDshUnavailable': '当前 DSH 版本无法从这里打开对话，启动时改用 {used}。',
      'settings.agentsHint': '名称会显示在菜单中；内部 ID 自动保留。启动命令；{prompt} 会替换为初始提示。程序通过交互式登录 shell 的 PATH 查找。请仅使用一次 {prompt}：作为不带引号的独立单词（claude {prompt}）或位于 --flag= 之后（aider --message={prompt}）。',
      'settings.agentName': '名称',
      'settings.agentCommand': '命令',
      'settings.agentAdd': '添加智能体',
      'settings.agentFind': '查找智能体',
      'settings.agentFinding': '正在扫描…',
      'settings.agentFound': '已添加智能体：{n}。请记得保存。',
      'settings.agentFindNone': '未找到新的智能体',
      'settings.agentFindFailed': '无法扫描本机：{message}',
      'settings.agentRemove': '删除智能体',
      'settings.advanced': '高级：仓库文件夹',
      'settings.advancedHint': '仅当终端无法自动找到克隆时需要。默认情况下插件会自行搜索克隆。',
      'settings.cloneDirs': '仓库文件夹',
      'settings.cloneDirsHint': '插件会搜索 Git 工作副本。每行一个路径；留空会自动发现主目录中的项目根目录，然后使用默认目录：{list}。',
      'settings.cloneDirsPlaceholder': '~/Projects',
      'settings.repoPaths': '仓库路径例外',
      'settings.overrideRepo': '仓库',
      'settings.overrideFolder': '本机文件夹',
      'settings.addRepoPath': '添加例外',
      'settings.removeRepoPath': '移除例外',
      'settings.invalidRepoPaths': '第 {n} 项：请输入仓库（owner/repo）及本机文件夹。',
      'settings.duplicateRepoPath': '第 {n} 项：此仓库已有路径例外。',
      'settings.scan': '查找仓库',
      'settings.pickFolder': '选择文件夹…',
      'settings.picking': '选择中…',
      'settings.pickFailed': '无法打开系统文件夹选择器。',
      'settings.scanning': '正在扫描…',
      'settings.scanResult': '找到仓库：{n}',
      'settings.scanEmpty': '未找到仓库',
      'settings.scanFailed': '无法扫描目录',
      'settings.terminalNote': '启动会共用一个 Triage Desk 窗口并以标签页打开。macOS：已安装 iTerm2 时使用其标签页，否则打开新的 Terminal.app 窗口；Windows：Windows Terminal（新标签页）或 PowerShell；Linux：$TERMINAL 指定的终端（支持时使用新标签页）。对同一条目重新启动同一智能体会在终端支持时聚焦其标签页。智能体退出后窗口保留，并停在 shell。',
      'launch.draft': '已在 {terminal} 中打开 {agent}（{cwd}）：提示已填入输入框，尚未发送——检查后按 Enter',
      'launch.paste': '已在 {terminal} 中打开 {agent}（{cwd}）：提示将出现在输入框中，尚未发送——检查后按 Enter',
      'launch.clipboard': '已在 {terminal} 中打开 {agent}（{cwd}）：提示已复制到剪贴板——按 {keys} 粘贴后发送',
      'launch.pasteBlocked.python-missing': ' · 安装 Python 3 后即可自动填入提示',
      'launch.pasteBlocked.python-clt': ' · 运行 xcode-select --install 后即可自动填入提示',
      'launch.pasteBlocked.windows-old': ' · 自动填入提示需要 Windows 10 1809 或更高版本',
      'launch.terminalFallback': ' · 所选终端未安装',
      'launch.via.draft': '在 {terminal} 中打开 · 提示在输入框中，尚未发送',
      'launch.via.paste': '在 {terminal} 中打开 · 提示自动填入输入框，尚未发送',
      'launch.via.clipboard': '在 {terminal} 中打开 · 提示复制到剪贴板（{keys}）',
      'settings.terminalApp': '智能体打开位置',
      'settings.terminalAuto': '自动——{app}',
      'settings.terminalAutoNone': '自动',
      'settings.terminalMissing': '{app}（未安装）',
      'settings.terminalTabs': '每份草稿都在当前 {app} 窗口的新标签页中打开。',
      'settings.terminalWindows': '每次启动都会打开一个新的 {app} 窗口。',
      'settings.promptDelivery': '提示传递方式',
      'settings.promptDeliveryHint': '适用于没有原生草稿功能的智能体。Claude Code 以自己的草稿方式打开提示（在 Windows 上仅限不是包管理器包装程序的 .exe；通过 npm 安装的 .cmd 或 Scoop、bun 的包装程序也按此方式接收提示）。',
      'settings.deliveryPaste': '填入智能体',
      'settings.deliveryPasteHint': '提示会出现在智能体的输入框中，尚未发送。检查后按 Enter。',
      'settings.deliveryRecommended': '推荐',
      'settings.deliveryClipboard': '复制到剪贴板',
      'settings.deliveryClipboardHint': '智能体以空白状态打开；请自行按 {keys} 粘贴提示。',
      'settings.pasteUnavailable.python-missing': '需要本机安装 Python 3；在此之前提示会复制到剪贴板。',
      'settings.pasteUnavailable.python-clt': '需要命令行工具中的 Python 3：请运行 xcode-select --install。在此之前提示会复制到剪贴板。',
      'settings.pasteUnavailable.windows-old': '需要 Windows 10 1809 或更高版本；提示会复制到剪贴板。',
      'launch.workspaceFallback': ' · 未找到仓库，已在工作区打开',
      'launch.scenarios': '场景',
      'launch.agent': '智能体',
      'launch.dshTarget': 'DSH — 本应用',
      'launch.dshDraft': '已打开新的 DSH 会话：提示已填入输入框，尚未发送——检查后按 Enter',
      'launch.dshFailed': '无法打开 DSH 会话',
      'launch.dshHostOutdated': '插件主机仍是旧版本：请关闭再启用插件，然后刷新页面',
      'launch.sectionScenarios': '打开此组',
      'meta.optionalReview': '可选审核',
      'launch.optionalHint': '使用“选择”可指定 PR，包括可选审核。',
      'launch.replyFeedbackOne': '回复 {n} 个 PR 的反馈',
      'launch.replyFeedback': '回复 {n} 个 PR 的反馈',
      'launch.reviewOne': '审核 {n} 个 PR',
      'launch.review': '审核 {n} 个 PR',
      'launch.rereviewOne': '复审 {n} 个 PR',
      'launch.rereview': '复审 {n} 个 PR',
      'launch.sectionTitle': '打开此组的草稿',
      'launch.trimmed': ' · 提示已截断：{shown}/{total}',
      'launch.countSuffix': ' · {n} 项',
      'scenario.link.name': '仅链接',
      'scenario.review-pr.name': '审查此 PR',
      'scenario.rereview-pr.name': '复查更改',
      'scenario.fix-pr.name': '修复此 PR',
      'scenario.reply-thread.name': '回复讨论串',
      'scenario.triage-issue.name': '梳理 Issue',
      'scenario.review-all.name': '审查所有待我处理的 PR',
      'scenario.fix-mine.name': '修复我的 PR',
      'scenario.triage-new.name': '梳理新任务',
      'scenario.reply-mentions.name': '回复提及',
      'settings.scenarios': '提示模板',
      'settings.scenariosHint': '在这里设置各项任务的提示词。默认使用适用于该任务的第一个已启用模板，也可在下方指定默认模板。',
      'settings.scenarioAdd': '添加场景',
      'settings.scenarioRemove': '删除场景',
      'settings.scenarioUp': '上移',
      'settings.scenarioDown': '下移',
      'settings.scenarioReset': '重置场景',
      'settings.scenarioResetAll': '重置所有场景',
      'settings.scenarioScope': '范围',
      'settings.scenarioScopeItem': '单行',
      'settings.scenarioScopeSection': '分类',
      'settings.scenarioSections': '分类',
      'settings.scenarioPrompt': '提示',
      'settings.scenarioPromptHint': '占位符：{url}、{repo}、{author}、{reason}、{links}、{count}、{section}、{date}。未知标记保持原样。',
      'settings.scenarioAgent': '智能体',
      'settings.scenarioAgentDefault': '默认',
      'settings.scenarioEnabled': '启用',
      'settings.scenarioProtected': '“仅链接”不可删除或禁用，且必须包含 {url}。',
      'settings.scenarioPreview': '提示预览',
      'settings.scenarioPreviewNote': '在 GitHub 条目上，未修改的内置模板使用 GitHub 自己的文本（含 gh 命令），修改过的模板会在末尾附上一段关于 gh 的简短说明。',
      'settings.scenarioPreviewNoteForges': '对于 {forges} 的条目，未修改的内置模板改用该平台自己的文本，修改过的模板会在末尾附上一段关于该平台工具的简短说明。',
      'settings.scenarioDefault': '默认场景',
      'settings.invalidScenarios': '请检查场景：ID、名称、分类、提示和智能体。',
    }

    /* ---------------------------------------------------------------- styles */

    const CSS = `
      .adx-root {
        --adx-bg: var(--dsw-alias-bg-base);
        --adx-ink: var(--dsw-alias-label-primary);
        --adx-ink-2: var(--dsw-alias-label-secondary);
        --adx-ink-3: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
        --adx-ink-4: var(--dsw-alias-label-caption, var(--dsw-alias-label-secondary));
        --adx-hairline: var(--dsw-alias-border-l3, var(--dsw-alias-border-l1));
        --adx-hairline-soft: var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
        --adx-module: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2));
        --adx-hover: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1));
        --adx-active: var(--dsw-alias-interactive-bg-active, var(--adx-hover));
        --adx-skeleton: var(--dsw-alias-bg-skeleton, var(--dsw-alias-bg-layer-2));
        --adx-info: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
        --adx-ok: var(--dsw-alias-state-success-primary);
        --adx-warn: var(--dsw-alias-state-warn-primary);
        --adx-err: var(--dsw-alias-state-error-primary);
        --adx-idle: var(--dsw-alias-state-idle-primary);
        --adx-ring: var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        --adx-ring-w: var(--dsw-focus-ring-width, 2px);

        box-sizing: border-box;
        position: relative;
        display: flex; flex-direction: column;
        height: 100%; min-height: 0; overflow: hidden;
        background: var(--adx-bg); color: var(--adx-ink);
        font-size: 14px; line-height: 1.6;
      }
      .adx-root *, .adx-root *::before, .adx-root *::after { box-sizing: border-box; }
      /* DSH marks its dark theme on <body>; native parts that ignore the
         theme tokens (scrollbars, the select list's own chrome) follow
         color-scheme. Option colors are set from the tokens below. */
      body[data-ds-dark-theme] .adx-root { color-scheme: dark; }
      .adx-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-gutter: stable; }
      .adx-col { max-width: 960px; margin: 0 auto; padding: 0 clamp(24px, 4vw, 48px) 48px; }

      .adx-head {
        position: sticky; top: 0; z-index: 2;
        display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between;
        gap: 16px; padding: 28px 0 12px;
        background: var(--adx-bg);
        border-bottom: 0.5px solid transparent;
        transition: border-color 140ms ease;
      }
      .adx-head[data-stuck='true'] { border-bottom-color: var(--adx-hairline-soft); }
      html[data-platform='darwin'] .adx-head { padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px)); }
      .adx-heading { min-width: 0; max-width: 100%; }
      .adx-title-row { display: flex; align-items: center; gap: 10px; }
      .adx-title-row h1 { margin: 0; font-size: 20px; line-height: 28px; font-weight: 500; }
      .adx-total {
        display: inline-flex; align-items: center; justify-content: center;
        min-width: 20px; height: 20px; padding: 0 6px;
        border-radius: 999px; corner-shape: round;
        background: var(--adx-module); color: var(--adx-ink-2);
        font-size: 12px; line-height: 18px; font-weight: 500; font-variant-numeric: tabular-nums;
      }
      .adx-total-wrap { position: relative; display: inline-flex; }
      .adx-total { cursor: default; }
      .adx-total:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 2px; }
      .adx-tooltip {
        position: absolute; z-index: 40; top: calc(100% + 8px); left: -4px; transform: translateY(-2px);
        display: flex; flex-direction: column; gap: 2px;
        width: max-content; max-width: min(320px, 80vw); padding: 8px 10px; border-radius: 8px;
        background: var(--dsw-alias-bg-elevated, var(--adx-module)); color: var(--adx-ink-2);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2), inset 0 0 0 0.5px var(--adx-hairline);
        font-size: 12px; line-height: 18px; font-weight: 400; text-align: left; white-space: normal;
        opacity: 0; visibility: hidden; pointer-events: none;
        transition: opacity 120ms ease, transform 120ms ease, visibility 0s linear 120ms;
      }
      /* Bridges the gap above the hint, so the pointer can move onto it
         without leaving the hover (WCAG 1.4.13, hoverable). */
      .adx-tooltip::before { content: ''; position: absolute; left: 0; right: 0; bottom: 100%; height: 8px; }
      .adx-tooltip strong { color: var(--adx-ink); font-weight: 500; }
      .adx-tooltip-quiet { color: var(--adx-ink-3); }
      /* Hover waits a moment so a passing pointer does not flash it; focus
         shows it at once; Escape (data-dismissed) hides it until leave/blur. */
      .adx-total-wrap:hover .adx-tooltip { transition-delay: 300ms, 300ms, 0s; }
      /* Shown at once on focus: the base 120 ms visibility delay is for hiding. */
      .adx-total:focus-visible + .adx-tooltip { transition-delay: 0s; }
      .adx-total-wrap:hover .adx-tooltip,
      .adx-total:focus-visible + .adx-tooltip { opacity: 1; visibility: visible; transform: translateY(0); pointer-events: auto; }
      .adx-total-wrap[data-dismissed='true'] .adx-tooltip { opacity: 0; visibility: hidden; pointer-events: none; }
      @media (prefers-reduced-motion: reduce) { .adx-tooltip { transition: none; } }
      .adx-sub { display: flex; flex-wrap: wrap; align-items: center; gap: 4px;
                 margin: 4px 0 0; color: var(--adx-ink-2); font-size: 13px; line-height: 20px;
                 font-variant-numeric: tabular-nums; }
      .adx-sub-sep { opacity: 0.55; }
      .adx-toolbar { display: flex; flex: 0 1 auto; flex-wrap: wrap; align-items: center;
                     justify-content: flex-end; gap: 8px; }

      .adx-btn {
        box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
        gap: 6px; height: 32px; padding: 0 12px; border: 0; border-radius: var(--dsw-radius-md, 12px);
        background: transparent; color: var(--adx-ink); font: inherit; font-size: 13px; line-height: 20px;
        cursor: pointer; transition: background 110ms ease;
      }
      .adx-btn--outline { box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--adx-hairline); }
      .adx-btn--primary {
        background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary));
        color: var(--dsw-alias-label-primary-foreground);
      }
      @media (hover: hover) { .adx-btn--primary:hover:not(:disabled) {
        background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); } }
      @media (hover: hover) { .adx-btn:hover:not(:disabled) { background: var(--adx-hover); } }
      .adx-btn:active:not(:disabled) { background: var(--adx-active); }
      .adx-btn:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 1px; }
      .adx-btn:disabled { opacity: 0.4; cursor: not-allowed; }

      .adx-icon-btn {
        display: inline-flex; align-items: center; justify-content: center;
        width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--dsw-radius-sm, 8px);
        background: transparent; color: var(--adx-ink-4); cursor: pointer;
        transition: background 110ms ease, color 110ms ease;
      }
      @media (hover: hover) { .adx-icon-btn:hover:not(:disabled) { background: var(--adx-hover); color: var(--adx-ink-2); } }
      .adx-icon-btn:active:not(:disabled) { background: var(--adx-active); }
      .adx-icon-btn:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 1px; }
      .adx-icon-btn:disabled { opacity: 0.5; cursor: default; }
      .adx-icon-btn[data-spinning] svg { animation: adx-spin 900ms linear infinite; }
      @keyframes adx-spin { to { transform: rotate(360deg); } }

      .adx-filters { display: flex; flex-wrap: nowrap; align-items: center; gap: 8px 12px; margin: 4px 0 14px; overflow-x: auto; scrollbar-width: none; }
      .adx-filters::-webkit-scrollbar { display: none; }
      .adx-filters--sources { margin-top: -8px; }
      .adx-filters--sources .adx-chip { height: 24px; font-size: 12px; line-height: 18px; color: var(--adx-ink-4); }
      .adx-meta-source {
        color: var(--adx-ink-2); font-size: 11px; font-weight: 500;
        padding: 0 6px; border-radius: 999px; background: var(--adx-module);
      }
      .adx-chip {
        display: inline-flex; flex: none; align-items: center; gap: 6px;
        height: 28px; padding: 0 10px; border: 0; border-radius: 14px;
        background: transparent; color: var(--adx-ink-3);
        font: inherit; font-size: 14px; line-height: 22px; white-space: nowrap; cursor: pointer;
      }
      .adx-chip[aria-pressed='true'] { background: var(--adx-hover); color: var(--adx-ink); }
      @media (hover: hover) { .adx-chip:hover { background: var(--adx-hover); } }
      .adx-chip:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 1px; }
      .adx-chip-count { font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; color: var(--adx-ink-4); }
      .adx-chip[aria-pressed='true'] .adx-chip-count { color: var(--adx-ink-2); }
      .adx-chip[data-zero='true'] { color: var(--adx-ink-4); }
      .adx-chip--snoozed { gap: 5px; color: var(--adx-ink-4); }
      .adx-chip--snoozed svg { flex: none; }

      .adx-search {
        display: flex; align-items: center; gap: 8px; height: 36px; margin: 0 0 20px; padding: 0 10px;
        border: 1px solid var(--adx-hairline-soft); border-radius: 12px; color: var(--adx-ink-3);
        transition: border-color 0.15s, box-shadow 0.15s;
      }
      @media (hover: hover) { .adx-search:hover { border-color: var(--adx-hairline-soft); } }
      .adx-search:focus-within {
        border-color: var(--adx-info);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--adx-info) 25%, transparent);
      }
      .adx-search > svg { flex: none; width: 14px; height: 14px; }
      .adx-search input {
        flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; background: transparent;
        outline: none; font: inherit; font-size: 14px; line-height: 22px; color: var(--adx-ink);
      }
      .adx-search input::placeholder { color: var(--adx-ink-4); }
      .adx-search input:focus-visible { outline: none; }
      .adx-search input::-webkit-search-cancel-button { display: none; }
      .adx-search-clear { flex: none; margin-right: -6px; }
      @media (pointer: coarse) { .adx-search input { font-size: 16px; } }

      .adx-section { display: flex; flex-direction: column; gap: 6px; margin-top: 24px; }
      .adx-section-head {
        position: relative; display: flex; align-items: center; gap: 10px;
        padding-inline-end: 8px;
      }
      .adx-section-title { flex: 0 1 auto; margin: 0; font-size: 14px; line-height: 22px; font-weight: 500; }
      .adx-section-count { font-size: 12px; line-height: 18px; color: var(--adx-ink-2); font-variant-numeric: tabular-nums; }
      .adx-section-spacer { flex: 1 1 auto; }
      .adx-section-controls { display: inline-flex; flex: none; align-items: center; gap: 6px; }
      .adx-section-toggle {
        display: inline-flex; align-items: center; justify-content: center; gap: 2px;
        width: 26px; height: 26px; padding: 0; border: 0; border-radius: var(--dsw-radius-sm, 8px);
        background: none; color: var(--adx-ink-4); font: inherit; cursor: pointer;
      }
      @media (hover: hover) { .adx-section-toggle:hover { color: var(--adx-ink-2); background: var(--adx-hover); } }
      .adx-section-toggle:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 1px; }
      .adx-section-launch { position: relative; flex: none; display: inline-flex; align-items: center; }
      .adx-section-launch .adx-launch-btn { width: 26px; height: 26px; }
      /* Mirrors .adx-row-actions (2px gap, 26px buttons): the header's snooze and
         chevron sit in the columns of a row's snooze and copy buttons. */
      .adx-section-actions { display: inline-flex; align-items: center; gap: 2px; flex: none; }
      .adx-section-actions .adx-icon-btn { width: 26px; height: 26px; }
      .adx-chevron { transition: transform 160ms ease; }
      .adx-chevron[data-collapsed='true'] { transform: rotate(-90deg); }
      @media (prefers-reduced-motion: reduce) { .adx-chevron { transition: none; } }

      .adx-list { display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0; list-style: none; }
      .adx-row { position: relative; display: flex; align-items: flex-start; gap: 12px; width: 100%;
                 padding: 8px; border-radius: 12px; }
      @media (hover: hover) { .adx-row:hover { background: var(--adx-hover); } }
      .adx-row:active { background: var(--adx-active); }
      .adx-row-glyph { flex: none; display: inline-flex; align-items: center; justify-content: center;
                       width: 16px; height: 20px; margin-top: 2px; color: var(--adx-ink-4); }
      .adx-row[data-tone='info'] .adx-row-glyph { color: var(--adx-info); }
      .adx-row[data-tone='warn'] .adx-row-glyph { color: var(--adx-warn); }
      .adx-row[data-tone='ok'] .adx-row-glyph { color: var(--adx-ok); }
      .adx-row[data-tone='err'] .adx-row-glyph { color: var(--adx-err); }
      .adx-row-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
      .adx-row-title {
        display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        font-size: 14px; line-height: 22px; font-weight: 500; color: var(--adx-ink); text-decoration: none;
      }
      .adx-row-title::after { content: ''; position: absolute; inset: 0; border-radius: 12px; }
      .adx-row-title:focus-visible { outline: none; }
      .adx-row-title:focus-visible::after {
        outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: -1px;
      }
      @media (hover: hover) { .adx-row:hover .adx-row-title { text-decoration: underline; text-underline-offset: 3px; } }
      .adx-feedback-action { position: relative; align-self: flex-start; z-index: 1; }
      .adx-row-meta { display: block; font-size: 13px; line-height: 21px; color: var(--adx-ink-3);
                      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .adx-row-meta > span + span::before { content: ' · '; padding: 0 2px; }
      .adx-meta-author { color: var(--adx-ink-2); }
      .adx-meta-repo { font-weight: 500; }
      .adx-meta-num { font-variant-numeric: tabular-nums; }
      .adx-row-end { position: relative; z-index: 1; flex: none; display: inline-flex; align-items: center; gap: 6px; }
      /*
       * Every row end is its own stacking context (z-index 1, above the
       * title's full-row link overlay), so later rows would paint over an open
       * menu and take its hover. The row or section header that owns the open
       * menu is lifted above its siblings instead.
       */
      .adx-row[data-menu-open='true'], .adx-section-head[data-menu-open='true'] { z-index: 20; }
      .adx-row-pills { display: inline-flex; align-items: center; gap: 6px; flex: none; }
      .adx-row-actions { display: inline-flex; align-items: center; gap: 2px; flex: none; opacity: 0; transition: opacity 110ms ease; }
      @media (hover: none) { .adx-row-actions { opacity: 1; } }
      @media (hover: hover) {
        .adx-row:hover .adx-row-actions, .adx-row:focus-within .adx-row-actions { opacity: 1; }
      }
      .adx-row-actions .adx-icon-btn { width: 26px; height: 26px; }

      .adx-pill {
        display: inline-flex; align-items: center; gap: 5px; flex: none;
        padding: 1px 8px; border-radius: 999px; corner-shape: round;
        font-size: 11px; line-height: 17px; font-weight: 500; white-space: nowrap;
        max-width: 220px; overflow: hidden; text-overflow: ellipsis;
      }
      .adx-pill[data-tone='neutral'] { background: var(--adx-module); color: var(--adx-ink-2); }
      .adx-pill[data-tone='outline'] { box-shadow: inset 0 0 0 0.5px var(--adx-hairline); color: var(--adx-ink-3); }
      /* Flex items take no text-overflow: a long label ellipsizes in its own span. */
      .adx-pill-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .adx-pill[data-tone='info'] { background: color-mix(in srgb, var(--adx-info) 10%, transparent); color: var(--adx-info); }
      .adx-pill[data-tone='success'] { background: color-mix(in srgb, var(--adx-ok) 10%, transparent); color: var(--adx-ok); }
      .adx-pill[data-tone='warning'] { background: color-mix(in srgb, var(--adx-warn) 12%, transparent); color: var(--adx-warn); }
      .adx-pill[data-tone='danger'] { background: color-mix(in srgb, var(--adx-err) 10%, transparent); color: var(--adx-err); }
      .adx-pill-dot { width: 5px; height: 5px; border-radius: 50%; corner-shape: round; background: currentColor; flex: none; }

      .adx-notice {
        display: flex; align-items: flex-start; flex-wrap: wrap; gap: 9px;
        margin: 0 0 18px; padding: 12px 14px; border-radius: 10px;
        background: var(--dsw-specific-sidebar-fill, var(--adx-module));
        color: var(--adx-ink-2); font-size: 12px; line-height: 20px;
      }
      .adx-notice-body { flex: 1 1 240px; min-width: 0; }
      .adx-notice-list { margin: 4px 0 0; padding: 0 0 0 16px; color: var(--adx-ink-2); font-size: 12px; line-height: 19px; }
      .adx-notice-list li { overflow-wrap: anywhere; }
      .adx-notice-list li + li { margin-top: 2px; }
      .adx-limits-details { flex: 1 1 auto; min-width: 0; }
      .adx-limits-summary { list-style: none; cursor: pointer; border-radius: 6px; }
      .adx-limits-summary::-webkit-details-marker { display: none; }
      .adx-limits-summary:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 2px; }
      .adx-limits-toggle { color: var(--adx-info); white-space: nowrap; }
      .adx-limits-details[open] .adx-limits-toggle--show,
      .adx-limits-details:not([open]) .adx-limits-toggle--hide { display: none; }
      .adx-limits-link { display: inline-block; margin-top: 6px; color: var(--adx-info); font-size: 12px; text-decoration: none; }
      .adx-limits-link:hover { text-decoration: underline; }
      .adx-limits-link:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 2px; border-radius: 4px; }
      .adx-notice .adx-btn { margin-left: auto; }
      .adx-notice[data-tone='warning'] {
        background: color-mix(in srgb, var(--adx-warn) 8%, transparent);
        box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--adx-warn) 35%, transparent);
      }
      .adx-notice[data-tone='error'] {
        background: color-mix(in srgb, var(--adx-err) 8%, transparent);
        box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--adx-err) 32%, transparent);
      }
      .adx-notice strong { display: block; font-weight: 500; color: var(--adx-ink); }
      .adx-notice-detail { display: block; color: var(--adx-ink-3); font-size: 11.5px; overflow-wrap: anywhere; }
      .adx-agents-unusable { margin: 0; }
      .adx-agent-row[data-invalid='true'] .adx-agent-command {
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--adx-warn) 60%, transparent);
      }
      .adx-agent-invalid-note { margin: -4px 0 0; color: var(--adx-warn); font-size: 11.5px; line-height: 16px; }

      .adx-leave-confirm {
        flex: 1 1 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
        padding: 10px 14px; border-radius: 10px;
        background: color-mix(in srgb, var(--adx-warn) 8%, transparent);
        box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--adx-warn) 35%, transparent);
        color: var(--adx-ink); font-size: 13px; line-height: 20px;
      }
      .adx-leave-confirm-text { flex: 1 1 200px; }

      .adx-empty { display: flex; align-items: center; flex-direction: column; padding: 48px 20px; text-align: center;
                   color: var(--adx-ink-3); font-size: 14px; }
      .adx-empty-glyph { display: inline-flex; margin-bottom: 12px; color: var(--adx-ink-4); }
      .adx-empty-title { margin: 0 0 8px; font-size: 14px; line-height: 1.6; font-weight: 400; color: var(--adx-ink-3); }
      .adx-empty p { margin: 0; }
      .adx-empty-action { margin-top: 16px; }

      .adx-skeleton { display: flex; flex-direction: column; gap: 10px; padding-top: 8px; }
      .adx-skeleton-row { display: flex; flex-direction: column; gap: 8px; padding: 8px; }
      .adx-skeleton-bar { height: 12px; border-radius: var(--dsw-radius-xs, 4px); background: var(--adx-skeleton);
                          animation: adx-skeleton 2s cubic-bezier(0.36, 0, 0.64, 1) infinite; }
      .adx-skeleton-bar[data-width='short'] { width: min(240px, 50%); }
      .adx-skeleton-bar[data-width='meta'] { width: min(360px, 70%); height: 10px; animation-delay: 120ms; }
      @keyframes adx-skeleton { 0% { opacity: 1 } 40% { opacity: 0.6 } 80%, 100% { opacity: 1 } }
      @media (prefers-reduced-motion: reduce) { .adx-skeleton-bar { animation: none; } }

      .adx-subhead {
        margin: 10px 0 2px; padding: 0 8px; list-style: none;
        color: var(--adx-ink-4); font-size: 11.5px; line-height: 18px;
        text-transform: none; letter-spacing: 0.01em;
      }
      .adx-row[data-muted='true'] .adx-row-title { color: var(--adx-ink-2); font-weight: 400; }
      .adx-row[data-muted='true'] .adx-row-glyph { color: var(--adx-ink-4); }
      .adx-row[data-muted='true'] .adx-meta-author { color: var(--adx-ink-3); opacity: 1; }
      @media (hover: hover) { .adx-row[data-muted='true']:hover { background: color-mix(in srgb, var(--adx-hover) 60%, transparent); } }
      /* Dim the content, not the row: a launch menu opened from a snoozed row
         must stay opaque. */
      .adx-row[data-snoozed='true'] > .adx-row-glyph,
      .adx-row[data-snoozed='true'] > .adx-row-main,
      .adx-row[data-snoozed='true'] .adx-row-pills { opacity: 0.6; }
      .adx-row[data-snoozed='true'] .adx-row-actions,
      .adx-row[data-menu-open='true'] .adx-row-actions { opacity: 1; }
      .adx-meta-snooze { color: var(--adx-ink-2); }
      .adx-row-snooze { position: relative; flex: none; display: inline-flex; align-items: center; }
      .adx-row-snooze .adx-icon-btn[data-active='true'] { background: var(--adx-hover); color: var(--adx-ink); }
      .adx-unsnooze { height: 24px; padding: 0 8px; font-size: 11.5px; line-height: 16px; }
      /* Select mode: a checkbox column before the glyph; the row selects, the
         title does not navigate. */
      .adx-row-select { position: relative; z-index: 1; flex: none; display: inline-flex; align-items: center; height: 20px; margin-top: 2px; }
      .adx-check {
        flex: none; display: inline-flex; align-items: center; justify-content: center;
        width: 16px; height: 16px; padding: 0; border: 1px solid var(--adx-ink-4); border-radius: 4px;
        background: transparent; color: var(--dsw-alias-bg-base, #fff); cursor: pointer;
      }
      .adx-check svg { opacity: 0; }
      .adx-check[aria-checked='true'], .adx-check[aria-checked='mixed'] { background: var(--adx-info); border-color: var(--adx-info); }
      .adx-check[aria-checked='true'] svg, .adx-check[aria-checked='mixed'] svg { opacity: 1; }
      .adx-check:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 1px; }
      .adx-section-head > .adx-check { margin-right: 8px; }
      .adx-row[data-select-mode='true'], .adx-row[data-select-mode='true'] .adx-row-title { cursor: default; }
      @media (hover: hover) { .adx-row[data-select-mode='true']:hover .adx-row-title { text-decoration: none; } }
      .adx-search-row { display: flex; align-items: center; gap: 8px; margin: 0 0 20px; }
      .adx-search-row > .adx-search { flex: 1; min-width: 0; margin: 0; }
      .adx-select-toggle { flex: none; height: 32px; }
      .adx-select-toggle[aria-pressed='true'] { background: var(--adx-hover); }
      .adx-row[data-selected='true'] { background: color-mix(in srgb, var(--adx-info) 9%, transparent); }
      .adx-selection-bar {
        position: sticky; bottom: 12px; z-index: 25; display: flex; align-items: center; gap: 8px;
        margin-top: 12px; padding: 6px 8px 6px 14px; border-radius: 12px;
        background: var(--dsw-alias-bg-elevated, var(--adx-module));
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16), inset 0 0 0 0.5px var(--adx-hairline);
      }
      .adx-selection-count[data-empty='true'] { color: var(--adx-ink-3); font-weight: 400; }
      .adx-selection-count { font-size: 13px; line-height: 20px; font-weight: 500; color: var(--adx-ink); font-variant-numeric: tabular-nums; }
      .adx-selection-bar .adx-btn { height: 28px; padding: 0 10px; font-size: 12.5px; gap: 4px; }
      .adx-selection-snooze[data-active='true'] { background: var(--adx-hover); }
      .adx-foot { margin-top: 28px; padding-top: 12px; border-top: 0.5px solid var(--adx-hairline-soft);
                  color: var(--adx-ink-4); font-size: 12px; line-height: 18px; }

      .adx-icon-wrap { display: inline-flex; align-items: center; justify-content: center; position: relative; }
      /* Outside the mark's top-right corner: the prompt-queue mark keeps its
         rows on the right, which a badge over the corner would cover. Anchored
         by its left edge, so wider counts (23, 99+) grow away from the mark. */
      .adx-badge {
        position: absolute; top: -9px; left: calc(100% - 2px);
        display: inline-flex; align-items: center; justify-content: center;
        min-width: 12px; height: 12px; padding: 0 3px; box-sizing: border-box;
        border-radius: 999px; corner-shape: round;
        background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-base);
        font-size: 8px; line-height: 1; font-weight: 600; font-variant-numeric: tabular-nums;
      }

      .adx-auto { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: -4px 0 12px;
                  color: var(--adx-ink-3); font-size: 12px; line-height: 18px; }
      .adx-link { padding: 0; border: 0; background: none; color: var(--adx-info); font: inherit;
                  font-size: 12px; line-height: 18px; cursor: pointer;
                  text-decoration: underline; text-underline-offset: 2px; }
      .adx-link:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 2px; border-radius: 2px; }
      .adx-field-toggle { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 0;
                          border: 0; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; }
      .adx-field-toggle:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 2px; border-radius: 4px; }

      @media (max-width: 767px) {
        .adx-col { padding-inline: 20px; padding-bottom: 32px; }
        .adx-head { flex-direction: column; gap: 10px; }
        .adx-toolbar { width: 100%; justify-content: flex-start; }
        .adx-row-pills { display: none; }
        .adx-scenario-fields { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
      }
      .adx-auth { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
      .adx-auth > .adx-form-note { flex-basis: 100%; order: 1; }
      .adx-auth-line { flex: 1 1 16em; margin: 0; }
      .adx-auth-actions { display: flex; flex-wrap: wrap; gap: 6px; }
      .adx-draft, .adx-draft label, .adx-ssh-fields, .adx-ssh-fields .adx-launch-agent { display: grid; gap: 6px; }
      .adx-draft textarea { width: 100%; box-sizing: border-box; resize: vertical; }
      .adx-launch-menu:has(.adx-draft) { width: min(400px, 85vw); max-height: 70vh; overflow-y: auto; }
      .adx-run-on { display: grid; gap: 6px; font-weight: 500; }
      .adx-run-on-status, .adx-run-on-add { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .adx-run-on-status { font-size: 12px; color: var(--adx-ink-3); }
      .adx-alternative { display: inline-flex; align-items: center; gap: 4px; margin-right: 12px; }
      .adx-ssh-fields fieldset { min-width: 0; }
      .adx-ssh-fields fieldset label { display: inline-flex; margin-right: 12px; }
      .adx-ssh-fields [role=status]:empty { display: none; }
      .adx-form { display: flex; flex-direction: column; gap: 18px; max-width: 620px; padding-top: 6px; }
      .adx-form > .adx-advanced { padding-bottom: 14px; border-bottom: 1px solid var(--adx-hairline-soft); }
      .adx-advanced-summary { cursor: pointer; }
      .adx-form > .adx-advanced > summary { font-size: 15px; font-weight: 600; }
      .adx-form > .adx-advanced[open] > * + * { margin-block-start: 12px; }
      .adx-settings-heading { margin: 0 0 -8px; font-size: 12px; line-height: 18px; font-weight: 600; color: var(--adx-ink-3); }
      .adx-gitcode { display: grid; gap: 8px; }
      .adx-gitcode p { margin: 0; }
      .adx-gitcode-setup { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 13px; }
      .adx-gitcode-command { padding: 2px 6px; border-radius: 6px; background: var(--adx-hairline-soft);
                             font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
      .adx-gitcode-orgs { display: flex; flex-wrap: wrap; gap: 4px 0; }
      /* A Connections card's status, at the header's end; on a narrow panel it wraps under the title. */
      .adx-conn-status { float: inline-end; display: inline-flex; align-items: center; gap: 6px; max-width: 100%;
                         margin-inline-start: 12px; font-size: 13px; line-height: 22px; font-weight: 400; color: var(--adx-ink-2); }
      .adx-conn-status[data-tone='error'] { color: var(--adx-err); }
      .adx-conn-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--adx-ink-4); }
      .adx-conn-status[data-tone='ok'] .adx-conn-dot { background: var(--adx-ok); }
      .adx-conn-status[data-tone='warning'] .adx-conn-dot { background: var(--adx-warn); }
      .adx-conn-status[data-tone='error'] .adx-conn-dot { background: var(--adx-err); }
      /* The badge floats rather than making the summary a flex row, which would drop its disclosure marker. */
      .adx-advanced-summary:has(> .adx-conn-status)::after { content: ''; display: block; clear: both; }
      .adx-steps { display: grid; gap: 12px; margin: 0; padding-inline-start: 20px; font-size: 13px; }
      .adx-steps > li::marker { font-weight: 600; color: var(--adx-ink-2); }
      .adx-steps > li > * + *, .adx-gitcode-token > * + * { margin-block-start: 4px; }
      .adx-step-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; }
      a.adx-btn { text-decoration: none; }
      .adx-gitcode-details > summary { font-size: 13px; color: var(--adx-ink-2); }
      .adx-gitcode-details[open] > * + * { margin-block-start: 6px; }
      .adx-gitcode-sections { margin: 0; padding-inline-start: 18px; color: var(--adx-ink-4); font-size: 12px; line-height: 18px; }
      .adx-forge-mark { display: inline-flex; align-items: center; margin-inline-end: 6px; padding: 0 5px; border: 1px solid var(--adx-hairline-soft);
                        border-radius: 4px; font-size: 10px; line-height: 16px; font-weight: 600; color: var(--adx-ink-2); }
      /* A badge like the source pill after it: no " · " before that pill, which would draw inside it. */
      .adx-row-meta > .adx-forge-mark + span::before { content: none; }
      .adx-form-head { display: flex; align-items: center; gap: 8px; }
      .adx-form-head h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; }
      .adx-form-back { font-size: 13px; line-height: 20px; color: var(--adx-ink-2); }
      .adx-form-head--button { align-self: flex-start; padding: 2px 6px 2px 2px; margin-left: -6px;
                               border: 0; border-radius: var(--dsw-radius-sm, 8px); background: none;
                               font: inherit; cursor: pointer; }
      .adx-form-head--button:hover { background: var(--adx-hover); }
      .adx-form-head--button:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 1px; }
      .adx-form-head-icon { display: inline-flex; color: var(--adx-ink-3); }
      .adx-field { display: flex; flex-direction: column; gap: 6px; }
      .adx-field-label { font-size: 13px; line-height: 20px; font-weight: 500; color: var(--adx-ink); }
      .adx-field-hint { font-size: 12px; line-height: 18px; color: var(--adx-ink-3); }
      .adx-field-row { flex-direction: row; align-items: flex-start; justify-content: space-between; gap: 16px; }
      .adx-field-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .adx-choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px; }
      .adx-choice { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; text-align: left;
                    border: 1px solid var(--adx-hairline); border-radius: 10px; background: transparent;
                    color: inherit; font: inherit; cursor: pointer; transition: border-color 110ms ease, background 110ms ease; }
      .adx-choice:hover { background: var(--adx-hover); }
      .adx-choice[aria-checked='true'] { border-color: var(--adx-info); background: var(--adx-hover); }
      .adx-choice:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 2px; }
      .adx-choice-dot { flex: none; width: 16px; height: 16px; margin-top: 2px; border-radius: 50%;
                        border: 1.5px solid var(--adx-ink-4); box-sizing: border-box; }
      .adx-choice[aria-checked='true'] .adx-choice-dot { border: 5px solid var(--adx-info); }
      .adx-choice-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .adx-choice-title { display: flex; align-items: center; gap: 6px; font-size: 13px; line-height: 20px; font-weight: 500; }
      .adx-choice-badge { font-size: 11px; line-height: 16px; font-weight: 500; padding: 0 6px; border-radius: 999px;
                          color: var(--adx-info); background: var(--adx-module); }
      .adx-choice-hint { font-size: 12px; line-height: 18px; color: var(--adx-ink-3); }
      .adx-choice-warning { font-size: 12px; line-height: 18px; color: var(--adx-warn); }
      .adx-launch-via { margin: 0; padding: 0 12px 6px; font-size: 11.5px; line-height: 16px; color: var(--adx-ink-3); }
      .adx-input, .adx-select {
        box-sizing: border-box; width: 100%; height: 36px; padding: 0 10px;
        border: 1px solid var(--adx-hairline-soft); border-radius: 10px;
        background: transparent; color: var(--adx-ink); font: inherit; font-size: 14px; line-height: 22px;
        outline: none; transition: border-color 0.15s, box-shadow 0.15s;
      }
      .adx-input::placeholder { color: var(--adx-ink-4); }
      .adx-input:focus-visible, .adx-select:focus-visible {
        border-color: var(--adx-info);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--adx-info) 25%, transparent);
      }
      .adx-select { appearance: none; -webkit-appearance: none; padding-right: 30px;
        background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%);
        background-position: calc(100% - 15px) 15px, calc(100% - 10px) 15px;
        background-size: 5px 5px, 5px 5px; background-repeat: no-repeat; }
      /* Chromium on Windows and Linux draws a select's dropdown itself and
         paints each option with its own computed background and color; with
         none set it falls back to the light default, a white list under the
         plugin's light-on-dark text. macOS opens a native menu that ignores
         these. Option colors come from the DSH theme tokens, so the list
         follows the DSH theme rather than the OS one. */
      .adx-select option, .adx-select optgroup {
        background-color: var(--dsw-alias-bg-elevated, var(--adx-module)); color: var(--adx-ink);
      }
      .adx-select option[data-missing='true'] { color: var(--adx-ink-3); }
      .adx-select-custom { display: flex; align-items: center; gap: 8px; }
      .adx-select-custom .adx-select { flex: 1 1 auto; min-width: 0; }
      .adx-custom-wrap { display: inline-flex; align-items: center; gap: 6px; flex: 0 0 auto; }
      .adx-custom-number { flex: 0 0 96px; width: 96px; }
      .adx-custom-unit { color: var(--adx-ink-3); font-size: 12px; line-height: 16px; }
      .adx-path-actions { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
      .adx-switch {
        position: relative; flex: none; width: 36px; height: 20px; margin-top: 2px; padding: 0;
        border: 0; border-radius: 999px; background: var(--adx-module); cursor: pointer;
        transition: background 140ms ease;
      }
      .adx-switch[data-on='true'] { background: var(--adx-info); }
      .adx-switch:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 2px; }
      .adx-switch-knob {
        position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
        background: var(--adx-bg); transition: transform 140ms ease;
      }
      .adx-switch[data-on='true'] .adx-switch-knob { transform: translateX(16px); }
      .adx-form-actions { display: flex; align-items: center; gap: 10px; margin-top: 2px; }
      .adx-form-actions .adx-spacer { flex: 1; }
      .adx-form-status { font-size: 12px; line-height: 18px; color: var(--adx-ink-3); }
      .adx-form-status[data-tone='error'] { color: var(--adx-err); }
      .adx-form-status[data-tone='ok'] { color: var(--adx-ok); }
      .adx-form-status[data-tone='warning'] { color: var(--adx-warn); }
      .adx-form-note { margin: 0; color: var(--adx-ink-4); font-size: 12px; line-height: 18px; }
      @media (prefers-reduced-motion: reduce) { .adx-switch, .adx-switch-knob { transition: none; } }

      .adx-form-section-title {
        margin: 8px 0 -6px; padding-top: 18px; border-top: 0.5px solid var(--adx-hairline-soft);
        font-size: 14px; line-height: 22px; font-weight: 500; color: var(--adx-ink);
      }
      .adx-textarea {
        box-sizing: border-box; width: 100%; min-height: 68px; padding: 8px 10px;
        border: 1px solid var(--adx-hairline-soft); border-radius: 10px;
        background: transparent; color: var(--adx-ink); font: inherit; font-size: 13px; line-height: 20px;
        resize: vertical; outline: none; transition: border-color 0.15s, box-shadow 0.15s;
      }
      .adx-textarea::placeholder { color: var(--adx-ink-4); }
      .adx-textarea:focus-visible {
        border-color: var(--adx-info);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--adx-info) 25%, transparent);
      }
      .adx-agents { display: flex; flex-direction: column; gap: 8px; }
      .adx-overrides { padding-top: 8px; }
      .adx-override { display: grid; gap: 8px; padding: 10px 0; border-bottom: 1px solid var(--adx-hairline-soft); }
      .adx-agent-row { display: grid; grid-template-columns: minmax(110px, 0.7fr) minmax(180px, 1.6fr) 28px; gap: 8px; align-items: center; }
      .adx-agent-row .adx-input { height: 32px; font-size: 13px; }
      .adx-agent-add { align-self: flex-start; }
      .adx-scenarios { display: flex; flex-direction: column; gap: 8px; }
      .adx-scenario {
        border-radius: 12px; box-shadow: inset 0 0 0 0.5px var(--adx-hairline-soft);
        overflow: hidden;
      }
      .adx-scenario[data-open='true'] { box-shadow: inset 0 0 0 0.5px var(--adx-hairline); }
      .adx-scenario[data-disabled='true'] .adx-scenario-summary { opacity: 0.6; }
      .adx-scenario-row { display: flex; align-items: center; gap: 6px; padding: 4px 8px 4px 6px; }
      .adx-scenario-toggle {
        flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px;
        padding: 4px 2px; border: 0; border-radius: 8px; background: none; color: inherit;
        font: inherit; text-align: left; cursor: pointer;
      }
      @media (hover: hover) { .adx-scenario-toggle:hover { background: var(--adx-hover); } }
      .adx-scenario-toggle:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 1px; }
      .adx-scenario-open {
        display: inline-flex; flex: none; color: var(--adx-ink-4);
        transform: rotate(-90deg); transition: transform 140ms ease;
      }
      .adx-scenario-open[data-open='true'] { transform: none; }
      @media (prefers-reduced-motion: reduce) { .adx-scenario-open { transition: none; } }
      .adx-scenario-summary { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
      .adx-scenario-name {
        font-size: 13px; line-height: 19px;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .adx-scenario-meta {
        font-size: 11px; line-height: 16px; color: var(--adx-ink-4);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .adx-scenario-body { display: flex; flex-direction: column; gap: 8px; padding: 2px 10px 10px; }
      .adx-scenario-fields {
        display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(88px, 0.7fr) minmax(110px, 0.9fr);
        gap: 8px;
      }
      .adx-scenario-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .adx-scenario-field-label { font-size: 11px; line-height: 16px; color: var(--adx-ink-4); }
      .adx-scenario-body .adx-input, .adx-scenario-body .adx-select { height: 32px; font-size: 13px; }
      .adx-input--static { display: flex; align-items: center; background: var(--adx-module); color: var(--adx-ink-3); }
      .adx-scenario-order { display: inline-flex; gap: 2px; }
      .adx-scenario-order .adx-icon-btn { width: 24px; height: 24px; }
      .adx-scenario-sections { display: flex; flex-wrap: wrap; gap: 4px; }
      .adx-scenario-sections .adx-chip { height: 24px; padding: 0 8px; font-size: 12px; line-height: 18px; }
      .adx-scenario-prompt {
        min-height: 84px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px; line-height: 18px;
      }
      .adx-scenario-note { margin: 0; font-size: 11px; line-height: 16px; color: var(--adx-ink-4); }
      .adx-scenario-preview { margin: 0; }
      .adx-scenario-preview summary {
        cursor: pointer; font-size: 11.5px; line-height: 18px; color: var(--adx-ink-3);
        list-style: none;
      }
      .adx-scenario-preview summary::-webkit-details-marker { display: none; }
      .adx-scenario-preview summary::before { content: '▸ '; color: var(--adx-ink-4); }
      .adx-scenario-preview[open] summary::before { content: '▾ '; }
      .adx-scenario-preview pre {
        margin: 6px 0 0; padding: 8px 10px; max-height: 180px; overflow: auto;
        border-radius: 8px; background: var(--adx-module); color: var(--adx-ink-2);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px; line-height: 17px; white-space: pre-wrap; overflow-wrap: anywhere;
      }
      .adx-scenario-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
      .adx-scenario-footer .adx-btn { height: 26px; padding: 0 8px; font-size: 11.5px; }
      .adx-scan { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: -8px; }
      .adx-scan-result { font-size: 12px; line-height: 18px; color: var(--adx-ink-3); }
      .adx-scan-result[data-tone='error'] { color: var(--adx-err); }
      .adx-scan-clones {
        max-height: 16rem; overflow-y: auto;
        display: flex; flex-direction: column; gap: 2px; padding: 8px 10px;
        border-radius: 8px; background: var(--adx-module); font-size: 11.5px; line-height: 18px;
      }
      .adx-scan-clone { display: flex; gap: 8px; min-width: 0; }
      .adx-scan-clone-repo { flex: none; color: var(--adx-ink-2); font-weight: 500; }
      .adx-scan-clone-path { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--adx-ink-4); }

      .adx-row-launch { position: relative; flex: none; display: inline-flex; align-items: center; }
      .adx-launch-btn { width: 26px; height: 26px; color: var(--adx-ink-3); opacity: 0.78; }
      @media (hover: hover) {
        .adx-launch-btn:hover:not(:disabled), .adx-launch-btn[data-active='true'] {
          opacity: 1; color: var(--adx-ink); background: var(--adx-hover);
        }
      }
      .adx-launch-btn:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 1px; }
      .adx-launch-menu {
        position: absolute; z-index: 30; right: 0; top: 30px; width: 300px; padding: 6px;
        max-height: min(360px, 60vh); overflow-y: auto;
        border-radius: 12px; background: var(--dsw-alias-bg-elevated, var(--adx-module));
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.18), inset 0 0 0 0.5px var(--adx-hairline);
        display: flex; flex-direction: column; gap: 2px;
      }
      .adx-launch-menu[data-flip='true'] { top: auto; bottom: 30px; }
      .adx-launch-menu-head { padding: 4px 8px 6px; color: var(--adx-ink-4); font-size: 11px; line-height: 16px; }
      .adx-launch-agent { display: flex; align-items: center; gap: 8px; padding: 2px 8px 4px; }
      .adx-launch-agent-label {
        flex: none; color: var(--adx-ink-4); font-size: 10px; line-height: 14px;
        letter-spacing: 0.04em; text-transform: uppercase;
      }
      .adx-launch-agent-select { flex: 1; min-width: 0; height: 30px; font-size: 12px; }
      .adx-launch-group {
        padding: 6px 8px 2px; color: var(--adx-ink-4); font-size: 10px; line-height: 14px;
        letter-spacing: 0.04em; text-transform: uppercase;
      }
      .adx-launch-item {
        display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 8px;
        border: 0; border-radius: 8px; background: transparent; color: var(--adx-ink);
        font: inherit; text-align: left; cursor: pointer;
      }
      @media (hover: hover) { .adx-launch-item:hover:not(:disabled) { background: var(--adx-hover); } }
      .adx-launch-item:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: -1px; }
      .adx-launch-item:disabled { opacity: 0.55; cursor: default; }
      .adx-launch-item-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
      .adx-launch-item-label { font-size: 13px; line-height: 19px; }
      .adx-launch-item-hint { font-size: 11.5px; line-height: 16px; color: var(--adx-ink-4); }
      .adx-snooze-menu { width: 240px; }
      .adx-snooze-note { padding: 4px 8px 2px; }
      .adx-launch-badge {
        flex: none; padding: 0 6px; border-radius: 999px; background: var(--adx-module);
        color: var(--adx-ink-3); font-size: 10px; line-height: 16px;
      }
      .adx-launch-empty { padding: 8px; display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
      .adx-launch-empty p { margin: 0; font-size: 12px; line-height: 18px; color: var(--adx-ink-2); }
      .adx-launch-hint { margin: 0; font-size: 11.5px; line-height: 17px; color: var(--adx-ink-4); overflow-wrap: anywhere; }
      .adx-launch-error {
        display: flex; flex-direction: column; gap: 6px; padding: 8px; border-radius: 8px;
        background: color-mix(in srgb, var(--adx-err) 8%, transparent);
      }
      .adx-launch-error-title { margin: 0; font-size: 12px; line-height: 18px; color: var(--adx-err); font-weight: 500; }
      .adx-launch-error-actions { display: flex; flex-wrap: wrap; gap: 6px; }
      .adx-launch-error-actions .adx-btn { height: 26px; padding: 0 8px; font-size: 11.5px; }

      .adx-toast {
        position: absolute; right: 24px; bottom: 20px; z-index: 40; max-width: min(460px, calc(100% - 48px));
        padding: 9px 12px; border-radius: 10px; background: var(--dsw-alias-bg-elevated, var(--adx-module));
        color: var(--adx-ink-2); font-size: 12px; line-height: 18px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16), inset 0 0 0 0.5px var(--adx-hairline);
        display: flex; align-items: center; gap: 12px;
        animation: adx-toast-in 160ms ease-out;
      }
      .adx-toast-text { min-width: 0; }
      .adx-toast-action {
        flex: none; margin: -3px -4px -3px 0; padding: 3px 8px; border: 0; border-radius: 6px;
        background: transparent; color: var(--adx-info); font: inherit; font-weight: 500; cursor: pointer;
      }
      @media (hover: hover) { .adx-toast-action:hover { background: var(--adx-hover); } }
      .adx-toast-action:focus-visible { outline: var(--adx-ring-w) solid var(--adx-ring); outline-offset: 1px; }
      .adx-toast[data-tone='warning'] { color: var(--adx-warn); }
      .adx-toast[data-tone='ok'] { color: var(--adx-ok); }
      @keyframes adx-toast-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
      @media (prefers-reduced-motion: reduce) { .adx-toast { animation: none; } }

    `

    const CSS_TAG_ID = PACKAGE_ID + '/client.css'
    if (typeof document !== 'undefined') {
      const existing = document.querySelector('style[data-plugin-css=' + JSON.stringify(CSS_TAG_ID) + ']')
      if (existing === null) {
        const tag = document.createElement('style')
        tag.dataset.plugin = PACKAGE_ID
        tag.dataset.pluginCss = CSS_TAG_ID
        tag.textContent = CSS
        document.head.appendChild(tag)
      }
    }

    /* ---------------------------------------------------------------- helpers */

    function clock(iso) {
      if (!iso) return ''
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return ''
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    }

    /** Relative age of `iso` at `now` (the Page minute tick; defaults to the current time). */
    function timeAgo(t, iso, now) {
      if (!iso) return ''
      const then = Date.parse(iso)
      if (!Number.isFinite(then)) return ''
      const reference = Number.isFinite(now) ? now : Date.now()
      const minutes = Math.max(0, Math.round((reference - then) / MINUTE_MS))
      if (minutes < 1) return t('time.now')
      if (minutes < 60) return t('time.minutes', { n: minutes })
      const hours = Math.round(minutes / 60)
      if (hours < 24) return t('time.hours', { n: hours })
      return t('time.days', { n: Math.round(hours / 24) })
    }

    /** The slug without its top-level namespace (the source pill names it when shown); a nested owner keeps its lower groups (`group/team/repo` → `team/repo`). */
    function shortRepo(repo) {
      if (typeof repo !== 'string') return ''
      const slash = repo.indexOf('/')
      return slash === -1 ? repo : repo.slice(slash + 1)
    }

    function copyText(text) {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(text)
      }
      return new Promise((resolve, reject) => {
        try {
          const area = document.createElement('textarea')
          area.value = text
          area.setAttribute('readonly', '')
          area.style.position = 'fixed'
          area.style.top = '-1000px'
          document.body.appendChild(area)
          area.select()
          const ok = document.execCommand('copy')
          document.body.removeChild(area)
          if (ok) resolve()
          else reject(new Error('copy failed'))
        } catch (error) {
          reject(error)
        }
      })
    }

    function postJson(url, body) {
      return fetch(url, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        cache: 'no-store',
        credentials: 'same-origin',
        body: JSON.stringify(body),
      }).then(async (response) => {
        const payload = await response.json().catch(() => null)
        if (!response.ok || payload === null || payload.ok !== true) {
          const detail = payload && payload.error ? payload.error : { code: 'http-' + response.status, message: 'HTTP ' + response.status }
          const error = new Error(detail.message || 'request failed')
          error.payload = detail
          throw error
        }
        return payload
      })
    }

    function getJson(url) {
      return fetch(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        cache: 'no-store',
        credentials: 'same-origin',
      }).then(async (response) => {
        const payload = await response.json().catch(() => null)
        if (!response.ok || payload === null) {
          const detail = payload && payload.error ? payload.error : { code: 'http-' + response.status, message: 'HTTP ' + response.status }
          const error = new Error(detail.message || 'request failed')
          error.payload = detail
          throw error
        }
        return payload
      })
    }

    function isGithubUrl(value) {
      return typeof value === 'string' && /^https?:\/\/github\.com\//i.test(value)
    }

    /**
     * Whether `value` is an http(s) link, by the host's test (`webUrl` in
     * snapshot.js). The host drops rows with any other link (`linkable`); an
     * older host may not, so the panel checks again before it links a row.
     */
    function isWebUrl(value) {
      if (typeof value !== 'string') return false
      try {
        const { protocol } = new URL(value)
        return protocol === 'https:' || protocol === 'http:'
      } catch {
        return false
      }
    }

    /**
     * A partial snapshot built while the plugin was being reloaded contains
     * "inactive context" warnings; when every source failed that way the host
     * serves the previous snapshot as stale, or an error. It is transient:
     * retry once instead of waiting for the next auto-refresh.
     */
    function hasTransientSnapshotWarning(payload) {
      if (payload === null || payload === undefined) return false
      if (payload.status !== 'partial' && payload.status !== 'stale' && payload.status !== 'error') return false
      const pattern = /inactive context|cannot get required service/i
      const warnings = Array.isArray(payload.warnings) ? payload.warnings : []
      if (payload.error && pattern.test(String(payload.error.message || ''))) return true
      if (payload.meta && payload.meta.lastError && pattern.test(String(payload.meta.lastError.message || ''))) return true
      return warnings.some((entry) => entry !== null && entry !== undefined && pattern.test(String(entry.message || '')))
    }

    /**
     * The current failure behind a `stale` snapshot: the host keeps the old
     * snapshot's warnings, appends "refresh failed…", and sets meta.lastError.
     */
    function staleDetail(payload) {
      const lastError = payload && payload.meta ? payload.meta.lastError : null
      if (lastError !== null && lastError !== undefined) {
        const message = String(lastError.message || lastError.code || '')
        if (message !== '') return message
      }
      const warnings = payload && Array.isArray(payload.warnings) ? payload.warnings : []
      const last = warnings.length > 0 ? warnings[warnings.length - 1] : null
      return last !== null && last !== undefined ? String(last.message || '') : ''
    }

    /** `config[key]`, or undefined while the config is not loaded yet. */
    function configValue(config, key) {
      return config !== null && config !== undefined ? config[key] : undefined
    }

    function configList(config, key) {
      const value = configValue(config, key)
      return Array.isArray(value) ? value : []
    }

    /**
     * The confirmed config after the host saved `patch`, until the config is
     * read back: a sent forge block replaces that forge's block, the other
     * blocks stay. GitHub's block also sets the top-level fields and
     * `sourcesAuto`, as the host reports them.
     */
    function savedConfig(config, patch) {
      const next = Object.assign({}, config, patch)
      if (patch.forges === undefined) return next
      next.forges = Object.assign({}, config && config.forges)
      for (const [id, block] of Object.entries(patch.forges)) {
        next.forges[id] = Object.assign({}, block, { sourcesAuto: Array.isArray(block.orgs) && block.orgs.length === 0 })
      }
      const github = patch.forges.github
      if (github !== undefined) {
        Object.assign(next, next.forges.github)
      }
      return next
    }

    /* ------------------------------------------------ snooze and attention */

    /** Sections whose items need the user's action; `issues` is triage only. */
    const ACTIONABLE_SECTIONS = [...REVIEW_SECTIONS, 'merge', 'respond', 'ci']
    const SNOOZE_STORAGE_KEY = 'triage-desk:snoozed:v2'
    /** Time-based snoozes end at this local hour. */
    const SNOOZE_HOUR = 9
    const DAY_MS = 86_400_000
    /** setTimeout fires at once for delays above 2^31-1 ms (~24.8 days). */
    const MAX_TIMER_MS = 2_147_483_647

    /**
     * What "until new activity" compares: GitHub bumps `updatedAt` on comments,
     * pushes, reviews and labels; a branch item changes with its head commit.
     * '' means the item cannot be snoozed.
     */
    function snoozeFingerprint(item) {
      const value = item.kind === 'branch' ? item.commit || item.updatedAt : item.updatedAt
      return typeof value === 'string' ? value : ''
    }

    function snoozeExpired(entry, now) {
      return entry.until !== null && !(now < Date.parse(entry.until))
    }

    /**
     * The snooze entry `{ fingerprint, until, at }` hiding `item` at `now`, or
     * null. One rule for every snooze: it holds while the fingerprint still
     * matches (new activity ends it) and, for a timed snooze, until `until`.
     */
    function activeSnooze(snoozed, item, now) {
      const entry = snoozed !== null && snoozed !== undefined ? snoozed[item.id] : undefined
      if (entry === null || typeof entry !== 'object' || typeof entry.fingerprint !== 'string') return null
      if (entry.fingerprint === '' || entry.fingerprint !== snoozeFingerprint(item)) return null
      return snoozeExpired(entry, Number.isFinite(now) ? now : Date.now()) ? null : entry
    }

    function isSnoozed(snoozed, item, now) {
      return activeSnooze(snoozed, item, now) !== null
    }

    /** A stored entry, or null; `forge` is kept when present (entries without one are GitHub's). */
    function snoozeEntry(value) {
      if (value === null || typeof value !== 'object' || typeof value.fingerprint !== 'string' || value.fingerprint === '') return null
      const until = typeof value.until === 'string' && Number.isFinite(Date.parse(value.until)) ? value.until : null
      const entry = { fingerprint: value.fingerprint, until, at: typeof value.at === 'string' ? value.at : '' }
      if (typeof value.forge === 'string' && value.forge !== '') entry.forge = value.forge
      return entry
    }

    /**
     * The object stored under `key` in localStorage, keeping the entries
     * `toEntry(value)` turns into non-null values, in stored order.
     * Unavailable or broken storage yields {}.
     */
    function readStoredObject(key, toEntry) {
      const result = {}
      try {
        const parsed = JSON.parse(window.localStorage.getItem(key) || '{}')
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const id of Object.keys(parsed)) {
            const entry = toEntry(parsed[id])
            if (entry !== null) result[id] = entry
          }
        }
      } catch {
        // Storage missing, blocked or unreadable: start empty.
      }
      return result
    }

    /** Best effort: missing, full or blocked storage keeps nothing. */
    function writeStoredObject(key, value) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value))
      } catch {
        // Storage missing, full or blocked: the caller's in-memory state is all there is.
      }
    }

    /** `{ [item.id]: { fingerprint, until, at } }` from localStorage. */
    function readSnoozed() {
      return readStoredObject(SNOOZE_STORAGE_KEY, snoozeEntry)
    }

    /** Without storage the snoozes live in memory for this session. */
    function writeSnoozed(snoozed) {
      writeStoredObject(SNOOZE_STORAGE_KEY, snoozed)
    }

    /**
     * Drops snoozes that ended: expired ones at any time, changed items in any
     * snapshot, and missing items only when their forge's scan is complete
     * (`meta.forges[forge].outcome`; an entry without `forge` is GitHub's),
     * since a skipped, incomplete or failed forge can miss items that still
     * exist. An older host without `meta.forges` prunes missing items only
     * after an `ok` snapshot. `payload` may be null (expiry only). Returns
     * `snoozed` itself when nothing changed.
     */
    function pruneSnoozed(snoozed, payload, now) {
      const current = new Map()
      const sections = payload !== null && payload !== undefined && Array.isArray(payload.sections) ? payload.sections : []
      for (const section of sections) {
        for (const item of (section && Array.isArray(section.items) ? section.items : [])) {
          if (item !== null && item !== undefined) current.set(String(item.id), snoozeFingerprint(item))
        }
      }
      const forges = payload?.meta?.forges
      // An older host without per-forge outcomes: only an `ok` snapshot is complete.
      const allComplete = payload?.status === 'ok'
      const complete = forges !== null && typeof forges === 'object'
        ? (entry) => forges[forgeOf(entry)]?.outcome === 'complete'
        : () => allComplete
      const next = {}
      let changed = false
      for (const id of Object.keys(snoozed)) {
        const entry = snoozed[id]
        const fingerprint = current.get(id)
        const ended =
          snoozeExpired(entry, now) || (fingerprint !== undefined && fingerprint !== entry.fingerprint) || (fingerprint === undefined && complete(entry))
        if (ended) changed = true
        else next[id] = entry
      }
      return changed ? next : snoozed
    }

    /** The next `SNOOZE_HOUR` local time `days` calendar days after `now`. */
    function snoozeTimeInDays(now, days) {
      const date = new Date(now)
      return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, SNOOZE_HOUR, 0, 0, 0).getTime()
    }

    /** The snooze menu's choices: `until` is null (new activity) or epoch ms. */
    function snoozeChoices(now) {
      const weekday = new Date(now).getDay()
      // Next Monday; on a Monday, the Monday a week later.
      const toMonday = ((8 - weekday) % 7) || 7
      return [
        { id: 'activity', until: null },
        { id: 'tomorrow', until: snoozeTimeInDays(now, 1) },
        { id: 'next-week', until: snoozeTimeInDays(now, toMonday) },
      ]
    }

    /** The UI language tag from the active dictionary (`snooze.locale`), if Intl knows it. */
    function uiLocale(t) {
      const tag = t('snooze.locale')
      try {
        return Intl.DateTimeFormat.supportedLocalesOf([tag]).length > 0 ? tag : undefined
      } catch {
        return undefined
      }
    }

    /** Date formatters per UI language and style; building one is costly, so each is made once. */
    const snoozeFormatters = new Map()
    const SNOOZE_FORMATS = {
      time: { hour: '2-digit', minute: '2-digit' },
      weekday: { weekday: 'short' },
      date: { day: 'numeric', month: 'short' },
    }

    function snoozeFormat(t, style, date) {
      const tag = t('snooze.locale')
      const key = tag + '|' + style
      let formatter = snoozeFormatters.get(key)
      if (formatter === undefined) {
        formatter = new Intl.DateTimeFormat(uiLocale(t), SNOOZE_FORMATS[style])
        snoozeFormatters.set(key, formatter)
      }
      return formatter.format(date)
    }

    /** "Today, 09:00", "Tomorrow, 09:00", "Mon, 09:00" or "14 Nov, 09:00" relative to `now`. */
    function formatSnoozeTime(t, until, now) {
      const target = typeof until === 'number' ? until : Date.parse(until)
      if (!Number.isFinite(target)) return ''
      const date = new Date(target)
      const time = snoozeFormat(t, 'time', date)
      const startOf = (ms) => {
        const day = new Date(ms)
        return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
      }
      const days = Math.round((startOf(target) - startOf(now)) / DAY_MS)
      if (days === 0) return t('snooze.today', { time })
      if (days === 1) return t('snooze.tomorrow', { time })
      const day = snoozeFormat(t, days > 1 && days < 7 ? 'weekday' : 'date', date)
      return t('snooze.on', { day, time })
    }

    /** The forge of a row, source or snooze entry; one without `forge` (older data) is GitHub's. */
    function forgeOf(value) {
      return value.forge || 'github'
    }

    /** `<forge>:<kind>:<login>`: the same login on two forges is two sources. */
    function sourceKey(source) {
      return forgeOf(source) + ':' + source.kind + ':' + source.login
    }

    /**
     * `name` (a source's login or label) as chips, row tags and notices show
     * it: prefixed with its forge's label (`meta.forges[id].label`) when the
     * snapshot's `sources` span two or more forges.
     */
    function sourceName(t, sources, forges, forge, name) {
      if (!severalForges(sources)) return name
      return t('source.onForge', { forge: forgeLabelOf(forges, forge), source: name })
    }

    /** A forge's label from the snapshot's `meta.forges`, else its ID. */
    function forgeLabelOf(forges, forge) {
      const known = forges && forges[forge]
      return (known && known.label) || forge
    }

    /**
     * The forges the inbox reads, as `{ id, label, rateLimit }` in the host's
     * order: those `meta.forges` doesn't report as skipped (not connected). An
     * older host without `meta.forges` reads GitHub alone, its rate limit the
     * top-level one; null (unknown) before the first snapshot and for an answer
     * without `meta`, such as the route's own failure.
     */
    function connectedForges(data) {
      if (!data || !data.meta) return null
      const forges = data.meta && data.meta.forges
      if (!forges) return [{ id: 'github', label: 'GitHub', rateLimit: data.meta ? data.meta.rateLimit : null }]
      return Object.keys(forges).filter((id) => forges[id].outcome !== 'skipped')
        .map((id) => ({ id, label: forgeLabelOf(forges, id), rateLimit: forges[id].rateLimit }))
    }

    /** Whether GitHub is the only forge the inbox reads: its own wording is then true. */
    function githubOnly(forges) {
      return forges !== null && forges.length === 1 && forges[0].id === 'github'
    }

    /**
     * `key`'s text for the forges the inbox reads (`connectedForges`), so no
     * text claims a forge it doesn't read: the key itself, GitHub's wording,
     * when GitHub is the only one; else `key + 'Forges'` with `{forges}`
     * naming them; `key + 'Any'`, naming none, before the first snapshot or
     * with none connected.
     */
    function forgeText(t, key, forges, params) {
      if (forges === null || forges.length === 0) return t(key + 'Any', params)
      if (githubOnly(forges)) return t(key, params)
      const labels = forges.map((forge) => forge.label)
      const last = labels.pop()
      return t(key + 'Forges', { ...params, forges: labels.length === 0 ? last : t('page.forgeList', { first: labels.join(t('page.listSep')), last }) })
    }

    /** A forge's mark: the capitals of its label (GitHub: GH, GitCode: GC), else its first two letters. */
    function forgeMonogram(label) {
      const capitals = String(label).replace(/[^A-Z]/g, '')
      return capitals.length >= 2 ? capitals.slice(0, 3) : String(label).slice(0, 2).toUpperCase()
    }

    /** Whether `sources` span two or more forges: then names and rows show their forge. */
    function severalForges(sources) {
      return new Set((sources || []).map(forgeOf)).size > 1
    }

    /**
     * A source summary's name: `personal` for the viewer's own account, with
     * the login when sources span forges (the viewer has a login on each).
     */
    function sourceLabelOf(t, data, source) {
      const sources = data && data.sources
      const name = source.kind !== 'user' ? source.login
        : severalForges(sources) ? t('source.personalOf', { login: source.login }) : t('source.personal')
      return sourceName(t, sources, data && data.meta && data.meta.forges, forgeOf(source), name)
    }

    /**
     * Whether a row's forge can launch an agent: one the host lists in
     * `launchForges`; an older host without the list keeps `fallback`.
     */
    function launchableForge(config, item, fallback) {
      const forges = configValue(config, 'launchForges')
      return Array.isArray(forges) ? forges.includes(forgeOf(item)) : fallback
    }

    function itemMatchesSource(item, key) {
      if (key === 'all') return true
      return Boolean(item.source) && sourceKey(item.source) === key
    }

    function itemMatchesQuery(item, query) {
      if (query === '') return true
      const haystack = [item.title, item.repo, item.number, item.ref, item.author && item.author.login]
        .filter((value) => value !== null && value !== undefined)
        .join(' ')
        .toLowerCase()
      return haystack.indexOf(query) !== -1
    }

    function isReviewGroup(section) {
      return section === 'review' || section === 'rereview'
    }

    /**
     * Who approved a PR in a review group: names (bots tagged) when the host
     * sends `approvedBy`, the generic label for an older host or approvals
     * outside the review window.
     */
    function approvedMeta(t, item) {
      const approvers = Array.isArray(item.approvedBy)
        ? item.approvedBy.filter((entry) => entry && typeof entry.login === 'string' && entry.login !== '')
        : []
      if (approvers.length === 0) return h('span', { key: 'approved' }, t('meta.approvedByOthers'))
      const label = (entry) => (entry.bot === true ? t('meta.approverBot', { login: entry.login }) : entry.login)
      const shown = approvers.slice(0, 2).map(label).join(', ')
      const names = approvers.length > 2 ? t('meta.approversMore', { names: shown, n: approvers.length - 2 }) : shown
      return h('span', { key: 'approved', title: t('meta.approvedBy', { names: approvers.map(label).join(', ') }) },
        t('meta.approvedBy', { names }))
    }

    function optionalReview(section, item) {
      return isReviewGroup(section) && item.optional === true
    }

    /**
     * The attention badge (`total`): actionable items, each counted once (a
     * PR in `respond` and `ci` is one item), without snoozed items and without
     * review requests the host marks `optional` (an older host omits the
     * field: counted). The rest says what the count leaves out, for its hint:
     * `repeats` rows of a pull request already counted in another section,
     * `optional` review requests, `snoozed` items and new `issues`. One pass,
     * so the hint cannot disagree with the badge. `matches` narrows the items,
     * e.g. to the selected source; `now` (default: the current time) decides
     * whether timed snoozes still hold.
     */
    function attentionSummary(sections, snoozed, matches, now) {
      const counted = new Set()
      const optional = new Set()
      const quiet = new Set()
      const issues = new Set()
      let rows = 0
      for (const section of Array.isArray(sections) ? sections : []) {
        if (!section || !Array.isArray(section.items)) continue
        const actionable = ACTIONABLE_SECTIONS.indexOf(section.id) !== -1
        if (!actionable && section.id !== 'issues') continue
        for (const item of section.items) {
          if (item === null || item === undefined) continue
          if (typeof matches === 'function' && !matches(item)) continue
          if (isSnoozed(snoozed, item, now)) {
            quiet.add(item.id)
          } else if (!actionable) {
            issues.add(item.id)
          } else if (optionalReview(section.id, item)) {
            optional.add(item.id)
          } else {
            rows += 1
            counted.add(item.id)
          }
        }
      }
      // One category per pull request: an id counted in another section is
      // not also reported as left out.
      const leftOut = (set) => [...set].filter((id) => !counted.has(id)).length
      return { total: counted.size, repeats: rows - counted.size, optional: leftOut(optional), snoozed: leftOut(quiet), issues: leftOut(issues) }
    }

    /* A per-instance id: React's useId (18+), else one fixed for the instance. */
    let instanceIds = 0
    const useInstanceId = typeof useId === 'function'
      ? () => useId().replace(/[^a-zA-Z0-9_-]/g, '')
      : () => {
          const ref = useRef(null)
          if (ref.current === null) ref.current = String(++instanceIds)
          return ref.current
        }

    /** `key` for a count, or `key + 'One'` when it is 1 (English plurals). */
    const plural = (t, key, n) => t(n === 1 ? key + 'One' : key, { n })

    /**
     * The attention count in the page header with its hint (WAI-ARIA tooltip
     * pattern): focusable, described by the tooltip, shown on hover and focus,
     * dismissed with Escape. The hint says what the number counts and what it
     * leaves out, so it can be read against the section tabs.
     */
    function AttentionCount({ t, summary }) {
      const [dismissed, setDismissed] = useState(false)
      // While the count has focus, a dismissal holds until blur: the pointer
      // leaving must not bring the focus-shown hint back.
      const focusedRef = useRef(false)
      const [hovered, setHovered] = useState(false)
      const id = 'adx-count-hint' + useInstanceId()
      // A hint shown by hover closes with Escape too, wherever focus is. The
      // listener runs in the capture phase and stops the event, so this Escape
      // does not also leave Select mode (a document listener) or reach the host.
      useEffect(() => {
        if (!hovered || dismissed) return undefined
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          setDismissed(true)
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [hovered, dismissed])
      const label = summary.total > 99 ? '99+' : String(summary.total)
      const left = []
      if (summary.issues > 0) left.push(plural(t, 'count.issues', summary.issues))
      if (summary.optional > 0) left.push(plural(t, 'count.optional', summary.optional))
      if (summary.snoozed > 0) left.push(t('count.snoozed', { n: summary.snoozed }))
      return h(
        'span',
        {
          className: 'adx-total-wrap',
          'data-dismissed': dismissed ? 'true' : 'false',
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => {
            setHovered(false)
            if (!focusedRef.current) setDismissed(false)
          },
        },
        h(
          'span',
          {
            className: 'adx-total',
            tabIndex: 0,
            'aria-describedby': id,
            onKeyDown: (event) => {
              if (event.key !== 'Escape' || dismissed) return
              // This Escape only closes the hint; it must not also leave
              // Select mode or reach the host's Escape handlers.
              event.stopPropagation()
              setDismissed(true)
            },
            onFocus: () => {
              focusedRef.current = true
            },
            onBlur: () => {
              focusedRef.current = false
              setDismissed(false)
            },
          },
          label,
        ),
        h(
          'span',
          { role: 'tooltip', id, className: 'adx-tooltip' },
          h('strong', null, plural(t, 'count.title', summary.total)),
          summary.repeats > 0 ? h('span', null, t('count.once')) : null,
          left.length > 0 ? h('span', { className: 'adx-tooltip-quiet' }, t('count.excluded', { list: left.join(' · ') })) : null,
        ),
      )
    }

    /* ------------------------------------------------- scenario helpers */

    const PREVIEW_SAMPLE_ITEMS = {
      review: {
        section: 'review',
        url: 'https://github.com/acme/app/pull/42',
        repo: 'acme/app',
        number: 42,
        kind: 'pull',
        title: 'Fix flaky checkout test',
        headRefName: 'fix/checkout',
        ref: '',
        author: { login: 'octocat' },
        reason: 'review-requested',
      },
      rereview: {
        section: 'rereview',
        url: 'https://github.com/acme/app/pull/17',
        repo: 'acme/app',
        number: 17,
        kind: 'pull',
        title: 'Add retry to the API client',
        headRefName: 'feat/retry',
        ref: '',
        author: { login: 'hubot' },
        reason: 'changes-after-my-review',
      },
      merge: {
        section: 'merge',
        url: 'https://github.com/acme/app/pull/8',
        repo: 'acme/app',
        number: 8,
        kind: 'pull',
        title: 'Speed up token refresh',
        headRefName: 'perf/token',
        ref: '',
        author: { login: 'monalisa' },
        reason: 'ready-to-merge',
      },
      feedback: {
        section: 'feedback',
        url: 'https://github.com/acme/app/pull/31',
        repo: 'acme/app',
        number: 31,
        kind: 'pull',
        title: 'Answer the review comments',
        headRefName: 'fix/review',
        ref: '',
        author: { login: 'hubot' },
        reason: 'review-feedback',
      },
      respond: {
        section: 'respond', url: 'https://github.com/acme/app/issues/12', repo: 'acme/app',
        number: 12, kind: 'issue', title: 'Repair the checkout test', author: { login: 'octocat' }, reason: 'assigned-to-you',
      },
      ci: {
        section: 'ci',
        url: 'https://github.com/acme/app/pull/24',
        repo: 'acme/app',
        number: 24,
        kind: 'pull',
        title: 'Green the release pipeline',
        headRefName: 'fix/release-ci',
        ref: '',
        author: { login: 'octocat' },
        reason: 'checks-failing',
      },
      issues: {
        section: 'issues',
        url: 'https://github.com/acme/app/issues/90',
        repo: 'acme/app',
        number: 90,
        kind: 'issue',
        title: 'Crash on an empty config',
        headRefName: '',
        ref: '',
        author: { login: 'monalisa' },
        reason: 'new-unassigned',
      },
    }

    /** Bounded label: user label, then the localized builtin name, then the id. */
    function scenarioTextLabel(scenario, t) {
      if (scenario === null || scenario === undefined) return ''
      if (typeof scenario.label === 'string' && scenario.label.trim() !== '') return scenario.label.trim()
      const key = 'scenario.' + String(scenario.id || '') + '.name'
      const value = t(key)
      return value === key ? String(scenario.id || '') : value
    }

    function batchActionLabel(t, entry, group, count) {
      if (!entry.label) {
        if (entry.id === 'review-all' && isReviewGroup(group)) {
          return plural(t, group === 'review' ? 'launch.review' : 'launch.rereview', count)
        }
        if (entry.id === 'reply-mentions' && group === 'feedback') return plural(t, 'launch.replyFeedback', count)
      }
      return scenarioTextLabel(entry, t) + ' (' + count + ')'
    }

    function scenarioAgentValue(scenario) {
      return scenario !== null && scenario !== undefined && typeof scenario.agent === 'string' ? scenario.agent : 'default'
    }

    /** The agent pinned to a scenario, or null when the launch menu picks it. */
    function scenarioPinnedAgent(scenario, agents) {
      const value = scenarioAgentValue(scenario)
      if (value === 'default') return null
      const list = Array.isArray(agents) ? agents : []
      const agent = list.find((entry) => entry !== null && entry !== undefined && entry.id === value)
      return { id: value, label: agent !== undefined ? agent.label : value }
    }

    /* The agent "default" launches with: the host's effective default (the
       saved one, or the first installed agent when it is missing); an older
       host only sends the saved one. */
    function defaultAgentId(config, agents) {
      for (const key of ['effectiveDefaultAgent', 'defaultAgent']) {
        const value = configValue(config, key)
        if (typeof value === 'string' && value !== '' && agents.some((agent) => agent && agent.id === value)) return value
      }
      return agents.length > 0 ? agents[0].id : ''
    }

    /** The launch target "a new DSH chat" (the host's DSH_TARGET). */
    const TERMINAL_TARGET = ':terminal'
    const DSH_TARGET = 'dsh'

    /** True when the panel can open a DSH chat with a prompt. */
    function canOpenDsh(config) {
      return runtime.uiWorkspace !== null && runtime.uiWorkspace !== undefined && configValue(config, 'supportsPrompt') === true
    }

    /* What the panel opens for "default": the host's `defaultTarget` (the
       saved agent while it can start, else DSH), or the host's effective agent
       when the panel cannot open DSH. An older host sends no defaultTarget. */
    function panelDefaultTarget(config, agents) {
      const target = configValue(config, 'defaultTarget')
      if (target === DSH_TARGET && canOpenDsh(config)) return DSH_TARGET
      if (typeof target === 'string' && agents.some((agent) => agent && agent.id === target)) return target
      return defaultAgentId(config, agents)
    }

    /** A launch target's label: DSH, or the agent's label, else its id. */
    function targetLabel(t, id, agents) {
      if (id === DSH_TARGET) return t('launch.dshTarget')
      const agent = agents.find((entry) => entry && entry.id === id)
      return agent ? agent.label || agent.id : id
    }

    /** Agent <option>s; agents detection reports missing are marked and say why. */
    function agentOptions(t, agents, detected) {
      return agents.map((agent) => {
        const detection = detected[agent.id]
        const missing = Boolean(detection && detection.available === false)
        return h('option', { key: agent.id, value: agent.id, 'data-missing': missing ? 'true' : undefined },
          (agent.label || agent.id) + (missing ? ' · ' + agentMissingLabel(t, detection) : ''))
      })
    }

    /** The agent a scenario runs: its pinned agent, else `target` (what "default" opens). */
    function scenarioAgentHint(t, scenario, agents, target) {
      const pinned = scenarioPinnedAgent(scenario, agents)
      return pinned !== null ? pinned.label : targetLabel(t, target, agents)
    }

    /** Enabled scenarios of one scope bound to a section, in configured order. */
    function sectionScenarios(config, scope, sectionId) {
      return configList(config, 'scenarios').filter(
        (scenario) =>
          scenario !== null &&
          scenario !== undefined &&
          scenario.scope === scope &&
          scenario.enabled !== false &&
          Array.isArray(scenario.sections) &&
          scenario.sections.indexOf(sectionId) !== -1,
      )
    }

    function taskScenario(section, item) {
      if (section === 'review') return 'review-pr'
      if (section === 'rereview') return 'rereview-pr'
      if (item.kind === 'issue') return 'triage-issue'
      return 'link'
    }

    /**
     * English prompt label for a section or reason code from the host
     * (`config.labels.sections` / `.reasons`, the tables the host renders
     * prompts with). An older running host does not publish them; the preview
     * then shows the code itself.
     */
    function promptLabel(labels, group, code) {
      const table = labels !== null && labels !== undefined && labels[group] ? labels[group] : {}
      return typeof table[code] === 'string' ? table[code] : code
    }

    /** Token values and the generated `{links}` block for the preview sample items. */
    function previewVars(scenario, labels) {
      const sectionId = Array.isArray(scenario.sections) ? scenario.sections[0] : 'review'
      const item = PREVIEW_SAMPLE_ITEMS[sectionId] || PREVIEW_SAMPLE_ITEMS.review
      const section = promptLabel(labels, 'sections', item.section)
      const date = new Date().toISOString().slice(0, 10)
      const author = item.author && item.author.login ? ', author ' + item.author.login : ''
      const reason = item.reason ? ', reason: ' + promptLabel(labels, 'reasons', item.reason) : ''
      const block = 'Items: 1 · sections: ' + section + ' · date: ' + date + '\n\n' +
        '- [' + item.title + '](' + item.url + ') — ' + item.repo + '#' + item.number + author + reason
      if (scenario.scope === 'section') {
        return { block, vars: { links: block, count: '1', section, date } }
      }
      return {
        block,
        vars: {
          url: item.url,
          repo: item.repo,
          owner: 'acme',
          name: 'app',
          number: String(item.number),
          title: item.title,
          branch: item.headRefName || '',
          kind: item.kind || '',
          ref: item.ref || '',
          author: item.author && item.author.login ? item.author.login : '',
          reason: item.reason || '',
          links: block,
          count: '1',
          date,
        },
      }
    }

    function replaceScenarioTokens(template, vars) {
      let text = String(template || '')
      for (const key of Object.keys(vars)) text = text.split('{' + key + '}').join(String(vars[key]))
      return text
    }

    function scenarioPreviewText(scenario, labels) {
      if (scenario === null || scenario === undefined) return ''
      const built = previewVars(scenario, labels)
      const template = String(scenario.prompt || '')
      let text = replaceScenarioTokens(template, built.vars)
      const needsBlock =
        scenario.scope === 'section'
          ? template.indexOf('{links}') === -1
          : template.indexOf('{url}') === -1 && template.indexOf('{links}') === -1
      if (needsBlock) text = text.replace(/\s+$/, '') + '\n\n' + built.block
      return text
    }

    function teamFromWaiting(waitingOn) {
      if (!Array.isArray(waitingOn)) return ''
      for (const entry of waitingOn) {
        if (typeof entry === 'string' && entry.startsWith('team:')) return entry.slice(5)
        if (typeof entry === 'string' && entry.startsWith('team ')) return entry.slice(5)
      }
      return ''
    }

    /* ------------------------------------------------------------------ icons */

    const PATHS = {
      inbox:
        'M2.2 4.4 3.3 2h9.4l1.1 2.4v7.1a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2.2 11.5V4.4Z M2.2 8h3.1l.9 1.6h3.6l.9-1.6h3.1',
      refresh:
        'M13.2 6.2A5.6 5.6 0 0 0 3.4 4.3L2.4 6.2m0 0V2.6m0 3.6h3.6 M2.8 9.8a5.6 5.6 0 0 0 9.8 1.9l1-1.9m0 0v3.6m0-3.6H10',
      search: 'M7.2 12.2a4.9 4.9 0 1 0 0-9.8 4.9 4.9 0 0 0 0 9.8Zm3.5-1.4 3.1 3.1',
      copy: 'M5.8 5.8V3.9A1.1 1.1 0 0 1 6.9 2.8h5.2A1.1 1.1 0 0 1 13.2 3.9v5.2a1.1 1.1 0 0 1-1.1 1.1h-1.9M2.8 6.9A1.1 1.1 0 0 1 3.9 5.8h5.2A1.1 1.1 0 0 1 10.2 6.9v5.2a1.1 1.1 0 0 1-1.1 1.1H3.9a1.1 1.1 0 0 1-1.1-1.1V6.9Z',
      chevron: 'm4 6.2 4 4 4-4',
      pull: 'M4.3 4.2a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4Zm0 0v7.6m0 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4ZM11.7 6.6a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4Zm0 0v1.1a3.3 3.3 0 0 1-3.3 3.3H7.6m-3.3-1.6H3.2',
      merge: 'M4.3 4.2a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4Zm0 0v7.6m0 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Zm6.2-6.6a2.8 2.8 0 0 1-2.8 2.8H4.3M10.5 8.2V5.2',
      comment: 'M2.8 4A1.2 1.2 0 0 1 4 2.8h8A1.2 1.2 0 0 1 13.2 4v5.6a1.2 1.2 0 0 1-1.2 1.2H6.4l-3.6 2.4V4Z',
      issue: 'M8 13.7A5.7 5.7 0 1 0 8 2.3a5.7 5.7 0 0 0 0 11.4Zm0-3.4v.01M8 5.6v3.2',
      branch: 'M4.3 4.2a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4Zm0 0v7.6m0 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Zm6.2-6.6a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4Zm0 0v1.2a3.2 3.2 0 0 1-3.2 3.2H6.2',
      alert: 'M8 2.6 13.4 12.2H2.6L8 2.6ZM8 6.4v2.6m0 1.5v.01',
      check: 'm3.2 8.4 3 3 6.6-7',
      close: 'm4 4 8 8M12 4l-8 8',
      dot: 'M8 9.2a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4Z',
      settings:
        'M5.6 3.2v2.1M5.6 7.6v5.2M10.4 3.2v5.2M10.4 10.7v2.1 M5.6 7.2a1.3 1.3 0 1 0 0-2.6 1.3 1.3 0 0 0 0 2.6Z M10.4 10.3a1.3 1.3 0 1 0 0-2.6 1.3 1.3 0 0 0 0 2.6Z',
      back: 'M10 4 6 8l4 4',
      dash: 'M4 8h8',
      snooze: 'M8 13.7A5.7 5.7 0 1 0 8 2.3a5.7 5.7 0 0 0 0 11.4ZM8 5v3.3l2.1 1.3',
      terminal: 'M2.8 3.6h10.4A1.2 1.2 0 0 1 14.4 4.8v6.4a1.2 1.2 0 0 1-1.2 1.2H2.8a1.2 1.2 0 0 1-1.2-1.2V4.8a1.2 1.2 0 0 1 1.2-1.2Z M4.2 6.4l2 1.6-2 1.6 M8.1 10.2h3.4',
    }

    function icon(name, size, strokeWidth) {
      const edge = typeof size === 'number' ? size : 16
      const paths = (PATHS[name] || PATHS.inbox).split(' M').map((segment, index) => (index === 0 ? segment : 'M' + segment))
      return h(
        'svg',
        {
          width: edge,
          height: edge,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: strokeWidth === undefined ? 1.25 : strokeWidth,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
          style: { display: 'block' },
        },
        paths.map((d, index) => h('path', { key: index, d })),
      )
    }

    /**
     * The Triage Desk mark (icon.svg, "prompt queue": a shell caret picks the
     * one waiting row that needs you) in one colour, filled with currentColor
     * so it takes the host's text colour. Same 16-unit grid as icon.svg.
     */
    function triageMark(size) {
      const edge = typeof size === 'number' ? size : 16
      return h(
        'svg',
        {
          width: edge,
          height: edge,
          viewBox: '0 0 16 16',
          fill: 'currentColor',
          fillRule: 'evenodd',
          'aria-hidden': 'true',
          focusable: 'false',
          style: { display: 'block' },
        },
        h('path', { d: 'M1 3H3.5L8.5 8L3.5 13H1V11.5L4.5 8L1 4.5Z' }),
        h('path', { d: 'M10 3H14V5H10ZM10 11H14V13H10Z' }),
        h('path', { d: 'M9 7H15V9H9L10 8Z' }),
      )
    }

    /* ------------------------------------------------------------------ store */

    function createStore() {
      let state = {
        status: 'loading',
        refreshing: false,
        data: null,
        error: null,
        filter: 'all',
        sourceFilter: 'all',
        collapsed: {},
        copied: null,
        loadedAt: 0,
        view: 'list',
        openMenu: null,
        config: null,
        configStatus: 'idle',
        configError: null,
        saveError: null,
        auth: null,
        authStatus: 'idle',
        authError: null,
        loginStatus: 'idle',
        loginError: null,
        // GitCode's connection card (`GET|POST /triage-desk/connections/gitcode`).
        gitcode: null,
        // The sections GitCode fills (the adapter's `capabilities.sections`); none from an older host.
        gitcodeSections: [],
        gitcodeStatus: 'idle',
        gitcodeError: null,
        pollSeconds: 1200,
        toast: null,
        dshAvailable: false,
        snoozed: readSnoozed(),
        // The filter to return to when the Snoozed view closes.
        filterBeforeSnoozed: 'all',
        // Multi-select: `{ [item.id]: true }`, and the last toggled row
        // (`{ section, id }`) that Shift+click extends a range from.
        selected: {},
        selectionAnchor: null,
        // Select mode (toolbar "Select" until Done/Escape/a bulk action).
        selectMode: false,
      }
      const listeners = new Set()
      let inflight = null
      let pendingForce = false
      let configRevision = 0
      // The configRevision whose post-save snapshot read may still retry once.
      let saveReloadRevision = -1
      let transientRetried = false
      // One recovery slot shared by the transient retry and the failure backoff.
      let retryTimer = null
      let errorAttempts = 0
      let disposed = false
      let timer = null
      let nextPollAt = 0
      let subscribers = 0
      let toastTimer = null
      let applyTimer = null
      let snoozeTimer = null

      const emit = () => {
        for (const listener of Array.from(listeners)) {
          try {
            listener()
          } catch (error) {
            console.error('[triage-desk] listener failed', error)
          }
        }
      }

      const get = () => state
      const set = (patch) => {
        const previousPollSeconds = state.pollSeconds
        state = Object.assign({}, state, patch)
        if (state.pollSeconds !== previousPollSeconds) schedule()
        emit()
      }

      const schedule = () => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        nextPollAt = 0
        if (subscribers === 0) return
        const seconds = Math.max(15, Number(state.pollSeconds) || 1200)
        nextPollAt = Date.now() + seconds * 1000
        timer = setTimeout(() => {
          timer = null
          if (typeof document !== 'undefined' && document.visibilityState !== 'hidden') void load(false)
          schedule()
        }, seconds * 1000)
      }

      const cancelRetry = () => {
        if (retryTimer !== null) clearTimeout(retryTimer)
        retryTimer = null
      }

      const pageHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

      /**
       * Bounded recovery after a failed snapshot (network/HTTP failure or a host
       * `error`/`stale` payload): 15 s, 60 s, 5 min, each capped by the poll
       * interval, then only the regular poll until a successful load resets it.
       * Skipped while hidden (the visibility handler reloads on return) and when
       * the regular poll would fire first; it uses the single recovery slot, so
       * it never stacks with the transient retry.
       */
      const scheduleErrorRetry = () => {
        if (disposed || subscribers === 0 || retryTimer !== null || pageHidden()) return
        if (errorAttempts >= ERROR_RETRY_SECONDS.length) return
        const pollMs = Math.max(15, Number(state.pollSeconds) || 1200) * 1000
        const delay = Math.min(ERROR_RETRY_SECONDS[errorAttempts] * 1000, pollMs)
        if (timer !== null && Date.now() + delay >= nextPollAt) return
        errorAttempts += 1
        retryTimer = setTimeout(() => {
          retryTimer = null
          if (subscribers > 0 && !disposed && !pageHidden()) void load(false)
        }, delay)
      }

      const load = (force) => {
        if (disposed) return Promise.resolve(null)
        if (inflight !== null) {
          // A forced refresh must not be silently downgraded to the cached one.
          if (force === true) pendingForce = true
          return inflight
        }
        // Any new request supersedes a scheduled recovery attempt.
        cancelRetry()
        if (state.data === null) set({ status: 'loading', refreshing: true })
        else set({ refreshing: true })
        const loadRevision = configRevision
        inflight = fetch(force ? SNAPSHOT_URL + '?refresh=1&t=' + Date.now() : SNAPSHOT_URL, {
          method: 'GET',
          headers: { accept: 'application/json' },
          cache: 'no-store',
          credentials: 'same-origin',
        })
          .then(async (response) => {
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const payload = await response.json()
            if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.sections)) {
              throw new Error('malformed snapshot')
            }
            const patch = { status: 'ready', data: payload, error: null, loadedAt: Date.now(), refreshing: false }
            const snoozed = pruneSnoozed(state.snoozed, payload, Date.now())
            if (snoozed !== state.snoozed) {
              patch.snoozed = snoozed
              writeSnoozed(snoozed)
            }
            const seconds = payload.settings ? Number(payload.settings.refreshSeconds) : NaN
            // A snapshot started before a confirmed save carries the old settings.
            if (loadRevision === configRevision && Number.isFinite(seconds) && seconds >= 15) patch.pollSeconds = seconds
            set(patch)
            if (patch.snoozed !== undefined) scheduleSnoozeExpiry()
            const transient = hasTransientSnapshotWarning(payload)
            const failed = payload.status === 'error' || payload.status === 'stale'
            if (transient && !transientRetried && subscribers > 0 && !disposed) {
              transientRetried = true
              retryTimer = setTimeout(() => {
                retryTimer = null
                if (subscribers > 0 && !disposed && !pageHidden()) void load(true)
              }, 3000)
            } else if (failed) {
              scheduleErrorRetry()
            }
            if (!transient) transientRetried = false
            if (!failed) errorAttempts = 0
            return payload
          })
          .catch((error) => {
            // A read started before a confirmed save is followed by a fresh one
            // (see finally); its failure says nothing about the saved settings.
            if (loadRevision !== configRevision) return null
            if (loadRevision === saveReloadRevision) {
              // The first read after a save: the plugin may still be coming
              // back from a restart. Retry once before showing the failure.
              saveReloadRevision = -1
              cancelRetry()
              retryTimer = setTimeout(() => {
                retryTimer = null
                if (subscribers > 0 && !disposed && !pageHidden()) void load(false)
                else set({ refreshing: false })
              }, SAVE_RELOAD_RETRY_MS)
              return null
            }
            set({ status: 'error', error: String((error && error.message) || error), refreshing: false })
            scheduleErrorRetry()
            return null
          })
          .finally(() => {
            inflight = null
            if (loadRevision === saveReloadRevision) saveReloadRevision = -1
            if (pendingForce) {
              pendingForce = false
              void load(true)
            } else if (loadRevision !== configRevision) {
              // Started before a confirmed save: read again for the saved settings.
              void load(false)
            }
          })
        return inflight
      }

      /**
       * The snapshot read after a confirmed save. A read already in flight
       * started under the old settings, so load() follows it with a fresh one;
       * the first read for the saved settings retries once if it fails.
       */
      const reloadAfterSave = () => {
        saveReloadRevision = configRevision
        return load(false)
      }

      const loadConfig = (options) => {
        const quiet = options !== undefined && options !== null && options.quiet === true
        const loadRevision = configRevision
        return fetch(CONFIG_URL, {
          method: 'GET',
          headers: { accept: 'application/json' },
          cache: 'no-store',
          credentials: 'same-origin',
        })
          .then(async (response) => {
            const payload = await response.json().catch(() => null)
            if (!response.ok || payload === null || payload.config === undefined) {
              const message = payload && payload.error ? payload.error.message : 'HTTP ' + response.status
              throw new Error(message)
            }
            // A read started before persistence confirmed may still carry the
            // old settings. Do not let it undo the saved config or save status.
            if (loadRevision !== configRevision) return state.config
            set({
              config: payload.config,
              // A read never ends a save in progress or hides its outcome.
              configStatus: SAVE_STATUSES.includes(state.configStatus) ? state.configStatus : 'ready',
              configError: null,
              saveError: payload.saveError || null,
            })
            return payload.config
          })
          .catch((error) => {
            if (loadRevision !== configRevision) return state.config
            if (quiet) return null
            set({ configStatus: 'error', configError: String((error && error.message) || error) })
            return null
          })
      }

      /**
       * An older host accepted the save (202) and restarts the plugin before
       * the write is known to be done. Show `applying`, then after the restart
       * window read the config back: the save counts as confirmed unless the
       * restarted host reports `saveError`. A read that fails while the host is
       * still restarting is retried once. Disposal cancels the wait.
       */
      const confirmAccepted = (payload) => {
        set({ configStatus: 'applying' })
        return new Promise((resolve, reject) => {
          let attempts = 0
          const wait = () => {
            applyTimer = setTimeout(() => {
              applyTimer = null
              if (disposed) return
              attempts += 1
              void loadConfig().then((config) => {
                if (disposed) return
                if (config === null) {
                  if (attempts < APPLY_CONFIRM_ATTEMPTS) {
                    set({ configStatus: 'applying' })
                    wait()
                  } else reject(new Error(state.configError || 'the settings could not be read back'))
                  return
                }
                if (state.saveError !== null && state.saveError !== undefined) {
                  reject(new Error(String(state.saveError.message || state.saveError)))
                  return
                }
                const seconds = Number(config.refreshSeconds)
                configRevision += 1
                set({
                  configStatus: 'saved',
                  ...(Number.isFinite(seconds) && seconds >= 15 ? { pollSeconds: seconds } : {}),
                })
                resolve(payload)
              })
            }, APPLY_CONFIRM_MS)
          }
          wait()
        })
      }

      const saveConfig = (patch) => {
        set({ configStatus: 'saving', configError: null })
        return fetch(CONFIG_URL, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          cache: 'no-store',
          credentials: 'same-origin',
          body: JSON.stringify(patch),
        })
          .then(async (response) => {
            const payload = await response.json().catch(() => null)
            // 200 confirms persistence. An older running host answers 202 before
            // writing; confirm that against the config it serves after restart.
            if (response.status === 202 && payload !== null && payload.ok === true) return confirmAccepted(payload)
            if (response.status !== 200 || payload === null || payload.ok !== true) {
              // `payload` keeps the host's error code, e.g. `invalid-agent` with the agent id.
              const detail = payload && payload.error ? payload.error : { message: 'HTTP ' + response.status }
              throw Object.assign(new Error(detail.message), { payload: detail })
            }
            const seconds = Number(patch.refreshSeconds)
            configRevision += 1
            set({
              configStatus: 'saved',
              config: savedConfig(state.config, patch),
              ...(Number.isFinite(seconds) && seconds >= 15 ? { pollSeconds: seconds } : {}),
            })
            // 200 arrives after the host wrote and applied the config: read the
            // normalized config back (fresh invalidAgents, detection, sources).
            // A failed read keeps the merged patch and the saved status.
            void loadConfig({ quiet: true })
            return payload
          })
          .catch((error) => {
            set({ configStatus: 'error', configError: String((error && error.message) || error) })
            throw error
          })
      }

      const onVisibilityChange = () => {
        if (subscribers === 0 || document.visibilityState === 'hidden') return
        void load(false)
        schedule()
      }

      const subscribe = (listener) => {
        if (disposed) return () => {}
        listeners.add(listener)
        subscribers += 1
        if (subscribers === 1) {
          if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange)
          void load(false)
          schedule()
          scheduleSnoozeExpiry()
        }
        return () => {
          if (!listeners.delete(listener)) return
          subscribers -= 1
          if (subscribers === 0) {
            if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
            if (timer !== null) clearTimeout(timer)
            timer = null
            nextPollAt = 0
            cancelRetry()
            transientRetried = false
            errorAttempts = 0
            pendingForce = false
            scheduleSnoozeExpiry()
          }
        }
      }

      const loadAuth = (silent) => {
        if (silent !== true) set({ authStatus: 'loading', authError: null })
        return getJson(AUTH_URL)
          .then((payload) => {
            if (payload.auth === undefined) throw new Error('the auth status is missing')
            set({
              auth: payload.auth,
              authStatus: 'ready',
              authError: null,
              ...(payload.auth && payload.auth.authenticated === true ? { loginStatus: 'idle', loginError: null } : {}),
            })
            return payload.auth
          })
          .catch((error) => {
            set({ authStatus: 'error', authError: String((error && error.message) || error) })
            return null
          })
      }

      /**
       * GitCode's connection state: GET answers the known state, `check`
       * (Check again) looks the token up again. A check that connects makes
       * the host's snapshot stale, so a plain load shows the new rows.
       */
      const loadGitcode = (check) => {
        set({ gitcodeStatus: 'loading', gitcodeError: null })
        return (check === true ? postJson(GITCODE_CONNECTION_URL, {}) : getJson(GITCODE_CONNECTION_URL))
          .then((payload) => {
            if (payload.connection === undefined) throw new Error('the GitCode connection state is missing')
            const before = state.gitcode
            set({
              gitcode: payload.connection, gitcodeSections: Array.isArray(payload.sections) ? payload.sections : [],
              gitcodeStatus: 'ready', gitcodeError: null,
            })
            const changed = before === null || before.state !== payload.connection.state || before.login !== payload.connection.login
            if (check === true && changed) void load(false)
            return payload.connection
          })
          .catch((error) => {
            set({ gitcodeStatus: 'error', gitcodeError: String((error && error.message) || error) })
            return null
          })
      }

      const loginGithub = () => {
        set({ loginStatus: 'launching', loginError: null })
        return postJson(AUTH_LOGIN_URL, {})
          .then((payload) => {
            set({ loginStatus: 'launched', auth: payload.auth || state.auth })
            if (payload.already === true) {
              set({ loginStatus: 'idle' })
              void loadAuth(true)
              void load(true)
            }
            return payload
          })
          .catch((error) => {
            set({ loginStatus: 'error', loginError: String((error && error.message) || error) })
            throw error
          })
      }

      /**
       * One timer at the earliest end of a timed snooze while a slot is
       * mounted: the entry is pruned on time, so the badge and the list bring
       * the item back without a refresh. Rescheduled on every snooze change.
       */
      const scheduleSnoozeExpiry = () => {
        if (snoozeTimer !== null) clearTimeout(snoozeTimer)
        snoozeTimer = null
        if (disposed || subscribers === 0) return
        let next = Infinity
        for (const id of Object.keys(state.snoozed)) {
          const until = state.snoozed[id].until
          if (until !== null) next = Math.min(next, Date.parse(until))
        }
        if (!Number.isFinite(next)) return
        snoozeTimer = setTimeout(() => {
          snoozeTimer = null
          const pruned = pruneSnoozed(state.snoozed, null, Date.now())
          if (pruned !== state.snoozed) updateSnoozed(pruned)
          else scheduleSnoozeExpiry()
        }, Math.min(Math.max(0, next - Date.now()), MAX_TIMER_MS))
      }
      const updateSnoozed = (snoozed) => {
        set({ snoozed })
        writeSnoozed(snoozed)
        scheduleSnoozeExpiry()
      }
      /** Sets one snooze entry, or removes it when `entry` is undefined (Unsnooze, Undo). */
      /**
       * Applies `{ [id]: entry | undefined }` in one update (undefined removes
       * the snooze) and returns the entries it replaced, so one Undo restores
       * a whole bulk action exactly.
       */
      const setSnoozes = (changes) => {
        const ids = Object.keys(changes)
        const previous = {}
        if (ids.length === 0) return previous
        const next = Object.assign({}, state.snoozed)
        for (const id of ids) {
          previous[id] = state.snoozed[id]
          if (changes[id] === undefined || changes[id] === null) delete next[id]
          else next[id] = changes[id]
        }
        updateSnoozed(next)
        return previous
      }
      /**
       * Hides the items in every section until new activity, and with `until`
       * (epoch ms) at the latest until then; items without a fingerprint are
       * skipped. Returns the replaced entries for Undo.
       */
      const snoozeItems = (items, until) => {
        const at = new Date(Date.now()).toISOString()
        const end = typeof until === 'number' ? new Date(until).toISOString() : null
        const changes = {}
        for (const item of items) {
          const fingerprint = snoozeFingerprint(item)
          if (fingerprint !== '') changes[String(item.id)] = { fingerprint, until: end, at, forge: forgeOf(item) }
        }
        return setSnoozes(changes)
      }
      const unsnoozeIds = (ids) => {
        const changes = {}
        for (const id of ids) changes[String(id)] = undefined
        return setSnoozes(changes)
      }
      const snooze = (item, until) => snoozeItems([item], until)[String(item.id)]
      const setSnooze = (id, entry) => setSnoozes({ [String(id)]: entry })
      const unsnooze = (id) => setSnooze(id, undefined)

      /** `action` ({ label, run }) adds a button, e.g. Undo; such a toast stays 6 s. */
      const showToast = (text, tone, action) => {
        if (toastTimer !== null) clearTimeout(toastTimer)
        set({ toast: { text: String(text), tone: tone || 'ok', action: action || null } })
        toastTimer = setTimeout(
          () => {
            toastTimer = null
            set({ toast: null })
          },
          action ? 6000 : 5000,
        )
      }
      const dismissToast = () => {
        if (toastTimer !== null) clearTimeout(toastTimer)
        toastTimer = null
        set({ toast: null })
      }

      const dispose = () => {
        disposed = true
        cancelRetry()
        pendingForce = false
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
        listeners.clear()
        subscribers = 0
        if (timer !== null) clearTimeout(timer)
        if (toastTimer !== null) clearTimeout(toastTimer)
        if (applyTimer !== null) clearTimeout(applyTimer)
        if (snoozeTimer !== null) clearTimeout(snoozeTimer)
        timer = null
        toastTimer = null
        applyTimer = null
        snoozeTimer = null
      }

      return {
        get, set, subscribe, load, reloadAfterSave, loadConfig, saveConfig, loadAuth, loginGithub, loadGitcode,
        snooze, unsnooze, setSnooze, setSnoozes, snoozeItems, unsnoozeIds, showToast, dismissToast, dispose,
      }
    }

    function useStore(store) {
      const [snapshot, setSnapshot] = useState(store.get())
      useEffect(() => {
        setSnapshot(store.get())
        return store.subscribe(() => setSnapshot(store.get()))
      }, [store])
      return snapshot
    }

    /* ------------------------------------------------------------- components */

    function Pill({ tone, children, title }) {
      return h('span', { className: 'adx-pill', 'data-tone': tone, title }, children)
    }

    /** The CI states that draw a pill, as `[tone, label key]`. `none` and `unknown` (the forge could not say) draw none. */
    const CHECK_PILLS = new Map([
      ['success', ['success', 'checks.success']],
      ['failure', ['danger', 'checks.failure']],
      ['pending', ['warning', 'checks.pending']],
    ])

    function ChecksPill({ checks, t }) {
      const pill = checks && CHECK_PILLS.get(checks.state)
      if (!pill) return null
      const [tone, key] = pill
      const label = t(key)
      const title =
        checks.state === 'failure' && Array.isArray(checks.failing) && checks.failing.length > 0
          ? checks.failing.map((entry) => entry.name).join(', ')
          : label
      return h(
        Pill,
        { tone, title },
        h('span', { className: 'adx-pill-dot' }),
        label,
      )
    }

    /** A pull request's state from the row's neutral facts: draft, conflict, then the review verdict. */
    function ReviewPill({ item, t }) {
      if (item.draft) return h(Pill, { tone: 'neutral' }, t('meta.draft'))
      const blockers = Array.isArray(item.mergeBlockers) ? item.mergeBlockers : []
      if (blockers.includes('conflict')) return h(Pill, { tone: 'danger' }, t('meta.conflict'))
      if (item.approved === true) return h(Pill, { tone: 'success' }, t('review.approved'))
      if (blockers.includes('changes-requested')) return h(Pill, { tone: 'warning' }, t('review.changes-requested'))
      if (blockers.includes('approvals')) return h(Pill, { tone: 'outline' }, t('review.required'))
      return null
    }

    /** Why a configured agent cannot launch, from the host's detection reason. */
    function agentMissingLabel(t, detection) {
      const reason = detection && detection.reason
      if (reason === 'alias' || reason === 'function') return t('launch.agentShellAlias')
      if (reason === 'not-executable') return t('launch.agentNotExecutable')
      return t('launch.notInstalled')
    }

    /**
     * The reason code shown and sent for a row: a re-review caused by the
     * author's reply is `author-replied` rather than the section's reason.
     */
    function effectiveReason(item) {
      return item.section === 'rereview' && item.rereviewCause === 'author-reply' ? 'author-replied' : item.reason
    }

    function reasonText(t, item) {
      if (item.reason === 'team-review-requested') {
        const team = teamFromWaiting(item.waitingOn)
        return t('reason.team-review-requested', { team: team || 'review' })
      }
      const key = 'reason.' + String(effectiveReason(item) || '')
      const value = t(key)
      return value === key ? '' : value
    }

    /**
     * Store key for per-row UI state (open launch menu, copied tick). One pull
     * request can sit in several sections at once (changes requested and red
     * CI, approved but red), so the item id alone would open two menus that
     * close each other on the first click.
     */
    function rowStateKey(section, item) {
      return String(section) + ':' + String(item && item.id)
    }

    const LAUNCH_MEMORY_KEY = 'triage-desk:launch-targets:v1'
    /** The most rows whose last launch target is kept; the oldest go first. */
    const LAUNCH_MEMORY_LIMIT = 200

    /**
     * `{ [memoryKey]: { machine, agent } }` from localStorage, oldest launch
     * first: the Run on host ('' for this computer) and the agent (or the DSH
     * or terminal target) a row or group heading was last launched with.
     */
    function readLaunchMemory() {
      return readStoredObject(LAUNCH_MEMORY_KEY, (entry) =>
        typeof entry?.machine === 'string' && typeof entry.agent === 'string' ? { machine: entry.machine, agent: entry.agent } : null)
    }

    /**
     * Best effort: moves `key` to the newest entry and drops the oldest past
     * LAUNCH_MEMORY_LIMIT. Keys are never integer-like (they hold a space), so
     * the object keeps insertion order.
     */
    function rememberLaunch(key, machine, agent) {
      const memory = readLaunchMemory()
      delete memory[key]
      memory[key] = { machine, agent }
      const keys = Object.keys(memory)
      for (const old of keys.slice(0, Math.max(0, keys.length - LAUNCH_MEMORY_LIMIT))) delete memory[old]
      writeStoredObject(LAUNCH_MEMORY_KEY, memory)
    }

    /** The launch memory key of a row: its forge and link, shared by the sections it sits in. */
    function rowLaunchKey(item) {
      return forgeOf(item) + ' ' + String(item.url)
    }

    /** The launch memory key of a group heading: its section. */
    function sectionLaunchKey(section) {
      return 'section ' + String(section)
    }

    /**
     * Launch state shared by the row and section menus: `buildRequest(scenarioId)`
     * is the launch/prompt body, `close` closes the menu after a success, and
     * `dshError(base)` maps a failed DSH draft to the error shown in the menu.
     * Retry repeats the last launch, or `fallbackScenario` when there was none.
     * A successful launch or DSH draft given `rememberAgent` (the draft
     * view's agent pick, '' to follow the default) remembers it and the host
     * under `memoryKey`; `rememberedTarget()` reads them back (undefined when
     * none).
     */
    function useScenarioLaunch({ store, t, buildRequest, close, fallbackScenario, dshError, memoryKey }) {
      const [busy, setBusy] = useState(false)
      const [lastLaunch, setLastLaunch] = useState(null)
      const [launchError, setLaunchError] = useState(null)
      const [manualPrompt, setManualPrompt] = useState(null)

      const launch = (scenarioId, agentId, sshAlias, draft, rememberAgent) => {
        if (busy) return
        setLastLaunch({ scenarioId: scenarioId, agentId: agentId || null, sshAlias, draft, rememberAgent })
        setBusy(true)
        setLaunchError(null)
        const body = buildRequest(scenarioId)
        if (sshAlias) body.sshAlias = sshAlias
        if (agentId === TERMINAL_TARGET) body.target = 'terminal'
        else if (agentId) body.agent = agentId
        if (draft !== undefined) body.draft = draft
        postJson(LAUNCH_URL, body)
          .then((payload) => {
            store.showToast(launchToastText(t, payload), 'ok')
            if (rememberAgent !== undefined) rememberLaunch(memoryKey, sshAlias || '', rememberAgent)
            close()
          })
          .catch((error) => setLaunchError(launchErrorDetail(error)))
          .finally(() => setBusy(false))
      }

      const launchDsh = (scenarioId, draft, rememberAgent) => {
        if (busy) return
        setLastLaunch({ scenarioId: scenarioId, agentId: null, target: DSH_TARGET, draft, rememberAgent })
        setBusy(true)
        setLaunchError(null)
        const prepared = draft ? Promise.resolve(draft) : postJson(PROMPT_URL, buildRequest(scenarioId))
        prepared
          .then((payload) => {
            store.showToast(startDshDraft(t, payload), 'ok')
            if (rememberAgent !== undefined) rememberLaunch(memoryKey, '', rememberAgent)
            close()
          })
          .catch((error) => {
            const base = launchErrorDetail(error)
            setLaunchError(dshError ? dshError(base) : base)
          })
          .finally(() => setBusy(false))
      }

      const copyPrompt = async (scenarioId, draft) => {
        if (busy) return
        setBusy(true)
        setLaunchError(null)
        setManualPrompt(null)
        setLastLaunch({ scenarioId, target: 'copy', draft })
        try {
          const payload = draft || await postJson(PROMPT_URL, buildRequest(scenarioId))
          try {
            await copyText(payload.prompt)
          } catch {
            setManualPrompt(payload.prompt)
            return
          }
          store.showToast(t('launch.promptCopied') + trimmedSuffix(t, payload), 'ok')
        } catch (error) {
          setLaunchError(launchErrorDetail(error))
        } finally {
          setBusy(false)
        }
      }

      const retry = () => {
        if (lastLaunch && lastLaunch.target === 'copy') return copyPrompt(lastLaunch.scenarioId, lastLaunch.draft)
        if (lastLaunch !== null && lastLaunch.target === DSH_TARGET) {
          launchDsh(lastLaunch.scenarioId, lastLaunch.draft, lastLaunch.rememberAgent)
          return
        }
        launch(
          lastLaunch ? lastLaunch.scenarioId : fallbackScenario,
          lastLaunch !== null && lastLaunch.agentId ? lastLaunch.agentId : null,
          lastLaunch?.sshAlias, lastLaunch?.draft, lastLaunch?.rememberAgent,
        )
      }

      const rememberedTarget = () => readLaunchMemory()[memoryKey]

      return { buildRequest, rememberedTarget, busy, launchError, setLaunchError, launch, launchDsh, copyPrompt, manualPrompt, setManualPrompt, retry }
    }

    /**
     * Document handlers of an open launch menu (Row and Section). A press
     * outside the menu closes it, except on the trigger: the trigger toggles
     * the menu itself, and closing here as well would let its click reopen the
     * menu right away. Escape closes it and returns focus to the trigger.
     * Opening optionally focuses the first menu item (`focusFirst`) and reports
     * through `onFlip(flip)` whether the menu lacks room below the trigger.
     * `close` is taken from the render that opened the menu.
     */
    function useLaunchMenu({ open, close, menuRef, triggerRef, focusFirst, onFlip }) {
      useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          if (menuRef.current !== null && menuRef.current.contains(event.target)) return
          if (triggerRef.current !== null && triggerRef.current.contains(event.target)) return
          close()
        }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          close()
          if (triggerRef.current !== null && typeof triggerRef.current.focus === 'function') triggerRef.current.focus()
        }
        document.addEventListener('mousedown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        const menu = menuRef.current
        if (focusFirst === true && menu !== null) {
          const firstItem = menu.querySelector('[role="menuitem"]') || menu.querySelector('select')
          if (firstItem !== null && typeof firstItem.focus === 'function') firstItem.focus()
        }
        if (typeof onFlip === 'function' && menu !== null && triggerRef.current !== null) {
          const below = window.innerHeight - triggerRef.current.getBoundingClientRect().bottom
          onFlip(menu.getBoundingClientRect().height + 8 > below)
        }
        return () => {
          document.removeEventListener('mousedown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])
    }

    /** The error detail of a failed launch/prompt request, or a generic one. */
    function launchErrorDetail(error) {
      return error !== null && error !== undefined && error.payload
        ? error.payload
        : { code: 'launch-failed', message: String((error && error.message) || error) }
    }

    function trimmedSuffix(t, payload) {
      return payload.trimmed !== null && payload.trimmed !== undefined
        ? t('launch.trimmed', { shown: payload.trimmed.shown, total: payload.trimmed.total })
        : ''
    }

    /** Toast for a terminal launch; an item launch reports count 1 and no trimming. */
    /** The paste shortcut a user presses in a terminal on this platform. */
    function pasteKeys(platform) {
      if (platform === 'darwin') return '⌘V'
      if (platform === 'linux') return 'Ctrl+Shift+V'
      return 'Ctrl+V'
    }

    /**
     * How a launch hands `agent` its prompt: `draft`, `paste` or `clipboard`.
     * The host reports `detectedAgents[id].draft` (its draftCommandForStatus);
     * when that field is absent, an agent with a draft flag drafts except on
     * Windows, where the host drafts only a detected `.exe` that is not a known
     * package-manager shim.
     */
    function promptDeliveryFor(config, agent) {
      const detected = (agent && (configValue(config, 'detectedAgents') || {})[agent.id]) || {}
      const draft = typeof detected.draft === 'boolean'
        ? detected.draft
        : configValue(config, 'platform') !== 'win32' &&
          Boolean(agent && typeof agent.draftFlag === 'string' && agent.draftFlag !== '')
      if (draft) return 'draft'
      const paste = configValue(config, 'promptPaste')
      if (configValue(config, 'promptDelivery') !== 'clipboard' && paste && paste.available === true) return 'paste'
      return 'clipboard'
    }

    /** The terminal app a launch opens: the saved choice when installed, else the automatic one. */
    function launchTerminalLabel(config) {
      const scan = configValue(config, 'terminals')
      if (scan === null || scan === undefined) return ''
      const choice = configValue(config, 'terminal') || 'auto'
      const chosen = (scan.options || []).find((entry) => entry.id === choice && entry.available)
      return chosen ? chosen.label : scan.autoLabel || ''
    }

    function launchToastText(t, payload) {
      const terminalFallback = payload.terminal?.fallback ? t('launch.terminalFallback') : ''
      if (payload.mode === 'shell') {
        const text = payload.sshAlias ? t('launch.shellConnecting', { alias: payload.sshAlias })
          : t('launch.shellOpened', { terminal: payload.terminal?.label || t('launch.terminalTarget'), cwd: payload.cwd })
        return text + terminalFallback + (payload.cloneMissing ? t('launch.workspaceFallback') : '')
      }
      if (payload.sshAlias) {
        return t('launch.sshConnecting', { alias: payload.sshAlias, agent: payload.agent.label }) +
          terminalFallback + trimmedSuffix(t, payload)
      }
      const delivery = payload.delivery || {}
      const mode = payload.mode === 'draft' || payload.mode === 'paste' ? payload.mode : 'clipboard'
      let text = t('launch.' + mode, {
        agent: (payload.agent && payload.agent.label) || t('launch.agent'),
        terminal: (payload.terminal && payload.terminal.label) || t('settings.terminalAutoNone'),
        cwd: payload.cwd || '',
        keys: pasteKeys(delivery.platform),
      })
      if (mode === 'clipboard' && delivery.pasteBlocked) text += t('launch.pasteBlocked.' + delivery.pasteBlocked)
      text += terminalFallback
      if (payload.cloneMissing) text += t('launch.workspaceFallback')
      if (payload.trimmed) return text + trimmedSuffix(t, payload)
      if (typeof payload.count === 'number' && payload.count > 1) text += t('launch.countSuffix', { n: payload.count })
      return text
    }

    /** Opens the rendered prompt as a draft in a new DSH chat; returns the toast text. */
    function startDshDraft(t, payload) {
      const workspace = runtime.uiWorkspace
      if (workspace === null || workspace === undefined) throw new Error('the DSH session service is not available')
      workspace.startSession(undefined, { prompt: payload.prompt || '', whenDraftExists: 'append' })
      return t('launch.dshDraft') + trimmedSuffix(t, payload)
    }

    /**
     * Launch targets of a row or section menu: DSH when the host renders
     * prompts (`supportsPrompt`) and the session service exists, then the
     * default agent, then the other agents with undetected ones last.
     * `selected` is the menu's pick (`picked`) while it is still offered.
     */
    function launchTargets(config, picked) {
      const agents = configList(config, 'agents')
      const detected = configValue(config, 'detectedAgents') || {}
      const dsh = canOpenDsh(config)
      const fallback = panelDefaultTarget(config, agents)
      const rank = (agent) =>
        (agent.id === fallback ? 0 : 2) + (detected[agent.id] && detected[agent.id].available === false ? 1 : 0)
      const ordered = agents.slice().sort((left, right) => rank(left) - rank(right))
      const servers = configList(config, 'sshServers')
      const available = [...(dsh ? [DSH_TARGET] : []), ...ordered.map((agent) => agent.id), ...servers.map((server) => 'ssh:' + server.alias)]
      const selected = available.includes(picked) ? picked : fallback || available[0] || ''
      const remote = servers.find((server) => 'ssh:' + server.alias === selected)
      // `explicit`: the user picked `selected`; else it is the implicit default.
      return { agents, detected, dsh, servers, remote, ordered, selected, explicit: selected === picked }
    }

    /** One line under the agent picker: where the agent opens and how it gets the prompt. */
    function launchVia(t, config, targets) {
      if (targets.remote) return h('p', { key: 'via', className: 'adx-launch-via' }, sshFolders(targets.remote).join(' · '))
      if (targets.selected === DSH_TARGET) return null
      const agent = targets.agents.find((entry) => entry.id === targets.selected)
      const terminal = launchTerminalLabel(config)
      if (agent === undefined || terminal === '') return null
      const text = t('launch.via.' + promptDeliveryFor(config, agent), {
        terminal,
        keys: pasteKeys(configValue(config, 'platform')),
      })
      return h('p', { key: 'via', className: 'adx-launch-via' }, text)
    }

    function launchTargetPicker(t, targets, busy, onPick) {
      const options = (targets.dsh ? [h('option', { key: DSH_TARGET, value: DSH_TARGET }, t('launch.dshTarget'))] : [])
        .concat(agentOptions(t, targets.ordered, targets.detected),
          targets.servers.map((server) => h('option', { key: 'ssh:' + server.alias, value: 'ssh:' + server.alias },
            'SSH · ' + server.alias + ' · ' + server.agent)))
      return h(
        'label',
        { key: 'agent-picker', className: 'adx-launch-agent' },
        h('span', { className: 'adx-launch-agent-label' }, t('launch.agent')),
        h(
          'select',
          {
            className: 'adx-select adx-launch-agent-select',
            value: targets.selected,
            disabled: busy,
            onChange: (event) => onPick(event.target.value),
          },
          options,
        ),
      )
    }

    /** The SSH hosts the Run on picker offers: configured servers and `hosts`, once each. */
    function runOnNames(servers, hosts) {
      return new Set([...servers.map((server) => server.alias.trim()), ...hosts].filter(Boolean))
    }

    function RunOnPicker({ t, servers, hosts, machine, onChange, disabled, onAdd, label = 'launch.machine' }) {
      const names = runOnNames(servers, hosts)
      return h('label', { className: 'adx-run-on' }, t(label),
        h('select', { className: 'adx-select', value: machine, disabled, onChange: (event) => {
          if (event.target.value === ':add') onAdd()
          else onChange(event.target.value)
        } }, h('option', { value: '' }, t('launch.local')),
        [...names].map((alias) => h('option', { key: alias, value: alias }, alias)),
        onAdd && h('option', { value: ':add' }, t('settings.addSshHost'))))
    }

    /**
     * The SSH host check of `alias`. `forges` are the forge IDs in use (the
     * launch's rows, or the inbox's sources in Settings): the host also says
     * whether it has a credential for each forge that needs one.
     */
    function useRemoteAgents(alias, forges = []) {
      const [result, setResult] = useState(null)
      const [attempt, setAttempt] = useState(0)
      const wanted = forges.join(' ')
      useEffect(() => {
        setResult(null)
        if (!alias) return undefined
        let current = true
        postJson('/triage-desk/ssh/check', wanted ? { alias, forges: wanted.split(' ') } : { alias }).then(({ agents, credentials }) => {
          if (current) setResult({ alias, attempt, agents, credentials })
        }).catch((failure) => {
          if (current) setResult({ alias, attempt, error: failure.message })
        })
        return () => { current = false }
      }, [alias, attempt, wanted])
      return { result: result?.alias === alias && result.attempt === attempt ? result : null,
        scan: () => setAttempt((value) => value + 1) }
    }

    /**
     * What the SSH host check says about the host's credentials for the forges
     * the request named (`credentials[forge]`: `{ label, state }`, never a
     * value): one line each; none from an older host.
     */
    function credentialNotes(t, credentials) {
      return Object.values(credentials || {}).map(({ label, state }) =>
        t(state === 'present' ? 'settings.ssh.credentialPresent' : 'settings.ssh.credentialMissing', { forge: label }))
    }

    /** The forge IDs of the inbox's sources: the forges in use, in Settings. */
    function sourceForges(state) {
      const sources = (state.data && state.data.sources) || []
      return [...new Set(sources.map(forgeOf))]
    }

    function RemoteScan({ t, probe }) {
      const { result, scan } = probe
      const notes = result && !result.error ? credentialNotes(t, result.credentials) : []
      return [
        h('div', { key: 'agents', className: 'adx-run-on-status' },
          h('span', { role: 'status' }, result?.error ? t('settings.manualSshAgent', { error: result.error }) : (result
            ? t('settings.foundAgents', { n: result.agents.length }) : t('settings.connectionChecking'))),
          result && outlineButton(t(result.error ? 'launch.retry' : 'settings.scanAgain'), scan)),
        ...notes.map((note) => h('p', { key: note, className: 'adx-form-note', role: 'status' }, note)),
      ]
    }

    function DraftEditor({ t, config, actions, targets, count, group, forges }) {
      const textArea = useRef(null)
      useEffect(() => {
        if (actions.manualPrompt !== null) {
          textArea.current?.focus()
          textArea.current?.select()
        }
      }, [actions.manualPrompt])
      const hosts = config.supportsRunOn ? configList(config, 'sshHosts') : []
      // The row's last launch target: a host no longer offered drops both
      // picks; an agent no longer offered falls back below (`selected`).
      const [remembered] = useState(() => {
        const entry = actions.rememberedTarget()
        return entry && (entry.machine === '' || runOnNames(targets.servers, hosts).has(entry.machine)) ? entry : { machine: '', agent: '' }
      })
      const [machine, setMachine] = useState(remembered.machine)
      const [choice, setChoice] = useState(remembered.agent)
      const shell = config.supportsTerminalTarget && choice === TERMINAL_TARGET
      const probe = useRemoteAgents(shell ? '' : machine, forges)
      const [draft, setDraft] = useState(null)
      const [error, setError] = useState('')
      const [attempt, setAttempt] = useState(0)
      const empty = count === 0
      // The host renders the prompt for where the agent runs: an SSH host
      // gets POSIX commands, a local Windows launch PowerShell ones, so the
      // request names the chosen host. On Windows a switch between the two
      // renders an unedited draft again; an edited draft is the user's text.
      const request = { ...actions.buildRequest(), ...(machine ? { sshAlias: machine } : {}) }
      const identity = JSON.stringify([request.section, request.url || request.urls])
      const shellTarget = config.platform === 'win32' && machine ? 'ssh' : 'local'
      useEffect(() => {
        let current = true
        setDraft(null)
        setError('')
        if (!empty) postJson(PROMPT_URL, request).then((payload) => {
          if (current) setDraft({ ...payload, identity, shellTarget })
        }).catch((failure) => { if (current) setError(launchErrorHint(t, launchErrorDetail(failure))) })
        return () => { current = false }
      }, [identity, empty, attempt])
      // Also when the draft arrives: one requested before the switch is stale.
      useEffect(() => {
        if (draft && !draft.edited && draft.shellTarget !== shellTarget) setAttempt((value) => value + 1)
      }, [shellTarget, draft])
      const server = targets.servers.find(({ alias }) => alias === machine)
      // Batch-mode probing can fail on a host that permits interactive login.
      const configured = new Set([choice, server?.agent, ...(server?.alternatives || [])])
      const catalog = configList(config, 'sshAgents')
      const remoteAgents = probe.result?.agents ?? (probe.result?.error ? catalog : catalog.filter(({ id }) => configured.has(id)))
      const template = configList(config, 'scenarios').find(({ id }) => id === draft?.scenario.id)
      const pinned = template && scenarioPinnedAgent(template, targets.agents)
      const preferred = machine ? server?.agent : pinned?.id || targets.selected
      const options = machine ? remoteAgents.map(({ id, label }) => h('option', { key: id, value: id }, label)) :
        [...(targets.dsh ? [h('option', { key: DSH_TARGET, value: DSH_TARGET }, t('launch.dshTarget'))] : []),
          ...agentOptions(t, targets.ordered, targets.detected)]
      if (config.supportsTerminalTarget) options.push(h('option', { key: TERMINAL_TARGET, value: TERMINAL_TARGET }, t('launch.terminalTarget')))
      const offered = machine ? remoteAgents.map(({ id }) => id) :
        [...(targets.dsh ? [DSH_TARGET] : []), ...targets.ordered.map(({ id }) => id)]
      const automatic = !machine || (!preferred && probe.result?.agents)
      const selected = shell ? TERMINAL_TARGET : [choice, preferred].find((id) => offered.includes(id)) || (automatic ? offered[0] : '') || ''
      const busy = actions.busy
      const tooLong = draft && Array.from(draft.prompt).length > 16000
      const ready = draft?.identity === identity && draft.prompt.trim() && !tooLong && count !== 0
      // Remember the pick, not a default it fell back to: '' keeps following the default.
      const pick = selected === choice ? choice : ''
      const open = () => {
        if (shell) return actions.launch(undefined, TERMINAL_TARGET, machine || undefined, undefined, pick)
        const id = draft.scenario.id || undefined
        if (!machine && selected === DSH_TARGET) actions.launchDsh(id, draft, pick)
        else actions.launch(id, selected, machine || undefined, draft.prompt, pick)
      }
      return h('div', { className: 'adx-draft' },
        (config.supportsRunOn || targets.servers.length > 0) && h(RunOnPicker, { t, servers: targets.servers,
          hosts, machine, disabled: busy, onChange: (alias) => {
            setMachine(alias)
            if (!shell) setChoice('')
          } }),
        h('label', null, t('launch.agent'), h('select', { className: 'adx-select', value: selected, disabled: busy,
          onChange: (event) => setChoice(event.target.value) },
          !selected && h('option', { value: '', disabled: true }, t('launch.chooseAgent')), options)),
        !shell && machine && h(RemoteScan, { t, probe }),
        !shell && group && draft && h('span', { className: 'adx-form-note' }, batchActionLabel(t, template || draft.scenario, group, count)),
        !shell && h('label', null, t('launch.prompt'), h('textarea', { className: 'adx-textarea', rows: 6, ref: textArea,
          value: draft?.identity === identity ? draft.prompt : '', disabled: busy || draft?.identity !== identity,
          onChange: (event) => setDraft({ ...draft, prompt: event.target.value, edited: true }) })),
        !shell && tooLong && h('div', { role: 'alert' }, t('launch.tooLong')),
        !shell && error && h('div', { role: 'alert' }, error, outlineButton(t('launch.retry'), () => setAttempt(attempt + 1))),
        !shell && !machine && launchVia(t, config, { ...targets, selected }),
        h('div', { className: 'adx-form-actions' },
          h('button', { type: 'button', className: 'adx-btn adx-btn--primary', disabled: (shell ? empty : !ready) || !selected || busy, onClick: open }, t('launch.open')),
          !shell && h('button', { type: 'button', className: 'adx-btn adx-btn--outline', disabled: !ready || busy,
            onClick: () => actions.copyPrompt(draft.scenario.id, draft) }, t('launch.copyPrompt'))),
      )
    }

    function ScenarioActions({ t, config, scenarios, preferred, targets, actions, group, count }) {
      const [picked, setPicked] = useState('')
      const area = useRef(null)
      useEffect(() => {
        if (actions.manualPrompt !== null && area.current) {
          area.current.focus()
          area.current.select()
        }
      }, [actions.manualPrompt])
      const selected = [picked, configValue(config, 'defaultScenario'), preferred, 'link']
        .map((id) => scenarios.find((entry) => entry.id === id))
        .find(Boolean) || scenarios[0]
      if (!selected) return null
      const pinned = targets.remote ? null : scenarioPinnedAgent(selected, targets.agents)
      const toDsh = targets.selected === DSH_TARGET && (!pinned || targets.explicit)
      const agent = pinned ? pinned.id : targets.explicit ? targets.selected : null
      const disabled = actions.busy || count === 0
      const button = (key, handler, unavailable) => h('button', {
        type: 'button', role: 'menuitem', className: 'adx-launch-item', disabled: Boolean(disabled || unavailable),
        onClick: handler,
      }, t(key))
      return h('div', null,
        h('label', { className: 'adx-launch-agent' }, h('span', null, t('launch.scenarios')),
          h('select', { className: 'adx-select', value: selected.id, disabled: actions.busy,
            onChange: (event) => {
              setPicked(event.target.value)
              actions.setManualPrompt(null)
              actions.setLaunchError(null)
            } },
            scenarios.map((entry) => h('option', { key: entry.id, value: entry.id },
              group ? batchActionLabel(t, entry, group, count) : scenarioTextLabel(entry, t))))),
        pinned && !toDsh ? h('span', { className: 'adx-launch-badge' }, pinned.label) : null,
        button('launch.prepare', () => toDsh ? actions.launchDsh(selected.id) : actions.launch(selected.id, agent, targets.remote?.alias),
          !targets.selected && !agent),
        configValue(config, 'supportsPrompt') === true
          ? button('launch.copyPrompt', () => actions.copyPrompt(selected.id)) : null,
        actions.manualPrompt === null ? null : h('label', null, t('launch.manualCopy'),
          h('textarea', { ref: area, readOnly: true, value: actions.manualPrompt, className: 'adx-input' })))
    }

    /** The header tone of each GitCode connection state; any other state is an `error`. */
    const GITCODE_STATE_TONES = { connected: 'ok', 'no-token': 'neutral', 'rate-limited': 'warning' }

    /**
     * A Connections card's status in its header: a dot in the `tone` (`ok`,
     * `neutral`, `warning`, `error`) and the text. A warning or an error is
     * announced while the card is collapsed; an open card says it in its body.
     * `status` is `[text, tone]`, or null for none yet.
     */
    function connectionStatus(status, open) {
      if (status === null) return null
      const [text, tone] = status
      const live = !open && (tone === 'warning' || tone === 'error')
      return h('span', { className: 'adx-conn-status', 'data-tone': tone, role: live ? 'status' : undefined },
        h('span', { className: 'adx-conn-dot', 'aria-hidden': 'true' }), text)
    }

    function outlineButton(label, onClick) {
      return h('button', { type: 'button', className: 'adx-btn adx-btn--outline', onClick }, label)
    }

    /**
     * The row's snooze popover (launch-menu look and behaviour): until new
     * activity, until tomorrow or next Monday at SNOOZE_HOUR; a timed snooze
     * also ends early on new activity.
     */
    function snoozeMenu(t, { now, flip, menuRef, onPick, count }) {
      const title = count > 1 ? t('snooze.menuMany', { n: count }) : t('snooze.menu')
      const labels = {
        activity: [t('snooze.activity'), t('snooze.activityHint')],
        tomorrow: [t('snooze.tomorrowOption')],
        'next-week': [t('snooze.nextWeekOption')],
      }
      return h(
        'div',
        {
          className: 'adx-launch-menu adx-snooze-menu',
          role: 'menu',
          'aria-label': title,
          ref: menuRef,
          'data-flip': flip ? 'true' : 'false',
        },
        h('div', { className: 'adx-launch-menu-head' }, title),
        snoozeChoices(now).map((choice) =>
          h(
            'button',
            {
              key: choice.id,
              type: 'button',
              role: 'menuitem',
              className: 'adx-launch-item',
              'data-choice': choice.id,
              onClick: () => onPick(choice.until),
            },
            h(
              'span',
              { className: 'adx-launch-item-main' },
              h('span', { className: 'adx-launch-item-label' }, labels[choice.id][0]),
              h(
                'span',
                { className: 'adx-launch-item-hint' },
                choice.until === null ? labels[choice.id][1] : formatSnoozeTime(t, choice.until, now),
              ),
            ),
          ),
        ),
        h('p', { className: 'adx-launch-hint adx-snooze-note' }, t('snooze.note')),
      )
    }

    /**
     * Snoozes `items` (a row, a section's visible rows or the selection) and
     * shows one toast whose Undo restores every replaced entry.
     */
    function bulkSnooze(store, t, items, until) {
      const previous = store.snoozeItems(items, until)
      const n = Object.keys(previous).length
      if (n === 0) return
      const when = until === null ? '' : formatSnoozeTime(t, until, Date.now())
      const text =
        n === 1
          ? until === null ? t('snooze.toastActivity') : t('snooze.toastUntil', { when })
          : until === null ? t('snooze.toastManyActivity', { n }) : t('snooze.toastManyUntil', { n, when })
      store.showToast(text, 'neutral', { label: t('snooze.undo'), run: () => store.setSnoozes(previous) })
    }

    /**
     * The Select-mode checkbox (rows and section headers): a button with
     * role=checkbox, so Space and Enter toggle it; `checked` may be 'mixed'.
     */
    function selectCheckbox({ checked, label, onClick }) {
      const state = checked === 'mixed' ? 'mixed' : checked === true ? 'true' : 'false'
      return h(
        'button',
        { type: 'button', role: 'checkbox', className: 'adx-check', 'aria-checked': state, 'aria-label': label, title: label, onClick },
        icon(state === 'mixed' ? 'dash' : 'check', 12, 2),
      )
    }

    function bulkUnsnooze(store, t, ids) {
      const previous = store.unsnoozeIds(ids)
      const n = Object.keys(previous).length
      if (n === 0) return
      store.showToast(n === 1 ? t('snooze.toastUnsnoozed') : t('snooze.toastUnsnoozedMany', { n }), 'neutral', {
        label: t('snooze.undo'),
        run: () => store.setSnoozes(previous),
      })
    }

    function Row({
      item, tone, t, store, section, sourceNames, forgeLabels, config, copied, menuOpen, snoozeMenuOpen, now, snoozed,
      selected, selectMode, onSelect,
    }) {
      const stateKey = rowStateKey(section, item)
      const muted = item.reason === 'new-unassigned' || item.rereviewCause === 'author-reply'
      const repo = shortRepo(item.repo)
      const author = item.author && item.author.login ? item.author.login : ''
      const reason = reasonText(t, item)
      const when = timeAgo(t, (item.lastActivity && item.lastActivity.at) || item.updatedAt || item.createdAt, now)
      const number = item.kind === 'branch' ? item.ref : item.number
      const rowTitle = item.kind === 'branch' ? t('branch.title', { ref: item.ref }) : item.title
      const glyph = item.kind === 'issue' ? 'issue' : item.kind === 'branch' ? 'branch' : 'pull'
      const meta = []
      // With sources of several forges, a small mark names the row's forge.
      const forgeLabel = forgeLabels === null ? null : forgeLabels[forgeOf(item)] || forgeOf(item)
      if (forgeLabel !== null) {
        meta.push(h('span', {
          key: 'forge', className: 'adx-forge-mark', role: 'img', 'aria-label': t('row.forge', { forge: forgeLabel }), title: forgeLabel,
        }, forgeMonogram(forgeLabel)))
      }
      if (sourceNames !== null && item.source) {
        const sourceLabel = sourceNames[sourceKey(item.source)] || (item.source.kind === 'user' ? t('source.personal') : item.source.login)
        meta.push(h('span', { key: 'source', className: 'adx-meta-source' }, sourceLabel))
      }
      meta.push(h('span', { key: 'repo', className: 'adx-meta-repo' }, repo))
      meta.push(h('span', { key: 'num', className: 'adx-meta-num' }, item.kind === 'branch' ? number : '#' + number))
      if (author) meta.push(h('span', { key: 'author', className: 'adx-meta-author' }, author))
      if (item.kind === 'issue' && Array.isArray(item.assignees) && item.assignees.length > 0) {
        meta.push(h('span', { key: 'assignee' }, '@' + item.assignees.join(', @')))
      }
      // GitCode clears a mention only when it is opened from its notifications,
      // not when it is answered or its page is opened, so its row says so.
      const reasonTitle = item.reason === 'mentioned' && forgeOf(item) === 'gitcode' ? t('row.gitcodeMentionHint') : item.reasonDetail || reason
      if (reason) meta.push(h('span', { key: 'reason', title: reasonTitle }, reason))
      if (isReviewGroup(section) && item.approved === true) {
        meta.push(approvedMeta(t, item))
      }
      if (optionalReview(section, item)) meta.push(h('span', { key: 'optional' }, t('meta.optionalReview')))
      if (when) meta.push(h('span', { key: 'when' }, when))
      if (snoozed) {
        meta.push(
          h(
            'span',
            { key: 'snooze', className: 'adx-meta-snooze' },
            snoozed.until === null
              ? t('snooze.returnsActivity')
              : t('snooze.returnsAt', { when: formatSnoozeTime(t, snoozed.until, now) }),
          ),
        )
      }

      const copy = (event) => {
        event.preventDefault()
        event.stopPropagation()
        copyText(item.url).then(
          () => {
            store.set({ copied: stateKey })
            later(() => {
              if (store.get().copied === stateKey) store.set({ copied: null })
            }, 1600)
          },
          () => store.showToast(t('page.copyFailed'), 'warning'),
        )
      }
      const addressChanges = item.reason === 'changes-requested'
      const itemScenarios = sectionScenarios(config, 'item', section).filter(
        (entry) => entry.id !== 'triage-issue' || item.kind === 'issue',
      )
      const hasUrl = isGithubUrl(item.url)
      // A GitHub row also needs its github.com link, as before forges; only a
      // forge the host can't launch from is named in the button's title.
      const forgeLaunches = launchableForge(config, item, forgeOf(item) === 'github')
      // The host names a row whose link its forge can't launch from (a self-hosted GitCode's).
      const refusedHost = isText(item.unsupportedHost) ? item.unsupportedHost : null
      const launchable = launchableForge(config, item, hasUrl) && (forgeOf(item) !== 'github' || hasUrl) && refusedHost === null
      const triggerRef = useRef(null)
      const menuRef = useRef(null)
      const timersRef = useRef([])
      const [flipMenu, setFlipMenu] = useState(false)
      const [copiedClone, setCopiedClone] = useState(false)
      const [menuAgent, setMenuAgent] = useState('')
      const targets = launchTargets(config, menuAgent)

      const later = (callback, delay) => {
        const id = window.setTimeout(callback, delay)
        timersRef.current.push(id)
        return id
      }

      useEffect(() => {
        return () => {
          for (const id of timersRef.current) window.clearTimeout(id)
          timersRef.current = []
        }
      }, [])

      const actions = useScenarioLaunch({
        store,
        t,
        buildRequest: (scenarioId) => ({
          scenario: scenarioId,
          url: item.url,
          section,
          kind: item.kind,
          number: item.number,
          title: item.title,
          headRefName: item.headRefName,
          ref: item.ref,
          author: author,
          reason: effectiveReason(item),
        }),
        close: () => closeMenu(),
        fallbackScenario: 'link',
        memoryKey: rowLaunchKey(item),
        // An older host has no prompt route; say so instead of a bare HTTP 405.
        dshError: (base) => {
          const staleHost = /405/.test(String(base.message || '')) || base.code === 'http-405'
          return { code: 'dsh-failed', message: staleHost ? t('launch.dshHostOutdated') : String(base.message || '') }
        },
      })

      const { busy, launchError, setLaunchError, retry } = actions
      const setMenuOpen = (open) => {
        store.set({ openMenu: open ? stateKey : null })
        if (!open) {
          setLaunchError(null)
          actions.setManualPrompt(null)
        }
      }
      const closeMenu = () => setMenuOpen(false)
      const openSettings = () => {
        closeMenu()
        store.set({ view: 'settings' })
      }
      useLaunchMenu({ open: menuOpen, close: closeMenu, menuRef, triggerRef, focusFirst: true, onFlip: setFlipMenu })

      const snoozeMenuRef = useRef(null)
      const snoozeTriggerRef = useRef(null)
      const [flipSnooze, setFlipSnooze] = useState(false)
      const closeSnoozeMenu = () => store.set({ openMenu: null })
      useLaunchMenu({
        open: snoozeMenuOpen,
        close: closeSnoozeMenu,
        menuRef: snoozeMenuRef,
        triggerRef: snoozeTriggerRef,
        focusFirst: true,
        onFlip: setFlipSnooze,
      })
      const pickSnooze = (until) => {
        closeSnoozeMenu()
        bulkSnooze(store, t, [item], until)
      }
      const unsnooze = (event) => {
        event.preventDefault()
        event.stopPropagation()
        bulkUnsnooze(store, t, [item.id])
      }

      const copyCloneCommand = () => {
        const command = launchError && typeof launchError.cloneCommand === 'string' ? launchError.cloneCommand : ''
        if (command === '') return
        copyText(command).then(
          () => {
            setCopiedClone(true)
            later(() => setCopiedClone(false), 1600)
          },
          () => store.showToast(t('page.copyFailed'), 'warning'),
        )
      }

      const agentNotFound = Boolean(launchError && launchError.code === 'agent-missing' && launchError.label && !launchError.reason)
      const errorTitle = launchError
        ? launchError.code === 'dsh-failed'
          ? t('launch.dshFailed')
          : launchError.code === 'clone-missing' && launchError.repo
            ? t('launch.cloneMissing', { repo: launchError.repo })
            : agentNotFound
              ? t('launch.agentMissing', { agent: launchError.label })
              : t('launch.failed')
        : ''
      // Not found: the title names the agent; the hint says where agents are set up.
      const errorHint = launchError
        ? launchError.code === 'clone-missing'
          ? t('launch.cloneHint')
          : agentNotFound ? t('launch.settingsHint') : launchErrorHint(t, launchError)
        : ''

      const menu = !menuOpen
        ? null
        : h(
            'div',
            {
              className: 'adx-launch-menu',
              role: config?.supportsEditablePrompt ? 'dialog' : 'menu',
              'aria-label': t('launch.openWith'),
              ref: menuRef,
              'data-flip': flipMenu ? 'true' : 'false',
            },
            h('div', { className: 'adx-launch-menu-head' }, busy ? t('launch.opening') : t('launch.openWith')),
            launchError
              ? h(
                  'div',
                  { className: 'adx-launch-error', role: 'alert' },
                  h('p', { className: 'adx-launch-error-title' }, errorTitle),
                  errorHint ? h('p', { className: 'adx-launch-hint' }, errorHint) : null,
                  h(
                    'div',
                    { className: 'adx-launch-error-actions' },
                    typeof launchError.cloneCommand === 'string' && launchError.cloneCommand !== ''
                      ? outlineButton(copiedClone ? t('launch.copied') : t('launch.copyClone'), copyCloneCommand)
                      : null,
                    outlineButton(t('launch.configure'), openSettings),
                    outlineButton(t('launch.retry'), retry),
                  ),
                )
              : null,
            config?.supportsEditablePrompt ? null : targets.agents.length === 0 && !targets.dsh && !targets.servers.length
              ? h(
                  'div',
                  { className: 'adx-launch-empty' },
                  h('p', null, t('launch.noAgents')),
                  h('p', { className: 'adx-launch-hint' }, t('launch.settingsHint')),
                  outlineButton(t('launch.configure'), openSettings),
                )
              : [
                  launchTargetPicker(t, targets, busy, setMenuAgent),
                  launchVia(t, config, targets),
                ],
            config?.supportsEditablePrompt ? h(DraftEditor, { t, config, actions, targets, forges: [forgeOf(item)] }) :
            h(ScenarioActions, { t, config, targets, actions, scenarios: itemScenarios, preferred: taskScenario(section, item) }),
          )

      return h(
        'li',
        {
          className: 'adx-row',
          'data-tone': tone,
          'data-kind': item.kind,
          'data-muted': muted ? 'true' : 'false',
          'data-snoozed': snoozed ? 'true' : 'false',
          'data-selected': selectMode && selected ? 'true' : 'false',
          'data-select-mode': selectMode ? 'true' : 'false',
          'data-menu-open': menuOpen || snoozeMenuOpen ? 'true' : 'false',
          // Select mode: the whole row toggles its selection (Shift: a range).
          onClick: selectMode ? (event) => onSelect(item, event.shiftKey === true) : undefined,
        },
        selectMode
          ? h(
              'span',
              { className: 'adx-row-select' },
              selectCheckbox({
                checked: selected === true,
                label: t('select.row', { title: rowTitle }),
                onClick: (event) => {
                  event.stopPropagation()
                  onSelect(item, event.shiftKey === true)
                },
              }),
            )
          : null,
        h('span', { className: 'adx-row-glyph' }, icon(glyph, 16)),
        h(
          'span',
          { className: 'adx-row-main' },
          // In Select mode the title is plain text: a click selects, it never navigates.
          // So is a title whose link is no web link.
          selectMode || !isWebUrl(item.url)
            ? h('span', { className: 'adx-row-title', title: item.title }, rowTitle)
            : h(
                'a',
                {
                  className: 'adx-row-title',
                  href: item.url,
                  target: '_blank',
                  rel: 'noreferrer noopener',
                  title: item.title,
                },
                rowTitle,
              ),
          h('span', { className: 'adx-row-meta' }, meta),
          section === 'feedback' && addressChanges && !selectMode && hasUrl ? h('a', {
            className: 'adx-link adx-feedback-action',
            href: item.url + '/files',
            target: '_blank',
            rel: 'noreferrer noopener',
          }, t('action.addressChanges')) : null,
        ),
        h(
          'span',
          { className: 'adx-row-end' },
          h(
            'span',
            { className: 'adx-row-pills' },
            item.kind === 'branch'
              ? h(Pill, { tone: 'outline' }, t('meta.branch'))
              : h(ChecksPill, { checks: item.checks, t }),
            item.kind === 'pull' && section !== 'review' && section !== 'rereview' ? h(ReviewPill, { item, t }) : null,
          ),
          selectMode ? null : h(
            'span',
            { className: 'adx-row-launch' },
            h(
              'button',
              {
                type: 'button',
                ref: triggerRef,
                className: 'adx-icon-btn adx-launch-btn',
                'data-active': menuOpen ? 'true' : 'false',
                title: !forgeLaunches ? t('launch.forgeUnavailable', { forge: forgeLabel || forgeOf(item) })
                  : refusedHost !== null ? t('launch.hostUnavailable', { forge: forgeLabel || forgeOf(item), host: refusedHost })
                  : t('launch.title'),
                'aria-label': t('launch.title'),
                'aria-haspopup': config?.supportsEditablePrompt ? 'dialog' : 'menu',
                'aria-expanded': menuOpen ? 'true' : 'false',
                disabled: !launchable,
                onClick: (event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  setMenuOpen(!menuOpen)
                },
              },
              icon('terminal', 15),
            ),
            menu,
          ),
          selectMode ? null : h(
            'span',
            { className: 'adx-row-actions' },
            snoozed
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'adx-btn adx-btn--outline adx-unsnooze',
                    title: t('snooze.unsnooze'),
                    'aria-label': t('snooze.unsnooze'),
                    onClick: unsnooze,
                  },
                  t('snooze.unsnooze'),
                )
              : snoozeFingerprint(item) === ''
                ? null
                : h(
                    'span',
                    { className: 'adx-row-snooze' },
                    h(
                      'button',
                      {
                        type: 'button',
                        ref: snoozeTriggerRef,
                        className: 'adx-icon-btn',
                        'data-active': snoozeMenuOpen ? 'true' : 'false',
                        title: t('snooze.button'),
                        'aria-label': t('snooze.button'),
                        'aria-haspopup': 'menu',
                        'aria-expanded': snoozeMenuOpen ? 'true' : 'false',
                        onClick: (event) => {
                          event.preventDefault()
                          event.stopPropagation()
                          store.set({ openMenu: snoozeMenuOpen ? null : 'snooze:' + stateKey })
                        },
                      },
                      icon('snooze', 14),
                    ),
                    snoozeMenuOpen
                      ? snoozeMenu(t, { now: Date.now(), flip: flipSnooze, menuRef: snoozeMenuRef, onPick: pickSnooze, count: 1 })
                      : null,
                  ),
            h(
              'button',
              {
                type: 'button',
                className: 'adx-icon-btn',
                title: copied ? t('page.copied') : t('page.copy'),
                'aria-label': copied ? t('page.copied') : t('page.copy'),
                onClick: copy,
              },
              icon(copied ? 'check' : 'copy', 14),
            ),
          ),
        ),
      )
    }

    // Shallow prop comparison: every prop is a primitive or a stable reference.
    Row = React.memo(Row)

    function Section({
      section, tone, t, store, collapsed, copiedId, openMenu, sourceNames, forgeLabels, config, now, snoozed,
      snoozedView, selected, selectionAnchor, selectMode,
    }) {
      const id = section.id
      const items = section.items || []
      const menuId = 'section:' + id
      const menuOpen = openMenu === menuId
      const [menuAgent, setMenuAgent] = useState('')
      const menuRef = useRef(null)
      const triggerRef = useRef(null)

      const targets = launchTargets(config, menuAgent)
      const menuScenarios = sectionScenarios(config, 'section', id)
      const chosen = selected || {}
      const batchUrls = []
      const batchForges = new Set()
      const seen = new Set()
      if (!snoozedView) {
        for (const item of items) {
          if (seen.has(item.id)) continue
          if (selectMode ? !chosen[item.id] : optionalReview(id, item)) continue
          // A row the host cannot launch from (its forge, or its link's host) stays out of the group.
          if (!launchableForge(config, item, true) || isText(item.unsupportedHost)) continue
          seen.add(item.id)
          batchUrls.push(item.url)
          batchForges.add(forgeOf(item))
        }
      }

      const actions = useScenarioLaunch({
        store,
        t,
        buildRequest: (scenarioId) => ({ scenario: scenarioId, section: id, urls: batchUrls }),
        close: () => closeMenu(),
        fallbackScenario: '',
        memoryKey: sectionLaunchKey(id),
      })

      const { busy, launchError, setLaunchError, retry } = actions
      const setOpen = (open) => {
        store.set({ openMenu: open ? menuId : null })
        if (!open) {
          setLaunchError(null)
          actions.setManualPrompt(null)
        }
      }
      const closeMenu = () => setOpen(false)
      const openSettings = () => {
        closeMenu()
        store.set({ view: 'settings' })
      }
      useLaunchMenu({ open: menuOpen, close: closeMenu, menuRef, triggerRef })

      // Section-level snooze acts on the rows this section shows right now
      // (source filter and search applied); the Snoozed view unsnoozes them.
      const snoozeMenuId = 'snooze-section:' + id
      const snoozeOpen = openMenu === snoozeMenuId
      const snoozeMenuRef = useRef(null)
      const snoozeTriggerRef = useRef(null)
      const [flipSnooze, setFlipSnooze] = useState(false)
      const closeSnooze = () => store.set({ openMenu: null })
      useLaunchMenu({
        open: snoozeOpen,
        close: closeSnooze,
        menuRef: snoozeMenuRef,
        triggerRef: snoozeTriggerRef,
        focusFirst: true,
        onFlip: setFlipSnooze,
      })
      const snoozable = snoozedView ? [] : items.filter((item) => snoozeFingerprint(item) !== '')

      // Selection: a stable callback for the memoized rows; Shift+click
      // extends from the last toggled row of this section, in visible order.
      const selectRef = useRef(null)
      selectRef.current = (item, shift) => {
        const current = selected || {}
        const next = Object.assign({}, current)
        const order = items.map((entry) => entry.id)
        const from = shift && selectionAnchor && selectionAnchor.section === id ? order.indexOf(selectionAnchor.id) : -1
        const to = order.indexOf(item.id)
        if (from !== -1 && to !== -1) {
          for (let index = Math.min(from, to); index <= Math.max(from, to); index += 1) next[order[index]] = true
        } else if (next[item.id] === true) delete next[item.id]
        else next[item.id] = true
        store.set({ selected: next, selectionAnchor: { section: id, id: item.id } })
      }
      const onSelect = useMemo(() => (item, shift) => selectRef.current(item, shift), [])
      const chosenHere = selectMode ? items.filter((item) => chosen[item.id] === true).length : 0
      // The header checkbox selects or clears every row of this section.
      const toggleSection = () => {
        const next = Object.assign({}, chosen)
        const all = chosenHere === items.length
        for (const item of items) {
          if (all) delete next[item.id]
          else next[item.id] = true
        }
        store.set({ selected: next, selectionAnchor: null })
      }

      const toggle = () => {
        const next = Object.assign({}, store.get().collapsed)
        next[id] = !collapsed
        store.set({ collapsed: next })
      }

      if (items.length === 0) return null

      const menu = !menuOpen
        ? null
        : h(
            'div',
            {
              className: 'adx-launch-menu',
              role: config?.supportsEditablePrompt ? 'dialog' : 'menu',
              'aria-label': t('launch.sectionScenarios'),
              ref: menuRef,
            },
            h('div', { className: 'adx-launch-menu-head' }, busy ? t('launch.opening') : t('launch.sectionScenarios')),
            launchError
              ? h(
                  'div',
                  { className: 'adx-launch-error', role: 'alert' },
                  h(
                    'p',
                    { className: 'adx-launch-error-title' },
                    launchError.code === 'clone-missing' && launchError.repo
                      ? t('launch.cloneMissing', { repo: launchError.repo })
                      : t('launch.failed'),
                  ),
                  h('p', { className: 'adx-launch-hint' }, launchErrorHint(t, launchError)),
                  h(
                    'div',
                    { className: 'adx-launch-error-actions' },
                    outlineButton(t('launch.configure'), openSettings),
                    outlineButton(t('launch.retry'), retry),
                  ),
                )
              : null,
            config?.supportsEditablePrompt ? null : targets.agents.length === 0 && !targets.dsh && !targets.servers.length
              ? h(
                  'div',
                  { className: 'adx-launch-empty' },
                  h('p', null, t('launch.noAgents')),
                  outlineButton(t('launch.configure'), openSettings),
                )
              : [
                  launchTargetPicker(t, targets, busy, setMenuAgent),
                  launchVia(t, config, targets),
                ],
            !selectMode && !snoozedView && items.some((item) => optionalReview(id, item))
              ? h('p', { className: 'adx-launch-hint' }, t('launch.optionalHint'))
              : null,
            config?.supportsEditablePrompt ? h(DraftEditor, { t, config, actions, targets, count: batchUrls.length, group: id, forges: [...batchForges] }) :
            h(ScenarioActions, { t, config, targets, actions, scenarios: menuScenarios, group: id, count: batchUrls.length }),
          )
      return h(
        'section',
        { className: 'adx-section', 'data-section': id },
        h(
          'div',
          { className: 'adx-section-head', 'data-menu-open': menuOpen || snoozeOpen ? 'true' : 'false' },
          selectMode
            ? selectCheckbox({
                checked: chosenHere === 0 ? false : chosenHere === items.length ? true : 'mixed',
                label: t('select.section', { section: t('section.' + id) }),
                onClick: (event) => {
                  event.stopPropagation()
                  toggleSection()
                },
              })
            : null,
          h('h2', { className: 'adx-section-title' }, t('section.' + id)),
          h('span', { className: 'adx-section-count' }, String(items.length)),
          h('span', { className: 'adx-section-spacer' }),
          h(
            'span',
            { className: 'adx-section-controls' },
            // Same order as a row: terminal, then snooze (or Unsnooze all), then
            // the chevron in the copy button's column, so the columns line up.
            // A selection can launch from each group with checked rows.
            selectMode && (snoozedView || !chosenHere) ? null : h(
              'span',
              { className: 'adx-section-launch' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'adx-icon-btn adx-launch-btn',
                  'data-active': menuOpen ? 'true' : 'false',
                  title: t('launch.sectionTitle'),
                  'aria-label': t('launch.sectionTitle'),
                  'aria-haspopup': config?.supportsEditablePrompt ? 'dialog' : 'menu',
                  'aria-expanded': menuOpen ? 'true' : 'false',
                  disabled: !config?.supportsEditablePrompt && menuScenarios.length === 0,
                  ref: triggerRef,
                  onClick: (event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setOpen(!menuOpen)
                  },
                },
                icon('terminal', 15),
              ),
              menu,
            ),
            h(
              'span',
              { className: 'adx-section-actions' },
              selectMode
                ? null
                : snoozedView
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'adx-btn adx-btn--outline adx-unsnooze',
                      title: t('snooze.unsnoozeAll', { n: items.length }),
                      'aria-label': t('snooze.unsnoozeAll', { n: items.length }),
                      onClick: (event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        bulkUnsnooze(store, t, items.map((item) => item.id))
                      },
                    },
                    t('snooze.unsnoozeAll', { n: items.length }),
                  )
                : snoozable.length === 0
                  ? null
                  : h(
                      'span',
                      { className: 'adx-row-snooze' },
                      h(
                        'button',
                        {
                          type: 'button',
                          ref: snoozeTriggerRef,
                          className: 'adx-icon-btn',
                          'data-active': snoozeOpen ? 'true' : 'false',
                          title: t('snooze.section', { n: snoozable.length }),
                          'aria-label': t('snooze.section', { n: snoozable.length }),
                          'aria-haspopup': 'menu',
                          'aria-expanded': snoozeOpen ? 'true' : 'false',
                          onClick: (event) => {
                            event.preventDefault()
                            event.stopPropagation()
                            store.set({ openMenu: snoozeOpen ? null : snoozeMenuId })
                          },
                        },
                        icon('snooze', 14),
                      ),
                      snoozeOpen
                        ? snoozeMenu(t, {
                            now: Date.now(),
                            flip: flipSnooze,
                            menuRef: snoozeMenuRef,
                            count: snoozable.length,
                            onPick: (until) => {
                              closeSnooze()
                              bulkSnooze(store, t, snoozable, until)
                            },
                          })
                        : null,
                    ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'adx-section-toggle',
                  'aria-expanded': collapsed ? 'false' : 'true',
                  'aria-controls': 'adx-section-' + id,
                  title: collapsed ? t('page.expand') : t('page.collapse'),
                  'aria-label': collapsed ? t('page.expand') : t('page.collapse'),
                  onClick: toggle,
                },
                h('span', { className: 'adx-chevron', 'data-collapsed': collapsed ? 'true' : 'false' }, icon('chevron', 14)),
              ),
            ),
          ),
        ),
        collapsed
          ? null
          : (() => {
              const ordered = items
              const rows = []
              let triageHeadingAdded = false
              for (const item of ordered) {
                const triageOnly = item.reason === 'new-unassigned'
                if (id === 'issues' && triageOnly && !triageHeadingAdded) {
                  triageHeadingAdded = true
                  rows.push(
                    h(
                      'li',
                      { key: 'issues-new-heading', className: 'adx-subhead', 'aria-hidden': 'true' },
                      t('issues.newHeading'),
                    ),
                  )
                }
                rows.push(
                  h(Row, {
                    key: item.id,
                    item,
                    tone,
                    section: id,
                    t,
                    store,
                    sourceNames,
                    forgeLabels,
                    config,
                    copied: copiedId === rowStateKey(id, item),
                    menuOpen: openMenu === rowStateKey(id, item),
                    snoozeMenuOpen: openMenu === 'snooze:' + rowStateKey(id, item),
                    now,
                    snoozed: activeSnooze(snoozed, item, now),
                    selected: selectMode && chosen[item.id] === true,
                    selectMode,
                    onSelect,
                  }),
                )
              }
              return h('ul', { className: 'adx-list', id: 'adx-section-' + id }, rows)
            })(),
      )
    }

    // Shallow prop comparison: every prop is a primitive or a stable reference.
    Section = React.memo(Section)

    function Skeleton({ t }) {
      const rows = []
      for (let index = 0; index < 5; index += 1) {
        rows.push(
          h(
            'div',
            { className: 'adx-skeleton-row', key: index, 'aria-hidden': 'true' },
            h('div', { className: 'adx-skeleton-bar', 'data-width': 'short' }),
            h('div', { className: 'adx-skeleton-bar', 'data-width': 'meta' }),
          ),
        )
      }
      return h(
        'div',
        { className: 'adx-skeleton', role: 'status', 'aria-label': t('page.loading') },
        rows,
      )
    }

    /** A list of notice lines; each item is text or nodes. */
    const noticeList = (items, key) => h('ul', { key, className: 'adx-notice-list' }, items.map((item, index) => h('li', { key: index }, item)))

    /* `body` replaces the title/detail/items content (the limits notice puts
       them in a <details>). */
    function Notice({ className, tone, title, detail, items, body, actionLabel, onAction }) {
      return h(
        'div',
        { className: 'adx-notice' + (className ? ' ' + className : ''), 'data-tone': tone, role: tone === 'error' ? 'alert' : 'status' },
        h(
          'div',
          { className: 'adx-notice-body' },
          body || [
            title ? h('strong', { key: 'title' }, title) : null,
            detail ? h('span', { key: 'detail', className: 'adx-notice-detail' }, detail) : null,
            items && items.length > 0 ? noticeList(items, 'items') : null,
          ],
        ),
        actionLabel ? h('button', { type: 'button', className: 'adx-btn adx-btn--outline', onClick: onAction }, actionLabel) : null,
      )
    }

    /* Coverage limits (warnings with kind 'limit'): what the snapshot left
       out on purpose, in plain words, apart from data that failed to load. */
    const LIMITS_DOC_URL = 'https://github.com/LHCWN/dsh-triage-desk/blob/main/docs/REFERENCE.md#large-sources'
    function limitText(t, warning, locale) {
      const p = warning.params || {}
      const formatCount = (value) => (typeof value === 'number' ? value.toLocaleString(locale) : '…')
      switch (warning.code) {
        case 'source-degraded':
          return t('limit.sourceDegraded', { max: formatCount(p.max) })
        case 'prs-truncated':
          // GitCode's lists may not say how many rows they hold.
          if (typeof p.total !== 'number') return t('limit.prsTruncatedRecent', { list: t('limit.list.' + p.list), read: formatCount(p.read) })
          return t('limit.prsTruncated', { list: t('limit.list.' + p.list), read: formatCount(p.read), total: formatCount(p.total) })
        case 'notified-deferred':
          return t('limit.notifiedDeferred', { read: formatCount(p.read), total: formatCount(p.total) })
        case 'branch-scan-narrowed':
          // No repository to check, not repositories that failed to load.
          if (p.scanned === 0 && p.total === 0) return t('limit.branchNarrowedNone', { login: p.login })
          if (p.scanned < p.total) return t('limit.branchNarrowedSome', { login: p.login, scanned: formatCount(p.scanned), total: formatCount(p.total) })
          return p.scanned === 1 ? t('limit.branchNarrowedOne', { login: p.login }) : t('limit.branchNarrowed', { login: p.login, n: formatCount(p.scanned) })
        case 'new-issues-skipped':
          return t('limit.newIssuesSkipped', { count: formatCount(p.count), days: p.days })
        case 'repos-truncated':
          return t('limit.reposTruncated', { scanned: formatCount(p.scanned), total: formatCount(p.total) })
        case 'orgs-truncated':
          return t('limit.orgsTruncated', { max: p.max })
        case 'truncated-history':
          return t('limit.history')
        case 'rereview-log-truncated':
          return t('limit.rereviewLog', { pulls: formatCount(p.pulls), entries: formatCount(p.entries) })
        default:
          return String(warning.message || warning.code)
      }
    }

    /*
     * Host warnings and launch errors carry a code and params next to the
     * host's English message. Known codes are rendered from the dictionaries;
     * any other code, or one without the params its text needs (an older or
     * newer host), shows the message. A `detail` param is the failure as the
     * forge or the system reported it, shown as is.
     */
    const isText = (value) => typeof value === 'string' && value !== ''
    /** The lists `limit.list.*` names; a GitHub pull request search is one of the first three. */
    const LIST_NAMES = ['reviewRequested', 'reviewedBy', 'authored', 'assignedIssues', 'mentions', 'notified']
    const listName = (t, list) => (LIST_NAMES.includes(list) ? t('limit.list.' + list) : null)

    /** What a GitHub source failed to read (`params.step`), or null for a step the panel doesn't know. */
    function githubStepText(t, p) {
      const search = p.search === undefined ? null : listName(t, p.search)
      if (p.search !== undefined && search === null) return null
      switch (p.step) {
        case 'pulls':
          return search === null ? t('problem.step.pulls') : t('problem.step.pullsOf', { search })
        case 'pull-page':
          return search === null ? null : t('problem.step.pullPage', { search })
        case 'contributions':
          return t('problem.step.contributions')
        case 'branches':
          return isText(p.repo) ? t('problem.step.branchesOf', { repo: p.repo }) : t('problem.step.branches')
        default:
          return null
      }
    }

    /** What a GitCode read that failed was (`params.read`), or null for one the panel doesn't know. */
    function gitcodeReadText(t, p) {
      const pull = isText(p.repo) && typeof p.number === 'number' ? { repo: p.repo, number: p.number } : null
      switch (p.read) {
        case 'list': {
          // GitCode reads review requests from two scopes; `scope` tells them apart.
          const list = listName(t, p.list)
          if (list === null) return null
          return isText(p.scope) ? t('problem.read.listScope', { list, scope: p.scope }) : t('problem.read.list', { list })
        }
        case 'pulls':
          return t('problem.read.pulls')
        case 'pull':
        case 'log':
        case 'comments':
          return pull === null ? null : t('problem.read.' + p.read, pull)
        case 'runs':
          return pull === null ? t('problem.read.runs') : t('problem.read.runsOf', pull)
        default:
          return null
      }
    }

    /**
     * A warning that is no coverage limit, in the UI language: `nameOf(login)`
     * names a GitHub source and `forgeName` the warning's forge as the
     * notices do. The host's message for a warning the panel can't word.
     */
    function problemText(t, warning, { nameOf = (login) => login, forgeName = forgeOf(warning) } = {}) {
      return problemWords(t, warning, nameOf, forgeName) ?? String(warning.message || warning.code)
    }

    /** `problemText`, or null for a code (or a case of one) the panel doesn't know or params it lacks. */
    function problemWords(t, warning, nameOf, forgeName) {
      const p = warning.params || {}
      const detail = isText(p.detail) ? p.detail : null
      const source = isText(p.login) ? nameOf(p.login) : null
      const all = (...values) => values.every((value) => value !== null)
      // A forge's failed refresh: its `code` is the failure's reason.
      if (warning.kind === 'refresh-failed') {
        return detail === null ? null : t(p.kept === true ? 'problem.forgeFailedKept' : 'problem.forgeFailed', { forge: forgeName, detail })
      }
      // GitCode's 429 and request budget name the time requests resume.
      const resumes = () => (isText(p.retryAt) ? formatSnoozeTime(t, p.retryAt, Date.now()) || null : null)
      switch (warning.code) {
        case 'forge-deadline':
          return typeof p.seconds === 'number' ? t('problem.forgeDeadline', { forge: forgeName, seconds: p.seconds }) : null
        case 'graphql-viewer':
          return all(detail) ? t('problem.githubAccount', { detail }) : null
        case 'graphql-search':
        case 'graphql-source':
          return all(source, detail) ? t('problem.sourceError', { source, detail }) : null
        case 'search-unavailable':
          return all(source, detail) ? t('problem.issueSearch', { source, detail }) : null
        case 'source-empty':
          return all(source) ? t('problem.noRepos', { source }) : null
        case 'source-unavailable': {
          const step = githubStepText(t, p)
          return all(source, step, detail) ? t('problem.sourceFailed', { source, step, detail }) : null
        }
        case 'scan-budget': {
          // GitHub's names the calls left, or null after a rate limit; GitCode's what it read.
          if (typeof p.remaining === 'number') return t('problem.githubQuota', { remaining: p.remaining.toLocaleString(uiLocale(t)) })
          if (p.remaining === null) return t('problem.githubRateLimit')
          const what = gitcodeReadText(t, p)
          const time = resumes()
          return all(what, time) ? t('problem.gitcodeBudget', { what, time }) : null
        }
        case 'rate-limit': {
          const what = gitcodeReadText(t, p)
          if (what === null) return null
          const time = resumes()
          return time === null ? t('problem.gitcodeLimitedNow', { what }) : t('problem.gitcodeLimited', { what, time })
        }
        case 'request-failed': {
          const what = gitcodeReadText(t, p)
          return all(what, detail) ? t('problem.readFailed', { what, detail }) : null
        }
        case 'assignedIssues-unavailable':
        case 'mentions-unavailable':
        case 'notified-unavailable': {
          const list = listName(t, p.list)
          return all(list, detail) ? t('problem.listHidden', { list, detail }) : null
        }
        case 'rereview-unavailable':
          return isText(p.repo) && detail !== null ? t('problem.rereviewUnavailable', { repo: p.repo, detail }) : null
        case 'notes-unavailable':
          return all(detail) ? t('problem.notesUnavailable', { detail }) : null
        default:
          return null
      }
    }

    /**
     * A failed launch, prompt or folder pick in the UI language, from the
     * error's code and the fields the host sends with it; null for a code (or
     * a case of one) the panel doesn't know.
     */
    function launchErrorText(t, error) {
      const e = error || {}
      switch (e.code) {
        case 'unsupported-host':
          return isText(e.forge) && isText(e.host) ? t('launchError.unsupportedHost', { forge: e.forge, host: e.host }) : null
        case 'bad-scenario':
          return isText(e.scenario) ? t('launchError.scenarioMissing', { scenario: e.scenario }) : null
        case 'bad-url':
          return t('launchError.badUrl')
        case 'bad-destination':
          return t('launchError.badDestination')
        case 'aborted':
          return t('launchError.aborted')
        case 'unknown-agent':
          if (e.reason === 'not-configured') return isText(e.agent) ? t('launchError.agentUnknown', { agent: e.agent }) : null
          if (e.reason === 'ssh') return t('launchError.sshAgent')
          // A saved agent whose command the host no longer accepts.
          return isText(e.reason) && isText(e.label) ? t('launchError.agentInvalid', { agent: e.label }) : null
        case 'agent-missing':
          if (e.agent === DSH_TARGET) return t('launchError.agentDsh')
          if (!isText(e.label)) return null
          if (e.reason === 'alias' || e.reason === 'function') return t('launchError.agentAlias', { agent: e.label })
          if (e.reason === 'not-executable') return t('launchError.agentNotExecutable', { agent: e.label })
          return e.reason === undefined ? t('launchError.agentNotInstalled', { agent: e.label }) : null
        case 'bad-prompt':
          if (e.reason === 'no-items-fit') return t('launchError.promptNoFit')
          return e.reason === 'draft' ? t('launchError.draft') : null
        case 'clipboard-failed':
          if (e.reason === 'no-tool') return t('launchError.noClipboardTool')
          return e.reason === 'copy-failed' ? t('launchError.clipboardFailed') : null
        case 'not-a-repo':
          return isText(e.path) ? t('launchError.notARepo', { path: e.path }) : null
        case 'picker-unavailable':
          return t('launchError.pickerUnavailable')
        case 'bad-path':
          return t('launchError.badPath')
        case 'not-a-github-clone':
          return t('launchError.noForgeRemote')
        case 'internal':
          return t('launchError.internal')
        default:
          return null
      }
    }

    /** The detail line of a failed launch: `launchErrorText`, else the host's message. */
    function launchErrorHint(t, error) {
      return launchErrorText(t, error) ?? String((error && error.message) || '')
    }

    /** Data that failed to load: the first three problems, one per line. */
    function ProblemsNotice({ t, warnings, sources, forges }) {
      const problems = warnings.filter((entry) => entry && entry.kind !== 'limit')
      if (problems.length === 0) return null
      const items = problems.slice(0, 3).map((entry) => problemText(t, entry, {
        nameOf: (login) => sourceName(t, sources, forges, forgeOf(entry), login),
        forgeName: forgeLabelOf(forges, forgeOf(entry)),
      }))
      if (problems.length > 3) items.push(t('page.partialMore', { n: problems.length - 3 }))
      return h(Notice, { tone: 'warning', title: t('page.partial'), items })
    }

    /** The limits notice, or null when there is none worth showing. */
    function LimitsNotice({ t, warnings, sources: sourceRows, forges }) {
      const limits = warnings.filter((entry) => entry && entry.kind === 'limit')
      // Old history on long pull requests is routine: listed only beside
      // other limits, never a notice of its own.
      if (!limits.some((entry) => entry.code !== 'truncated-history')) return null
      // A limit's `source` is a login; with its forge it names one source.
      const keyOf = (forge, login) => forge + ':' + login
      const nameOf = new Map()
      for (const entry of limits) {
        if (entry.source) nameOf.set(keyOf(forgeOf(entry), entry.source), sourceName(t, sourceRows, forges, forgeOf(entry), entry.source))
      }
      const sources = [...nameOf.keys()]
      const sourceOf = (entry) => keyOf(forgeOf(entry), entry.source)
      // The panel keeps one line per list: a source's per-list truncation says
      // more than its generic bound (the agent tool keeps both).
      const truncatedLists = new Set(limits.filter((entry) => entry.code === 'prs-truncated').map(sourceOf))
      // Grouped by source in first-seen order; limits of the whole refresh last.
      const rank = (entry) => (entry.source ? sources.indexOf(sourceOf(entry)) : sources.length)
      const shown = limits
        .filter((entry) => !(entry.code === 'source-degraded' && truncatedLists.has(sourceOf(entry))))
        .sort((a, b) => rank(a) - rank(b))
      // Only sources the notice lists: a source can stay large with no limit
      // in this refresh (quota stopped before its branch scan).
      const large = (sourceRows || [])
        .filter((source) => source && source.large && nameOf.has(keyOf(forgeOf(source), source.login)))
        .map((source) => nameOf.get(keyOf(forgeOf(source), source.login)))
      const locale = uiLocale(t)
      const names = (list) => list.join(', ')
      const title = sources.length > 0 ? t('limits.title', { sources: names([...nameOf.values()]) }) : t('limits.titleGeneral')
      // The lead gives the reason: a large source, or lists cut to their most
      // recent part. Other limits (the organization cap) explain themselves.
      const recent = limits.some((entry) => entry.code === 'prs-truncated' || entry.code === 'repos-truncated')
      const lead = large.length > 0
        ? t(large.length === 1 ? 'limits.leadLarge' : 'limits.leadLargeMany', { sources: names(large) })
        : recent ? t('limits.lead') : null
      const prefix = sources.length > 1
      // A limit of a whole forge's refresh (no source) names its forge when
      // the snapshot spans forges, so "Your pull requests" says whose.
      const forgeNames = severalForges(sourceRows)
      const tagOf = (entry) => {
        if (entry.source) return prefix ? nameOf.get(sourceOf(entry)) : null
        return forgeNames ? forgeLabelOf(forges, forgeOf(entry)) : null
      }
      return h(Notice, {
        className: 'adx-limits',
        tone: 'info',
        body: h(
          'details',
          { className: 'adx-limits-details' },
          h(
            'summary',
            { className: 'adx-limits-summary' },
            h('strong', null, title),
            h('span', { className: 'adx-notice-detail' }, lead === null ? null : [lead, ' '],
              h('span', { className: 'adx-limits-toggle adx-limits-toggle--show' }, t('limits.show')),
              h('span', { className: 'adx-limits-toggle adx-limits-toggle--hide' }, t('limits.hide'))),
          ),
          noticeList(shown.map((entry) => {
            const tag = tagOf(entry)
            return [
              tag !== null ? h(Pill, { key: 'source', tone: 'outline', title: tag }, h('span', { className: 'adx-pill-text' }, tag)) : null,
              tag !== null ? ' ' : null,
              limitText(t, entry, locale),
            ]
          })),
          h('a', { className: 'adx-limits-link', href: LIMITS_DOC_URL, target: '_blank', rel: 'noreferrer noopener' }, t('limits.learnMore')),
        ),
      })
    }

    function Switch({ checked, onChange, label }) {
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': checked ? 'true' : 'false',
          'aria-label': label,
          title: label,
          className: 'adx-switch',
          'data-on': checked ? 'true' : 'false',
          onClick: () => onChange(!checked),
        },
        h('span', { className: 'adx-switch-knob' }),
      )
    }

    function Field({ label, hint, children, row, htmlFor, onToggle }) {
      const main = onToggle
        ? h(
            'button',
            { type: 'button', className: 'adx-field-toggle', onClick: onToggle },
            h('span', { className: 'adx-field-label' }, label),
            hint ? h('span', { className: 'adx-field-hint' }, hint) : null,
          )
        : h(
            'span',
            { className: 'adx-field-main' },
            h('span', { className: 'adx-field-label' }, label),
            hint ? h('span', { className: 'adx-field-hint' }, hint) : null,
          )
      if (row) {
        return h('div', { className: 'adx-field adx-field-row' }, main, children)
      }
      return h(
        'div',
        { className: 'adx-field' },
        h('label', { className: 'adx-field-label', htmlFor }, label),
        children,
        hint ? h('span', { className: 'adx-field-hint' }, hint) : null,
      )
    }

    /**
     * Configured agents plus the saved agents the host rejected
     * (`config.invalidAgents`, omitted from `config.agents`). The rejected rows
     * stay editable and flagged (`_rejectedCommand`) so the user can fix or
     * remove them; dropping them would delete them on the next save and orphan
     * the scenarios pinned to them.
     */
    function settingsFormAgents(config) {
      const rows = []
      const seen = new Set()
      const add = (agent, invalid) => {
        if (agent === null || typeof agent !== 'object' || seen.has(agent.id)) return
        seen.add(agent.id)
        const command = typeof agent.command === 'string' ? agent.command : ''
        rows.push({
          _key: newAgentRowKey(),
          ...(invalid ? { _rejectedCommand: command.trim() } : {}),
          id: agent.id,
          label: typeof agent.label === 'string' ? agent.label : '',
          command,
        })
      }
      for (const agent of configList(config, 'agents')) add(agent, false)
      for (const agent of configList(config, 'invalidAgents')) add(agent, true)
      return rows
    }

    /**
     * A host-rejected agent row whose command is still the rejected one. The
     * command rule lives on the host (it answers a save with `invalid-agent`),
     * so any edit clears the flag until the next save.
     */
    function agentRowUnusable(agent) {
      return typeof agent._rejectedCommand === 'string' && String(agent.command || '').trim() === agent._rejectedCommand
    }

    /**
     * GitHub's settings as the host reports them: its `forges.github` block,
     * else the top-level fields of a host that predates `forges`.
     */
    function githubConfig(config) {
      return config.forges && config.forges.github ? config.forges.github : config
    }

    /** GitCode's settings block, from a host that serves its Connections card; else the defaults. */
    function gitcodeConfig(config) {
      const block = config.supportsGitcodeConnection === true && config.forges ? config.forges.gitcode : null
      return block || { orgs: [], includePersonal: true }
    }

    /** Derives the editable settings form from the public config. */
    function initialSettingsForm(config) {
      const github = githubConfig(config)
      const gitcode = gitcodeConfig(config)
      const form = {
        orgs: Array.isArray(github.orgs) ? github.orgs.join(', ') : typeof config.org === 'string' ? config.org : '',
        includePersonal: github.includePersonal !== false,
        gitcodeOrgs: Array.isArray(gitcode.orgs) ? gitcode.orgs.slice() : [],
        gitcodeIncludePersonal: gitcode.includePersonal !== false,
        refreshSeconds: String(config.refreshSeconds || 1200),
        requireGreenChecks: config.requireGreenChecks !== false,
        includeBotReviews: config.includeBotReviews === true,
        agents: settingsFormAgents(config),
        sshServers: configList(config, 'sshServers').map((entry) => ({ ...entry, _key: newAgentRowKey(),
          folders: sshFolders(entry).join('\n'), alternatives: entry.alternatives || [] })),
        defaultAgent: typeof config.defaultAgent === 'string' ? config.defaultAgent : '',
        terminal: typeof config.terminal === 'string' ? config.terminal : 'auto',
        promptDelivery: config.promptDelivery === 'clipboard' ? 'clipboard' : 'paste',
        cloneDirs: Array.isArray(config.cloneDirs) ? config.cloneDirs.join('\n') : '',
        repoPaths: Object.entries(config.repoPaths || {}).map(([repo, path]) => ({ _key: newAgentRowKey(), repo, path })),
        scenarios: Array.isArray(config.scenarios)
          ? config.scenarios.map((scenario) => ({
              _key: newAgentRowKey(),
              id: scenario.id,
              label: typeof scenario.label === 'string' ? scenario.label : '',
              scope: scenario.scope === 'section' ? 'section' : 'item',
              sections: Array.isArray(scenario.sections) ? scenario.sections.slice() : [],
              prompt: typeof scenario.prompt === 'string' ? scenario.prompt : '',
              agent: typeof scenario.agent === 'string' ? scenario.agent : 'default',
              enabled: scenario.enabled !== false,
            }))
          : [],
        defaultScenario: typeof config.defaultScenario === 'string' ? config.defaultScenario : 'link',
      }
      return {
        form,
        refreshCustom: !REFRESH_PRESETS.includes(Number(form.refreshSeconds)),
      }
    }

    function sshFolders(server) {
      return server.folders || (server.cwd ? [server.cwd] : [])
    }

    function folderLines(text) {
      return [...new Set(text.split('\n').map((line) => line.trim()).filter(Boolean))]
    }

    function folderError(t, value) {
      const lines = value.split('\n')
      if (folderLines(value).length > 8) return t('settings.ssh.folderLimit')
      const index = lines.findIndex((line) => {
        const folder = line.trim()
        return folder && (!(folder.startsWith('/') || folder === '~' || folder.startsWith('~/')) ||
          /[\x00-\x1f\x7f]/.test(folder) || folder.length > 1024)
      })
      return index < 0 ? '' : t('settings.ssh.folderError', { n: index + 1 })
    }

    /** The SSH host check of an older settings layout: the agents found and the credential notes (`credentialNotes`). */
    function SshCheck({ t, alias, forges }) {
      const [result, setResult] = useState(null)
      const check = async () => {
        setResult({ loading: true })
        try {
          const { agents, credentials } = await postJson('/triage-desk/ssh/check', forges.length ? { alias, forges } : { alias })
          setResult({
            text: t('settings.ssh.connected', { agents: agents.map(({ label }) => label).join(', ') || t('settings.ssh.none') }),
            notes: credentialNotes(t, credentials),
          })
        } catch (error) { setResult({ text: error.message }) }
      }
      return h('div', { className: 'adx-scan' },
        h('button', { className: 'adx-btn adx-btn--outline', type: 'button', onClick: check,
          disabled: !alias || result?.loading }, t(result?.loading ? 'settings.connectionChecking' : 'settings.connectionCheck')),
        result?.text && h('span', { role: 'status' }, result.text),
        ...(result?.notes || []).map((note) => h('span', { key: note, role: 'status' }, note)))
    }

    function RepositoryScan({ t, alias, disabled }) {
      const [result, setResult] = useState(null)
      const scan = () => {
        setResult({ status: 'loading' })
        getJson(CLONES_URL + '?refresh=1' + (alias ? '&sshAlias=' + encodeURIComponent(alias) : ''))
          .then(({ clones }) => setResult({ status: 'ready', clones }))
          .catch(() => setResult({ status: 'error' }))
      }
      const loading = result?.status === 'loading'
      const clones = result?.clones || []
      return h('div', null,
        h('div', { className: 'adx-scan' },
          h('button', { type: 'button', className: 'adx-btn adx-btn--outline', onClick: scan, disabled: disabled || loading },
            t(loading ? 'settings.scanning' : 'settings.scan')),
          result?.status === 'ready' && h('span', { className: 'adx-scan-result' },
            clones.length ? t('settings.scanResult', { n: clones.length }) : t('settings.scanEmpty')),
          result?.status === 'error' && h('span', { className: 'adx-scan-result', 'data-tone': 'error' },
            t(alias ? 'settings.ssh.scanFailed' : 'settings.scanFailed'))),
        clones.length > 0 && h('div', { className: 'adx-scan-clones' }, clones.map((clone) =>
          h('div', { className: 'adx-scan-clone', key: clone.repo + '\n' + clone.path },
            h('span', { className: 'adx-scan-clone-repo' }, clone.repo),
            h('span', { className: 'adx-scan-clone-path', title: clone.path }, clone.path)))),
        disabled && h('p', { className: 'adx-form-note' }, t('settings.ssh.saveFolders')))
    }

    function SettingsView({ t, store, state, onBack, onSaved, dirtyRef, onClean }) {
      const config = state.config
      const sectionLabels = config?.labels?.sections
      // Hosts that predate the label table only support the original bindings.
      const scenarioSections = SECTION_ORDER.filter((id) =>
        sectionLabels ? Object.hasOwn(sectionLabels, id) : id !== 'feedback')
      // Render the form on the first pass when the config is already loaded, so
      // the server-side render smoke sees the real settings screen; a config that
      // arrives later is seeded by the effect below.
      const [initial] = useState(() => (config === null ? null : initialSettingsForm(config)))
      const [form, setForm] = useState(initial === null ? null : initial.form)
      const [notice, setNotice] = useState(null)
      const [saved, setSaved] = useState(false)
      const [refreshCustom, setRefreshCustom] = useState(initial === null ? false : initial.refreshCustom)
      const [picking, setPicking] = useState(null)
      const [openScenario, setOpenScenario] = useState(null)
      const [githubExpanded, setGithubExpanded] = useState(null)
      const [gitcodeExpanded, setGitcodeExpanded] = useState(null)
      const [gitcodeCopied, setGitcodeCopied] = useState(false)
      const [machine, setMachine] = useState('')
      const [folderMachine, setFolderMachine] = useState('')
      const [hostEdit, setHostEdit] = useState(null)
      const probe = useRemoteAgents(machine, sourceForges(state))
      const [findingAgents, setFindingAgents] = useState(false)
      const [invalidAgentKey, setInvalidAgentKey] = useState(null)
      const initialized = useRef(initial !== null)
      const baseline = useRef(initial === null ? null : Object.assign({}, initial.form))
      // Async readers (save confirmation, Find agents) need the latest committed
      // form; a layout effect publishes it during commit, before any later
      // event or promise callback can run.
      const currentForm = useRef(form)
      useLayoutEffect(() => {
        currentForm.current = form
      }, [form])

      useEffect(() => {
        void store.loadConfig()
        void store.loadAuth()
      }, [store])

      // GitCode's card state, from a host that serves it.
      const gitcodeSupported = configValue(config, 'supportsGitcodeConnection') === true
      useEffect(() => {
        if (gitcodeSupported) void store.loadGitcode(false)
      }, [store, gitcodeSupported])

      useEffect(() => {
        if (state.loginStatus !== 'launched') return undefined
        const timer = window.setInterval(() => {
          void store.loadAuth(true).then((auth) => {
            if (auth !== null && auth.authenticated === true) void store.load(true)
          })
        }, 4000)
        return () => window.clearInterval(timer)
      }, [state.loginStatus, store])

      useEffect(() => {
        if (config === null || initialized.current) return
        initialized.current = true
        const seeded = initialSettingsForm(config)
        baseline.current = Object.assign({}, seeded.form)
        setForm(seeded.form)
        setRefreshCustom(seeded.refreshCustom)
      }, [config])

      const update = (patch) => {
        setSaved(false)
        setForm((previous) => Object.assign({}, previous, typeof patch === 'function' ? patch(previous) : patch))
      }

      const updateAgent = (index, patch) => {
        // Editing the row a failed save pointed at clears that marker; a
        // host-rejected row stays flagged while it keeps the rejected command.
        if (form.agents[index] !== undefined && form.agents[index]._key === invalidAgentKey) setInvalidAgentKey(null)
        const agents = form.agents.map((agent, agentIndex) =>
          agentIndex === index ? Object.assign({}, agent, patch) : agent,
        )
        update({ agents })
      }

      const removeAgent = (index) => {
        const removed = form.agents[index]
        const agents = form.agents.filter((_agent, agentIndex) => agentIndex !== index)
        const updates = { agents }
        if (removed !== undefined && form.defaultAgent === removed.id) {
          updates.defaultAgent = agents.length > 0 ? agents[0].id : ''
        }
        update(updates)
      }

      const addCloneDir = (path) => {
        update((previous) => {
          const lines = String(previous.cloneDirs || '')
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
          if (!lines.includes(path)) lines.push(path)
          return { cloneDirs: lines.join('\n') }
        })
      }

      const updateRepoPath = (key, patch) => update((previous) => ({
        repoPaths: previous.repoPaths.map((row) => row._key === key ? { ...row, ...patch(row) } : row),
      }))

      const pickPath = async (row) => {
        if (picking !== null) return
        setPicking(row ? row._key : 'dir')
        try {
          const detectRepo = row && !row.repo.trim()
          const payload = await postJson(detectRepo ? '/triage-desk/pick-clone' : '/triage-desk/pick-directory', {})
          if (!payload.path) return
          if (row) {
            updateRepoPath(row._key, (current) => ({
              repo: current.repo || payload.repo || '',
              path: current.path === row.path ? payload.path : current.path,
            }))
          } else addCloneDir(payload.path)
        } catch (error) {
          setNotice({
            tone: 'error',
            text: launchErrorText(t, launchErrorDetail(error)) ||
              t('settings.pickFailed') + ' ' + (error instanceof Error ? error.message : String(error)),
          })
        } finally {
          setPicking(null)
        }
      }

      const addAgent = () => {
        const taken = new Set(form.agents.map((agent) => agent.id))
        let suffix = form.agents.length + 1
        while (taken.has('agent-' + suffix)) suffix += 1
        const id = 'agent-' + suffix
        const agents = [...form.agents, { _key: newAgentRowKey(), id, label: '', command: '' }]
        const updates = { agents }
        if (form.defaultAgent === '' || form.defaultAgent === undefined) updates.defaultAgent = id
        update(updates)
      }

      const scenarioDefaults = () => configList(config, 'scenarioDefaults')

      const configLimit = (key, fallback) => {
        const limits = configValue(config, 'limits')
        return limits && Number.isInteger(limits[key]) ? limits[key] : fallback
      }
      const scenarioLimit = () => configLimit('scenarios', 30)
      const scenarioTemplateLimit = () => configLimit('scenarioTemplate', MAX_SCENARIO_TEMPLATE)

      const builtinScenarioIds = () => new Set(scenarioDefaults().map((entry) => entry.id))

      const updateScenario = (index, patch) => {
        const current = form.scenarios[index]
        const scenarios = form.scenarios.map((scenario, scenarioIndex) =>
          scenarioIndex === index ? Object.assign({}, scenario, patch) : scenario,
        )
        const updates = { scenarios }
        if (
          patch.scope === 'section' &&
          current !== undefined &&
          form.defaultScenario === current.id
        ) {
          const fallback = scenarios.find((scenario) => scenario.scope === 'item')
          updates.defaultScenario = fallback !== undefined ? fallback.id : ''
        }
        update(updates)
      }

      const removeScenario = (index) => {
        const scenario = form.scenarios[index]
        if (scenario === undefined || (!config.supportsEditablePrompt && scenario.id === 'link')) return
        const scenarios = form.scenarios.filter((_entry, scenarioIndex) => scenarioIndex !== index)
        const updates = { scenarios }
        if (form.defaultScenario === scenario.id) {
          const fallback = scenarios.find((entry) => entry.scope === 'item')
          updates.defaultScenario = fallback !== undefined ? fallback.id : ''
        }
        if (openScenario === scenario._key) setOpenScenario(null)
        update(updates)
      }

      const addScenario = () => {
        const taken = new Set(form.scenarios.map((entry) => entry.id))
        let suffix = form.scenarios.length + 1
        while (taken.has('scenario-' + suffix)) suffix += 1
        const scenario = {
          _key: newAgentRowKey(),
          id: 'scenario-' + suffix,
          label: '',
          scope: 'item',
          sections: ['review'],
          prompt: '',
          agent: 'default',
          enabled: true,
        }
        setOpenScenario(scenario._key)
        update({ scenarios: [...form.scenarios, scenario] })
      }

      const moveScenario = (index, delta) => {
        const target = index + delta
        if (target < 0 || target >= form.scenarios.length) return
        const scenarios = form.scenarios.slice()
        const moved = scenarios.splice(index, 1)[0]
        scenarios.splice(target, 0, moved)
        update({ scenarios })
      }

      const resetScenario = (index) => {
        const scenario = form.scenarios[index]
        if (scenario === undefined) return
        const fallback = scenarioDefaults().find((entry) => entry.id === scenario.id)
        if (fallback === undefined) return
        const scenarios = form.scenarios.map((entry, scenarioIndex) =>
          scenarioIndex === index
            ? Object.assign({}, entry, {
                label: '',
                scope: fallback.scope,
                sections: fallback.sections.slice(),
                prompt: fallback.prompt,
                agent: 'default',
                enabled: true,
              })
            : entry,
        )
        update({ scenarios })
      }

      const resetAllScenarios = () => {
        const scenarios = scenarioDefaults().map((entry) => ({
          _key: newAgentRowKey(),
          id: entry.id,
          label: '',
          scope: entry.scope,
          sections: entry.sections.slice(),
          prompt: entry.prompt,
          agent: 'default',
          enabled: true,
        }))
        const keepDefault = scenarios.some((entry) => entry.id === form.defaultScenario && entry.scope === 'item')
        setOpenScenario(null)
        update({ scenarios, defaultScenario: keepDefault ? form.defaultScenario : config.supportsTaskDefault ? '' : 'link' })
      }

      const findAgents = () => {
        if (findingAgents) return
        const scanAgents = form.agents
        const commandOf = (agent) => String(agent.command || '').trim()
        // Duplicate check only, not the command rule (that lives on the host):
        // the first word that is not a VAR=value assignment, unquoted; on
        // Windows the first word, as the host's agentExecutable reads it
        // (PowerShell runs a leading VAR=value as the program). It keeps rows
        // typed during the scan, and an older host's answer, from adding a
        // second row for a program that is already configured.
        const windowsCommands = configValue(config, 'platform') === 'win32'
        const programOf = (command) => {
          const words = String(command || '').trim().split(/\s+/)
          const word = words.find((entry) => entry !== '' && (windowsCommands || !/^[A-Za-z_][A-Za-z0-9_]*=/.test(entry))) || ''
          return word.replace(/^['"]|['"]$/g, '')
        }
        setFindingAgents(true)
        setNotice(null)
        // The host parses these commands and skips agents whose executable one
        // of them already runs; an older host ignores the body.
        postJson(AGENTS_FIND_URL, { commands: scanAgents.map(commandOf).filter(Boolean) })
          .then((payload) => {
            // Rows edited or added during the scan, and an older host's whole
            // answer, are compared by exact command and by program word.
            // Scan-start rows stay reserved: discovery must not resurrect rows
            // removed meanwhile.
            const reserved = [...scanAgents, ...currentForm.current.agents]
            const commands = new Set(reserved.map(commandOf))
            const ids = new Set(reserved.map((agent) => agent.id))
            const executables = new Set(reserved.map((agent) => programOf(agent.command)).filter(Boolean))
            const additions = []
            for (const found of Array.isArray(payload.found) ? payload.found : []) {
              const command = commandOf(found)
              const executable =
                typeof found.executable === 'string' && found.executable !== '' ? found.executable : programOf(command)
              if (command === '' || commands.has(command) || executables.has(executable) || ids.has(found.id)) continue
              commands.add(command)
              if (executable !== '') executables.add(executable)
              ids.add(found.id)
              additions.push({ _key: newAgentRowKey(), id: found.id, label: found.label, command: found.command })
            }
            if (additions.length > 0) {
              // Functional merge: edits queued after this response are kept, and
              // rows they introduced still win over a discovered duplicate.
              update((previous) => {
                const live = previous.agents
                const liveCommands = new Set(live.map(commandOf))
                const livePrograms = new Set(live.map((agent) => programOf(agent.command)).filter(Boolean))
                const liveIds = new Set(live.map((agent) => agent.id))
                const fresh = additions.filter(
                  (agent) =>
                    !liveCommands.has(commandOf(agent)) && !livePrograms.has(programOf(agent.command)) && !liveIds.has(agent.id),
                )
                return { agents: [...live, ...fresh] }
              })
              setNotice({ tone: 'ok', text: t('settings.agentFound', { n: additions.length }) })
            } else {
              setNotice({ tone: 'ok', text: t('settings.agentFindNone') })
            }
          })
          .catch((error) =>
            setNotice({
              tone: 'error',
              text: t('settings.agentFindFailed', { message: String((error && error.message) || error) }),
            }),
          )
          .finally(() => setFindingAgents(false))
      }

      const dirty =
        form !== null && baseline.current !== null && JSON.stringify(form) !== JSON.stringify(baseline.current)

      // Lift the dirty state to Page's leave guard (Back, Cancel, header gear).
      useLayoutEffect(() => {
        if (dirtyRef) dirtyRef.current = dirty
        if (!dirty && onClean) onClean()
      }, [dirty])
      useLayoutEffect(
        () => () => {
          if (dirtyRef) dirtyRef.current = false
        },
        [],
      )

      const save = () => {
        if (!form) return
        if (config.supportsEditablePrompt) {
          const invalid = form.sshServers.find((row) => folderError(t, row.folders))
          if (invalid) {
            setNotice({ tone: 'error', text: invalid.alias + ' · ' + folderError(t, invalid.folders) })
            return
          }
        }
        setNotice(null)
        setInvalidAgentKey(null)
        const agentIds = new Set()
        for (const agent of form.agents) {
          const id = String(agent.id || '').trim().toLowerCase()
          const label = String(agent.label || '').trim()
          const command = String(agent.command || '').trim()
          if (
            !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id) ||
            label === '' ||
            command === '' ||
            agentIds.has(id)
          ) {
            // Point at the row. The command rule itself is checked by the host
            // on save (an `invalid-agent` answer flags the row the same way).
            setInvalidAgentKey(agent._key)
            setNotice({ tone: 'error', text: t('settings.invalidAgent', { agent: label || id }) })
            return
          }
          agentIds.add(id)
        }
        // DSH is a launch target, not an agent: it needs no entry in the list.
        const defaultId = String(form.defaultAgent || '').trim().toLowerCase()
        if (defaultId !== DSH_TARGET && !agentIds.has(defaultId)) {
          setNotice({ tone: 'error', text: t('settings.invalidAgents') })
          return
        }
        const refreshValue = Number(form.refreshSeconds)
        if (!Number.isInteger(refreshValue) || refreshValue < 15 || refreshValue > 3600) {
          setNotice({ tone: 'error', text: t('settings.invalidRefresh') })
          return
        }
        const defaults = scenarioDefaults()
        const builtinIds = new Set(defaults.map((entry) => entry.id))
        const scenarioIds = new Set()
        let scenariosValid = form.scenarios.length > 0 && form.scenarios.length <= scenarioLimit()
        for (const scenario of form.scenarios) {
          if (scenariosValid === false) break
          const id = String(scenario.id || '').trim().toLowerCase()
          const label = String(scenario.label || '').trim()
          const prompt = String(scenario.prompt || '').trim()
          const sections = Array.isArray(scenario.sections) ? scenario.sections : []
          const agent = scenarioAgentValue(scenario)
          if (agent !== 'default' && !agentIds.has(agent)) {
            setNotice({
              tone: 'error',
              text: t('settings.invalidScenarioAgent', { scenario: scenarioTextLabel(scenario, t), agent }),
            })
            return
          }
          if (
            !SCENARIO_ID_PATTERN.test(id) ||
            scenarioIds.has(id) ||
            (label === '' && id !== 'link' && !builtinIds.has(id)) ||
            label.length > MAX_SCENARIO_LABEL ||
            (scenario.scope !== 'item' && scenario.scope !== 'section') ||
            sections.length === 0 ||
            sections.some((sectionId) => !scenarioSections.includes(sectionId)) ||
            prompt === '' ||
            prompt.length > scenarioTemplateLimit() ||
            (!config.supportsEditablePrompt && id === 'link' && (scenario.enabled === false || prompt.indexOf('{url}') === -1))
          ) {
            scenariosValid = false
            break
          }
          scenarioIds.add(id)
        }
        const defaultEntry = form.scenarios.find(
          (scenario) => String(scenario.id || '').trim().toLowerCase() === form.defaultScenario,
        )
        if (
          scenariosValid === false ||
          (form.defaultScenario !== '' && (!defaultEntry || defaultEntry.scope !== 'item' || defaultEntry.enabled === false))
        ) {
          setNotice({ tone: 'error', text: t('settings.invalidScenarios') })
          return
        }
        const agentsEdited = JSON.stringify(form.agents) !== JSON.stringify((baseline.current || {}).agents)
        const repoPaths = {}
        const repoPathsEdited = JSON.stringify(form.repoPaths) !== JSON.stringify(baseline.current?.repoPaths)
        // A bare owner/repo is GitHub's. A host that advertises
        // supportsForgeRepoKeys also takes `<forge>:<owner…>/<repo>` and
        // checks the forge and the slug itself; an older host's key check
        // rejects `:`, so only a bare owner/repo is sent to it.
        const repoKeyPattern = config.supportsForgeRepoKeys === true
          ? /^[^\s/]+(?:\/[^\s/]+)+$/
          : /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
        if (repoPathsEdited) {
          const seen = new Set()
          for (const [index, row] of form.repoPaths.entries()) {
            const repo = row.repo.trim()
            const path = row.path.trim()
            if (!repoKeyPattern.test(repo) || !path) {
              setNotice({ tone: 'error', text: t('settings.invalidRepoPaths', { n: index + 1 }) })
              return
            }
            const key = repo.toLowerCase()
            if (seen.has(key)) {
              setNotice({ tone: 'error', text: t('settings.duplicateRepoPath', { n: index + 1 }) })
              return
            }
            seen.add(key)
            repoPaths[repo] = path
          }
        }
        const github = {
          orgs: form.orgs
            .split(',')
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0),
          includePersonal: form.includePersonal === true,
        }
        store
          .saveConfig({
            // An older host answers an unknown `forges` key with 400, and one
            // without GitCode's card an unknown `forges.gitcode` block.
            ...(config.supportsForgeSettings === true
              ? { forges: { github, ...(gitcodeSupported ? { gitcode: { orgs: form.gitcodeOrgs, includePersonal: form.gitcodeIncludePersonal === true } } : {}) } }
              : github),
            refreshSeconds: Number(form.refreshSeconds),
            requireGreenChecks: form.requireGreenChecks === true,
            includeBotReviews: form.includeBotReviews === true,
            // Agents are sent only when edited: the form starts from the
            // installed agents of an unsaved list, which saving would fix.
            ...(agentsEdited
              ? {
                  agents: form.agents.map((agent) => ({
                    id: String(agent.id || '').trim().toLowerCase(),
                    label: String(agent.label || '').trim(),
                    command: String(agent.command || '').trim(),
                  })),
                }
              : {}),
            ...(Array.isArray(config.sshServers) ? {
              sshServers: form.sshServers.map(({ alias, agent, cwd, folders, alternatives }) => ({
                alias: alias.trim(), agent, ...(config.supportsSshRepositoryFolders
                  ? { folders: folderLines(folders), alternatives: alternatives.filter((id) => id !== agent) }
                  : { cwd: cwd.trim() }),
              })),
            } : {}),
            defaultAgent: String(form.defaultAgent || '').trim(),
            terminal: form.terminal || 'auto',
            promptDelivery: form.promptDelivery === 'clipboard' ? 'clipboard' : 'paste',
            cloneDirs: form.cloneDirs
              .split('\n')
              .map((entry) => entry.trim())
              .filter((entry) => entry.length > 0),
            ...(repoPathsEdited ? { repoPaths } : {}),
            scenarios: form.scenarios.map((scenario) => ({
              id: String(scenario.id || '').trim().toLowerCase(),
              label: String(scenario.label || '').trim(),
              scope: scenario.scope,
              sections: Array.isArray(scenario.sections) ? scenario.sections.slice() : [],
              prompt: String(scenario.prompt || '').trim(),
              agent: scenarioAgentValue(scenario),
              enabled: scenario.enabled !== false,
            })),
            defaultScenario: String(form.defaultScenario || '').trim(),
          })
          .then(() => {
            baseline.current = Object.assign({}, form)
            const unchanged = JSON.stringify(currentForm.current) === JSON.stringify(form)
            setSaved(unchanged)
            setNotice(unchanged ? { tone: 'ok', text: t('settings.saved') } : null)
            if (onSaved) onSaved()
          })
          .catch((error) => {
            // The host's agent-command check names the agent (`invalid-agent`);
            // flag its row. An older host only sends the message.
            const detail = error && error.payload ? error.payload : {}
            const rejected =
              detail.code === 'invalid-agent'
                ? currentForm.current.agents.find((agent) => String(agent.id || '').trim().toLowerCase() === detail.agent)
                : undefined
            if (rejected !== undefined) setInvalidAgentKey(rejected._key)
            // Localize the rule for a named agent; an older host's plain
            // message is shown as it came.
            const text =
              detail.code === 'invalid-agent'
                ? t('settings.invalidAgentCommand', {
                    agent: (rejected !== undefined && String(rejected.label || '').trim()) || String(detail.agent || ''),
                  })
                : t('settings.error') + ': ' + String((error && error.message) || error)
            setNotice({ tone: 'error', text })
          })
      }

      const backButton = h(
        'button',
        { type: 'button', className: 'adx-form-head adx-form-head--button', onClick: onBack },
        h('span', { className: 'adx-form-head-icon' }, icon('back', 16)),
        h('span', { className: 'adx-form-back' }, t('page.back')),
      )

      if (form === null) {
        return h(
          'div',
          { className: 'adx-form' },
          backButton,
          state.configStatus === 'error'
            ? h(Notice, {
                tone: 'error',
                title: t('settings.error'),
                detail: state.configError || '',
                actionLabel: t('page.retry'),
                onAction: () => void store.loadConfig(),
              })
            : h('p', { className: 'adx-form-note' }, t('settings.loading')),
        )
      }

      const editable = config === null || config.editable !== false
      // `applying`: an older host accepted the save (202) and is restarting.
      const pendingSave = state.configStatus === 'saving' || state.configStatus === 'applying'
      const unusableAgents = form.agents.filter(agentRowUnusable)
      const durationLabel = (seconds) =>
        seconds >= 3600 ? t('settings.hours', { n: seconds / 3600 }) : t('settings.minutes', { n: seconds / 60 })
      // GitHub's card lists GitHub's sources only.
      const sourceLabels = configList(config, 'sources').filter((source) => forgeOf(source) === 'github').map((source) =>
        source.kind === 'user' ? t('source.personal') : source.login,
      )
      const sourcesLine = sourceLabels.length > 0 ? t('settings.sourcesEffective', { list: sourceLabels.join(', ') }) : ''

      const checkAuth = () => {
        void store.loadAuth(true).then((auth) => {
          if (auth !== null && auth.authenticated === true) void store.load(true)
        })
      }
      const startLogin = () => {
        void store.loginGithub().catch(() => undefined)
      }
      // Open while GitHub is not signed in, unless another forge is connected:
      // then GitHub may simply not be used. The inbox already says so before
      // GitCode's card has loaded its state, so the card doesn't open and shut.
      const otherForgeRead = (connectedForges(state.data) || []).some((forge) => forge.id !== 'github')
      const showGithub = githubExpanded ?? (!state.auth?.authenticated && state.gitcode?.state !== 'connected' && !otherForgeRead)
      const githubError = state.authError && t('settings.githubAuthError', { message: state.authError })
      /** GitHub's header status, as GitCode's: `[text, tone]`, or null before the first check. */
      const githubStatus = () => {
        const auth = state.auth
        if (githubError) return [githubError, 'error']
        if (auth === null) return state.authStatus === 'loading' ? [t('settings.connectionChecking'), 'neutral'] : null
        // Not set up, like GitCode without a token: nothing is wrong for someone who uses only GitCode.
        if (auth.available === false) return [t('settings.githubGhMissing'), 'neutral']
        if (auth.authenticated === true) return [auth.login ? t('settings.githubConnected', { login: auth.login }) : t('settings.githubConnectedNoLogin'), 'ok']
        return [t('settings.githubNotLoggedIn'), 'neutral']
      }
      const renderAuth = () => {
        const auth = state.auth
        const rows = []
        if (state.authStatus === 'loading' && auth === null) {
          rows.push(h('p', { className: 'adx-form-note', key: 'loading' }, t('settings.connectionChecking')))
        }
        if (state.authError) {
          return h('div', { className: 'adx-auth' },
            h('p', { className: 'adx-form-note', role: 'status' }, githubError),
            outlineButton(t('launch.retry'), checkAuth))
        }
        if (auth !== null) {
          if (auth.available === false) {
            rows.push(h('p', { className: 'adx-auth-line', key: 'missing' }, t('settings.githubGhMissing')))
            rows.push(
              h(
                'p',
                { className: 'adx-form-note', key: 'install' },
                t('settings.githubInstall', {
                  command: (auth.install && auth.install.command) || 'brew install gh',
                  url: (auth.install && auth.install.url) || 'https://cli.github.com/',
                }),
              ),
            )
            rows.push(
              h(
                'div',
                { className: 'adx-auth-actions', key: 'missing-actions' },
                h('button', { type: 'button', className: 'adx-btn adx-btn--outline', onClick: checkAuth }, t('settings.connectionCheck')),
              ),
            )
          } else if (auth.authenticated === true) {
            rows.push(
              h(
                'p',
                { className: 'adx-auth-line', key: 'connected' },
                t('settings.githubConnected', { login: auth.login || '' }),
              ),
            )
            rows.push(
              h(
                'div',
                { className: 'adx-auth-actions', key: 'actions' },
                h('button', { type: 'button', className: 'adx-btn adx-btn--outline', onClick: checkAuth }, t('settings.connectionCheck')),
              ),
            )
          } else {
            rows.push(h('p', { className: 'adx-auth-line', key: 'offline' }, t('settings.githubNotLoggedIn')))
            rows.push(
              h(
                'div',
                { className: 'adx-auth-actions', key: 'login-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'adx-btn adx-btn--primary',
                    disabled: state.loginStatus === 'launching',
                    onClick: startLogin,
                  },
                  state.loginStatus === 'launching' ? t('settings.githubOpening') : t('settings.githubLogin'),
                ),
                h('button', { type: 'button', className: 'adx-btn adx-btn--outline', onClick: checkAuth }, t('settings.connectionCheck')),
              ),
            )
            if (state.loginStatus === 'launched') {
              rows.push(h('p', { className: 'adx-form-note', key: 'waiting' }, t('settings.githubWaiting')))
            }
            if (state.loginStatus === 'error' && state.loginError !== null) {
              rows.push(
                h(
                  'p',
                  { className: 'adx-form-status', 'data-tone': 'error', key: 'login-error' },
                  t('settings.githubLoginFailed', { message: state.loginError }),
                ),
              )
            }
          }
        }
        return h('div', { className: 'adx-auth' }, rows)
      }

      // GitCode's card: collapsed while no token is found or the account
      // works; open when a connection that was set up stopped working. Its
      // header always shows the connection's status.
      const gitcode = state.gitcode || null
      const gitcodeBroken = gitcode !== null && gitcode.state !== 'no-token' && gitcode.state !== 'connected'
      // A self-hosted GitCode (GC_HOST): named on the card, no public token page or token variables.
      const gitcodeSelfHosted = gitcode !== null && gitcode.selfHosted === true && isText(gitcode.host)
      const showGitcode = gitcodeExpanded ?? gitcodeBroken
      const checkGitcode = () => {
        void store.loadGitcode(true)
      }
      const gitcodeSource = (connection) => {
        const source = connection && connection.source
        if (!source) return ''
        if (source.file === 'gc') return t('settings.gitcodeSourceGc')
        return t('settings.gitcodeWhere.' + source.where, { variable: source.variable })
      }
      // The token page entry of the scope a forbidden connection lacks, if the card knows it.
      const gitcodeMissing = gitcode !== null && gitcode.permission ? GITCODE_TOKEN_SCOPES.find((entry) => entry.scope === gitcode.permission) : undefined
      const gitcodePermission = () => {
        if (!gitcode.permission) return t('settings.gitcodePermissionUnknown')
        if (gitcodeMissing) return t('settings.gitcodePermissionReadOnly', { name: tokenScopeName(gitcodeMissing), scope: gitcode.permission })
        return t('settings.gitcodePermissionScope', { scope: gitcode.permission })
      }
      // The token's expiry, warned about two weeks ahead (NaN when GitCode gives none).
      const gitcodeExpires = gitcode !== null && gitcode.expiresAt ? Date.parse(gitcode.expiresAt) : NaN
      const gitcodeExpiresSoon = gitcodeExpires - Date.now() < GITCODE_EXPIRY_WARNING_MS
      const gitcodeTone = (connection) => (connection.state === 'connected' && gitcodeExpiresSoon ? 'warning' : GITCODE_STATE_TONES[connection.state] || 'error')
      /** The header's status: `[text, tone]`, or null before the first check. */
      const gitcodeStatus = () => {
        if (state.gitcodeStatus === 'error') return [t('settings.gitcodeCheckFailed', { message: state.gitcodeError }), 'error']
        if (gitcode === null) return state.gitcodeStatus === 'loading' ? [t('settings.connectionChecking'), 'neutral'] : null
        const text = gitcode.state === 'connected' && gitcode.login ? t('settings.gitcodeConnected', { login: gitcode.login })
          : gitcode.state === 'forbidden' && gitcodeMissing ? t('settings.gitcodeStatus.forbiddenNamed', { name: tokenScopeName(gitcodeMissing) })
            : t('settings.gitcodeStatus.' + gitcode.state)
        const tone = gitcodeTone(gitcode)
        return [gitcodeSelfHosted ? t('settings.gitcodeStatusHost', { status: text, host: gitcode.host }) : text, tone]
      }
      const renderGitcode = () => {
        const rows = []
        const checkButton = h('button', {
          type: 'button', className: 'adx-btn adx-btn--outline', key: 'check',
          disabled: state.gitcodeStatus === 'loading', onClick: checkGitcode,
        }, t(state.gitcodeStatus === 'loading' ? 'settings.connectionChecking' : 'settings.gitcodeCheck'))
        const windows = configValue(config, 'platform') === 'win32'
        // An open card's header isn't announced: the body says that the check itself failed.
        if (state.gitcodeStatus === 'error') {
          rows.push(h('p', { className: 'adx-form-status', 'data-tone': 'error', role: 'status', key: 'failed' },
            t('settings.gitcodeCheckFailed', { message: state.gitcodeError })))
        }
        // Creating the token: GitCode's token page and what to set to Read-only
        // there. A self-hosted GitCode isn't supported yet, so it says that
        // instead of steps that can't work there (the header names its host).
        const tokenStep = () => gitcodeSelfHosted
          ? h('p', { className: 'adx-form-note', key: 'self-hosted' }, t(gitcode.invalidHost === true ? 'settings.gitcodeInvalidHost' : 'settings.gitcodeSelfHosted'))
          : [
              h('div', { className: 'adx-step-head', key: 'head' },
                h('span', null, t('settings.gitcodeStepToken')),
                h('a', {
                  className: 'adx-btn adx-btn--outline', href: GITCODE_TOKEN_PAGE_URL, target: '_blank', rel: 'noreferrer noopener',
                }, t('settings.gitcodeOpenTokenPage'), h('span', { 'aria-hidden': 'true' }, ' ↗'))),
              h('p', { className: 'adx-form-note', key: 'permissions' }, t('settings.gitcodeStepPermissions', { list: GITCODE_TOKEN_SCOPE_LIST })),
            ]
        // What connecting doesn't need: the gc CLI, the lookup order, and what each section gets.
        const details = h('details', { className: 'adx-gitcode-details', key: 'details' },
          h('summary', { className: 'adx-advanced-summary' }, t('settings.gitcodeDetails')),
          // The token variables and the public token guide don't apply to a self-hosted GitCode.
          !gitcodeSelfHosted && [
            // On Windows the CLI is `gitcode`: `gc` is PowerShell's Get-Content alias, and the CLI installs both names.
            h('p', { className: 'adx-form-note', key: 'gc' }, t('settings.gitcodeSetupGc', { command: (windows ? 'gitcode' : 'gc') + ' auth login' })),
            h('p', { className: 'adx-form-note', key: 'order' }, t('settings.gitcodeSetupOrder'), ' ',
              h('a', { className: 'adx-link', href: GITCODE_TOKEN_DOC_URL, target: '_blank', rel: 'noreferrer noopener' }, t('settings.gitcodeTokenHelp'))),
          ],
          state.gitcodeSections.length > 0 && [
            h('p', { className: 'adx-form-note', key: 'title' }, t('settings.gitcodeSectionsTitle')),
            h('ul', { className: 'adx-gitcode-sections', key: 'list' }, state.gitcodeSections.map((id) =>
              h('li', { key: id }, t('settings.gitcodeSectionLine', { section: t('section.' + id), what: t('settings.gitcodeSection.' + id) })))),
          ],
          // A self-hosted GitCode's rows launch no agents.
          !gitcodeSelfHosted && h('p', { className: 'adx-form-note' }, t('settings.gitcodeAgents')))
        if (gitcode === null || gitcode.state === 'no-token') {
          const command = windows ? 'setx GITCODE_TOKEN "<token>"' : 'export GITCODE_TOKEN=<token>'
          rows.push(h('p', { className: 'adx-form-note', key: 'intro' }, t('settings.gitcodeIntro')))
          // The token variables don't count for a self-hosted host, so no step suggests one.
          if (gitcodeSelfHosted) rows.push(tokenStep(), h('div', { className: 'adx-auth-actions', key: 'check' }, checkButton))
          else rows.push(h('ol', { className: 'adx-steps', key: 'steps' },
            h('li', { key: 'token' }, tokenStep()),
            h('li', { key: 'env' },
              h('div', { className: 'adx-step-head' }, t(windows ? 'settings.gitcodeStepEnvWindows' : 'settings.gitcodeStepEnv')),
              h('div', { className: 'adx-gitcode-setup' },
                h('code', { className: 'adx-gitcode-command' }, command),
                h('button', {
                  type: 'button', className: 'adx-btn adx-btn--outline',
                  onClick: () => copyText(command).then(() => setGitcodeCopied(true), () => store.showToast(t('page.copyFailed'), 'warning')),
                }, t(gitcodeCopied ? 'settings.gitcodeCopied' : 'settings.gitcodeCopy')))),
            h('li', { key: 'check' }, checkButton)))
          rows.push(details)
          return h('div', { className: 'adx-gitcode' }, rows)
        }
        if (gitcode.state !== 'connected') {
          const brokenText = {
            rejected: () => t('settings.gitcodeRejected', { source: gitcodeSource(gitcode) }),
            forbidden: () => t('settings.gitcodeForbidden', { permission: gitcodePermission() }),
            'rate-limited': () => t('settings.gitcodeRateLimited', { time: formatSnoozeTime(t, gitcode.retryAt, Date.now()) || '…' }),
            unreachable: () => t('settings.gitcodeUnreachable'),
          }
          const text = (brokenText[gitcode.state] || (() => t('settings.gitcodeError', { message: gitcode.message || '' })))()
          // The transport's own words (a timeout, a DNS failure) stay one hover away.
          rows.push(h('p', { className: 'adx-form-status', 'data-tone': gitcodeTone(gitcode), role: 'status', key: 'state', title: gitcode.message || undefined }, text))
          // A token GitCode refuses is replaced by a new one: where to make it, with every permission.
          if (gitcode.state === 'rejected' || gitcode.state === 'forbidden') rows.push(h('div', { className: 'adx-gitcode-token', key: 'token' }, tokenStep()))
        }
        // The one-line summary: where the token comes from, and Check again.
        rows.push(h('div', { className: 'adx-auth', key: 'source' },
          h('p', { className: 'adx-auth-line' }, t('settings.gitcodeSource', { source: gitcodeSource(gitcode) })),
          h('div', { className: 'adx-auth-actions' }, checkButton)))
        if (gitcodeExpiresSoon) {
          rows.push(h('p', { className: 'adx-form-status', 'data-tone': 'warning', key: 'expires' },
            t('settings.gitcodeExpiresSoon', { date: snoozeFormat(t, 'date', new Date(gitcodeExpires)) })))
        }
        // The filter: organizations GitCode lists, plus saved ones it no longer does.
        const listed = Array.isArray(gitcode.orgs) ? gitcode.orgs : []
        const options = listed.concat(form.gitcodeOrgs.filter((path) => !listed.some((org) => org.path === path)).map((path) => ({ path, name: path })))
        const toggleOrg = (path, on) => update({
          gitcodeOrgs: on ? form.gitcodeOrgs.concat(path) : form.gitcodeOrgs.filter((entry) => entry !== path),
        })
        // Organizations the last check could not read are not "none": only saved ones are offered then.
        if (options.length > 0 || Array.isArray(gitcode.orgs)) rows.push(h(Field, { key: 'orgs', label: t('settings.gitcodeOrgs'), hint: t('settings.gitcodeOrgsHint') },
          options.length === 0
            ? h('span', { className: 'adx-form-note' }, t('settings.gitcodeOrgsNone'))
            : h('div', { className: 'adx-gitcode-orgs', role: 'group', 'aria-label': t('settings.gitcodeOrgs') },
                options.map((org) => h('label', { key: org.path, className: 'adx-alternative' },
                  h('input', {
                    type: 'checkbox', checked: form.gitcodeOrgs.includes(org.path),
                    onChange: (event) => toggleOrg(org.path, event.target.checked),
                  }),
                  org.name === org.path ? org.path : org.name + ' (' + org.path + ')')))))
        rows.push(h(Field, {
          key: 'personal', label: t('settings.gitcodePersonal'), hint: t('settings.gitcodePersonalHint'), row: true,
          onToggle: () => update({ gitcodeIncludePersonal: form.gitcodeIncludePersonal !== true }),
        }, h(Switch, {
          checked: form.gitcodeIncludePersonal === true,
          onChange: (value) => update({ gitcodeIncludePersonal: value }),
          label: t('settings.gitcodePersonal'),
        })))
        rows.push(details)
        return h('div', { className: 'adx-gitcode' }, rows)
      }

      const renderScenarios = () => {
        const builtinIds = builtinScenarioIds()
        const linkFirst = !config.supportsEditablePrompt && form.scenarios.length > 0 && form.scenarios[0] !== undefined && form.scenarios[0].id === 'link'
        // Only forges the inbox has sources of: a GitHub-only setup reads nothing about GitCode here.
        const inUse = sourceForges(state)
        const previewForges = configList(config, 'promptForges').filter(({ id }) => inUse.includes(id))
        const rows = form.scenarios.map((scenario, index) => {
          const isLink = !config.supportsEditablePrompt && scenario.id === 'link'
          const isBuiltin = builtinIds.has(scenario.id)
          const isOpen = openScenario === scenario._key
          const scopeLabel = t(scenario.scope === 'section' ? 'settings.scenarioScopeSection' : 'settings.scenarioScopeItem')
          const agentLabel = scenarioAgentHint(t, scenario, form.agents,
            form.defaultAgent === configValue(config, 'defaultAgent') ? panelDefaultTarget(config, form.agents) : form.defaultAgent)
          const override = scenarioAgentValue(scenario) === 'default' ? '' :
            t('settings.localOverride', { agent: targetLabel(t, scenario.agent, form.agents) })
          const meta = [scopeLabel, config.supportsRunOn ? override : agentLabel].filter(Boolean).join(' · ')
          const body = isOpen
            ? h(
                'div',
                { className: 'adx-scenario-body' },
                h(
                  'div',
                  { className: 'adx-scenario-fields' },
                  h(
                    'label',
                    { className: 'adx-scenario-field' },
                    h('span', { className: 'adx-scenario-field-label' }, t('settings.agentName')),
                    h('input', {
                      className: 'adx-input',
                      value: scenario.label,
                      placeholder: isBuiltin || scenario.id === 'link' ? t('scenario.' + scenario.id + '.name') : t('settings.agentName'),
                      spellCheck: false,
                      autoComplete: 'off',
                      onChange: (event) => updateScenario(index, { label: event.target.value }),
                    }),
                  ),
                  h(
                    'label',
                    { className: 'adx-scenario-field' },
                    h('span', { className: 'adx-scenario-field-label' }, t('settings.scenarioScope')),
                    isLink
                      ? h('span', { className: 'adx-input adx-input--static' }, t('settings.scenarioScopeItem'))
                      : h(
                          'select',
                          {
                            className: 'adx-select',
                            value: scenario.scope,
                            onChange: (event) => updateScenario(index, { scope: event.target.value }),
                          },
                          h('option', { value: 'item' }, t('settings.scenarioScopeItem')),
                          h('option', { value: 'section' }, t('settings.scenarioScopeSection')),
                        ),
                  ),
                  config.supportsRunOn ? (override && h('div', { className: 'adx-scenario-field' },
                    h('span', null, override),
                    outlineButton(t('settings.useMachineDefault'), () => updateScenario(index, { agent: 'default' })))) : h(
                    'label',
                    { className: 'adx-scenario-field' },
                    h('span', { className: 'adx-scenario-field-label' }, t('settings.scenarioAgent')),
                    isLink
                      ? h('span', { className: 'adx-input adx-input--static' }, t('settings.scenarioAgentDefault'))
                      : h(
                          'select',
                          {
                            className: 'adx-select',
                            value: scenarioAgentValue(scenario),
                            onChange: (event) => updateScenario(index, { agent: event.target.value }),
                          },
                          h('option', { value: 'default' }, t('settings.scenarioAgentDefault')),
                          form.agents.map((agent) =>
                            h('option', { key: agent.id, value: agent.id }, agent.label || agent.id),
                          ),
                          // A pinned agent missing from the form must stay visible and
                          // selected, not fall back to the first option ("Default").
                          scenarioAgentValue(scenario) !== 'default' &&
                            !form.agents.some((agent) => agent.id === scenarioAgentValue(scenario))
                            ? h(
                                'option',
                                { key: 'unknown', value: scenarioAgentValue(scenario) },
                                t('settings.scenarioAgentUnknown', { agent: scenarioAgentValue(scenario) }),
                              )
                            : null,
                        ),
                  ),
                ),
                h(
                  'div',
                  { className: 'adx-scenario-field' },
                  h('span', { className: 'adx-scenario-field-label' }, t('settings.scenarioSections')),
                  h(
                    'div',
                    { className: 'adx-scenario-sections' },
                    scenarioSections.map((sectionId) =>
                      h(
                        'button',
                        {
                          key: sectionId,
                          type: 'button',
                          className: 'adx-chip',
                          'aria-pressed': scenario.sections.indexOf(sectionId) !== -1 ? 'true' : 'false',
                          onClick: () => {
                            const sections =
                              scenario.sections.indexOf(sectionId) === -1
                                ? [...scenario.sections, sectionId]
                                : scenario.sections.filter((entry) => entry !== sectionId)
                            updateScenario(index, { sections })
                          },
                        },
                        t('section.' + sectionId),
                      ),
                    ),
                  ),
                ),
                h(
                  'label',
                  { className: 'adx-scenario-field' },
                  h('span', { className: 'adx-scenario-field-label' }, t('settings.scenarioPrompt')),
                  h('textarea', {
                    className: 'adx-textarea adx-scenario-prompt',
                    rows: 4,
                    value: scenario.prompt,
                    placeholder: t('settings.scenarioPrompt'),
                    spellCheck: false,
                    onChange: (event) => updateScenario(index, { prompt: event.target.value }),
                  }),
                ),
                h('p', { className: 'adx-form-note' }, t('settings.scenarioPromptHint')),
                isLink ? h('p', { className: 'adx-scenario-note' }, t('settings.scenarioProtected')) : null,
                h(
                  'details',
                  { className: 'adx-scenario-preview' },
                  h('summary', null, t('settings.scenarioPreview')),
                  h('pre', null, scenarioPreviewText(scenario, configValue(config, 'labels'))),
                  // The preview renders the template as it is; forges in use with their own texts replace a built-in one on their rows.
                  isBuiltin && previewForges.length > 0
                    ? h('p', { className: 'adx-form-note' }, forgeText(t, 'settings.scenarioPreviewNote', previewForges)) : null,
                ),
                h(
                  'div',
                  { className: 'adx-scenario-footer' },
                  h(
                    'span',
                    { className: 'adx-scenario-order' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'adx-icon-btn',
                        title: t('settings.scenarioUp'),
                        'aria-label': t('settings.scenarioUp'),
                        disabled: index === 0 || (linkFirst && index === 1),
                        onClick: () => moveScenario(index, -1),
                      },
                      '↑',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'adx-icon-btn',
                        title: t('settings.scenarioDown'),
                        'aria-label': t('settings.scenarioDown'),
                        disabled: index === form.scenarios.length - 1,
                        onClick: () => moveScenario(index, 1),
                      },
                      '↓',
                    ),
                  ),
                  isBuiltin
                    ? h(
                        'button',
                        { type: 'button', className: 'adx-btn adx-btn--outline', onClick: () => resetScenario(index) },
                        t('settings.scenarioReset'),
                      )
                    : null,
                  isLink
                    ? null
                    : h(
                        'button',
                        { type: 'button', className: 'adx-btn adx-btn--outline', onClick: () => removeScenario(index) },
                        t('settings.scenarioRemove'),
                      ),
                ),
              )
            : null
          return h(
            'div',
            {
              key: scenario._key || 'scenario-' + index,
              className: 'adx-scenario',
              'data-open': isOpen ? 'true' : 'false',
              'data-disabled': scenario.enabled === false ? 'true' : 'false',
            },
            h(
              'div',
              { className: 'adx-scenario-row' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'adx-scenario-toggle',
                  'aria-expanded': isOpen ? 'true' : 'false',
                  onClick: () => setOpenScenario(isOpen ? null : scenario._key),
                },
                h(
                  'span',
                  { className: 'adx-scenario-open', 'data-open': isOpen ? 'true' : 'false' },
                  icon('chevron', 12),
                ),
                h(
                  'span',
                  { className: 'adx-scenario-summary' },
                  h('span', { className: 'adx-scenario-name' }, scenarioTextLabel(scenario, t)),
                  h(
                    'span',
                    { className: 'adx-scenario-meta' },
                    meta + (scenario.id === form.defaultScenario ? ' · ' + t('launch.default') : ''),
                  ),
                ),
              ),
              isLink
                ? null
                : h(Switch, {
                    checked: scenario.enabled !== false,
                    onChange: (value) => updateScenario(index, { enabled: value }),
                    label: t('settings.scenarioEnabled'),
                  }),
            ),
            body,
          )
        })
        const itemScenarios = form.scenarios.filter(
          (scenario) => scenario.scope === 'item' && scenario.enabled !== false,
        )
        return h(
          'div',
          { className: 'adx-scenarios' },
          h('p', { className: 'adx-form-note' }, t('settings.scenariosHint')),
          rows,
          h(
            'div',
            { className: 'adx-form-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'adx-btn adx-btn--outline adx-agent-add',
                disabled: form.scenarios.length >= scenarioLimit(),
                onClick: addScenario,
              },
              t('settings.scenarioAdd'),
            ),
            h(
              'button',
              { type: 'button', className: 'adx-btn adx-btn--outline', onClick: resetAllScenarios },
              t('settings.scenarioResetAll'),
            ),
            h('span', { className: 'adx-spacer' }),
          ),
          h(
            Field,
            { label: t('settings.scenarioDefault'), htmlFor: 'adx-default-scenario' },
            h(
              'select',
              {
                id: 'adx-default-scenario',
                className: 'adx-select',
                value: form.defaultScenario,
                onChange: (event) => update({ defaultScenario: event.target.value }),
              },
              config.supportsTaskDefault ? h('option', { value: '' }, t('settings.byTask')) : null,
              itemScenarios.map((scenario) =>
                h('option', { key: scenario.id, value: scenario.id }, scenarioTextLabel(scenario, t)),
              ),
            ),
          ),
        )
      }

      const hostList = configList(config, 'sshHosts')
      const serverFor = (alias) => form.sshServers.find((row) => row.alias === alias)
      const remoteCatalog = configList(config, 'sshAgents')
      const changeServer = (alias, patch) => {
        const server = serverFor(alias)
        const rows = server ? form.sshServers.map((row) => row === server ? { ...row, ...patch } : row)
          : [...form.sshServers, { _key: newAgentRowKey(), alias, agent: '',
            folders: '', cwd: '', alternatives: [], ...patch }]
        update({ sshServers: rows })
      }
      const forgetServer = (alias) => {
        update({ sshServers: form.sshServers.filter((row) => row.alias !== alias) })
        setMachine('')
        setHostEdit(null)
        if (folderMachine === alias) setFolderMachine('')
      }
      function renderHostPicker() {
        const alias = hostEdit?.value.trim() || ''
        const original = hostEdit?.original
        const conflict = original && alias !== original && Boolean(serverFor(alias))
        const canApply = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(alias) && !conflict && alias !== original
        const selectMachine = (value) => {
          setMachine(value)
          setHostEdit(null)
        }
        const applyAlias = () => {
          if (original) {
            changeServer(original, { alias })
            if (folderMachine === original) setFolderMachine(alias)
          } else if (!serverFor(alias) && !hostList.includes(alias)) {
            changeServer(alias, {})
          }
          selectMachine(alias)
        }
        return h('div', { className: 'adx-agents' },
          h(RunOnPicker, { t, servers: form.sshServers, hosts: hostList, machine,
            onChange: selectMachine, onAdd: () => setHostEdit({ value: '' }) }),
          hostEdit && h('div', { className: 'adx-run-on-add' },
            h('label', { className: 'adx-run-on' }, t('settings.ssh.alias'),
              h('input', { className: 'adx-input', autoFocus: true, spellCheck: false, value: hostEdit.value,
                'aria-invalid': Boolean(conflict), 'aria-describedby': conflict ? 'adx-ssh-alias-error' : undefined,
                onChange: (event) => setHostEdit({ ...hostEdit, value: event.target.value }) })),
            h('button', { type: 'button', className: 'adx-btn adx-btn--outline', disabled: !canApply,
              onClick: applyAlias }, t(original ? 'settings.applyRename' : 'settings.useHost')),
            outlineButton(t('settings.cancel'), () => setHostEdit(null)),
            conflict && h('span', { id: 'adx-ssh-alias-error', role: 'status' }, t('settings.aliasInUse'))))
      }

      function renderRemoteDefault() {
        const server = serverFor(machine)
        const found = probe.result?.agents ?? (probe.result?.error ? remoteCatalog : [])
        const preference = server?.agent || ''
        const absent = preference && !found.some(({ id }) => id === preference)
        const savedLabel = remoteCatalog.find(({ id }) => id === preference)?.label || preference
        return h('div', { className: 'adx-agents' },
          h('label', { className: 'adx-run-on' }, t('settings.defaultAgent'),
            h('select', { className: 'adx-select', value: preference, disabled: !preference && !found.length,
              onChange: (event) => changeServer(machine, { agent: event.target.value }) },
              h('option', { value: '' }, t('settings.autoAgent')),
              absent && h('option', { value: preference, disabled: true }, probe.result?.agents
                ? savedLabel + ' · ' + t('launch.notInstalled') : savedLabel),
              found.map(({ id, label }) => h('option', { key: id, value: id }, label)))),
          h(RemoteScan, { t, probe }),
          server && h('details', { className: 'adx-advanced' },
            h('summary', { className: 'adx-advanced-summary' }, t('settings.ssh.alternatives')),
            remoteCatalog.filter(({ id }) => id !== preference && (server.alternatives.includes(id) ||
              found.some((agent) => agent.id === id))).map(({ id, label }) =>
              h('label', { key: id, className: 'adx-alternative' }, h('input', {
                type: 'checkbox', checked: server.alternatives.includes(id),
                onChange: (event) => changeServer(machine, { alternatives: event.target.checked
                  ? [...server.alternatives, id] : server.alternatives.filter((other) => other !== id) }),
              }), label))),
          server && !hostEdit && h('div', { className: 'adx-form-actions' },
            outlineButton(t('settings.renameHost'), () => setHostEdit({ original: machine, value: machine })),
            outlineButton(t(hostList.includes(machine) ? 'settings.forgetHost' : 'settings.sshRemove'), () => forgetServer(machine))))
      }

      function renderRepoOverrides() {
        return h('details', { className: 'adx-advanced' },
          h('summary', { className: 'adx-advanced-summary' }, t('settings.repoPaths') +
            (form.repoPaths.length ? ' (' + form.repoPaths.length + ')' : '')),
          h('div', { className: 'adx-agents adx-overrides' },
            form.repoPaths.map((row) => h('div', { key: row._key, className: 'adx-override' },
              h('label', { className: 'adx-run-on' }, t('settings.overrideRepo'),
                h('input', { className: 'adx-input', spellCheck: false, placeholder: 'owner/repo', value: row.repo,
                  onChange: ({ target: { value } }) => updateRepoPath(row._key, () => ({ repo: value })) })),
              h('label', { className: 'adx-run-on' }, t('settings.overrideFolder'),
                h('input', { className: 'adx-input', spellCheck: false, placeholder: '~/Projects/repo', value: row.path,
                  onChange: ({ target: { value } }) => updateRepoPath(row._key, () => ({ path: value })) })),
              h('div', { className: 'adx-form-actions' },
                h('button', { type: 'button', className: 'adx-btn adx-btn--outline', disabled: picking !== null,
                  onClick: () => void pickPath(row) }, t(picking === row._key ? 'settings.picking' : 'settings.pickFolder')),
                outlineButton(t('settings.removeRepoPath'), () => update((previous) => ({
                  repoPaths: previous.repoPaths.filter((entry) => entry._key !== row._key),
                })))))),
            h('div', null, outlineButton(t('settings.addRepoPath'), () => {
              const row = { _key: newAgentRowKey(), repo: '', path: '' }
              update((previous) => ({ repoPaths: [...previous.repoPaths, row] }))
            }))))
      }

      function renderRemoteFolders() {
        const folders = serverFor(folderMachine)?.folders || ''
        const saved = config.sshServers.some((row) => row.alias === folderMachine &&
          sshFolders(row).join('\n') === folderLines(folders).join('\n'))
        const error = folderError(t, folders)
        return h('div', { className: 'adx-agents' },
          h('label', { className: 'adx-run-on' }, t('settings.ssh.folders'),
            h('textarea', { className: 'adx-textarea', value: folders, rows: 3, placeholder: '~/projects',
              'aria-invalid': Boolean(error), 'aria-describedby': error ? 'adx-remote-folders-error' : undefined,
              spellCheck: false, onChange: (event) => changeServer(folderMachine, { folders: event.target.value }) })),
          error && h('span', { id: 'adx-remote-folders-error', role: 'alert' }, error),
          h(RepositoryScan, { key: JSON.stringify([folderMachine, folders]), t, alias: folderMachine, disabled: !saved }))
      }

      function renderSshServers() {
        if (!Array.isArray(config.sshServers)) return null
        const rows = form.sshServers
        const agents = configList(config, 'sshAgents')
        const edit = (index, change) => update({ sshServers: rows.map((row, i) => i === index ? { ...row, ...change } : row) })
        const foldersEnabled = config.supportsSshRepositoryFolders
        const savedFolders = (row) => config.sshServers.some((server) => server.alias === row.alias.trim() &&
          sshFolders(server).join('\n') === folderLines(row.folders).join('\n'))
        return h('div', { className: 'adx-agents' },
          h('p', { className: 'adx-form-section-title' }, t('settings.sshServers')),
          h('datalist', { id: 'adx-ssh-hosts' }, (config.sshHosts || []).map((alias) => h('option', { key: alias, value: alias }))),
          rows.map((row, index) => h('div', { key: row._key, className: 'adx-scenario adx-ssh-fields' },
            ...(foldersEnabled ? ['alias'] : ['alias', 'cwd']).map((key) => h('label', { key, className: 'adx-launch-agent' },
              t('settings.ssh.' + key),
              h('input', { className: 'adx-input', spellCheck: false, list: key === 'alias' ? 'adx-ssh-hosts' : undefined, value: row[key], onChange: (event) => edit(index, { [key]: event.target.value }) }))),
            config.supportsEditablePrompt && h(SshCheck, { t, alias: row.alias.trim(), key: row.alias, forges: sourceForges(state) }),
            foldersEnabled && h('label', { className: 'adx-launch-agent' }, t('settings.ssh.folders'),
              h('textarea', { className: 'adx-textarea', value: row.folders, rows: 2, placeholder: '~/projects', spellCheck: false,
                'aria-invalid': Boolean(folderError(t, row.folders)), 'aria-describedby': 'adx-folder-error-' + index,
                onChange: (event) => edit(index, { folders: event.target.value }) })),
            foldersEnabled && h('span', { id: 'adx-folder-error-' + index, role: 'status' }, folderError(t, row.folders)),
            foldersEnabled && h(RepositoryScan, { t, alias: row.alias.trim(), key: JSON.stringify([row.alias, row.folders]),
              disabled: !savedFolders(row) }),
            h('label', { className: 'adx-launch-agent' }, t('launch.agent'),
              h('select', { className: 'adx-select', value: row.agent, onChange: (event) => edit(index, { agent: event.target.value }) },
                agents.map((agent) => h('option', { key: agent.id, value: agent.id }, agent.label)))),
            foldersEnabled && h('fieldset', null, h('legend', null, t('settings.ssh.alternatives')),
              agents.filter((agent) => agent.id !== row.agent).map(({ id, label }) =>
                h('label', { key: id }, h('input', { type: 'checkbox', checked: row.alternatives.includes(id),
                  onChange: (event) => edit(index, { alternatives: event.target.checked
                    ? [...row.alternatives, id] : row.alternatives.filter((entry) => entry !== id) }) }), label))),
            outlineButton(t('settings.sshRemove'), () => update({ sshServers: rows.filter((_, i) => i !== index) })))),
          outlineButton(t('settings.sshAdd'), () => update({
            sshServers: [...rows, { _key: newAgentRowKey(), alias: '', cwd: '', folders: '', alternatives: [], agent: agents[0].id }],
          })))
      }

      /** Terminal app picker: Automatic plus this platform's apps, uninstalled ones disabled. */
      function renderTerminalChoice() {
        const scan = configValue(config, 'terminals')
        if (scan === null || scan === undefined || !Array.isArray(scan.options) || scan.options.length === 0) return null
        const selected = scan.options.find((entry) => entry.id === form.terminal && entry.available)
        const effective = selected || scan.options.find((entry) => entry.id === scan.auto) || null
        const label = effective ? effective.label : scan.autoLabel
        const hint = label === ''
          ? null
          : t(effective && effective.tabs ? 'settings.terminalTabs' : 'settings.terminalWindows', { app: label })
        return h(
          Field,
          { label: t('settings.terminalApp'), htmlFor: 'adx-terminal', hint },
          h(
            'select',
            {
              id: 'adx-terminal',
              className: 'adx-select',
              value: form.terminal === 'auto' || scan.options.some((entry) => entry.id === form.terminal) ? form.terminal : 'auto',
              onChange: (event) => update({ terminal: event.target.value }),
            },
            h(
              'option',
              { value: 'auto' },
              scan.autoLabel ? t('settings.terminalAuto', { app: scan.autoLabel }) : t('settings.terminalAutoNone'),
            ),
            scan.options.map((entry) =>
              h(
                'option',
                { key: entry.id, value: entry.id, disabled: !entry.available && entry.id !== form.terminal },
                entry.available ? entry.label : t('settings.terminalMissing', { app: entry.label }),
              ),
            ),
          ),
        )
      }

      /** Two radio cards: type the prompt into the agent (default) or copy it to the clipboard. */
      // The saved default agent; when it is not installed, launches use the
      // first installed one (the host's effectiveDefaultAgent) and a hint says so.
      function renderDefaultAgent() {
        const detected = configValue(config, 'detectedAgents') || {}
        const saved = configValue(config, 'defaultAgent')
        const used = panelDefaultTarget(config, form.agents)
        const dsh = canOpenDsh(config)
        // The saved target cannot be used: say what the panel opens instead.
        const unchanged = form.defaultAgent === saved
        const hint = !unchanged || used === saved
          ? undefined
          : saved === DSH_TARGET
            ? t('settings.defaultDshUnavailable', { used: targetLabel(t, used, form.agents) })
            : t('settings.defaultAgentFallback', {
                missing: targetLabel(t, saved, form.agents),
                reason: agentMissingLabel(t, detected[saved]),
                used: targetLabel(t, used, form.agents),
              })
        return h(
          Field,
          { label: t('settings.defaultAgent'), htmlFor: 'adx-default-agent', hint },
          h(
            'select',
            {
              id: 'adx-default-agent',
              className: 'adx-select',
              value: form.defaultAgent,
              onChange: (event) => update({ defaultAgent: event.target.value }),
            },
            // DSH is offered where the panel can open it and the host saves it
            // (a host that sends defaultTarget; an older one rejects "dsh"),
            // and kept while saved.
            ((dsh && configValue(config, 'defaultTarget') !== undefined) || form.defaultAgent === DSH_TARGET ? [h('option', { key: DSH_TARGET, value: DSH_TARGET }, t('launch.dshTarget'))] : [])
              .concat(agentOptions(t, form.agents, detected)),
          ),
        )
      }

      function renderPromptDelivery() {
        const paste = configValue(config, 'promptPaste')
        const blocked = paste && paste.available === false ? paste.reason : null
        const keys = pasteKeys(configValue(config, 'platform'))
        const choices = [
          {
            value: 'paste',
            title: t('settings.deliveryPaste'),
            hint: t('settings.deliveryPasteHint'),
            badge: t('settings.deliveryRecommended'),
            warning: blocked ? t('settings.pasteUnavailable.' + blocked) : null,
          },
          { value: 'clipboard', title: t('settings.deliveryClipboard'), hint: t('settings.deliveryClipboardHint', { keys }) },
        ]
        const current = form.promptDelivery === 'clipboard' ? 'clipboard' : 'paste'
        const move = (event) => {
          if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
          event.preventDefault()
          const next = current === 'paste' ? 'clipboard' : 'paste'
          update({ promptDelivery: next })
          const target = event.currentTarget.querySelector('[data-value="' + next + '"]')
          if (target && typeof target.focus === 'function') target.focus()
        }
        return h(
          'div',
          { className: 'adx-field' },
          h('span', { className: 'adx-field-label', id: 'adx-delivery-label' }, t('settings.promptDelivery')),
          h(
            'div',
            { className: 'adx-choices', role: 'radiogroup', 'aria-labelledby': 'adx-delivery-label', onKeyDown: move },
            choices.map((choice) =>
              h(
                'button',
                {
                  key: choice.value,
                  type: 'button',
                  role: 'radio',
                  className: 'adx-choice',
                  'data-value': choice.value,
                  'aria-checked': current === choice.value ? 'true' : 'false',
                  tabIndex: current === choice.value ? 0 : -1,
                  onClick: () => update({ promptDelivery: choice.value }),
                },
                h('span', { className: 'adx-choice-dot', 'aria-hidden': 'true' }),
                h(
                  'span',
                  { className: 'adx-choice-body' },
                  h(
                    'span',
                    { className: 'adx-choice-title' },
                    choice.title,
                    choice.badge ? h('span', { className: 'adx-choice-badge' }, choice.badge) : null,
                  ),
                  h('span', { className: 'adx-choice-hint' }, choice.hint),
                  choice.warning ? h('span', { className: 'adx-choice-warning', role: 'note' }, choice.warning) : null,
                ),
              ),
            ),
          ),
          h('span', { className: 'adx-field-hint' }, t('settings.promptDeliveryHint')),
        )
      }

      return h(
        'div',
        { className: 'adx-form' },
        backButton,
        state.saveError !== null
          ? h(Notice, {
              tone: 'warning',
              title: t('settings.saveErrorTitle'),
              detail: t('settings.saveErrorDetail', {
                message: String(state.saveError.message || state.saveError),
              }),
              actionLabel: t('page.retry'),
              onAction: () => void store.loadConfig(),
            })
          : null,
        gitcodeSupported ? h('h3', { className: 'adx-settings-heading' }, t('settings.connections')) : null,
        h('details', { className: 'adx-advanced', open: showGithub },
          h('summary', { className: 'adx-advanced-summary', onClick: (event) => {
            event.preventDefault()
            setGithubExpanded(!showGithub)
          } }, t('settings.githubTitle'), connectionStatus(githubStatus(), showGithub)),
          renderAuth(),
          h(
            Field,
            {
              label: t('settings.orgs'),
              htmlFor: 'adx-orgs',
              hint: (sourcesLine ? sourcesLine + ' — ' : '') + t('settings.orgsHint'),
            },
            h('input', {
              id: 'adx-orgs',
              type: 'text',
              className: 'adx-input',
              value: form.orgs,
              placeholder: t('settings.orgsPlaceholder'),
              spellCheck: false,
              autoComplete: 'off',
              onChange: (event) => update({ orgs: event.target.value }),
            }),
          ),
          h(
            Field,
            { label: t('settings.personal'), hint: t('settings.personalHint'), row: true, onToggle: () => update({ includePersonal: form.includePersonal !== true }) },
            h(Switch, {
              checked: form.includePersonal === true,
              onChange: (value) => update({ includePersonal: value }),
              label: t('settings.personal'),
            }),
          ),
        ),
        gitcodeSupported
          ? h('details', { className: 'adx-advanced', open: showGitcode },
              h('summary', { className: 'adx-advanced-summary', onClick: (event) => {
                event.preventDefault()
                setGitcodeExpanded(!showGitcode)
              } }, t('settings.gitcodeTitle'), connectionStatus(gitcodeStatus(), showGitcode)),
              showGitcode ? renderGitcode() : null)
          : null,
        // What both forges share: how often the inbox is read, and the pull request rules.
        h('details', { className: 'adx-advanced', open: true },
          h('summary', { className: 'adx-advanced-summary' }, t('settings.inboxSection')),
          h(
            Field,
            { label: t('settings.refresh'), hint: forgeText(t, 'settings.refreshHint', connectedForges(state.data)), htmlFor: 'adx-refresh' },
            h(
              'div',
              { className: 'adx-select-custom' },
              h(
                'select',
                {
                  id: 'adx-refresh',
                  className: 'adx-select',
                  value: refreshCustom ? 'custom' : form.refreshSeconds,
                  onChange: (event) => {
                    if (event.target.value === 'custom') {
                      setRefreshCustom(true)
                      return
                    }
                    setRefreshCustom(false)
                    update({ refreshSeconds: event.target.value })
                  },
                },
                REFRESH_PRESETS.map((seconds) =>
                  h('option', { key: seconds, value: String(seconds) }, durationLabel(seconds)),
                ),
                h('option', { value: 'custom' }, t('settings.custom')),
              ),
              refreshCustom
                ? h(
                    'span',
                    { className: 'adx-custom-wrap' },
                    h('input', {
                      type: 'number',
                      className: 'adx-input adx-custom-number',
                      min: 1,
                      max: 60,
                      step: 1,
                      value: String(Number(form.refreshSeconds) / 60),
                      'aria-label': t('settings.refresh'),
                      onChange: (event) => {
                        const minutes = Number(event.target.value)
                        update({
                          refreshSeconds: Number.isFinite(minutes) ? String(Math.round(minutes * 60)) : '',
                        })
                      },
                    }),
                    h('span', { className: 'adx-custom-unit' }, t('settings.minuteUnit')),
                  )
                : null,
            ),
          ),
          h(
            Field,
            { label: t('settings.green'), hint: t('settings.greenHint'), row: true, onToggle: () => update({ requireGreenChecks: !(form.requireGreenChecks === true) }) },
            h(Switch, {
              checked: form.requireGreenChecks === true,
              onChange: (value) => update({ requireGreenChecks: value }),
              label: t('settings.green'),
            }),
          ),
          h(
            Field,
            { label: t('settings.bots'), hint: t('settings.botsHint'), row: true, onToggle: () => update({ includeBotReviews: !(form.includeBotReviews === true) }) },
            h(Switch, {
              checked: form.includeBotReviews === true,
              onChange: (value) => update({ includeBotReviews: value }),
              label: t('settings.bots'),
            }),
          ),
        ),
        h('details', { className: 'adx-advanced', open: true },
          h('summary', { className: 'adx-advanced-summary' }, t('settings.agentsSection')),
          config.supportsRunOn && renderHostPicker(),
          machine ? renderRemoteDefault() : renderDefaultAgent(),
          !machine && config.supportsAgentDiscovery && h('div', { className: 'adx-run-on-status' },
            h('button', { type: 'button', className: 'adx-btn adx-btn--outline', disabled: findingAgents, onClick: findAgents },
              t(findingAgents ? 'settings.agentFinding' : 'settings.agentFind'))),
          !machine && h('details', { className: 'adx-advanced' },
            h('summary', { className: 'adx-advanced-summary' }, t('settings.manageAgents')),
            h(
              'div',
              { className: 'adx-agents' },
              unusableAgents.length > 0
                ? h(Notice, {
                    className: 'adx-agents-unusable',
                    tone: 'warning',
                    title: t('settings.agentsUnusable', { n: unusableAgents.length }),
                    detail: t('settings.agentsUnusableHint'),
                  })
                : null,
              form.agents.map((agent, index) => {
                const flagged = agentRowUnusable(agent) || agent._key === invalidAgentKey
                const key = agent._key || 'agent-row-' + index
                return [
                  h(
                    'div',
                    { className: 'adx-agent-row', key, 'data-invalid': flagged ? 'true' : 'false' },
                    h('input', {
                      className: 'adx-input',
                      value: agent.label,
                      placeholder: t('settings.agentName'),
                      'aria-label': t('settings.agentName'),
                      spellCheck: false,
                      onChange: (event) => updateAgent(index, { label: event.target.value }),
                    }),
                    h('input', {
                      className: 'adx-input adx-agent-command',
                      value: agent.command,
                      placeholder: 'claude {prompt}',
                      'aria-label': t('settings.agentCommand'),
                      'aria-invalid': flagged ? 'true' : 'false',
                      spellCheck: false,
                      autoComplete: 'off',
                      onChange: (event) => updateAgent(index, { command: event.target.value }),
                    }),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'adx-icon-btn',
                        title: t('settings.agentRemove'),
                        'aria-label': t('settings.agentRemove'),
                        disabled: form.agents.length <= 1,
                        onClick: () => removeAgent(index),
                      },
                      icon('close', 14),
                    ),
                  ),
                  flagged
                    ? h(
                        'p',
                        { key: key + ':invalid', className: 'adx-agent-invalid-note', role: 'note' },
                        agentRowUnusable(agent) ? t('settings.agentUnusableRow') : t('settings.agentInvalidRow'),
                      )
                    : null,
                ]
              }),
              h(
                'div',
                { className: 'adx-form-actions' },
                h(
                  'button',
                  { type: 'button', className: 'adx-btn adx-btn--outline adx-agent-add', onClick: addAgent },
                  t('settings.agentAdd'),
                ),
                h('span', { className: 'adx-spacer' }),
              ),
              h('p', { className: 'adx-form-note' }, t('settings.agentsHint')),
            ),
          ),
          h('details', { className: 'adx-advanced' },
            h('summary', { className: 'adx-advanced-summary' }, t('settings.scenarios')),
            renderScenarios(),
          ),
        ),
        h('p', { className: 'adx-form-note' }, t('settings.applyHint')),
        h('details', { className: 'adx-advanced' },
          h('summary', { className: 'adx-advanced-summary' }, t('settings.environments')),
          !config.supportsRunOn && h('h3', null, t('launch.local')),
          renderTerminalChoice(),
          renderPromptDelivery(),
          config.supportsRunOn && h(RunOnPicker, { t, servers: form.sshServers, hosts: hostList, machine: folderMachine,
            label: 'settings.foldersOn', onChange: setFolderMachine }),
          folderMachine ? renderRemoteFolders() : h('div', { className: 'adx-agents' },
            h(
              Field,
              {
                label: t('settings.cloneDirs'),
                htmlFor: 'adx-clone-dirs',
                hint: t('settings.cloneDirsHint', {
                  list: configList(config, 'cloneDirsDefault').join(', '),
                }),
              },
              h('div', { className: 'adx-path-edit' },
                h('textarea', {
                  id: 'adx-clone-dirs',
                  className: 'adx-textarea',
                  rows: 3,
                  value: form.cloneDirs,
                  placeholder: t('settings.cloneDirsPlaceholder'),
                  spellCheck: false,
                  onChange: (event) => update({ cloneDirs: event.target.value }),
                }),
                h('div', { className: 'adx-path-actions' },
                  h('button', {
                    type: 'button',
                    className: 'adx-btn adx-btn--outline',
                    disabled: picking !== null,
                    onClick: () => void pickPath(),
                  }, picking === 'dir' ? t('settings.picking') : t('settings.pickFolder')),
                ),
              ),
            ),
            h(RepositoryScan, { t }),
            renderRepoOverrides(),
          ),
          !config.supportsRunOn && renderSshServers(),
        ),
        h(
          'div',
          { className: 'adx-form-actions' },
          saved
            ? h(
                'button',
                { type: 'button', className: 'adx-btn adx-btn--primary', onClick: onBack },
                t('settings.done'),
              )
            : h(
                'button',
                {
                  type: 'button',
                  className: 'adx-btn adx-btn--primary',
                  onClick: save,
                  disabled: !editable || !dirty || pendingSave,
                },
                pendingSave ? t('settings.saving') : t('settings.save'),
              ),
          saved ? null : h('button', { type: 'button', className: 'adx-btn adx-btn--outline', onClick: onBack }, t('settings.cancel')),
          h('span', { className: 'adx-spacer' }),
        ),
        state.configStatus === 'applying'
          ? h('p', { className: 'adx-form-status', 'data-tone': 'warning', role: 'status' }, t('settings.applying'))
          : null,
        notice
          ? h('p', { className: 'adx-form-status', 'data-tone': notice.tone, role: notice.tone === 'error' ? 'alert' : 'status' }, notice.text)
          : null,
        state.configStatus === 'error' && notice === null
          ? h('p', { className: 'adx-form-status', 'data-tone': 'error', role: 'alert' }, t('settings.error') + ': ' + (state.configError || ''))
          : null,
        editable ? null : h('p', { className: 'adx-form-status', 'data-tone': 'error' }, t('settings.unavailable')),
      )
    }

    /**
     * The Select-mode bar, sticky at the bottom of the scroll area. Without a
     * selection it hints what to do; with one it offers Snooze (the row snooze
     * popover, opened upward) or, in the Snoozed view, Unsnooze, Select all /
     * Deselect all over every visible row, and Done. A bulk action ends the mode.
     */
    function SelectionBar({ t, store, items, allItems, snoozedView, menuOpen, onDone }) {
      const menuRef = useRef(null)
      const triggerRef = useRef(null)
      const close = () => store.set({ openMenu: null })
      useLaunchMenu({ open: menuOpen, close, menuRef, triggerRef, focusFirst: true })
      const n = items.length
      const selectAll = (all) => {
        const next = {}
        if (all) for (const item of allItems) next[item.id] = true
        store.set({ selected: next, selectionAnchor: null, ...(menuOpen ? { openMenu: null } : {}) })
      }
      const action =
        n === 0
          ? null
          : snoozedView
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'adx-btn adx-btn--outline',
                  onClick: () => {
                    bulkUnsnooze(store, t, items.map((item) => item.id))
                    onDone()
                  },
                },
                t('snooze.unsnooze'),
              )
            : h(
                'span',
                { className: 'adx-row-snooze' },
                h(
                  'button',
                  {
                    type: 'button',
                    ref: triggerRef,
                    className: 'adx-btn adx-btn--outline adx-selection-snooze',
                    'data-active': menuOpen ? 'true' : 'false',
                    'aria-haspopup': 'menu',
                    'aria-expanded': menuOpen ? 'true' : 'false',
                    onClick: (event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      store.set({ openMenu: menuOpen ? null : 'snooze:selection' })
                    },
                  },
                  icon('snooze', 14),
                  t('snooze.button'),
                  icon('chevron', 12),
                ),
                menuOpen
                  ? snoozeMenu(t, {
                      now: Date.now(),
                      flip: true,
                      menuRef,
                      count: n,
                      onPick: (until) => {
                        bulkSnooze(store, t, items, until)
                        onDone()
                      },
                    })
                  : null,
              )
      return h(
        'div',
        { className: 'adx-selection-bar', role: 'toolbar', 'aria-label': t('select.bar'), 'data-menu-open': menuOpen ? 'true' : 'false' },
        h(
          'span',
          { className: 'adx-selection-count', role: 'status', 'data-empty': n === 0 ? 'true' : 'false' },
          n === 0 ? t(snoozedView ? 'select.hintUnsnooze' : 'select.hint') : t('select.count', { n }),
        ),
        h('span', { className: 'adx-section-spacer' }),
        action,
        n === 0
          ? null
          : n < allItems.length
            ? h('button', { type: 'button', className: 'adx-btn adx-btn--outline', onClick: () => selectAll(true) }, t('select.all'))
            : h('button', { type: 'button', className: 'adx-btn adx-btn--outline', onClick: () => selectAll(false) }, t('select.none')),
        h('button', { type: 'button', className: 'adx-btn adx-btn--primary', onClick: onDone }, t('select.done')),
      )
    }

    function Page(props) {
      const t = props.t || ((key) => key)
      const store = props.store || runtime.store
      const state = useStore(store)
      const [search, setSearch] = useState('')
      const [stuck, setStuck] = useState(false)
      const scrollRef = useRef(null)
      // Written by SettingsView in a layout effect, so the gear/Back/Cancel
      // guard reads the committed dirty state without waiting for a re-render.
      const settingsDirtyRef = useRef(false)
      const [confirmLeave, setConfirmLeave] = useState(false)
      const [tick, setTick] = useState(() => Date.now())

      // Relative times ("updated 3 min ago", row ages) advance once a minute
      // while the page is mounted; `now` reaches memoized Section/Row as a prop.
      useEffect(() => {
        let id = null
        const advance = () => {
          setTick(Date.now())
          id = window.setTimeout(advance, MINUTE_MS)
        }
        id = window.setTimeout(advance, MINUTE_MS)
        return () => window.clearTimeout(id)
      }, [])

      useEffect(() => {
        if (store.get().config === null) void store.loadConfig()
      }, [store])

      const data = state.data
      const snoozed = state.snoozed
      const sections = (data && data.sections) || []
      const sources = (data && data.sources) || []
      const sourceLabel = (source) => sourceLabelOf(t, data, source)
      const sourceLabels = sources.map(sourceLabel)
      const user = data && data.user ? data.user : null
      const settings = (data && data.settings) || {}
      const sourcesAuto = settings.sourcesAuto === true
      const showSources = sources.length > 1
      // Row source tags by source key; null hides them (a single source).
      const sourceNames = useMemo(
        () => (sources.length > 1 ? Object.fromEntries(sources.map((source) => [sourceKey(source), sourceLabelOf(t, data, source)])) : null),
        [data, t],
      )
      // Forge labels by ID while sources span forges (rows then show a forge mark); else null.
      const forgeLabels = useMemo(() => {
        if (!severalForges(sources)) return null
        const forges = (data && data.meta && data.meta.forges) || {}
        return Object.fromEntries([...new Set(sources.map(forgeOf))].map((id) => [id, forgeLabelOf(forges, id)]))
      }, [data])
      const updated = clock(data && data.generatedAt)
      const status = state.status
      const view = state.view || 'list'
      // A fresh snapshot is measured from its load time, not the last tick.
      const now = Math.max(tick, Number(state.loadedAt) || 0)

      const query = search.trim().toLowerCase()
      const activeFilter = state.filter || 'all'
      const sourceKeys = new Set(sources.map(sourceKey))
      const requestedSource = state.sourceFilter || 'all'
      const activeSource = requestedSource === 'all' || sourceKeys.has(requestedSource) ? requestedSource : 'all'

      // Every count is the number of rows the list shows: the source filter,
      // the search and snoozing apply to the section chips as well. Snoozed
      // items only appear in the Snoozed view (`filter: 'snoozed'`).
      const latestListing = useMemo(() => {
        const snoozedIds = new Set()
        const anySnoozed = new Set()
        const normal = []
        const snoozedList = []
        for (const section of sections) {
          if (!section || !Array.isArray(section.items)) continue
          const shown = []
          const hidden = []
          for (const item of section.items) {
            if (item === null || item === undefined) continue
            const asleep = isSnoozed(snoozed, item, now)
            if (asleep) anySnoozed.add(item.id)
            if (!itemMatchesSource(item, activeSource) || !itemMatchesQuery(item, query)) continue
            if (!asleep) shown.push(item)
            else {
              snoozedIds.add(item.id)
              hidden.push(item)
            }
          }
          normal.push({ id: section.id, items: shown })
          snoozedList.push({ id: section.id, items: hidden })
        }
        return { normal, snoozedList, snoozedCount: snoozedIds.size, snoozedTotal: anySnoozed.size }
      }, [sections, activeSource, query, snoozed, now])
      // The draft is mounted inside its row or group. Keep that listing until
      // the popover closes, even if polling moves its last item to another group.
      const [draftInbox, setDraftInbox] = useState(null)
      const menuId = state.openMenu
      useLayoutEffect(() => {
        if (draftInbox && draftInbox.menuId === menuId) return
        const editing = menuId && state.config?.supportsEditablePrompt && latestListing.normal.some(
          ({ id }) => menuId === 'section:' + id || menuId.startsWith(id + ':'),
        )
        setDraftInbox(editing ? { menuId, listing: latestListing } : null)
      }, [menuId, state.config, latestListing, draftInbox])
      const listing = draftInbox && draftInbox.menuId === menuId ? draftInbox.listing : latestListing
      const snoozedView = activeFilter === 'snoozed'
      const snoozedCount = listing.snoozedCount
      const sectionCounts = {}
      for (const section of listing.normal) sectionCounts[section.id] = (sectionCounts[section.id] || 0) + section.items.length
      sectionCounts.reviews = REVIEW_SECTIONS.reduce((sum, id) => sum + (sectionCounts[id] || 0), 0)
      const reviewSubfilter = REVIEW_SECTIONS.includes(activeFilter)
      const reviewsView = activeFilter === 'reviews' || reviewSubfilter
      const allCount = listing.normal.reduce((sum, section) => sum + section.items.length, 0)
      const visible = useMemo(
        () =>
          (snoozedView ? listing.snoozedList : listing.normal).filter(
            (section) => (snoozedView || activeFilter === 'all' || section.id === activeFilter ||
              (activeFilter === 'reviews' && REVIEW_SECTIONS.includes(section.id))) && section.items.length > 0,
          ),
        [listing, activeFilter, snoozedView],
      )
      // The header total is the attention badge for the selected source.
      const attention = useMemo(
        () => attentionSummary(sections, snoozed, (item) => itemMatchesSource(item, activeSource), now),
        [sections, snoozed, activeSource, now],
      )
      const total = attention.total
      const previousFilter = state.filterBeforeSnoozed && state.filterBeforeSnoozed !== 'snoozed' ? state.filterBeforeSnoozed : 'all'
      const toggleSnoozedView = () =>
        store.set(snoozedView ? { filter: previousFilter } : { filter: 'snoozed', filterBeforeSnoozed: activeFilter })

      // Unsnoozing (or the return of) the last snoozed item leaves the Snoozed view.
      useEffect(() => {
        if (snoozedView && listing.snoozedTotal === 0) store.set({ filter: previousFilter })
      }, [snoozedView, listing.snoozedTotal])

      // Select mode: a selection (by item id) of rows the list shows.
      const selectMode = state.selectMode === true && view === 'list'
      const selected = state.selected || {}
      const visibleItems = useMemo(() => {
        const out = []
        const seen = new Set()
        for (const section of visible) {
          for (const item of section.items) {
            if (!seen.has(item.id)) {
              seen.add(item.id)
              out.push(item)
            }
          }
        }
        return out
      }, [visible])
      const selectedItems = useMemo(() => visibleItems.filter((item) => selected[item.id] === true), [visibleItems, selected])
      const enterSelect = () => store.set({ selectMode: true, selected: {}, selectionAnchor: null, openMenu: null })
      const exitSelect = () => store.set({ selectMode: false, selected: {}, selectionAnchor: null, openMenu: null })
      // A filter, source or search change keeps the mode but starts a new selection.
      const selectionScope = activeFilter + '\n' + activeSource + '\n' + query
      const scopeRef = useRef(selectionScope)
      useEffect(() => {
        if (scopeRef.current === selectionScope) return
        scopeRef.current = selectionScope
        if (Object.keys(store.get().selected || {}).length > 0) store.set({ selected: {}, selectionAnchor: null })
      }, [selectionScope])
      // Ids the list no longer shows (refresh, snooze, new activity) leave the selection.
      useEffect(() => {
        if (Object.keys(selected).length === selectedItems.length) return
        const keep = {}
        for (const item of selectedItems) keep[item.id] = true
        const anchor = state.selectionAnchor
        store.set({ selected: keep, selectionAnchor: anchor && keep[anchor.id] === true ? anchor : null })
      }, [selected, selectedItems])
      // Escape leaves Select mode; an open popover closes first (its own Escape).
      const menuOpenNow = state.openMenu !== null && state.openMenu !== undefined
      useEffect(() => {
        if (!selectMode || menuOpenNow) return undefined
        const onKeyDown = (event) => {
          if (event.key === 'Escape') exitSelect()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [selectMode, menuOpenNow])

      const visibleCount = visible.reduce((sum, section) => sum + section.items.length, 0)
      const errorPayload = data && data.error ? data.error : null
      const errorText = errorPayload
        ? String(errorPayload.message || errorPayload.code || '')
        : state.error || ''
      const errorCode = errorPayload ? String(errorPayload.code || '') : ''
      // The sign-in hints and action are GitHub's, for its failure (`gh-…`) or one
      // without a code. A failure whose code names another forge, as
      // `gitcode-token-rejected`, points at that forge's connection.
      const githubFailure = errorCode === '' || errorCode.startsWith('gh-')
      const unauth = githubFailure && (/unauth|auth/i.test(errorCode) || /auth|401/i.test(errorText))
      const unavailable = githubFailure && (/unavailable|not found/i.test(errorCode) || /not found|ENOENT|not installed/i.test(errorText))
      const hint = unauth ? t('page.unauthHint') : unavailable ? t('page.unavailableHint') : errorCode.startsWith('gitcode-') ? t('page.gitcodeHint') : ''
      const loading = status === 'loading' && data === null
      const hostError = data !== null && data.status === 'error'
      const showEmpty = loading === false && hostError === false && data !== null && visibleCount === 0
      const filtered = activeFilter !== 'all' || activeSource !== 'all' || query !== ''

      const onScroll = () => {
        const node = scrollRef.current
        if (node === null) return
        const next = node.scrollTop > 4
        if (next !== stuck) setStuck(next)
      }

      const forges = connectedForges(data)
      const counted = (forges || []).filter((forge) => forge.rateLimit && Number.isFinite(forge.rateLimit.remaining))
      // GitHub alone keeps its one count; with other forges, each names its own.
      const footerRate = counted.length === 0 ? ''
        : githubOnly(forges) ? t('page.footerRate', { n: counted[0].rateLimit.remaining })
          : t('page.footerRateForges', { list: counted.map((forge) => t('page.footerRateForge', { forge: forge.label, n: forge.rateLimit.remaining })).join(t('page.listSep')) })
      const pollSeconds = Number.isFinite(Number(state.pollSeconds)) ? Number(state.pollSeconds) : 1200

      const sectionTone = (id) =>
        id === 'review' ? 'info' : id === 'rereview' || id === 'feedback' || id === 'respond' ? 'warn' : id === 'merge' ? 'ok' : id === 'ci' ? 'err' : 'idle'

      const filterChip = (id) => {
        const pressed = activeFilter === id || (id === 'reviews' && reviewSubfilter)
        if (!sectionCounts[id] && !pressed) return null
        const parent = REVIEW_SECTIONS.includes(id) ? 'reviews' : 'all'
        return h('button', {
          key: id, type: 'button', className: 'adx-chip',
          'aria-pressed': pressed ? 'true' : 'false',
          onClick: () => store.set({ filter: activeFilter === id ? parent : id }),
        }, t('section.' + id), h('span', { className: 'adx-chip-count' }, String(sectionCounts[id] || 0)))
      }

      const openSettings = () => {
        setConfirmLeave(false)
        store.set({ view: 'settings', selectMode: false, selected: {}, selectionAnchor: null })
      }
      const leaveSettings = () => {
        setConfirmLeave(false)
        settingsDirtyRef.current = false
        store.set({ view: 'list' })
        void store.load(false)
      }
      // Back, Cancel and the header gear share this guard: unsaved edits ask
      // for an in-app confirmation instead of being dropped.
      const closeSettings = () => {
        if (settingsDirtyRef.current) {
          setConfirmLeave(true)
          return
        }
        leaveSettings()
      }
      const keepEditing = () => setConfirmLeave(false)
      // The save is applied by the time it is confirmed; a non-forced read
      // serves the snapshot for the saved settings without an extra GitHub scan.
      const afterSave = () => void store.reloadAfterSave()

      const settingsButton = h(
        'button',
        {
          type: 'button',
          className: 'adx-icon-btn',
          title: t('page.settings'),
          'aria-label': t('page.settings'),
          'aria-pressed': view === 'settings' ? 'true' : 'false',
          onClick: view === 'settings' ? closeSettings : openSettings,
        },
        icon('settings', 16),
      )

      return h(
        'div',
        { className: 'adx-root', 'data-panel': PANEL_ID, 'aria-busy': status === 'loading' && data === null ? 'true' : 'false' },
        h(
          'div',
          { className: 'adx-scroll', ref: scrollRef, onScroll },
          h(
            'div',
            { className: 'adx-col' },
            h(
              'header',
              { className: 'adx-head', 'data-stuck': stuck ? 'true' : 'false' },
              h(
                'div',
                { className: 'adx-heading' },
                h(
                  'div',
                  { className: 'adx-title-row' },
                  h('h1', null, view === 'settings' ? t('settings.title') : t('page.title')),
                  view === 'list' && total > 0 ? h(AttentionCount, { t, summary: attention }) : null,
                ),
                view === 'settings'
                  ? h('p', { className: 'adx-sub' }, t('settings.subtitle'))
                  : h(
                      'p',
                      { className: 'adx-sub' },
                      sources.length > 0
                        ? h('span', null, t('page.sources', { list: sourceLabels.join(' + ') }))
                        : h('span', null, forgeText(t, 'page.subtitle', forges)),
                      sourcesAuto ? h('span', { className: 'adx-sub-sep' }, '·') : null,
                      sourcesAuto ? h('span', null, t('settings.auto')) : null,
                      user && user.login ? h('span', { className: 'adx-sub-sep' }, '·') : null,
                      user && user.login ? h('span', null, '@' + user.login) : null,
                      h('span', { className: 'adx-sub-sep' }, '·'),
                      h(
                        'span',
                        null,
                        updated
                          ? t('page.updated', { time: updated }) +
                            (data && data.generatedAt ? ' · ' + t('page.updatedAgo', { age: timeAgo(t, data.generatedAt, now) }) : '')
                          : t('page.never'),
                      ),
                    ),
              ),
              h(
                'div',
                { className: 'adx-toolbar' },
                settingsButton,
                view === 'list'
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'adx-btn adx-btn--outline',
                        title: forgeText(t, 'page.refreshHint', forges),
                        onClick: () => void store.load(true),
                        disabled: state.refreshing === true,
                      },
                      h(
                        'span',
                        { className: 'adx-icon-wrap', 'data-spinning': state.refreshing === true ? 'true' : 'false' },
                        h('span', { style: { display: 'inline-flex' } }, icon('refresh', 15)),
                      ),
                      t('page.refresh'),
                    )
                  : null,
              ),
              view === 'settings' && confirmLeave
                ? h(
                    'div',
                    { className: 'adx-leave-confirm', role: 'alert' },
                    h('span', { className: 'adx-leave-confirm-text' }, t('settings.discardTitle')),
                    h(
                      'button',
                      { type: 'button', className: 'adx-btn adx-btn--outline', onClick: leaveSettings },
                      t('settings.discard'),
                    ),
                    h(
                      'button',
                      { type: 'button', className: 'adx-btn adx-btn--primary', onClick: keepEditing },
                      t('settings.keepEditing'),
                    ),
                  )
                : null,
            ),
            view === 'settings'
              ? h(SettingsView, {
                  t,
                  store,
                  state,
                  onBack: closeSettings,
                  onSaved: afterSave,
                  dirtyRef: settingsDirtyRef,
                  onClean: keepEditing,
                })
              : h(
                  'div',
                  null,
                  data !== null && sourcesAuto && !hostError
                    ? h(
                        'div',
                        { className: 'adx-auto' },
                        h('span', null, t('page.orgAuto', { list: sourceLabels.join(', ') })),
                        h('button', { type: 'button', className: 'adx-link', onClick: openSettings }, t('page.orgAutoAction')),
                      )
                    : null,
                  data === null
                    ? null
                    : h(
                        'div',
                        { className: 'adx-filters', role: 'group', 'aria-label': t('page.filterAll') },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'adx-chip',
                            'aria-pressed': activeFilter === 'all' ? 'true' : 'false',
                            onClick: () => store.set({ filter: 'all' }),
                          },
                          t('page.filterAll'),
                          h('span', { className: 'adx-chip-count' }, String(allCount)),
                        ),
                        ['reviews', ...OTHER_SECTIONS].map(filterChip),
                        snoozedCount > 0 || snoozedView
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'adx-chip adx-chip--snoozed',
                                'aria-pressed': snoozedView ? 'true' : 'false',
                                title: t('snooze.chip'),
                                onClick: toggleSnoozedView,
                              },
                              icon('snooze', 13),
                              t('snooze.chip'),
                              h('span', { className: 'adx-chip-count' }, String(snoozedCount)),
                            )
                          : null,
                      ),
                  reviewsView
                    ? h('div', { className: 'adx-filters', role: 'group', 'aria-label': t('section.reviews') }, REVIEW_SECTIONS.map(filterChip))
                    : null,
                  data !== null && showSources
                    ? h(
                        'div',
                        { className: 'adx-filters adx-filters--sources', role: 'group', 'aria-label': t('filter.allSources') },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'adx-chip',
                            'aria-pressed': activeSource === 'all' ? 'true' : 'false',
                            onClick: () => store.set({ sourceFilter: 'all' }),
                          },
                          t('filter.allSources'),
                        ),
                        sources.map((source) => {
                          const key = sourceKey(source)
                          return h(
                            'button',
                            {
                              key,
                              type: 'button',
                              className: 'adx-chip',
                              'aria-pressed': activeSource === key ? 'true' : 'false',
                              onClick: () => store.set({ sourceFilter: activeSource === key ? 'all' : key }),
                            },
                            sourceLabel(source),
                          )
                        }),
                      )
                    : null,
                  data === null
                    ? null
                    : h(
                        'div',
                        { className: 'adx-search-row' },
                        h(
                        'div',
                        { className: 'adx-search', role: 'search' },
                        icon('search', 14),
                        h('input', {
                          type: 'search',
                          value: search,
                          placeholder: t('page.search'),
                          'aria-label': t('page.search'),
                          onChange: (event) => setSearch(event.target.value),
                        }),
                        search !== ''
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'adx-icon-btn adx-search-clear',
                                title: t('page.searchClear'),
                                'aria-label': t('page.searchClear'),
                                onClick: () => setSearch(''),
                              },
                              icon('close', 14),
                            )
                          : null,
                      ),
                        // Select mode for bulk actions; hidden while the view has no rows.
                        visibleCount > 0 || selectMode
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'adx-btn adx-btn--outline adx-select-toggle',
                                'aria-pressed': selectMode ? 'true' : 'false',
                                onClick: selectMode ? exitSelect : enterSelect,
                              },
                              t('select.enter'),
                            )
                          : null,
                      ),
                  (status === 'error' && data === null) || hostError
                    ? h(Notice, {
                        tone: 'error',
                        title: forgeText(t, 'page.error', hostError ? forges : null),
                        detail: hostError
                          ? [errorPayload && errorPayload.message, hint].filter(Boolean).join(' — ')
                          : [errorText, hint].filter(Boolean).join(' — '),
                        actionLabel: unauth || unavailable ? t('settings.githubLogin') : t('page.retry'),
                        onAction:
                          unauth || unavailable
                            ? () =>
                                void store.loginGithub().then((payload) => {
                                  if (payload !== null && payload !== undefined) {
                                    if (payload.already === true) void store.load(true)
                                    else store.showToast(t('settings.githubWaiting'), 'ok')
                                  }
                                }).catch((error) =>
                                  store.showToast(
                                    t('settings.githubLoginFailed', {
                                      message: String((error && error.message) || error),
                                    }),
                                    'warning',
                                  ),
                                )
                            : () => void store.load(true),
                      })
                    : null,
                  state.status === 'error' && data !== null && data.status !== 'stale'
                    ? h(Notice, {
                        tone: 'warning',
                        title: t('page.stale', { time: updated }),
                        detail: state.error || '',
                        actionLabel: t('page.retry'),
                        onAction: () => void store.load(true),
                      })
                    : null,
                  state.saveError !== null
                    ? h(Notice, {
                        tone: 'warning',
                        title: t('settings.saveErrorTitle'),
                        detail: t('settings.saveErrorDetail', {
                          message: String(state.saveError.message || state.saveError),
                        }),
                        actionLabel: t('page.settings'),
                        onAction: openSettings,
                      })
                    : null,
                  data && data.status === 'stale'
                    ? h(Notice, {
                        tone: 'warning',
                        title: t('page.stale', { time: updated }),
                        detail: staleDetail(data),
                        actionLabel: t('page.retry'),
                        onAction: () => void store.load(true),
                      })
                    : null,
                  data && data.status === 'partial'
                    ? h(ProblemsNotice, { t, warnings: data.warnings || [], sources: data.sources, forges: data.meta && data.meta.forges })
                    : null,
                  data && (data.status === 'ok' || data.status === 'partial')
                    ? h(LimitsNotice, { t, warnings: data.warnings || [], sources: data.sources, forges: data.meta && data.meta.forges })
                    : null,
                  loading ? h(Skeleton, { t }) : null,
                  showEmpty
                    ? h(
                        'div',
                        { className: 'adx-empty', role: 'status' },
                        h('span', { className: 'adx-empty-glyph' }, icon(filtered ? 'search' : 'check', 24, 1.4)),
                        h('h3', { className: 'adx-empty-title' }, filtered ? t('page.filtered') : t('page.empty')),
                        h('p', null, filtered ? t('page.filteredHint') : t('page.emptyHint')),
                        filtered
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'adx-btn adx-btn--outline adx-empty-action',
                                onClick: () => {
                                  setSearch('')
                                  store.set({ filter: 'all', sourceFilter: 'all' })
                                },
                              },
                              t('page.reset'),
                            )
                          : null,
                      )
                    : null,
                  visible.map((section) =>
                    h(Section, {
                      key: section.id,
                      section,
                      tone: sectionTone(section.id),
                      t,
                      store,
                      collapsed: state.collapsed[section.id] === true,
                      copiedId: state.copied,
                      openMenu: state.openMenu,
                      sourceNames,
                      forgeLabels,
                      config: state.config,
                      now,
                      snoozed,
                      snoozedView,
                      selected,
                      selectionAnchor: state.selectionAnchor,
                      selectMode,
                    }),
                  ),
                  selectMode
                    ? h(SelectionBar, {
                        t,
                        store,
                        items: selectedItems,
                        allItems: visibleItems,
                        snoozedView,
                        menuOpen: state.openMenu === 'snooze:selection',
                        onDone: exitSelect,
                      })
                    : null,
                  h(
                    'footer',
                    { className: 'adx-foot' },
                    forgeText(t, 'page.footer', forges, { sec: pollSeconds }) + footerRate,
                  ),
                ),
          ),
        ),
        state.toast
          ? h(
              'div',
              { className: 'adx-toast', 'data-tone': state.toast.tone || 'ok', role: 'status' },
              h('span', { className: 'adx-toast-text' }, state.toast.text),
              state.toast.action
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'adx-toast-action',
                      onClick: () => {
                        state.toast.action.run()
                        store.dismissToast()
                      },
                    },
                    state.toast.action.label,
                  )
                : null,
            )
          : null,
      )
    }

    function PanelIcon(props) {
      const store = props.store || runtime.store
      const state = useStore(store)
      const sections = state.data && state.data.sections
      // Timed snoozes end with the clock: the minute is part of the memo key.
      const minute = Math.floor(Date.now() / 60_000)
      const total = useMemo(() => attentionSummary(sections, state.snoozed).total, [sections, state.snoozed, minute])
      const edge = typeof props.size === 'number' ? props.size : 18
      // No hint here: DSH renders this slot inside its own panel button
      // (verified in the DSH sidebar: PanelRow), which carries the slot label
      // as aria-label, shows its own Tooltip when the sidebar is collapsed, and
      // wraps this icon in an aria-hidden span. A title would add a second
      // tooltip and a hidden label would never be read; the header count
      // carries the explanation.
      return h(
        'span',
        { className: 'adx-icon-wrap' },
        triageMark(edge),
        total > 0
          ? h('span', { className: 'adx-badge', 'aria-hidden': 'true' }, total > 99 ? '99+' : String(total))
          : null,
      )
    }

    /* ------------------------------------------------------------------ apply */

    function apply(ctx) {
      const store = createStore()
      runtime.store = store
      // The DSH target needs the Workspace UI service. It is registered by
      // another client plugin that can apply after this one, so a one-time
      // ctx.get() at apply often returned undefined and the target never
      // appeared. Track it through ctx.inject instead (as DSH's own client
      // plugins do), keeping the immediate read for a service that is already
      // there and as the fallback where ctx.inject is unavailable.
      const adoptWorkspace = (service) =>
        service !== null && service !== undefined && typeof service.startSession === 'function' ? service : null
      runtime.uiWorkspace = (() => {
        try {
          return adoptWorkspace(typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : null)
        } catch {
          return null
        }
      })()
      if (typeof ctx.inject === 'function') {
        ctx.inject(['uiWorkspace'], (scope) => {
          runtime.uiWorkspace = adoptWorkspace(scope.uiWorkspace)
          store.set({ dshAvailable: runtime.uiWorkspace !== null })
          const release = () => {
            runtime.uiWorkspace = null
            store.set({ dshAvailable: false })
          }
          if (typeof scope.effect === 'function') scope.effect(() => release, 'triage-desk: uiWorkspace')
        })
      }
      const t = ctx.locale.bind(NS)

      ctx.effect(() => () => store.dispose(), 'triage-desk: store cleanup')

      ctx.effect(() => {
        const en = ctx.locale.register(NS, 'en', EN)
        const zh = ctx.locale.register(NS, 'zh', ZH)
        return () => {
          en()
          zh()
        }
      }, 'triage-desk: dictionaries')

      ctx.slots.inject('main', () =>
        ctx.slots.register(
          {
            name: 'main',
            key: PANEL_ID,
            locale: NS,
            inject: () => ({ store }),
          },
          Page,
        ),
      )

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 15,
            locale: NS,
            label: () => t('panel.label'),
            inject: () => ({ store }),
          },
          PanelIcon,
        ),
      )
    }

    return {
      name: 'triage-desk',
      inject: ['slots', 'locale'],
      apply,
    }
  },
})
