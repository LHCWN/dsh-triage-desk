/**
 * Triage Desk — GitHub GraphQL nodes to the classifier's forge-neutral facts
 * (shapes in `../../classify.js`).
 */
import { namedBot } from '../bots.js'
import { parseGithubUrl } from './launch.js'

function iso(value) {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function checksFromRollup(rollup) {
  if (rollup === null || rollup === undefined) {
    return { state: 'none', failing: [], pending: 0, total: 0, truncated: false }
  }
  const contexts = (rollup.contexts && rollup.contexts.nodes) || []
  const failing = []
  let scheduledFailures = 0
  let pending = 0
  for (const context of contexts) {
    if (context === null || context === undefined) continue
    if (context.__typename === 'CheckRun') {
      const conclusion = context.conclusion
      if (['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'].includes(conclusion)) {
        failing.push({ name: context.name || 'check', url: context.detailsUrl || null })
        if (context.checkSuite?.workflowRun?.event === 'schedule') scheduledFailures += 1
      } else if (context.status !== 'COMPLETED') {
        pending += 1
      }
    } else if (context.__typename === 'StatusContext') {
      if (['FAILURE', 'ERROR'].includes(context.state)) {
        failing.push({ name: context.context || 'status', url: context.targetUrl || null })
      } else if (['PENDING', 'EXPECTED'].includes(context.state)) {
        pending += 1
      }
    }
  }
  let state = 'none'
  if (rollup.state === 'SUCCESS') state = 'success'
  else if (rollup.state === 'FAILURE' || rollup.state === 'ERROR') state = 'failure'
  else if (rollup.state === 'PENDING' || rollup.state === 'EXPECTED') state = 'pending'
  else if (failing.length > 0) state = 'failure'
  else if (pending > 0) state = 'pending'
  const contextsInfo = rollup.contexts || {}
  const truncated = Boolean(contextsInfo.pageInfo && contextsInfo.pageInfo.hasNextPage)
  const checks = { state, failing, pending, total: (contextsInfo.totalCount || contexts.length), truncated }
  // A partial rollup can hide a different trigger. On 199 live default-branch
  // rollups without a next page (17 red), totalCount matched the node count.
  // Scheduled runs outside the rollup say nothing about why this head is red.
  if (scheduledFailures > 0 && scheduledFailures === failing.length
    && contextsInfo.pageInfo?.hasNextPage === false && contextsInfo.totalCount === contexts.length
    && contexts.every(Boolean)) checks.onlyScheduledFailures = true
  return checks
}

function labelsOf(node) {
  return nodesOf(node.labels).map((label) => ({ name: label.name, color: label.color })).filter((label) => Boolean(label.name))
}

function assigneesOf(node) {
  return nodesOf(node.assignees).map((entry) => entry.login).filter(Boolean)
}

/**
 * Whether an actor is a bot: a GitHub App's (`Bot`), or a machine user, which
 * GitHub calls a `User`, whose login names a bot (`namedBot`). Logins only:
 * comment and review authors carry no display name.
 */
const isBotActor = (actor) => actor.__typename === 'Bot' || (actor.__typename === 'User' && namedBot(actor.login))

function authorOf(actor) {
  if (actor === null || actor === undefined) return { login: 'ghost', name: null, isBot: false, avatarUrl: null }
  return {
    login: actor.login || 'ghost',
    name: actor.name || null,
    isBot: isBotActor(actor),
    avatarUrl: actor.avatarUrl || null,
  }
}

// GitHub sends UTC ISO timestamps, so `iso` keeps them as they are.
const REVIEW_STATES = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes-requested',
  COMMENTED: 'commented',
  DISMISSED: 'dismissed',
  PENDING: 'pending',
}

/** A connection's nodes without null ones; [] when it has no list of nodes. */
export const nodesOf = (connection) =>
  (connection && Array.isArray(connection.nodes) ? connection.nodes : []).filter((node) => node !== null && node !== undefined)
/** True when a `last:` window left older items unread. */
const hasOlder = (connection) => Boolean(connection && connection.pageInfo && connection.pageInfo.hasPreviousPage)

/**
 * A review or comment author. Unlike a row author, a missing actor stays
 * missing, and the bot flag is unknown when the query did not ask for
 * `__typename`.
 */
function actorOf(actor) {
  if (actor === null || actor === undefined) return null
  return {
    login: actor.login || null,
    isBot: typeof actor.__typename === 'string' ? isBotActor(actor) : null,
  }
}

function commentOf(comment) {
  return {
    author: actorOf(comment.author),
    at: iso(comment.createdAt),
    body: typeof comment.body === 'string' ? comment.body : null,
    replyTo: (comment.replyTo && comment.replyTo.author && comment.replyTo.author.login) || null,
  }
}

function reviewOf(review, author = actorOf(review.author)) {
  return {
    author,
    state: REVIEW_STATES[review.state] || null,
    at: iso(review.submittedAt),
    commit: review.commit && typeof review.commit.oid === 'string' ? review.commit.oid : null,
  }
}

/** Yes for an administered or maintained repository, no for a lower permission, unknown without one. */
export function maintainsOf(repository) {
  const permission = repository && repository.viewerPermission
  if (typeof permission !== 'string') return null
  return permission === 'ADMIN' || permission === 'MAINTAIN'
}

/**
 * GitHub's merge state as gates. `mergeable` is computed lazily: until it is
 * `MERGEABLE` or `CONFLICTING` the conflict gate is unknown. `BLOCKED` is a
 * repository rule (branch protection, rulesets); the review decision maps to
 * the approval and requested-changes gates. Only gates that keep a pull
 * request from Ready to merge are mapped: `BEHIND` and `UNSTABLE` do not
 * block it, checks are judged from `checks` under the green-checks setting,
 * and a draft is the `draft` fact.
 */
function mergeabilityOf(pr) {
  const blockers = []
  const unknown = []
  if (pr.mergeable === 'CONFLICTING') blockers.push('conflict')
  else if (pr.mergeable !== 'MERGEABLE') unknown.push('conflict')
  if (pr.mergeStateStatus === 'BLOCKED') blockers.push('policy')
  if (pr.reviewDecision === 'REVIEW_REQUIRED') blockers.push('approvals')
  if (pr.reviewDecision === 'CHANGES_REQUESTED') blockers.push('changes-requested')
  return { blockers, unknown }
}

/** GitHub's review decision as the review verdict: no decision (no review required) is not an approval. */
const approvedOf = (pr) => pr.reviewDecision === 'APPROVED'

/** True when a comment window read some comments, every one a bot's whose login isn't in `notBots` (the viewer's logins and `humanLogins`). */
function onlyBots(connection, notBots) {
  const read = nodesOf(connection)
  return read.length > 0 && read.every((comment) => comment.author && isBotActor(comment.author) && !notBots.has(comment.author.login))
}

/**
 * Records a mention whose comment window left older comments unread and held
 * only bots' comments: the classifier ignores those, so a person's older
 * comment, or the viewer's reply, goes unseen. A window with a person's
 * comment decides as it is, so a busy item does not warn.
 */
export function countMentionTruncated(node, truncated, notBots) {
  const total = node.comments && node.comments.totalCount
  if (typeof total === 'number' && total > nodesOf(node.comments).length && onlyBots(node.comments, notBots)) truncated.mentionBotComments += 1
}

/**
 * Records the `last:` windows that left older reviews, comments or threads
 * unread, and the comment windows that held only bots' comments: the
 * classifier ignores those, so a person's older comment there goes unseen.
 */
export function countTruncated(pr, truncated, notBots) {
  if (hasOlder(pr.reviews)) truncated.reviews += 1
  if (hasOlder(pr.comments)) {
    truncated.comments += 1
    if (onlyBots(pr.comments, notBots)) truncated.botComments += 1
  }
  if (hasOlder(pr.reviewThreads)) truncated.threads += 1
  for (const thread of nodesOf(pr.reviewThreads)) {
    if (hasOlder(thread.comments)) truncated.threads += 1
  }
}

/**
 * GitHub's review requests. A team outside the membership the adapter read
 * is unknown, not "no": that read can miss teams (no read:org scope, more
 * than 50 teams, nested teams). When the `review-requested:` search matched
 * the pull request and no direct or known team request explains it, the
 * search says the viewer is in a requested team, so the first one still
 * requested is marked as the viewer's. The request list must still contain a
 * team, so a stale search index cannot resurrect a request already satisfied.
 */
function requestsOf(pr, found, teams, viewerLogin) {
  const requests = []
  for (const entry of nodesOf(pr.reviewRequests)) {
    const reviewer = entry.requestedReviewer
    if (reviewer && reviewer.__typename === 'User') {
      requests.push({ role: 'reviewer', reviewer: { type: 'user', login: reviewer.login }, state: 'pending' })
    } else if (reviewer && reviewer.__typename === 'Team') {
      const member = teams.includes(reviewer.slug) ? true : null
      requests.push({ role: 'reviewer', reviewer: { type: 'team', slug: reviewer.slug, name: reviewer.teamName || null, member }, state: 'pending' })
    }
  }
  const teamRequests = requests.map((request) => request.reviewer).filter((reviewer) => reviewer.type === 'team')
  const direct = requests.some((request) => request.reviewer.type === 'user' && request.reviewer.login === viewerLogin)
  if (found.has('reviewRequested') && !direct && teamRequests.length > 0 && !teamRequests.some((team) => team.member === true)) {
    teamRequests[0].member = true
  }
  return requests
}

/**
 * An `AttentionPR` node as a pull request fact. `found` holds the search
 * aliases that matched it; `teams` the viewer's team slugs in the source as
 * far as they could be read.
 */
export function pullFact(pr, repoName, found, teams, viewerLogin) {
  const commitNode = pr.commits && pr.commits.nodes && pr.commits.nodes[0]
  const headCommit = commitNode && commitNode.commit
  const reviews = nodesOf(pr.reviews).map((review) => reviewOf(review))
  // The viewer's latest review is read outside the `last:` window, so the
  // window cannot hide it. First, so it wins a tie with its windowed copy.
  if (pr.viewerLatestReview && pr.viewerLatestReview.submittedAt) {
    reviews.unshift(reviewOf(pr.viewerLatestReview, { login: viewerLogin, isBot: false }))
  }
  const comments = nodesOf(pr.comments).map(commentOf)
  for (const thread of nodesOf(pr.reviewThreads)) {
    for (const comment of nodesOf(thread.comments)) comments.push(commentOf(comment))
  }
  return {
    id: `${repoName}#${pr.number}`,
    repo: repoName,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: authorOf(pr.author),
    createdAt: iso(pr.createdAt),
    updatedAt: iso(pr.updatedAt),
    draft: Boolean(pr.isDraft),
    headRef: pr.headRefName || null,
    headSha: pr.headRefOid || (headCommit && headCommit.oid) || null,
    headAt: headCommit ? iso(headCommit.committedDate) : null,
    approved: approvedOf(pr),
    requests: requestsOf(pr, found, teams, viewerLogin),
    reviews,
    comments,
    mergeability: mergeabilityOf(pr),
    checks: checksFromRollup(headCommit ? headCommit.statusCheckRollup : null),
    labels: labelsOf(pr),
    assignees: assigneesOf(pr),
    display: {
      reviewDecision: pr.reviewDecision || null,
      mergeable: pr.mergeable || null,
      mergeStateStatus: pr.mergeStateStatus || null,
    },
  }
}

/**
 * The failing branches of a scanned repository: its default branch and the
 * listed ones. Only failing CI is triage material, and a repository page
 * lists up to 100 refs for each of 100 repositories, so the rest are skipped
 * here instead of being built and dropped.
 */
export function branchFacts(source, repo) {
  const repoName = repo.nameWithOwner
  const viewerMaintains = maintainsOf(repo)
  const facts = []
  const add = (name, target, isDefault) => {
    // checksFromRollup maps both FAILURE and ERROR to `failure`. Listed refs
    // read only `statusCheckRollup { state }` (see branchRefsField), so their
    // checks carry no names or counts; the default branch reads its contexts.
    const checks = checksFromRollup(target.statusCheckRollup)
    if (checks.state !== 'failure') return
    facts.push({
      id: `${source.login}@${repoName}@${name}`,
      repo: repoName,
      ref: name,
      isDefault,
      commit: target.oid || null,
      committedAt: iso(target.committedDate),
      author: (target.author && target.author.user && target.author.user.login) || null,
      url: `https://github.com/${repoName}/tree/${name}`,
      checks,
      viewerMaintains,
    })
  }
  const defaultBranch = repo.defaultBranchRef
  if (defaultBranch && defaultBranch.target) add(defaultBranch.name, defaultBranch.target, true)
  for (const branch of nodesOf(repo.branchRefs)) {
    if (!branch.target) continue
    if (defaultBranch && branch.name === defaultBranch.name) continue
    add(branch.name, branch.target, false)
  }
  return facts
}

/** The fields an issue search node shares with a mention; null without a repository. */
function issueFields(node) {
  const repoName = node.repository && node.repository.nameWithOwner
  if (!repoName) return null
  return {
    id: `${repoName}#${node.number}`,
    repo: repoName,
    number: node.number,
    title: node.title,
    url: node.url,
    author: authorOf(node.author),
    createdAt: iso(node.createdAt),
    updatedAt: iso(node.updatedAt),
    labels: labelsOf(node),
    assignees: assigneesOf(node),
  }
}

export function issueFact(node) {
  const fields = issueFields(node)
  return fields && { ...fields, viewerMaintains: maintainsOf(node.repository) }
}

/** A mentioned pull request's gates: the mention search reads no `mergeStateStatus`, so `policy` is unknown. */
function mentionMergeability(node) {
  const { blockers, unknown } = mergeabilityOf(node)
  return { blockers, unknown: [...unknown, 'policy'] }
}

/**
 * Whether an issue search node is a pull request: the mention search selects
 * no `__typename`, so its link says (`parseGithubUrl`: `pull` as the route
 * segment after owner and repository, so an issue in a repository or
 * organization named `pull` is still an issue).
 */
export const isPullNode = (node) => parseGithubUrl(node.url)?.kind === 'pull'

export function mentionFact(node) {
  const fields = issueFields(node)
  const pull = isPullNode(node)
  return fields && {
    ...fields,
    kind: pull ? 'pull' : 'issue',
    comments: nodesOf(node.comments).map(commentOf),
    draft: pull ? Boolean(node.isDraft) : null,
    approved: pull ? approvedOf(node) : null,
    mergeability: pull ? mentionMergeability(node) : null,
    display: { reviewDecision: node.reviewDecision || null, mergeable: node.mergeable || null },
  }
}
