# GitCode fixtures

Answers recorded from the live GitCode API on 2026-11-30 (issue #70), two
more on 2026-12-01 (issue #73) that confirm the exact assigned-issue and
mention queries the adapter sends, and three more on 2026-12-01 (issue #74)
that show how GitCode logs a push, an acceptance and a reset, and threads a
reply. Fifteen more come from sandbox repositories on 2026-12-01 (issue 84):
which role each `/user/pulls` scope lists, a request to test, the
notifications that announce requests, a push that reset an acceptance, and
six 403s of a token that has only Users set to Read-only. Three more come
from public repositories on 2026-12-01 (issue 97): how a thread's replies are
ordered and what they change. Two more come from the sandbox repositories on
2026-12-01 (issue 94): an issue where workflow states are off, and the
assigned-issue list. Each file is one request:

```json
{ "request": "GET /api/v5/…", "status": 200, "headers": { … }, "body": … }
```

`headers` keeps only the paging headers (`total_count`, `total_page`) unless
the file says otherwise. `test/gitcode-fixtures.test.js` asserts the facts the
GitCode adapter relies on. `test/fixture-privacy.test.js` checks every fixture
for leaked personal data.

## How they were recorded

- Host `api.gitcode.com`, read-only token of the recording account, sent as
  `Authorization: Bearer`, GET only. `api.atomgit.com` returned the same data,
  with links on its own host.
- Outside the sandbox repositories below, the recording account has no pull
  requests, review requests, assigned issues or mentions, so its own lists
  were empty when first recorded. Populated shapes come from public
  repositories: `atomgit-cli/cli` (the `gc` CLI, which uses GitCode Actions),
  `openHiTLS/openhitls`, `cann/ops-nn`, `cann/cann-local-lm`,
  `mindspore/hyper-parallel` and `hf_mirrors/Qwen/Qwen3-0.6B`.
- Long lists are cut to a few rows, and long reviewer lists to a few people.
  `headers.total_count` still shows the full count. `pull-operate-logs.json`
  is complete, because a test relies on what it lacks.
  `pull-operate-logs-reset.json` keeps the first page without the CI label
  churn (`ci-*` labels).
- The sandbox answers (`user-pulls-roles-*`, `pull-detail-role-*`,
  `pull-detail-merge-by-self`, `pull-operate-logs-test-gate`,
  `pull-operate-logs-reset-push`, `pull-comments-top-level-reply`,
  `notifications-pull-request`, `issue-state-off`,
  `user-issues-assigned-sandbox`) come from throwaway repositories of the
  recording account (`me/td-sandbox-a`, `me/td-sandbox-b`, and
  `my-org/td-sandbox-org`), where helper accounts (`user-a`, `user-b`)
  opened pull requests naming the recording account in one role each, and it
  accepted some, and issues assigned to it were opened by `user-a` and by
  the recording account itself.

## Sanitizing

`test/fixture-privacy.test.js` holds the exact rules and fails on a leak.

- `email`, `iam_id`, `object_id`, `avatar_url` and `photo` are removed.
- The recording account is `me`, its organization `my-org`. Other people are
  `user-a`, `user-b`, … (`user-aa` after `user-z`), also in links, clone
  URLs, fork names and the reviewer lists of operate-log entries. Git commit
  authors are `git-author`. The public organizations recorded from keep
  their names. Bot accounts are `ci-bot-*` or `robot-*`, keeping the
  `bot`/`robot` part of the real login. A bot with no such part in its login
  stays `user-*`; its display name keeps the `（机器人）` ("robot") suffix
  where GitCode shows one. People's display names equal their placeholder.
- Account IDs (a person's `id`, and `user_id`, `arts_id` and `source_id`
  anywhere) are replaced with counters of the same type. Pull request, comment,
  repository and run IDs, commit SHAs and trace IDs are kept.
- Titles, descriptions, commit messages and comment bodies are `<redacted>`.
  Slash-command comments (`/lgtm`, `/approve`, `/compile`) are kept, since bots
  act on them.
- In `user.json`, only identity fields are kept, and its dates and counts are
  replaced. Personal profile fields are dropped. In
  `user-pulls-need_my_review.json`, all headers are kept, with the user ID,
  trace ID, date and cookies replaced.

## Files

| File | Request | Shows |
| --- | --- | --- |
| `user.json` | `GET /api/v5/user` | The viewer. Headers `x-oauth-scopes` and `gitcode-authentication-token-expiration`. |
| `users-orgs.json` | `GET /api/v5/users/orgs` | `created_at`/`updated_at` as `11/26/26, 2:08 PM`, with no zone. |
| `user-pulls-<scope>.json` | `GET /api/v5/user/pulls?state=open&sort=updated&direction=desc&scope=<scope>` | All four scopes accepted, empty for the recording account. `need_my_review` keeps every header: there are no rate-limit headers. |
| `org-pull-requests.json` | `GET /api/v5/org/{org}/pull_requests` | Empty. Unlike `/user/pulls`, no paging headers. |
| `user-issues-open.json` | `GET /api/v5/user/issues?filter=assigned&state=open` | Empty. |
| `user-issues-progressing.json` | `… &state=progressing` | 400: `progressing` is documented but rejected. |
| `notifications-mention.json` | `GET /api/v5/notifications?type=mention` | `{ total, list }`, empty. |
| `user-issues-assigned.json` | `GET /api/v5/user/issues?filter=assigned&state=open&sort=updated_at&direction=desc&per_page=50&page=1` | The adapter's query is accepted (`sort=updated_at` is the documented spelling). Empty. |
| `notifications-mention-unread.json` | `GET /api/v5/notifications?type=mention&state=unread&since=…+08:00&per_page=50&page=1` | The adapter's query, with `since` in the documented `yyyy-MM-ddTHH:mm:ss+08:00`, is accepted. Empty, and `total_page` is `0`. |
| `notifications-all.json` | `GET /api/v5/notifications?state=all` | Entry fields: `id`, `type`, `unread`, `html_url`, `content`, `actor`, `created_at`. No `repository` on these entries. |
| `repo-pulls.json` | `GET /api/v5/repos/atomgit-cli/cli/pulls` | List rows (fork PRs): `mergeable`, `can_merge_check`, `notes`, `diff_refs`, `source_git_url`, no `mergeable_state`. |
| `repo-pulls-roles-missing.json` | `GET /api/v5/repos/openHiTLS/openhitls/pulls` | The row for #1968: `assignees: []` and `assignees_number: 0`, while the detail read names four assignees. |
| `repo-pulls-stale-mergeable.json` | `GET /api/v5/repos/openHiTLS/openhitls/pulls?sort=updated&direction=asc` | The row for #1881 says `mergeable: true`. |
| `pull-detail-conflict.json` | `GET /api/v5/repos/openHiTLS/openhitls/pulls/1881` | Same PR, same `updated_at`: `mergeable: false`, `conflict_passed: false`. |
| `pull-detail-open.json` | `GET /api/v5/repos/atomgit-cli/cli/pulls/646` | Every gate except the viewer's `merged_by_user_passed` passes, so `status_without_user_auth: true` and `state: false`. The pipeline is not required, and `ci_state_passed` is true. |
| `pull-detail-approval-required.json` | `GET /api/v5/repos/openHiTLS/openhitls/pulls/1968` | Pipeline and two approvals required. Assignees and approval reviewers with `accept`/`accept_status`. |
| `pull-detail-draft.json` | `GET /api/v5/repos/openHiTLS/openhitls/pulls/1586` | Draft: `work_in_progress_passed: false`. Required pipeline failing: `ci_state_passed: false`. |
| `pull-detail-roles.json` | `GET /api/v5/repos/cann/ops-nn/pulls/17258` | Approval reviewers and assignees, all pending. |
| `pull-detail-merged.json` | `GET /api/v5/repos/atomgit-cli/cli/pulls/654` | Merged: every gate passes and `can_merge_check: true`. |
| `pull-comments.json` | `GET /api/v5/repos/mindspore/hyper-parallel/pulls/2118/comments?per_page=5` | Page 1 of 2, oldest first. Bot comments, and a `diff_comment` with `resolved`. |
| `pull-comments-desc.json` | `GET /api/v5/repos/mindspore/hyper-parallel/pulls/2118/comments?per_page=3&direction=desc` | Newest first. |
| `pull-comments-commands.json` | `GET /api/v5/repos/cann/ops-nn/pulls/16771/comments` | Slash commands from people, CI notices from a bot. Comment users carry no bot flag. |
| `pull-operate-logs.json` | `GET /api/v5/repos/cann/ops-nn/pulls/16771/operate_logs?per_page=50` | The whole log, newest first: virtual merges (`commit`, "update merge request" with the merge's commit ID, here after each `/compile` without a push), reviewers and approvers added (`mr_change`), labels, `merged`. Comments aren't logged. |
| `pull-operate-logs-reset.json` | `GET /api/v5/repos/openHiTLS/openhitls/pulls/1120/operate_logs?per_page=50` | Pushes (`commit`, "added N commit(s), force_push=…" with the new commits' short IDs), acceptances ("Review Gate : pass", "Approval Gate : pass", by the person accepting), and a target-branch change that reset an acceptance ("Reset reviewers: …", "Reset approvers: …"), then the same person accepting again. |
| `pull-detail-accepted.json` | `GET /api/v5/repos/openHiTLS/openhitls/pulls/1120` | The same pull request (merged): an assignee and approval reviewers who accepted (`accept: true`, `accept_status: "approved"`), with no acceptance time. |
| `pull-comments-reply.json` | `GET /api/v5/repos/openHiTLS/openhitls/pulls/1189/comments?per_page=50` | A `diff_comment` with its thread's replies nested in `reply` (the author's "changed this line on …" after a push), which `total_count` doesn't count. |
| `pull-operate-logs-ci-labels.json` | `GET /api/v5/repos/openHiTLS/openhitls/pulls/1968/operate_logs` | An external CI bot reporting through `CI:*` labels. |
| `pull-commits.json` | `GET /api/v5/repos/cann/ops-nn/pulls/16771/commits` | One commit after force pushes. Author date only, with no committer date. |
| `pull-reviews-not-found.json` | `GET /api/v5/repos/mindspore/hyper-parallel/pulls/2118/reviews` | 404 with a third error shape `{ timestamp, status, error, path }`. |
| `actions-runs-pull.json` | `GET /api/v8/repos/atomgit-cli/cli/actions/runs?pull_request_id=646` | The run of the PR's head commit. `head_sha` equals the detail's `head.sha`. |
| `actions-runs-mr.json` | `GET /api/v8/repos/atomgit-cli/cli/actions/runs?event=MR` | Runs of several PRs in one read. Status `COMPLETED`/`FAILED`, times in epoch milliseconds, `pull_request_id` as a string. |
| `repo-issues.json` | `GET /api/v5/repos/cann/cann-local-lm/issues?state=open` | `number` as a string. `issue_state` is a workflow state (`已完成` "done", `待办的` "to do") and is separate from `state`: the done issue is still `open`. `issue_state_detail.serial` is `0` for both. |
| `issue-state-off.json` | `GET /api/v5/repos/my-org/td-sandbox-org/issues/1` | Sandbox organization repository without workflow states, read after setting a state through the API answered 400 "This feature is not enabled": `issue_state: "待办的"` ("to do") with `issue_state_detail: { title: "待办的", serial: 0 }`. The state name is kept. |
| `user-issues-assigned-sandbox.json` | `GET /api/v5/user/issues?filter=assigned&state=open&sort=updated_at&direction=desc&per_page=50&page=1` | Sandbox. The adapter's query with four open issues assigned to the viewer, in a personal and an organization repository, two opened by a helper. The rows carry no `issue_state` or `issue_state_detail`, unlike repository issue reads. |
| `repo-issues-state-progressing.json` | `GET /api/v5/repos/atomgit-cli/cli/issues?state=progressing` | 400 as well. |
| `org-repos.json` | `GET /api/v5/orgs/cann/repos` | `full_name` is a display name (`CANN / cann-local-lm`). Use `path` and `namespace.path`. |
| `repo-nested-owner.json` | `GET /api/v5/repos/hf_mirrors%2FQwen/Qwen3-0.6B` | A three-segment repository. The owner is one `%2F`-encoded segment. |
| `error-no-token.json` | `GET /api/v5/user` without a token | 401 `{ message, docs_url }`. |
| `error-invalid-token.json` | `GET /api/v5/user` with a made-up token | 401 `{ error_code, error_code_name: "UNAUTHORIZED", error_message, trace_id }`. |
| `error-forbidden.json` | `GET /api/v8/orgs/mindspore/actions/runner-groups` | 403, same shape. |
| `error-repo-not-found.json`, `error-pull-not-found.json` | Unknown repository, unknown PR number | 404, same shape. |
| `error-bad-enum.json` | `GET /api/v5/user/pulls?scope=bogus` | 400, same shape. |
| `error-scope-pr.json`, `error-scope-issue.json`, `error-scope-note.json`, `error-scope-note-logs.json`, `error-scope-groups.json` | `/user/pulls`, `/user/issues`, a pull request's comments and its log, `/users/orgs`, with a token that has only Users set to Read-only | 403 `CH.00000403 authByApiAuthScopeHeader failed, requested scope:<scope> is not covered`, naming `read_pr`, `read_issue`, `read_note` (comments and logs) and `read_groups`. |
| `error-actions-forbidden.json` | `GET /api/v8/repos/me/td-sandbox-a/actions/runs`, same token | 403 `error_code_name: "FORBIDDEN"`, "Forbidden": no scope named. |
| `user-pulls-roles-<scope>.json` | `GET /api/v5/user/pulls?state=open&sort=updated&direction=desc&scope=<scope>&per_page=50&page=1` | Sandbox. `need_my_review` lists the pull request naming the viewer in `approval_reviewers` (!8), `need_my_approve` the one naming them in `assignees` (!6, accepted), `assigned_to_me` one naming them in no role (!5), `created_by_me` their own. None lists !7, which names them only in `testers`. Rows look like repository list rows. |
| `pull-detail-role-approver.json`, `pull-detail-role-assignee-accepted.json`, `pull-detail-role-tester.json`, `pull-detail-role-tester-accepted.json`, `pull-detail-role-none.json` | `GET /api/v5/repos/me/td-sandbox-a/pulls/{8,6,7,7,5}` | The viewer as pending approval reviewer, accepted assignee, pending and accepted tester, and in no role. |
| `pull-operate-logs-test-gate.json` | `GET /api/v5/repos/me/td-sandbox-a/pulls/7/operate_logs` | A tester's acceptance: "Test Gate : pass", by the tester. |
| `pull-detail-merge-by-self.json` | `GET /api/v5/repos/me/td-sandbox-b/pulls/1` | "Disable merge by self" on, the author's own pull request: `merge_by_self_passed: false` while `status_without_user_auth` is `true`. |
| `notifications-pull-request.json` | `GET /api/v5/notifications?type=pull_request&state=all&per_page=50&page=1` | `pull_request` notifications, linked as `/pull/N`, with `repository`: one a few seconds after each of !6, !7 and !8 was opened, none for !5, and news on the viewer's own !2 and !3. The text (the title) is redacted. |
| `pull-detail-role-assignee-reset.json` | `GET /api/v5/repos/me/td-sandbox-a/pulls/6` | !6 of `pull-detail-role-assignee-accepted` after the author pushed one commit: the viewer's `accept` is `false` again, the head is the pushed commit, and `updated_at` is the reset's time (accepting had left it at the creation). |
| `pull-operate-logs-reset-push.json` | `GET /api/v5/repos/me/td-sandbox-a/pulls/6/operate_logs` | The viewer's acceptance as assignee ("Approval Gate : pass"), then, by the author, "Reset approvers: me" and a second later the push ("added 1 commit, force_push=false"). |
| `pull-comments-top-level-reply.json` | `GET /api/v5/repos/me/td-sandbox-a/pulls/6/comments` | The viewer's comment after accepting and the author's answer: a new top-level `pr_comment` with its own `discussion_id`, not a reply in the viewer's discussion. |
| `pull-comments-thread-reply.json` | `GET /api/v5/repos/openHiTLS/openhitls/pulls/1965/comments?direction=desc&per_page=50&page=1` | The author (`user-db`) answering a reviewer's inline comments inside their threads. Newest first by the comment that opened each thread: the last thread kept opened a month before the others but holds the newest comment, the author's reply, which left the thread's `updated_at` alone. The same thread holds GitCode's "changed this line on …" note in the author's name. |
| `pull-comments-reply-updated.json` | `GET /api/v5/repos/mindspore/hyper-parallel/pulls/2087/comments?direction=desc&per_page=50&page=1` | The whole answer: ten top-level comments, and a bot's two replies in a thread, the newest comments of the pull request. |
| `repo-pulls-reply-updated.json` | `GET /api/v5/repos/mindspore/hyper-parallel/pulls?state=open&sort=updated&direction=desc&per_page=50&page=1` | The row of the same pull request (2087), whose log has no entry after those replies: its `updated_at` is the replies' time, and `notes` is 10, the top-level count, without the replies. |
