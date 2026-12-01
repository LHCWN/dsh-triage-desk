/**
 * Triage Desk — one read of GitHub: the viewer and its sources, then the
 * query phases round-robin across sources, the pull-level ladder and source
 * degradation, and the quota gate. Returns a `ForgeResult` (see
 * `../contract.js`); it reaches GitHub only through the injected transport
 * and reads the time only from the injected clock.
 */

import { NEW_ISSUE_WINDOW_DAYS, peopleOf } from '../../classify.js'
import { ForgeError } from '../contract.js'
import { branchFacts, countMentionTruncated, countTruncated, issueFact, mentionFact, nodesOf, pullFact } from './facts.js'
import { ghGraphql, isGraphqlRateLimit } from './gh.js'
import {
  BRANCH_SCAN_QUERY,
  BRANCH_SCAN_REPO_QUERY,
  CONTRIBUTED_REPOS_QUERY,
  ISSUE_SEARCH_QUERY,
  PULL_SEARCH_PAGE_QUERY,
  PULL_SEARCH_QUERY,
  VIEWER_QUERY,
} from './queries.js'
import { MAX_ORGS } from './settings.js'
import { parseSlug } from './slug.js'

// Pull requests are discovered by search. GitHub ends a GraphQL request after
// about 10 s of server time and answers HTTP 502/504 or an empty body; on
// org:llvm (12,000+ open PRs, bot comments with full diffs) the combined
// search of level 0 passes that limit. Each level is lighter than the last: a
// source steps down one level when a search still times out after its retry
// (or is too large) and keeps the level for the life of its adapter
// (`profiles`). Level 0 is one combined query of
// the three searches; levels 1 and 2 run each search as its own query, with
// smaller pages and, at level 2, smaller comment windows. `maxPages` bounds
// the pages read per search alias and source.
const PULL_LEVELS = [
  { combined: true, pageSize: 25, maxPages: 4, comments: 30, threads: 10, threadComments: 5 },
  { combined: false, pageSize: 10, maxPages: 5, comments: 30, threads: 10, threadComments: 5 },
  { combined: false, pageSize: 5, maxPages: 5, comments: 15, threads: 5, threadComments: 3 },
]
const MAX_PULL_PAGES = Math.max(...PULL_LEVELS.map((level) => level.maxPages))
// Branch CI reads repositories without pull requests: 100 per page (about 2
// points each), newest pushed first, at most 3 pages (300) per source.
const REPO_PAGE_SIZE = 100
const MAX_REPO_PAGES = 3
// A large source's branch CI reads at most this many repositories the viewer
// works in, one query each (see BRANCH_SCAN_REPO_QUERY).
const MAX_CONTRIBUTED_REPOS = 10
// Stop starting new queries when GitHub reports this little quota left (or a
// rate limit). There is no per-refresh point budget: a normal refresh costs
// roughly 20 points per source (see the query comments), so every source and
// search gets its turn instead of the first large source using the budget.
const MIN_RATE_REMAINING = 100
// A source with more new unassigned issues in that window is too busy for the
// list to be triage material (org:llvm: about 1,300), so it lists none and
// gets the narrow branch scan for that build.
const LARGE_NEW_ISSUES = 500

/** `n` with its noun, for English warning messages. */
const counted = (n, one, many) => `${n} ${n === 1 ? one : many}`

/**
 * A coverage limit: the snapshot is complete within a stated bound (fewer pull
 * requests, a narrower branch scan, a hidden list), not missing data that
 * failed to load. Limits do not make the snapshot partial; the panel shows
 * them in their own notice, rendered from `code` and `params`. `source` is the
 * source login, or null for a limit of the whole refresh.
 */
function limitWarning(code, source, params, message) {
  return { code, kind: 'limit', source, params, message }
}

/** `values` without later entries that equal an earlier one ignoring case, in order. */
function uniqueIgnoringCase(values) {
  const seen = new Set()
  return values.filter((value) => {
    const key = value.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Read GitHub. Throws a ForgeError on environment failures; section-level
 * failures are collected as warnings so one bad query does not blank the page.
 * `profiles` maps a source key to what earlier reads learned about that
 * source (`level`: its pull level, `large`); the adapter keeps one Map for
 * its lifetime, so a GitHub settings change (a new adapter) starts over.
 * `signal` cancels the read's gh calls.
 */
export async function scanGithub({ settings, transport, clock, profiles, signal }) {
  const gh = { transport, settings, clock }
  const warnings = []
  const truncated = { reviews: 0, comments: 0, botComments: 0, mentionBotComments: 0, threads: 0, search: 0 }
  const meta = { calls: [], rateLimit: null }

  const viewerResult = await ghGraphql(gh, VIEWER_QUERY, {}, { signal })
  recordRateLimit(meta, viewerResult.data, 'ViewerSources')
  for (const error of viewerResult.errors) {
    const detail = String((error && error.message) || 'GraphQL partial error')
    warnings.push({ code: 'graphql-viewer', message: detail, params: { detail } })
  }
  const viewerNode = viewerResult.data.viewer || {}
  const viewerLogin = viewerNode.login || ''
  if (viewerLogin === '') throw new ForgeError('unauthenticated', 'gh did not return a signed-in viewer')

  const memberOrgs = []
  const organizations = (viewerNode.organizations && viewerNode.organizations.nodes) || []
  for (const organization of organizations) {
    if (organization === null || organization === undefined || typeof organization.login !== 'string') continue
    memberOrgs.push(organization.login)
  }

  // Configured organizations win; auto-detection shares their quota bound.
  // Ask for one extra membership so truncation is explicit even at the limit.
  const selectedOrgs = settings.orgs.length > 0 ? settings.orgs : memberOrgs
  const uniqueOrgs = uniqueIgnoringCase(selectedOrgs)
  const orgLogins = uniqueOrgs.slice(0, MAX_ORGS)
  if (uniqueOrgs.length > MAX_ORGS ||
      (settings.orgs.length === 0 && viewerNode.organizations?.pageInfo?.hasNextPage)) {
    warnings.push(limitWarning('orgs-truncated', null, { max: MAX_ORGS },
      `Only the first ${MAX_ORGS} organizations are scanned; choose which ones in Settings.`))
  }
  const sources = []
  if (settings.includePersonal) {
    sources.push({ kind: 'user', login: viewerLogin, label: viewerLogin })
  }
  for (const login of orgLogins) {
    if (!sources.some((source) => source.kind === 'org' && source.login === login)) {
      sources.push({ kind: 'org', login, label: login })
    }
  }
  if (sources.length === 0) {
    throw new ForgeError('no-sources', 'no sources are enabled; add an organization or enable personal repositories')
  }

  // GraphQL names a GitHub App's bot without the `[bot]` its web pages and
  // REST API add (`github-actions`, not `github-actions[bot]`), so an alias
  // copied from a page still matches its comments.
  const meLogins = new Set([viewerLogin, ...settings.meLogins.map((login) => login.replace(/\[bot\]$/i, ''))].filter(Boolean))
  // The classifier applies `humanLogins`; here a bots-only comment window never counts theirs or mine.
  const people = peopleOf(settings.humanLogins)
  const notBots = { has: (login) => meLogins.has(login) || people.has(login) }
  const issueCutoff = new Date(clock.now() - NEW_ISSUE_WINDOW_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10)

  const sourceSummaries = []
  const sourceFacts = []
  let firstScanError = null
  let quotaExhausted = viewerResult.errors.some(isGraphqlRateLimit)

  // Gate for every query after ViewerSources. Returns false once GitHub has
  // reported a rate limit or the remaining quota reached MIN_RATE_REMAINING,
  // and records the `scan-budget` warning the first time it says no. It also
  // says no once `signal` aborted (the host's deadline, which reports it), so
  // the read returns what it has.
  const aborted = () => signal !== undefined && signal !== null && signal.aborted
  const canStartQuery = () => {
    if (aborted()) return false
    // `remaining`: the points left, null when GitHub reported a rate limit.
    let reason = null
    let remaining = null
    if (quotaExhausted) {
      reason = 'GitHub reported a rate limit; remaining pages, sources and searches were skipped.'
    } else if (meta.rateLimit !== null && meta.rateLimit.remaining <= MIN_RATE_REMAINING) {
      remaining = meta.rateLimit.remaining
      reason = `Scan stopped to protect API quota (${remaining} points remaining); some sources, searches or repositories were not scanned.`
    }
    if (reason === null) return true
    if (!warnings.some((warning) => warning.code === 'scan-budget')) warnings.push({ code: 'scan-budget', message: reason, params: { remaining } })
    return false
  }

  const sourceName = (source) => `${source.kind}:${source.login}`
  const errorText = (error) => (error instanceof Error ? error.message : String(error))

  // One GraphQL request for a source. Partial errors become warnings; a
  // rate-limit error (partial or thrown) stops the remaining queries.
  const runQuery = async (state, text, variables, call, warningCode) => {
    try {
      const result = await ghGraphql(gh, text, variables, { signal })
      recordRateLimit(meta, result.data, `${call}:${sourceName(state.source)}`)
      if (result.errors.some(isGraphqlRateLimit)) quotaExhausted = true
      for (const error of result.errors) {
        const detail = String((error && error.message) || 'GraphQL partial error')
        warnings.push({ code: warningCode, message: `${sourceName(state.source)}: ${detail}`, params: { login: state.source.login, detail } })
      }
      return result.data
    } catch (error) {
      if (error instanceof ForgeError && error.code === 'rate-limit') {
        quotaExhausted = true
        // GitHub's error names no reset time; the last reported one is it.
        if (error.retryAt === null && meta.rateLimit !== null) error.retryAt = meta.rateLimit.resetAt
      }
      throw error
    }
  }
  // A query that fails once the read was aborted failed because of the abort
  // (gh was killed): the host reports the deadline, so it is no source failure.
  // `step` says what failed, for the panel's text: `{ step: 'pulls' |
  // 'pull-page', search? }` (a search alias), `{ step: 'contributions' }` or
  // `{ step: 'branches', repo? }`.
  const sourceUnavailable = (state, what, error, step) => {
    if (aborted()) return
    const detail = errorText(error)
    warnings.push({ code: 'source-unavailable', message: `${sourceName(state.source)}: ${what} failed: ${detail}`, params: { login: state.source.login, ...step, detail } })
  }

  // Pull requests are discovered per source by search, not by reading every
  // repository: GitHub's `review-requested:` also matches requests to teams
  // the viewer belongs to, `reviewed-by:` finds re-review candidates, and
  // `author:` covers merge/respond/CI. The searches use the signed-in viewer
  // only. Extra `meLogins` still classify ownership, requests and activity on
  // the PRs found, but are not searched themselves: every login would add
  // three more nested searches per source, and that quota is the reason this
  // layer moved to search.
  const PULL_SEARCHES = [
    { alias: 'reviewRequested', label: 'review requests', qualifier: `review-requested:${viewerLogin}` },
    { alias: 'reviewedBy', label: 'reviewed by you', qualifier: `reviewed-by:${viewerLogin}` },
    { alias: 'authored', label: 'authored by you', qualifier: `author:${viewerLogin}` },
  ]
  const prefixOf = (source) => (source.kind === 'org' ? `org:${source.login}` : `user:${source.login}`)
  const pullQuery = (source, search) =>
    `${prefixOf(source)} is:pr is:open archived:false ${search.qualifier} sort:updated-desc`

  const levelOf = (state) => PULL_LEVELS[state.profile.level]
  // Any query of the source succeeded, so its results are shown.
  const reached = (state) => state.scanned || state.issueData !== null
  // The most pull requests one search reads at a level, over all its pages.
  const pullBound = (level) => level.pageSize * level.maxPages
  // GitHub could not serve the request at this size: it timed out (after the
  // retry) or the response passed GH_MAX_BYTES. A smaller request may pass.
  const isOverload = (error) => error instanceof ForgeError && (error.reason === 'gateway-timeout' || error.reason === 'too-large')
  // An overloaded source stays large for the life of its profile.
  const markLarge = (state) => {
    state.profile.large = true
  }
  // A large source hides its new unassigned issues and gets the narrow branch
  // scan: overloaded once (sticky), or busy in this build's issue search.
  const isLarge = (state) => state.profile.large || state.busy
  const profileOf = (source) => {
    const key = sourceName(source).toLowerCase()
    if (!profiles.has(key)) profiles.set(key, { level: 0, large: false })
    return profiles.get(key)
  }
  const states = sources.map((source) => ({
    source,
    profile: profileOf(source),
    // A pull request search succeeded (the inbox guard below).
    scanned: false,
    // This build ran the source's pull searches (quota may stop it earlier).
    pullsTried: false,
    // More new unassigned issues in this build than LARGE_NEW_ISSUES.
    busy: false,
    teams: settings.teams,
    issueData: null,
    pulls: new Map(),
    pullPages: [],
    repos: [],
    seenRepos: new Set(),
    repoCursors: new Set(),
    repoAfter: null,
    repoTotal: 0,
    repoNext: true,
    repoMore: false,
    repoPages: 0,
  }))

  const pullsTruncated = (state, search, connection, read) => {
    const total = connection && typeof connection.issueCount === 'number' ? connection.issueCount : null
    const login = state.source.login
    warnings.push(limitWarning('prs-truncated', login, { list: search.alias, read, total },
      `${login}: ${search.label}, showing the ${read} most recently updated of ${total === null ? 'more' : total} open pull requests`))
  }

  // Adds one search page to the source and queues the next page while the
  // per-alias page bound allows; a repeated cursor ends the alias.
  const collectPulls = (state, search, connection, page) => {
    if (!connection) return
    const entry = state.pullPages.find((pending) => pending.search === search) || null
    const cursors = entry === null ? new Set() : entry.cursors
    let read = entry === null ? 0 : entry.read
    for (const pr of connection.nodes || []) {
      const repoName = pr && pr.repository && pr.repository.nameWithOwner
      if (typeof repoName !== 'string' || typeof pr.number !== 'number') continue
      read += 1
      const key = `${repoName}#${pr.number}`
      const known = state.pulls.get(key)
      if (known) known.found.add(search.alias)
      else state.pulls.set(key, { pr, repoName, found: new Set([search.alias]) })
    }
    const cursor = connection.pageInfo && connection.pageInfo.endCursor
    const more = Boolean(connection.pageInfo && connection.pageInfo.hasNextPage)
    const level = levelOf(state)
    const next = more && typeof cursor === 'string' && cursor !== '' && !cursors.has(cursor) &&
      page < level.maxPages && read < pullBound(level)
    if (more && !next) pullsTruncated(state, search, connection, read)
    if (next) cursors.add(cursor)
    const pending = { search, cursors, read, after: next ? cursor : null, page, connection }
    state.pullPages = state.pullPages.filter((other) => other.search !== search).concat([pending])
  }

  const windowsOf = (level) => ({
    commentWindow: level.comments,
    threadWindow: level.threads,
    threadCommentWindow: level.threadComments,
  })
  // An overload moves the source one pull level down, and a source that
  // needed a lighter level is large; false when the error is something else
  // or the source is already at the lightest level.
  const stepDown = (state, error) => {
    if (aborted() || !isOverload(error) || state.profile.level === PULL_LEVELS.length - 1) return false
    state.profile.level += 1
    markLarge(state)
    return true
  }
  // One page of one search alias at the source's current level, stepping down
  // on overloads; `read` is what the alias already holds, so the page is cut
  // to the level's bound (null once it is reached). `withTeams` also reads
  // the viewer's teams in the source, once per source on a split level.
  const searchPage = async (state, search, after, read, withTeams = false) => {
    for (;;) {
      const level = levelOf(state)
      const pageSize = Math.min(level.pageSize, pullBound(level) - read)
      if (pageSize <= 0) return null
      try {
        const data = await runQuery(
          state,
          PULL_SEARCH_PAGE_QUERY,
          {
            q: pullQuery(state.source, search),
            pageSize,
            ...windowsOf(level),
            ...(after ? { after } : {}),
            login: state.source.login,
            viewerLogin,
            withTeams,
          },
          `search-page:${search.alias}`,
          'graphql-search',
        )
        if (withTeams) readTeams(state, data.owner)
        return data.results || null
      } catch (error) {
        if (!stepDown(state, error)) throw error
      }
    }
  }
  const readTeams = (state, owner) => {
    const orgTeams = owner && owner.teams && Array.isArray(owner.teams.nodes)
      ? owner.teams.nodes.map((team) => team && team.slug).filter(Boolean)
      : []
    if (orgTeams.length > 0) state.teams = orgTeams
  }
  const pullSearchFailed = (state, what, error, step) => {
    if (aborted()) return
    if (firstScanError === null) firstScanError = error
    sourceUnavailable(state, what, error, step)
  }

  // 1. Pull request discovery and issue searches for every source before any
  //    follow-up page, so a large source cannot use up the quota floor before
  //    the others are seen. A failed search loses only its own results: the
  //    other searches, issues and branch CI of the source still run.
  for (const state of states) {
    if (!canStartQuery()) break
    const { source } = state
    state.pullsTried = true
    const level = levelOf(state)
    if (level.combined) {
      const pullVariables = { login: source.login, viewerLogin, pullPageSize: level.pageSize, ...windowsOf(level) }
      for (const search of PULL_SEARCHES) pullVariables[`${search.alias}Q`] = pullQuery(source, search)
      try {
        const data = await runQuery(state, PULL_SEARCH_QUERY, pullVariables, 'pulls', 'graphql-search')
        state.scanned = true
        readTeams(state, data.owner)
        for (const search of PULL_SEARCHES) collectPulls(state, search, data[search.alias], 1)
      } catch (error) {
        if (!stepDown(state, error)) pullSearchFailed(state, 'pull request search', error, { step: 'pulls' })
      }
    }
    // Split levels read each search on its own; the first one that succeeds
    // also reads team membership. Re-read the level: an overload above may
    // have stepped the source down.
    if (!levelOf(state).combined) {
      for (const search of PULL_SEARCHES) {
        if (!canStartQuery()) break
        try {
          const results = await searchPage(state, search, null, 0, !state.scanned)
          state.scanned = true
          collectPulls(state, search, results, 1)
        } catch (error) {
          pullSearchFailed(state, `pull request search (${search.label})`, error, { step: 'pulls', search: search.alias })
        }
      }
    }

    if (!canStartQuery()) break
    const prefix = prefixOf(source)
    try {
      state.issueData = await runQuery(
        state,
        ISSUE_SEARCH_QUERY,
        {
          assignedQ: `${prefix} is:issue is:open assignee:${viewerLogin} sort:updated-desc`,
          newIssuesQ: `${prefix} is:issue is:open no:assignee created:>${issueCutoff} sort:created-desc`,
          mentionsQ: `${prefix} is:open mentions:${viewerLogin} sort:updated-desc`,
        },
        'issues',
        'graphql-search',
      )
      // A source this busy is large for this build only: the list would be
      // a firehose, not triage material.
      const newIssues = state.issueData && state.issueData.newIssues
      state.busy = Boolean(newIssues && typeof newIssues.issueCount === 'number' && newIssues.issueCount > LARGE_NEW_ISSUES)
    } catch (error) {
      const detail = errorText(error)
      if (!aborted()) warnings.push({ code: 'search-unavailable', message: `${source.login}: issue search failed: ${detail}`, params: { login: source.login, detail } })
    }
  }

  // 2. Follow-up pull search pages, one round across all sources at a time.
  for (let page = 2; page <= MAX_PULL_PAGES; page += 1) {
    for (const state of states) {
      for (const pending of state.pullPages) {
        if (pending.after === null || pending.page !== page - 1) continue
        const after = pending.after
        pending.after = null
        if (!canStartQuery()) {
          pullsTruncated(state, pending.search, pending.connection, pending.read)
          continue
        }
        try {
          const results = await searchPage(state, pending.search, after, pending.read)
          if (results) collectPulls(state, pending.search, results, page)
          else pullsTruncated(state, pending.search, pending.connection, pending.read)
        } catch (error) {
          sourceUnavailable(state, `pull request search page (${pending.search.label})`, error, { step: 'pull-page', search: pending.search.alias })
          pullsTruncated(state, pending.search, pending.connection, pending.read)
        }
      }
    }
  }

  for (const state of states) {
    if (state.profile.level === 0 || !state.pullsTried) continue
    const level = levelOf(state)
    const login = state.source.login
    warnings.push(limitWarning('source-degraded', login, { max: pullBound(level) },
      `${login}: too large for GitHub to search in full; each pull request list shows the ${pullBound(level)} most recently updated`))
  }

  // The repositories the viewer contributed to in the last year, read once
  // per build and only when a large source needs them; a failure is kept too,
  // so a second large source does not repeat it. The repositories of the
  // viewer's own pull requests found in the source come first: they are where
  // the viewer is working now, contributed in GitHub's sense or not.
  let contributions = null
  const contributedReposOf = async (state) => {
    if (contributions === null) {
      try {
        const data = await runQuery(state, CONTRIBUTED_REPOS_QUERY, {}, 'contributions', 'graphql-source')
        const collection = (data.viewer && data.viewer.contributionsCollection) || {}
        const names = [
          ...(collection.commitContributionsByRepository || []),
          ...(collection.pullRequestContributionsByRepository || []),
        ].map((entry) => entry && entry.repository && entry.repository.nameWithOwner).filter((name) => typeof name === 'string')
        contributions = { names }
      } catch (error) {
        contributions = { error }
      }
    }
    const authored = [...state.pulls.values()]
      .filter((entry) => entry.found.has('authored'))
      .map((entry) => entry.repoName)
    const owner = state.source.login.toLowerCase()
    const names = uniqueIgnoringCase([...authored, ...(contributions.names || [])])
      .filter((name) => parseSlug(name)?.owner.toLowerCase() === owner)
    return { names, error: contributions.error || null }
  }
  // Adds a repository once. `replace`: a narrowed read (branches named for
  // the viewer) supersedes what an organization page read for it before the
  // scan was narrowed (its first 100 branches, which rarely include them).
  const addRepo = (state, repo, replace = false) => {
    if (!repo || typeof repo.nameWithOwner !== 'string') return
    if (state.seenRepos.has(repo.nameWithOwner)) {
      if (replace) state.repos = state.repos.map((known) => (known.nameWithOwner === repo.nameWithOwner ? repo : known))
      return
    }
    state.seenRepos.add(repo.nameWithOwner)
    state.repos.push(repo)
  }
  // Branch CI of a large source: see BRANCH_SCAN_REPO_QUERY.
  const narrowBranchScan = async (state) => {
    state.repoNext = false
    // Without contributions, the repositories of the viewer's own pull
    // requests are still scanned.
    const { names: contributed, error } = await contributedReposOf(state)
    if (error !== null) sourceUnavailable(state, 'branch scan (your contributed repositories)', error, { step: 'contributions' })
    const names = contributed.slice(0, MAX_CONTRIBUTED_REPOS)
    let scanned = 0
    for (const name of names) {
      if (!canStartQuery()) break
      const { owner, name: repoName } = parseSlug(name)
      try {
        const data = await runQuery(
          state,
          BRANCH_SCAN_REPO_QUERY,
          { owner, name: repoName, branchQuery: viewerLogin },
          'branches-repo',
          'graphql-source',
        )
        addRepo(state, data.repository, true)
        scanned += 1
      } catch (error) {
        sourceUnavailable(state, `branch scan (${name})`, error, { step: 'branches', repo: name })
      }
    }
    const login = state.source.login
    const repos = scanned < contributed.length
      ? `${scanned} of the ${counted(contributed.length, 'repository', 'repositories')}`
      : `the ${counted(scanned, 'repository', 'repositories')}`
    warnings.push(limitWarning('branch-scan-narrowed', login, { login: viewerLogin, scanned, total: contributed.length },
      `${login}: branch CI checks only branches with "${viewerLogin}" in their name, in ${repos} you work in`))
  }

  // 3. Branch CI scan: repositories only, one page per source per round. A
  //    large source, or one whose scan GitHub times out, is scanned narrowly.
  for (let page = 0; page < MAX_REPO_PAGES; page += 1) {
    for (const state of states) {
      if (!reached(state) || !state.repoNext) continue
      if (!canStartQuery()) break
      if (isLarge(state)) {
        await narrowBranchScan(state)
        continue
      }
      try {
        const data = await runQuery(
          state,
          BRANCH_SCAN_QUERY,
          { login: state.source.login, pageSize: REPO_PAGE_SIZE, ...(state.repoAfter ? { after: state.repoAfter } : {}) },
          'branches',
          'graphql-source',
        )
        const owner = data.repositoryOwner
        if (!owner || !owner.repositories) {
          warnings.push({ code: 'source-empty', message: `${sourceName(state.source)}: no repositories were returned`, params: { login: state.source.login } })
          state.repoNext = false
          continue
        }
        const connection = owner.repositories
        state.repoPages += 1
        state.repoTotal = Math.max(state.repoTotal, connection.totalCount || 0)
        // Pushes can reorder the connection between pages; skip duplicates.
        for (const repo of connection.nodes || []) addRepo(state, repo)
        state.repoMore = Boolean(connection.pageInfo && connection.pageInfo.hasNextPage)
        const cursor = connection.pageInfo && connection.pageInfo.endCursor
        // A missing or repeated cursor ends this source's scan.
        state.repoNext = state.repoMore && typeof cursor === 'string' && cursor !== '' && !state.repoCursors.has(cursor)
        if (state.repoNext) {
          state.repoCursors.add(cursor)
          state.repoAfter = cursor
        }
      } catch (error) {
        if (isOverload(error) && !aborted()) {
          markLarge(state)
          await narrowBranchScan(state)
        } else {
          sourceUnavailable(state, 'branch scan', error, { step: 'branches' })
          state.repoNext = false
        }
      }
    }
  }

  const scannedSources = states.filter((state) => state.scanned).length
  // A source counts as scanned once its pull request discovery succeeded;
  // branch CI alone is not an inbox. When no source could be scanned (quota
  // exhausted after the cheap viewer query, a network drop, a reload), an
  // empty "nothing needs you" snapshot would be a lie and would be cached over
  // the last good one. Throw instead, so the caller serves the previous
  // snapshot as stale, or reports the error.
  if (scannedSources === 0 && firstScanError !== null) {
    if (firstScanError instanceof ForgeError) throw firstScanError
    throw new ForgeError('server', errorText(firstScanError), { reason: 'failed' })
  }

  if (scannedSources === 0 && warnings.some((warning) => warning.code === 'scan-budget')) {
    throw new ForgeError('rate-limit', 'API quota is too low to scan any source; try again after the quota resets',
      { retryAt: meta.rateLimit === null ? null : meta.rateLimit.resetAt })
  }

  if (scannedSources === 0) {
    throw new ForgeError('server', 'No source could be scanned; pull request search data was unavailable', { reason: 'source-unavailable' })
  }

  for (const state of states) {
    if (!reached(state)) continue
    const { source } = state
    // A large source's branch scan is narrowed (it never pages repositories
    // after it is large), so repository coverage does not apply to it.
    if (!isLarge(state) && state.repoPages > 0 && (state.repoTotal > state.repos.length || state.repoMore)) {
      warnings.push(limitWarning('repos-truncated', source.login, { scanned: state.repos.length, total: state.repoTotal },
        `${source.login}: branch CI checks the ${state.repos.length} most recently pushed of ${state.repoTotal} repositories`))
    }
    // `large`: read in the lighter mode (see isLarge); the panel names it.
    sourceSummaries.push({ kind: source.kind, login: source.login, label: source.label, repos: state.repos.length, large: isLarge(state) })
    // A large source lists no new unassigned issues. The warning says so only
    // when the list would have shown some: issues in repositories the viewer
    // maintains (the classifier lists no others: `viewerMaintains` in classify.js).
    const newIssues = state.issueData && state.issueData.newIssues
    if (isLarge(state) && newIssues) {
      const triageable = (newIssues.nodes || []).some((node) => node && node.repository &&
        (node.repository.viewerPermission === 'ADMIN' || node.repository.viewerPermission === 'MAINTAIN'))
      if (triageable) {
        const count = typeof newIssues.issueCount === 'number' ? newIssues.issueCount : newIssues.nodes.length
        warnings.push(limitWarning('new-issues-skipped', source.login, { count, days: NEW_ISSUE_WINDOW_DAYS },
          `${source.login}: ${count} new unassigned issues in the last ${NEW_ISSUE_WINDOW_DAYS} days are not listed, too many to triage here`))
      }
      state.issueData = { ...state.issueData, newIssues: null }
    }
    for (const { pr } of state.pulls.values()) countTruncated(pr, truncated, notBots)
    const search = state.issueData || {}
    for (const node of nodesOf(search.mentions)) countMentionTruncated(node, truncated, notBots)
    if (['assignedIssues', 'newIssues', 'mentions'].some((alias) => search[alias] && search[alias].pageInfo && search[alias].pageInfo.hasNextPage)) {
      truncated.search += 1
    }
    sourceFacts.push({
      source,
      pulls: [...state.pulls.values()].map(({ pr, repoName, found }) => pullFact(pr, repoName, found, state.teams, viewerLogin)),
      branches: state.repos.flatMap((repo) => branchFacts(source, repo)),
      mentions: nodesOf(search.mentions).map(mentionFact).filter(Boolean),
      assignedIssues: nodesOf(search.assignedIssues).map(issueFact).filter(Boolean),
      newIssues: nodesOf(search.newIssues).map(issueFact).filter(Boolean),
    })
  }
  const truncatedTotal = truncated.reviews + truncated.comments + truncated.mentionBotComments + truncated.threads + truncated.search
  if (truncatedTotal > 0) {
    const parts = []
    if (truncated.reviews > 0) parts.push(`older reviews on ${counted(truncated.reviews, 'pull request', 'pull requests')}`)
    if (truncated.comments > 0) {
      const bots = truncated.botComments > 0 ? ` (on ${truncated.botComments}, every comment read was from a bot)` : ''
      parts.push(`older comments on ${counted(truncated.comments, 'pull request', 'pull requests')}${bots}`)
    }
    if (truncated.threads > 0) parts.push(`older review threads on ${counted(truncated.threads, 'pull request', 'pull requests')}`)
    if (truncated.search > 0) parts.push(`more search results in ${counted(truncated.search, 'source', 'sources')}`)
    // Mentions read no reviews, and what their bots' window hides may be my reply.
    const sentences = parts.length > 0 ? [`${parts.join(', ')}. Your own latest review is always read.`] : []
    if (truncated.mentionBotComments > 0) {
      sentences.push(`older comments on ${counted(truncated.mentionBotComments, 'mention', 'mentions')}, where every comment read was from a bot, so your reply or a person's comment may be among them.`)
    }
    warnings.push(limitWarning('truncated-history', null, {}, `Not read: ${sentences.join(' Also not read: ')}`))
  }

  const orgs = sources.filter((source) => source.kind === 'org').map((source) => source.login)
  return {
    viewer: { login: viewerLogin, name: viewerNode.name || null, avatarUrl: viewerNode.avatarUrl || null },
    me: [...meLogins],
    people: [...settings.humanLogins],
    orgs,
    sources: sourceSummaries,
    facts: { sources: sourceFacts },
    warnings,
    meta,
  }
}

function recordRateLimit(meta, data, call) {
  const rateLimit = data && data.rateLimit
  if (rateLimit === null || rateLimit === undefined) return
  meta.calls.push({ call, cost: rateLimit.cost, remaining: rateLimit.remaining })
  meta.rateLimit = {
    cost: (meta.rateLimit ? meta.rateLimit.cost : 0) + (Number(rateLimit.cost) || 0),
    remaining: Number(rateLimit.remaining) || 0,
    resetAt: rateLimit.resetAt || null,
  }
}
