/**
 * Triage Desk — forge-neutral classifier.
 *
 * Turns facts about pull requests, issues, mentions and branches into the
 * inbox sections. Every forge adapter normalizes its API responses into the
 * fact shapes below, so this rule set is shared by every forge. `classify` is
 * a pure function of the facts, the triage settings and `now`: it makes no
 * network or clock call.
 *
 * Rows keep the snapshot's row contract, which still uses GitHub's spelling
 * for review states (`APPROVED`, `CHANGES_REQUESTED`). A pull request row
 * carries the neutral `approved` and `mergeBlockers` the review and conflict
 * pills read. A fact's `display` object carries forge-specific row fields
 * the rules do not read (GitHub: `reviewDecision`, `mergeable`,
 * `mergeStateStatus`); it is copied onto the row unchanged and never read
 * here; it cannot replace a field the classifier sets.
 */

/** Section ids in snapshot order. */
export const SECTION_IDS = ['review', 'rereview', 'feedback', 'merge', 'respond', 'ci', 'issues']
/** A non-default branch counts when the viewer committed to it within this many days. */
const LOOKBACK_DAYS = 7
/**
 * New unassigned issues in your repositories are listed for this many days;
 * there is no setting for it: older ones the user does not want are snoozed.
 * Adapters search this window; the classifier names it in the row.
 */
export const NEW_ISSUE_WINDOW_DAYS = 30

/**
 * @typedef {true | false | null} Tri
 *   A yes/no fact: `null` means the forge did not say. Unknown never counts as
 *   ready to merge.
 *
 * @typedef {object} Person
 *   The author shown on a row.
 * @property {string} login
 * @property {string | null} name
 * @property {boolean | null} isBot  Set by the adapter; `null` when the forge does not say.
 * @property {string | null} avatarUrl
 *
 * @typedef {object} Actor
 *   The author of a review or comment.
 * @property {string | null} login
 * @property {boolean | null} isBot  Set by the adapter; `null` when the forge does not say.
 *
 * @typedef {object} SourceRef
 * @property {string} kind  `user` or `org`.
 * @property {string} login
 * @property {string} label
 *
 * @typedef {{ type: 'user', login: string }
 *   | { type: 'team', slug: string, name: string | null, member: Tri }} Requested
 *   Who a request names. `member`: whether the forge says the viewer belongs to
 *   the team (GitHub: the membership it read, or its `review-requested:`
 *   search when that membership missed the team).
 *
 * @typedef {object} ReviewRequest
 * @property {'reviewer' | 'approver' | 'tester' | 'assignee'} role
 *   A `reviewer` request clears when the review is submitted (GitHub's are
 *   all `reviewer`), so one still pending after the viewer's review was made
 *   again. Approver, tester and assignee requests (GitCode) stay pending
 *   until accepted.
 * @property {Requested} reviewer
 * @property {'pending' | 'accepted' | null} state
 *   `accepted`: the requested person already did what was asked. Pending and
 *   unknown requests both count as open.
 *
 * @typedef {object} Review
 *   One from a bot that is not the viewer's (`includeBotReviews` off, not
 *   one of the viewer's logins) counts only for its verdict: without one it
 *   is ignored like the bot's comments.
 * @property {Actor | null} author
 * @property {'approved' | 'changes-requested' | 'commented' | 'dismissed' | 'pending' | null} state
 *   `null`: a state the adapter does not know; it is neither approval nor feedback.
 * @property {string | null} at  Submission time, UTC ISO.
 * @property {string | null} commit  The commit the review was attached to; when
 *   null, the review's time is compared with `headAt` instead.
 *
 * @typedef {object} Comment
 *   A conversation or inline comment. One from a bot (`author.isBot`) is
 *   ignored: it is neither another person's feedback nor the viewer's reply,
 *   unless the bot is one of the viewer's logins.
 * @property {Actor | null} author
 * @property {string | null} at  UTC ISO.
 * @property {string | null} body  Markdown.
 * @property {string | null} replyTo  Login of the comment this one replies to.
 *
 * @typedef {object} Checks
 *   CI on one commit.
 * @property {'success' | 'failure' | 'pending' | 'none' | 'unknown'} state
 *   `none`: no checks are configured. `unknown`: the forge could not say.
 * @property {{ name: string, url: string | null }[]} failing
 * @property {number} pending
 * @property {number} total
 * @property {boolean} truncated
 * @property {boolean} [onlyScheduledFailures]  All failing checks came from scheduled runs.
 *
 * @typedef {'conflict' | 'checks' | 'approvals' | 'changes-requested' | 'discussions'
 *   | 'draft' | 'behind' | 'missing-branch' | 'dependencies' | 'policy'} MergeGate
 *
 * @typedef {object} Mergeability
 *   What stands between a pull request and its merge.
 * @property {MergeGate[]} blockers  Gates known to fail. A `checks` blocker is the
 *   forge's own merge rule (a pipeline that must pass) and blocks even when
 *   the triage settings do not require green checks.
 * @property {MergeGate[]} unknown  Gates whose state the forge could not say.
 *
 * @typedef {object} PullFact
 * @property {string} id  Opaque, made by the adapter.
 * @property {string} repo  Full slug; the owner may contain `/`.
 * @property {number} number
 * @property {string} title
 * @property {string} url
 * @property {Person} author
 * @property {string | null} createdAt  UTC ISO.
 * @property {string | null} updatedAt  UTC ISO.
 * @property {Tri} draft
 * @property {string | null} headRef  Source branch name.
 * @property {string | null} headSha
 * @property {string | null} headAt  When the head became current, UTC ISO: its
 *   commit time, or the time it was pushed where the forge logs only pushes.
 * @property {Tri} approved
 *   The forge's overall review verdict approves. Missing approvals and
 *   requested changes are merge blockers.
 * @property {ReviewRequest[]} requests
 * @property {Review[]} reviews  Including the viewer's latest review.
 * @property {Comment[]} comments
 * @property {Mergeability} mergeability
 * @property {Checks} checks  CI on the head commit.
 * @property {{ name: string, color: string | null }[]} labels
 * @property {string[]} assignees  Logins.
 * @property {object} display  Forge-specific row fields, copied unchanged.
 *
 * @typedef {object} IssueFact
 * @property {string} id
 * @property {string} repo
 * @property {number} number
 * @property {string} title
 * @property {string} url
 * @property {Person} author
 * @property {string | null} createdAt
 * @property {string | null} updatedAt
 * @property {{ name: string, color: string | null }[]} labels
 * @property {string[]} assignees
 * @property {Tri} viewerMaintains  The viewer administers or maintains the repository.
 *
 * @typedef {object} MentionFact
 *   An issue or pull request whose conversation mentions the viewer.
 * @property {string} id
 * @property {'pull' | 'issue'} kind
 * @property {string} repo
 * @property {number} number
 * @property {string} title
 * @property {string} url
 * @property {Person} author
 * @property {string | null} createdAt
 * @property {string | null} updatedAt
 * @property {{ name: string, color: string | null }[]} labels
 * @property {string[]} assignees
 * @property {Comment[]} comments  The latest comments. Unlike on a pull
 *   request, a bot's comment whose `body` @-mentions the viewer counts as
 *   another person's.
 * @property {Tri} draft  A pull request's draft state, as `PullFact`'s;
 *   `null` for an issue or when the forge did not read it.
 * @property {Tri} approved  A pull request's review verdict, as `PullFact`'s;
 *   `null` for an issue.
 * @property {Mergeability | null} mergeability  A pull request's merge gates,
 *   as `PullFact`'s; `null` for an issue or when the forge did not read them.
 * @property {object} display
 *
 * @typedef {object} BranchFact
 * @property {string} id
 * @property {string} repo
 * @property {string} ref
 * @property {boolean} isDefault
 * @property {string | null} commit  Head commit.
 * @property {string | null} committedAt  UTC ISO.
 * @property {string | null} author  Login of the head commit's author.
 * @property {string} url  Web page of the branch.
 * @property {Checks} checks
 * @property {Tri} viewerMaintains
 *
 * @typedef {object} SourceFacts
 *   Everything one source (an organization or the viewer's own account) returned.
 * @property {SourceRef} source
 * @property {PullFact[]} pulls
 * @property {BranchFact[]} branches  Branches whose head CI fails.
 * @property {MentionFact[]} mentions
 * @property {IssueFact[]} assignedIssues
 * @property {IssueFact[]} newIssues  Opened within NEW_ISSUE_WINDOW_DAYS.
 *
 * @typedef {object} Facts
 * @property {SourceFacts[]} sources  In scan order; earlier sources win duplicates.
 *
 * @typedef {object} TriageSettings
 * @property {Iterable<string>} me  The viewer's logins.
 * @property {Iterable<string>} [people]  Logins that are always people (`peopleOf`).
 * @property {boolean} includeBotReviews  A bot's review counts as the viewer's.
 * @property {boolean} requireGreenChecks  Ready to merge needs passing or no checks.
 */

/** Review states and decisions in the row contract's spelling. */
const ROW_REVIEW_STATE = {
  approved: 'APPROVED',
  'changes-requested': 'CHANGES_REQUESTED',
  commented: 'COMMENTED',
  dismissed: 'DISMISSED',
  pending: 'PENDING',
}

/** The row reason of each re-review cause. */
const REREVIEW_REASON = {
  're-requested': 're-review-requested',
  'new-head': 'changes-after-my-review',
  'author-reply': 'author-replied',
}

/** How a direct request in each role is described in a row. */
const ROLE_REQUEST = {
  reviewer: 'direct review request',
  approver: 'direct approval request',
  tester: 'direct test request',
  assignee: 'assigned to you for review',
}

/**
 * The inbox sections for `facts`, each sorted.
 * @param {Facts} facts
 * @param {TriageSettings} settings
 * @param {number} now  Milliseconds since the epoch.
 * @returns {Record<string, object[]>}
 */
export function classify(facts, settings, now) {
  return classifyForges([{ facts, me: settings.me, people: settings.people }], settings, now)
}

/**
 * The inbox sections for the facts of several forges, sorted together. Each
 * entry is `{ forge, facts, me }`: the forge's ID, its facts and its viewer's
 * logins, so the same login on two forges is two people; `people`, its
 * logins that are always people though they read as bots (`peopleOf`), which
 * the viewer's logins come before. With `forge` set,
 * its rows and their `source` carry `forge`. Item IDs come from the adapters
 * and are unique across forges (`forges/contract.js`).
 * @param {{ forge?: string, facts: Facts, me: Iterable<string>, people?: Iterable<string> }[]} forges
 * @param {{ includeBotReviews: boolean, requireGreenChecks: boolean }} settings
 * @param {number} now  Milliseconds since the epoch.
 * @returns {Record<string, object[]>}
 */
export function classifyForges(forges, settings, now) {
  const sections = Object.fromEntries(SECTION_IDS.map((id) => [id, []]))
  const reviewIds = new Set()
  const respondIds = new Set()
  const issueIds = new Set()
  // Sort keys that are not row fields.
  const approvedRows = new WeakSet()

  const pushUnique = (section, item) => {
    if (sections[section].some((existing) => existing.id === item.id && existing.source.login === item.source.login)) return
    sections[section].push(item)
  }
  const pushIssue = (item) => {
    const key = `${item.source.kind}:${item.source.login}:${item.id}`
    if (issueIds.has(key)) return
    issueIds.add(key)
    sections.issues.push(item)
  }

  for (const { forge, facts, me, people } of forges) {
    const logins = new Set([...me].filter(Boolean))
    const known = peopleOf(people || [])
    for (const sourceFacts of facts.sources) classifySource(known.size === 0 ? sourceFacts : withPeople(sourceFacts, known), forge, logins)
  }

  sortSections(sections, approvedRows)
  for (const rows of Object.values(sections)) {
    for (const row of rows) if (row.source.forge !== undefined) row.forge = row.source.forge
  }
  return sections

  /** One source's facts; `me` is its forge's viewer logins. */
  function classifySource({ source, pulls, branches, mentions, assignedIssues, newIssues }, forge, me) {
    const sourceRef = { kind: source.kind, login: source.login, label: source.label }
    if (forge !== undefined) sourceRef.forge = forge
    for (const pull of pulls) classifyPull(pull, sourceRef, me)
    for (const branch of branches) classifyBranch(branch, sourceRef, me)
    for (const mention of mentions) classifyMention(mention, sourceRef, me)
    for (const issue of assignedIssues) {
      // An assigned issue needs the assignee's action, so it belongs with
      // "Needs your action"; the Issues section is only for unassigned work.
      if (respondIds.has(issue.id)) continue
      respondIds.add(issue.id)
      sections.respond.push(itemRow(issue, sourceRef, { section: 'respond', reason: 'assigned-to-you', reasonDetail: 'assigned to you' }))
    }
    for (const issue of newIssues) {
      if (issue.viewerMaintains !== true) continue
      // Only unassigned new issues are triage material; issues already given
      // to someone else are their work, not this inbox's.
      if (issue.assignees.length > 0) continue
      pushIssue(itemRow(issue, sourceRef, {
        reason: 'new-unassigned',
        reasonDetail: `opened in the last ${NEW_ISSUE_WINDOW_DAYS} days and unassigned`,
      }))
    }
  }

  function classifyPull(pull, sourceRef, me) {
    const { author, reviews, comments } = pull
    const isMineAuthor = (reviewAuthor) =>
      Boolean(reviewAuthor && reviewAuthor.login &&
        (me.has(reviewAuthor.login) || (settings.includeBotReviews && isBot(reviewAuthor))))
    const myReviews = reviews.filter((review) => review.at && isMineAuthor(review.author))
    const myLastReview = latestReview(myReviews)
    const myLastReviewAt = myLastReview === null ? null : myLastReview.at
    // A bot's review that is not mine counts only for its verdict: one that
    // only comments is ignored like the bot's comments.
    const otherReviews = reviews.filter((review) => review.author && !isMineAuthor(review.author) &&
      (!isBot(review.author) || VERDICTS.has(review.state)))
    const { mine: myComments, others: otherComments } = commentsBy(comments, me)
    // Each other reviewer's latest verdict decides whether they approve (a
    // later comment does not withdraw an approval). Bots are flagged so their
    // approval is not read as a person's.
    const latestOther = new Map()
    for (const review of otherReviews) {
      if (!review.author.login || !review.at) continue
      if (!VERDICTS.has(review.state)) continue
      const previous = latestOther.get(review.author.login)
      if (previous === undefined || time(review.at) >= time(previous.at)) latestOther.set(review.author.login, review)
    }
    const approvedBy = [...latestOther.values()]
      .filter((review) => review.state === 'approved')
      .map((review) => ({ login: review.author.login, bot: isBot(review.author) }))
    const myLastActionAt = maxIso([
      myLastReviewAt,
      ...myComments.map((comment) => comment.at),
    ])
    const authorLastReplyToMeAt = maxIso(comments
      .filter((comment) => comment.author && comment.author.login === author.login && repliesToViewer(comment, me))
      .map((comment) => comment.at))
    // Inline follow-ups can arrive after the review was submitted; they count
    // like conversation comments when checking whether an answer is due.
    const otherLastCommentAt = maxIso(otherComments.map((comment) => comment.at))
    const otherLastAt = maxIso([...otherReviews.map((review) => review.at), otherLastCommentAt])
    // The latest review that counts names the last activity's kind and author.
    const lastReview = latestReview([...myReviews, ...otherReviews])
    const lastActivityAt = maxIso([otherLastAt, myLastActionAt])
    const { checks, headAt } = pull

    let directRequest = null
    let teamRequest = null
    const open = pull.requests.filter((request) => request.state !== 'accepted')
    for (const request of open) {
      const { reviewer } = request
      if (reviewer.type === 'user' && me.has(reviewer.login) && directRequest === null) directRequest = request
      if (reviewer.type === 'team' && reviewer.member === true) teamRequest = reviewer.slug || reviewer.name || 'team'
    }
    const requestedFromMe = directRequest !== null || teamRequest !== null
    // Approver, tester and assignee requests stay open until accepted, so one
    // is still owed after an earlier review or comment.
    const roleRequest = open.find((request) => request.role !== 'reviewer' &&
      request.reviewer.type === 'user' && me.has(request.reviewer.login)) || null
    const isMine = me.has(author.login)
    const draft = pull.draft === true
    const head = {
      id: pull.id,
      kind: 'pull',
      source: sourceRef,
      repo: pull.repo,
      number: pull.number,
      title: pull.title,
      url: pull.url,
      author,
      createdAt: pull.createdAt,
      updatedAt: pull.updatedAt,
      draft,
    }
    const tail = {
      ...pillFields(pull),
      approvedBy,
      headRefName: pull.headRef,
      checks,
      labels: pull.labels,
      assignees: pull.assignees,
      myReview: myLastReview === null ? null : { state: ROW_REVIEW_STATE[myLastReview.state] || null, submittedAt: myLastReviewAt },
      lastActivity:
        lastActivityAt === null
          ? null
          : {
              kind: lastReview !== null && lastReview.at === lastActivityAt ? 'review' : 'comment',
              author: lastReview !== null && lastReview.at === lastActivityAt ? lastReview.author && lastReview.author.login : null,
              at: lastActivityAt,
              mine: myLastActionAt !== null && myLastActionAt === lastActivityAt,
            },
    }
    // Forge-specific row fields sit where GitHub's rows had them.
    const base = { ...head, ...displayFields(pull.display, head, tail), ...tail }

    // A bot's first pass is named even when it only commented.
    const firstPass = latestReview(reviews)
    const firstPassDetail = firstPass !== null && isBot(firstPass.author)
      ? `first pass by ${firstPass.author.login} (${ROW_REVIEW_STATE[firstPass.state] || 'unknown'} review)`
      : null

    // Compare the commit my last review was attached to with the current
    // head: commit dates can predate my review (a commit made before the
    // review and pushed after it, rebases, clock skew). Fall back to the
    // dates only when the forge did not return both commits.
    const headSha = pull.headSha
    const myReviewSha = myLastReview !== null && typeof myLastReview.commit === 'string' ? myLastReview.commit : null
    const reviewedHead = myLastReview !== null &&
      (headSha !== null && myReviewSha !== null ? myReviewSha === headSha : time(myLastReview.at) >= time(headAt))
    const shortHead = headSha !== null ? headSha.slice(0, 7) : null

    // Another reviewer's approval can satisfy either a first or repeat request.
    const otherApprovals = otherReviews.filter((review) => review.state === 'approved')
    const { blockers, unknown } = pull.mergeability
    const optional = requestedFromMe && !blockers.includes('approvals') &&
      !blockers.includes('changes-requested') && otherApprovals.length > 0
    const optionalDetail = 'already approved by someone else; your review is optional'
    // Reviewer requests clear on submission, so one pending after my review was
    // made again. Team requests can outlive a member's review, and other
    // roles stay pending until accepted.
    const reRequested = myLastReview !== null &&
      open.some((request) => request.role === 'reviewer' && request.reviewer.type === 'user' && me.has(request.reviewer.login))
    const owed = myLastReview === null ? requestedFromMe : roleRequest !== null
    if (!draft && !isMine && owed) {
      const request = myLastReview === null ? directRequest : roleRequest
      const details = [request !== null ? ROLE_REQUEST[request.role] : `team ${teamRequest} request (you are a member)`]
      if (firstPassDetail !== null) details.push(firstPassDetail)
      if (optional) details.push(optionalDetail)
      const item = {
        ...base,
        section: 'review',
        reason: request !== null ? 'review-requested' : 'team-review-requested',
        reasonDetail: details.join('; '),
        optional,
        waitingOn: [request !== null ? 'you' : `team:${teamRequest}`],
      }
      if (pull.approved === true) approvedRows.add(item)
      sections.review.push(item)
      reviewIds.add(base.id)
    }

    if (!draft && !isMine && myLastReview !== null && !reviewIds.has(base.id)) {
      const newHead = !reviewedHead && ((headSha !== null && myReviewSha !== null) || headAt !== null)
      // A re-review is justified by new commits, an explicit re-request, or
      // the author replying to me: a threaded reply to my comment or an
      // @-mention in a comment. Other activity alone does not ask me for
      // another pass.
      const authorReplied = authorLastReplyToMeAt !== null &&
        (myLastActionAt === null || time(authorLastReplyToMeAt) > time(myLastActionAt))
      if (newHead || reRequested || authorReplied) {
        const details = []
        if (newHead) details.push(shortHead !== null ? `new head ${shortHead} committed ${headAt}` : `new head committed ${headAt}`)
        if (reRequested) details.push('the author re-requested your review')
        // A forge may keep an old approval after a push. Count approvals of
        // the new head for this re-review, using dates only if a commit is missing.
        const optionalReReview = optional && (reRequested || newHead) && (!newHead || otherApprovals.some((approval) => {
          if (headSha !== null && typeof approval.commit === 'string') return approval.commit === headSha
          return headAt !== null && time(approval.at) >= time(headAt)
        }))
        if (optionalReReview) details.push(optionalDetail)
        if (authorReplied) details.push(`author replied to you at ${authorLastReplyToMeAt}`)
        if (myLastActionAt !== null) details.push(`your last action was ${myLastActionAt}`)
        // New commits and explicit re-requests are the main triggers; an
        // author reply alone is secondary and rendered quieter.
        const rereviewCause = reRequested ? 're-requested' : newHead ? 'new-head' : 'author-reply'
        sections.rereview.push({
          ...base,
          section: 'rereview',
          optional: optionalReReview,
          rereviewCause,
          reason: REREVIEW_REASON[rereviewCause],
          reasonDetail: details.join('; '),
        })
      }
    }

    // Ready to merge needs every gate known to pass: no blocker and no gate
    // the forge could not report. Unknown checks never count as green, even
    // when green checks are not required.
    if (isMine && pull.draft === false && blockers.length === 0 && unknown.length === 0 && checks.state !== 'unknown') {
      const checksGreen = checks.state === 'success' || checks.state === 'none'
      if (!settings.requireGreenChecks || checksGreen) {
        sections.merge.push({
          ...base,
          section: 'merge',
          reason: 'ready-to-merge',
          reasonDetail: `review decision ${pull.approved === true ? 'approved' : 'none required'}; checks ${checks.state}`,
        })
      }
    }

    if (isMine) {
      const reasons = []
      if (blockers.includes('changes-requested')) reasons.push('changes-requested')
      const feedbackAt = maxIso([otherLastCommentAt, ...otherReviews
        .filter((review) => review.state === 'commented' || review.state === 'changes-requested')
        .map((review) => review.at)])
      if (feedbackAt !== null && time(feedbackAt) > time(myLastActionAt)) reasons.push('review-feedback')
      const section = reasons.length > 0 ? 'feedback' : 'respond'
      if (blockers.includes('conflict') && (!draft || section === 'feedback')) reasons.push('conflict')
      if (reasons.length > 0) {
        sections[section].push({ ...base, section, reason: reasons[0], reasonDetail: reasons.join('; ') })
        if (section === 'respond') respondIds.add(base.id)
      }
    }

    if (isMine && checks.state === 'failure') {
      pushUnique('ci', {
        ...base,
        section: 'ci',
        reason: 'checks-failing',
        reasonDetail: `${checks.failing.length} failing check(s) on the pull request head`,
      })
    }
  }

  function classifyBranch(branch, sourceRef, me) {
    if (branch.checks.state !== 'failure') return
    const maintains = branch.viewerMaintains === true
    // A branch the viewer pushed recently counts on any repository; a default
    // branch also counts on a repository the viewer maintains.
    const recentlyAuthored = me.has(branch.author) && time(branch.committedAt) >= now - LOOKBACK_DAYS * 86_400_000
    if (!(recentlyAuthored || (branch.isDefault && maintains))) return
    sections.ci.push({
      id: branch.id,
      kind: 'branch',
      source: sourceRef,
      section: 'ci',
      repo: branch.repo,
      ref: branch.ref,
      defaultBranch: branch.isDefault,
      commit: branch.commit,
      title: `${branch.ref} — ${branch.repo}`,
      url: branch.url,
      author: { login: branch.author || 'unknown', name: null, isBot: false, avatarUrl: null },
      createdAt: null,
      updatedAt: branch.committedAt,
      reason: branch.isDefault && branch.checks.onlyScheduledFailures ? 'scheduled-run-failed' : 'branch-checks-failing',
      reasonDetail: branch.isDefault && maintains
        ? 'default branch of a repository you administer'
        : 'branch you pushed in the last week',
      checks: branch.checks,
      labels: [],
      assignees: [],
    })
  }

  function classifyMention(mention, sourceRef, me) {
    const { author, comments } = mention
    const { mine, others: people, bots } = commentsBy(comments, me)
    // A bot's comment that @-mentions me asks me as a person's would (a
    // failed backport, say); its other comments are ignored.
    const others = [...people, ...bots.filter((comment) => mentionsViewer(comment.body, me))]
    // Owning the issue or pull request does not answer somebody else's
    // mention. Only ignore self-authored hits with no activity from anyone else.
    if (me.has(author.login) && others.length === 0) return
    const lastMine = maxIso(mine.map((comment) => comment.at))
    const lastOther = maxIso(others.map((comment) => comment.at))
    const needsReply = mine.length === 0 || (lastOther !== null && (lastMine === null || time(lastOther) > time(lastMine)))
    if (!needsReply) return
    if (respondIds.has(mention.id)) return
    respondIds.add(mention.id)
    sections.respond.push(itemRow(mention, sourceRef, {
      kind: mention.kind,
      section: 'respond',
      display: mention.display,
      reason: 'mentioned',
      reasonDetail:
        mine.length === 0
          ? 'you were @-mentioned and have not replied yet'
          : `you were @-mentioned; the latest comment is newer than your reply (${lastOther})`,
      lastActivity: lastOther === null ? null : { kind: 'comment', author: null, at: lastOther, mine: false },
    }))
  }
}

/** Review states that give or withdraw a verdict; `commented` and `pending` give none. */
const VERDICTS = new Set(['approved', 'changes-requested', 'dismissed'])

/** True for an author the adapter knows is a bot. */
const isBot = (person) => Boolean(person && person.isBot === true)

/** A login as the people list compares it: without case, and without the `[bot]` GitHub's pages add to an App's. */
const personKey = (login) => login.trim().toLowerCase().replace(/\[bot\]$/, '')

/**
 * A forge's `people` (its `humanLogins` setting) as a lookup: logins that
 * are always people, whatever their name or account type says. No rule can
 * tell a person called `bot-smith` from a machine user, so the user says so;
 * it also lets a GitHub App's comments count as a person's. `has(login)`
 * compares as `personKey` does.
 * @param {Iterable<string>} logins
 */
export function peopleOf(logins) {
  const known = new Set([...logins].map(personKey))
  return { size: known.size, has: (login) => typeof login === 'string' && known.has(personKey(login)) }
}

/** An authored entry (a fact, a review, a comment), its author a person when `people` lists the login. */
const byPerson = (entry, people) => (isBot(entry.author) && people.has(entry.author.login) ? { ...entry, author: { ...entry.author, isBot: false } } : entry)

/** One source's facts with every author, reviewer and commenter `people` lists as a person, so rows and rules agree. */
function withPeople(source, people) {
  const item = (fact) => ({
    ...byPerson(fact, people),
    ...(Array.isArray(fact.reviews) ? { reviews: fact.reviews.map((review) => byPerson(review, people)) } : {}),
    ...(Array.isArray(fact.comments) ? { comments: fact.comments.map((comment) => byPerson(comment, people)) } : {}),
  })
  return {
    ...source,
    pulls: source.pulls.map(item),
    mentions: source.mentions.map(item),
    assignedIssues: source.assignedIssues.map(item),
    newIssues: source.newIssues.map(item),
  }
}

/** A people list that lists no one. */
const NOBODY = peopleOf([])

/**
 * A pull request's or mention's comments, split into mine (by one of the
 * viewer's logins, a bot among them), other people's, and known bots'. A
 * bot's comment is neither feedback nor a reply: CI notices on every push
 * ask nothing of me and answer nobody. `people` (`peopleOf`) are logins that
 * are people though they read as bots, for a caller whose comments did not
 * pass `classifyForges` yet.
 * @param {Comment[]} comments
 * @param {Set<string>} me
 */
export function commentsBy(comments, me, people = NOBODY) {
  const split = { mine: [], others: [], bots: [] }
  for (const comment of comments) {
    if (!comment.author) continue
    if (me.has(comment.author.login)) split.mine.push(comment)
    else if (isBot(comment.author) && !people.has(comment.author.login)) split.bots.push(comment)
    else split.others.push(comment)
  }
  return split
}

/** The row of an issue or a mention, in the row contract's field order. */
function itemRow(fact, source, { kind = 'issue', section = 'issues', display = {}, reason, reasonDetail, lastActivity = null }) {
  const head = {
    id: fact.id,
    kind,
    source,
    section,
    repo: fact.repo,
    number: fact.number,
    title: fact.title,
    url: fact.url,
    author: fact.author,
    createdAt: fact.createdAt,
    updatedAt: fact.updatedAt,
    ...(kind === 'pull' ? { draft: fact.draft === true } : {}),
  }
  const tail = {
    ...(kind === 'pull' ? pillFields(fact) : {}),
    checks: null,
    labels: fact.labels,
    assignees: fact.assignees,
    reason,
    reasonDetail,
    lastActivity,
  }
  return { ...head, ...displayFields(display, head, tail), ...tail }
}

/**
 * The row fields of a pull request's review and conflict pills: its review
 * verdict and the merge gates known to fail, each `null` when unread (also
 * when a fact leaves them out, so one fact never fails the whole snapshot).
 */
function pillFields(fact) {
  return { approved: fact.approved ?? null, mergeBlockers: fact.mergeability ? fact.mergeability.blockers : null }
}

/** A fact's `display` fields without the ones the classifier sets on the row itself. */
function displayFields(display, ...rows) {
  return Object.fromEntries(Object.entries(display).filter(([key]) => !rows.some((row) => Object.hasOwn(row, key))))
}

function time(value) {
  const parsed = Date.parse(value === null || value === undefined ? '' : String(value))
  return Number.isFinite(parsed) ? parsed : 0
}

function maxIso(values) {
  let best = null
  let bestTime = 0
  for (const value of values) {
    if (typeof value !== 'string') continue
    const parsed = time(value)
    if (parsed > bestTime) {
      best = value
      bestTime = parsed
    }
  }
  return best
}

/** The review with the latest `at`, or null for an empty list. */
function latestReview(reviews) {
  return reviews.reduce((latest, review) => (latest === null || time(review.at) > time(latest.at) ? review : latest), null)
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `@login` mention patterns, compiled once per login. */
const mentionPatterns = new Map()

function mentionPattern(login) {
  let pattern = mentionPatterns.get(login)
  if (pattern === undefined) {
    pattern = new RegExp('(^|[^\\w-])@' + escapeRegExp(login) + '(?![\\w-])', 'i')
    mentionPatterns.set(login, pattern)
  }
  return pattern
}

/**
 * The prose of a markdown comment body: HTML comments, fenced code blocks
 * (``` or ~~~, also one left open), inline code spans and quoted lines are
 * dropped, so a login in a template comment, pasted code, a bot's diff or a
 * quoted earlier comment is no mention (GitHub does not notify for
 * @-mentions in code either).
 */
function commentProse(body) {
  const kept = []
  let fence = null
  for (const line of body.split(/\r?\n/)) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (fence !== null) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null
      continue
    }
    if (marker) {
      fence = marker[1]
      continue
    }
    if (/^\s{0,3}>/.test(line)) continue
    kept.push(line.replace(/(`+)[^`]*?\1/g, ' '))
  }
  // After code, so `<!--` inside code opens no comment; an unclosed one is
  // left as text rather than hiding the rest of the comment.
  return kept.join('\n').replace(/<!--[\s\S]*?-->/g, ' ')
}

/** True when a comment's markdown body @-mentions one of the viewer logins outside code and quotes. */
function mentionsViewer(body, me) {
  if (typeof body !== 'string' || !body.includes('@')) return false
  const prose = commentProse(body)
  for (const login of me) {
    if (mentionPattern(login).test(prose)) return true
  }
  return false
}

/** True when the comment replies to a viewer comment or explicitly mentions the viewer. */
function repliesToViewer(comment, me) {
  if (comment.replyTo && me.has(comment.replyTo)) return true
  return mentionsViewer(comment.body, me)
}

function sortSections(sections, approvedRows) {
  sections.review.sort((left, right) => {
    const leftApproved = approvedRows.has(left) ? 1 : 0
    const rightApproved = approvedRows.has(right) ? 1 : 0
    if (leftApproved !== rightApproved) return leftApproved - rightApproved
    const leftDirect = left.reason === 'review-requested' ? 0 : 1
    const rightDirect = right.reason === 'review-requested' ? 0 : 1
    if (leftDirect !== rightDirect) return leftDirect - rightDirect
    return time(left.createdAt) - time(right.createdAt)
  })
  sections.rereview.sort((left, right) => {
    const leftSecondary = left.rereviewCause === 'author-reply' ? 1 : 0
    const rightSecondary = right.rereviewCause === 'author-reply' ? 1 : 0
    if (leftSecondary !== rightSecondary) return leftSecondary - rightSecondary
    return time(right.lastActivity && right.lastActivity.at) - time(left.lastActivity && left.lastActivity.at)
  })
  const newestUpdated = (left, right) => time(right.updatedAt) - time(left.updatedAt)
  sections.feedback.sort(newestUpdated)
  sections.merge.sort(newestUpdated)
  sections.respond.sort((left, right) => {
    const leftPull = left.kind === 'pull' ? 0 : 1
    const rightPull = right.kind === 'pull' ? 0 : 1
    if (leftPull !== rightPull) return leftPull - rightPull
    return newestUpdated(left, right)
  })
  sections.ci.sort((left, right) => {
    const leftPull = left.kind === 'pull' ? 0 : 1
    const rightPull = right.kind === 'pull' ? 0 : 1
    if (leftPull !== rightPull) return leftPull - rightPull
    return String(left.repo).localeCompare(String(right.repo)) || String(left.id).localeCompare(String(right.id))
  })
  // The Issues section contains only unassigned new issues, newest first.
  sections.issues.sort((left, right) => time(right.createdAt) - time(left.createdAt))
}
