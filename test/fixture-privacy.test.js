/**
 * Guards the recorded API answers under `test/fixtures/`: no credential,
 * email, avatar or real account name may be committed. Every `.json` file
 * there is checked, so fixtures recorded for a later forge are covered too.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')

/** Keys the sanitizer drops wherever they appear. */
const FORBIDDEN_KEYS = new Set(['email', 'iam_id', 'object_id', 'avatar_url', 'photo'])
/** Keys that hold a credential: allowed only with a `<placeholder>` value. */
const CREDENTIAL_KEYS = new Set(['token', 'access_token', 'private_token', 'private-token', 'authorization', 'cookie', 'set-cookie', 'password', 'secret'])
/** Opaque IDs that may mix case and digits without being secrets. */
const ID_KEYS = new Set(['node_id', 'cursor', 'startCursor', 'endCursor'])
/** Fields of a person object (one with `login` or `username`) that must hold a placeholder (or be empty). */
const PERSON_KEYS = new Set(['login', 'username', 'name', 'name_cn', 'nickname', 'nick_name'])
/** Keys whose value names a repository as `owner/…/repo` (`human_name` spaces the slashes). */
const REPO_NAME_KEYS = new Set(['full_name', 'full_path', 'path_with_namespace', 'project', 'human_name'])
/** Keys that hold an account's ID anywhere, besides a person object's `id`. */
const USER_ID_KEYS = new Set(['user_id', 'arts_id', 'source_id'])
/** A replaced account ID: a zero-padded counter string, or a small number. */
const isCounterId = (id) => (typeof id === 'string' ? /^0{16}[0-9a-f]+$/.test(id) : Number.isInteger(id) && id < 1_000_000)
/** Logins and names of people are placeholders: the recording account is `me`, its organization `my-org`. */
const PLACEHOLDER = /^(?:me|my-org|user-[a-z]{1,2}|ci-bot-[a-z]|robot-[a-z])(?:（机器人）)?$/
/** Public organizations the fixtures were recorded from (paths and display names); every other account name must be a placeholder. */
const PUBLIC_NAMESPACES = new Set(['atomgit-cli', 'openHiTLS', 'cann', 'CANN', 'mindspore', 'MindSpore', 'hf_mirrors', 'HuggingFace镜像', 'Qwen'])
/** The name git records for a commit's author or committer. */
const GIT_AUTHOR = 'git-author'

const EMAIL = /([\w.+-]+)@[\w-]+(?:\.[\w-]+)+(:?)/g
/** A run of 20+ letters and digits that mixes upper case, lower case and digits, as API tokens do; hex IDs and SHAs are lower case. */
const tokenLike = (text) => (text.match(/[A-Za-z0-9]{20,}/g) ?? []).some((run) => /[A-Z]/.test(run) && /[a-z]/.test(run) && /\d/.test(run))
/** An Authorization value or a token in a query string. */
const CREDENTIAL_TEXT = /\b(?:Bearer|Basic|token)\s+(?!<)[\w.~+/=-]{16,}|[?&](?:access_token|private_token)=(?!<)[^&\s]+/i
const AVATAR = /avatar|cdn-img\.|\.(?:png|jpe?g|gif|webp|svg)(?:[?#]|$)/i
const FORGE_URL = /\bhttps?:\/\/(?:api\.)?(?:gitcode|atomgit)\.com\/([^\s"'?#)]*)/g
const SSH_REMOTE = /\bgit@[\w.-]+:([^\s"']+)/g
const MENTION = /(?<![\w.+-])@([\w-]+(?:\.[\w-]+)*)/g
const PEOPLE_LIST = /\b(?:Add|Remove|Delete|Reset)\s+(?:reviewers|approvers|assignees|testers):\s*([^\n]*)/gi

const jsonFiles = (dir) => fs.readdirSync(dir, { recursive: true }).filter((file) => file.endsWith('.json')).map((file) => path.join(dir, file))
const isPlaceholder = (value) => /^<.*>$/s.test(value)
const allowedName = (name) => PLACEHOLDER.test(name) || PUBLIC_NAMESPACES.has(name)

/** The owner segments a forge link names: `/api/v5/repos/<owner>/…`, `/org/<org>/…`, `/<owner>/…`. */
function linkOwners(linkPath) {
  const segments = linkPath.split('/').filter(Boolean)
  if (segments[0] === 'api') segments.splice(0, 3)
  else if (segments[0] === 'org') segments.shift()
  // A file at the site root (`/llms.txt`) is not an account.
  if (segments.length === 1 && /\.(?:txt|json|xml)$/.test(segments[0])) return []
  return segments.length > 0 ? decodeURIComponent(segments[0]).split('/') : []
}

/** Account names a string mentions: owners in forge links and SSH remotes, @mentions and reviewer lists. */
function accountNames(text, key) {
  const names = [
    ...[...text.matchAll(FORGE_URL)].flatMap((match) => linkOwners(match[1])),
    ...[...text.matchAll(SSH_REMOTE)].flatMap((match) => decodeURIComponent(match[1]).split('/').slice(0, -1)),
    ...[...text.matchAll(MENTION)].map((match) => match[1]),
    ...[...text.matchAll(PEOPLE_LIST)].flatMap((match) => match[1].split(/[,;]\s*/).map((name) => name.trim())),
  ]
  if (REPO_NAME_KEYS.has(key)) names.push(...text.split('/').slice(0, -1).map((name) => name.trim()))
  return names.filter(Boolean)
}

/** Every problem in one parsed fixture, as `<json path>: <reason>`. */
function problems(value, where = '$', key = null, parent = null) {
  if (Array.isArray(value)) return value.flatMap((item, index) => problems(item, `${where}[${index}]`, key, parent))
  if (value && typeof value === 'object') {
    const found = []
    const person = 'login' in value || 'username' in value
    const gitAuthor = (key === 'author' || key === 'committer') && !person
    for (const [k, item] of Object.entries(value)) {
      const at = `${where}.${k}`
      const lower = k.toLowerCase()
      if (FORBIDDEN_KEYS.has(lower)) found.push(`${at}: forbidden key`)
      if (CREDENTIAL_KEYS.has(lower) && !(typeof item === 'string' && (item === '' || isPlaceholder(item)))) found.push(`${at}: credential`)
      if (person && PERSON_KEYS.has(k) && typeof item === 'string' && item !== '' && !PLACEHOLDER.test(item)) found.push(`${at}: not a placeholder login`)
      if (((person && k === 'id') || USER_ID_KEYS.has(k)) && !isCounterId(item)) found.push(`${at}: account ID`)
      if (gitAuthor && k === 'name' && item !== GIT_AUTHOR && !PLACEHOLDER.test(item)) found.push(`${at}: not a placeholder login`)
      if (key === 'namespace' && k === 'path' && !allowedName(item)) found.push(`${at}: account name`)
      found.push(...problems(item, at, k, value))
    }
    return found
  }
  if (typeof value !== 'string') return []
  const emails = [...value.matchAll(EMAIL)].filter(([, local, colon]) => !(local === 'git' && colon === ':'))
  const names = accountNames(value, key).filter((name) => !allowedName(name))
  return [
    [emails.length > 0, 'email address'],
    [!ID_KEYS.has(key) && tokenLike(value), 'token-like string'],
    [CREDENTIAL_TEXT.test(value), 'credential'],
    [/^https?:/.test(value) && AVATAR.test(value), 'avatar or image URL'],
    [names.length > 0, `account name (${names.join(', ')})`],
  ].filter(([hit]) => hit).map(([, reason]) => `${where}: ${reason}`)
}

test('recorded fixtures carry no credentials, emails, avatars or real account names', () => {
  const files = jsonFiles(ROOT)
  assert.ok(files.length > 0, 'no JSON fixtures found')
  const found = files.flatMap((file) =>
    problems(JSON.parse(fs.readFileSync(file, 'utf8'))).map((problem) => `${path.relative(ROOT, file)} ${problem}`))
  assert.deepEqual(found, [])
})

test('the guard catches each kind of leak, one rule per sample', () => {
  const leaks = [
    [{ user: { login: 'me', email: 'x' } }, '$.user.email: forbidden key'],
    [{ user: { login: 'me', iam_id: 'x' } }, '$.user.iam_id: forbidden key'],
    [{ body: 'write to someone@example.com' }, '$.body: email address'],
    [{ url: 'https://bob:secret@gitcode.com:443/x.git' }, '$.url: email address'],
    [{ note: 'aB3dE5gH7jK9mN1pQ3sT5vX7' }, '$.note: token-like string'],
    [{ header: 'Bearer 0123456789abcdef0123' }, '$.header: credential'],
    [{ request: 'GET /api/v5/user?access_token=0123abcd' }, '$.request: credential'],
    [{ 'set-cookie': 'HWWAFSESID=8f2c' }, '$.set-cookie: credential'],
    [{ authorization: 'token abc' }, '$.authorization: credential'],
    [{ icon: 'https://cdn-img.gitcode.com/a/b.png' }, '$.icon: avatar or image URL'],
    [{ user: { login: 'real-person' } }, '$.user.login: not a placeholder login'],
    [{ user: { login: 'me', name: 'Real Name' } }, '$.user.name: not a placeholder login'],
    [{ user: { login: 'me', name_cn: '真名' } }, '$.user.name_cn: not a placeholder login'],
    [{ user: { login: 'me', id: '6a8c03e551146c53058d66d8' } }, '$.user.id: account ID'],
    [{ my_role: { user_id: 12416903 } }, '$.my_role.user_id: account ID'],
    [{ human_name: 'Real Dev / cli' }, '$.human_name: account name (Real Dev)'],
    [{ commit: { author: { name: 'Jane Doe', date: '2026-01-01T00:00:00Z' } } }, '$.commit.author.name: not a placeholder login'],
    [{ repo: { namespace: { path: 'realdev' } } }, '$.repo.namespace.path: account name'],
    [{ html_url: 'https://gitcode.com/realdev/openhitls.git' }, '$.html_url: account name (realdev)'],
    [{ source_git_url: 'git@gitcode.com:realdev/cli.git' }, '$.source_git_url: account name (realdev)'],
    [{ full_name: 'realdev/cli' }, '$.full_name: account name (realdev)'],
    [{ content: 'thanks @realdev' }, '$.content: account name (realdev)'],
    [{ content: 'Add reviewers: user-a,realdev' }, '$.content: account name (realdev)'],
    [{ content: 'Reset approvers: realdev' }, '$.content: account name (realdev)'],
  ]
  for (const [sample, reason] of leaks) assert.deepEqual(problems(sample), [reason], JSON.stringify(sample))
  const clean = {
    user: { login: 'user-a', name: 'user-a（机器人）', name_cn: '', id: '0000000000000000000000a1' },
    my_role: { user_id: 100003 },
    human_name: 'HuggingFace镜像 / Qwen / Qwen3-0.6B',
    commit: { author: { name: GIT_AUTHOR, date: '2026-01-01T00:00:00Z' } },
    sha: '64e5eb3455f4523a1f0d59914c4fc5a6f972c6c7',
    node_id: 'PR_kwDOAbCdEf5xYz12345',
    head: { ref: 'feat/avatar-upload', repo: { namespace: { path: 'user-a' }, full_name: 'user-a / cli' } },
    remote: 'git@gitcode.com:hf_mirrors/Qwen/Qwen3-0.6B.git',
    api: 'https://api.gitcode.com/api/v5/repos/hf_mirrors%2FQwen/Qwen3-0.6B',
    org: 'https://gitcode.com/org/my-org/setting/member',
    header: 'Bearer <token>',
    'set-cookie': '<session cookies>',
    error_message: '401, token not found',
  }
  assert.deepEqual(problems(clean), [])
})
