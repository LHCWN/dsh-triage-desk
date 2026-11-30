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
const FORBIDDEN_KEYS = new Set(['email', 'iam_id', 'object_id', 'avatar_url', 'photo', 'token', 'access_token', 'private_token'])
/** An email address; `git@<host>:` in an SSH clone URL is not one. */
const EMAIL = /[\w.+-]+@(?![\w.-]+:)[\w-]+(?:\.[\w-]+)+/
/** A run of 20+ letters and digits that mixes upper case, lower case and digits, as API tokens do; hex IDs and SHAs are lower case. */
const tokenLike = (text) => (text.match(/[A-Za-z0-9]{20,}/g) ?? []).some((run) => /[A-Z]/.test(run) && /[a-z]/.test(run) && /\d/.test(run))
const BEARER = /\bBearer\s+(?!<)\S/
const AVATAR = /avatar|cdn-img\.|\.(?:png|jpe?g|gif|webp|svg)(?:[?#]|$)/i
/** Fields of a person object (one with `login` or `username`) that must hold a placeholder. */
const PERSON_KEYS = new Set(['login', 'username', 'name', 'nickname', 'nick_name'])
/** Logins and names of people are placeholders: the recording account is `me`, its organization `my-org`. */
const PLACEHOLDER = /^(?:me|my-org|user-[a-z]{1,2}|ci-bot-[a-z]|robot-[a-z])(?:（机器人）)?$/

const jsonFiles = (dir) => fs.readdirSync(dir, { recursive: true }).filter((file) => file.endsWith('.json')).map((file) => path.join(dir, file))

/** Every problem in one parsed fixture, as `<json path>: <reason>`. */
function problems(value, where = '$') {
  if (Array.isArray(value)) return value.flatMap((item, index) => problems(item, `${where}[${index}]`))
  if (value && typeof value === 'object') {
    const found = []
    const person = 'login' in value || 'username' in value
    for (const [key, item] of Object.entries(value)) {
      const at = `${where}.${key}`
      if (FORBIDDEN_KEYS.has(key.toLowerCase())) found.push(`${at}: forbidden key`)
      if (person && PERSON_KEYS.has(key) && typeof item === 'string' && !PLACEHOLDER.test(item)) {
        found.push(`${at}: not a placeholder login`)
      }
      found.push(...problems(item, at))
    }
    return found
  }
  if (typeof value !== 'string') return []
  return [
    [EMAIL.test(value), 'email address'],
    [tokenLike(value), 'token-like string'],
    [BEARER.test(value), 'bearer credential'],
    [AVATAR.test(value), 'avatar or image URL'],
  ].filter(([hit]) => hit).map(([, reason]) => `${where}: ${reason}`)
}

test('recorded fixtures carry no credentials, emails, avatars or real logins', () => {
  const files = jsonFiles(ROOT)
  assert.ok(files.length > 0, 'no JSON fixtures found')
  const found = files.flatMap((file) =>
    problems(JSON.parse(fs.readFileSync(file, 'utf8'))).map((problem) => `${path.relative(ROOT, file)} ${problem}`))
  assert.deepEqual(found, [])
})

test('the guard catches each kind of leak', () => {
  const leaks = {
    email: { user: { login: 'me', email: 'x' } },
    address: { body: 'write to someone@example.com' },
    token: { note: 'aB3dE5gH7jK9mN1pQ3sT5vX7' },
    bearer: { header: 'Bearer abc' },
    avatar: { user: { login: 'me', avatar_url: null }, icon: 'https://cdn-img.gitcode.com/a/b.png' },
    login: { user: { login: 'real-person' } },
    name: { user: { login: 'me', name: 'Real Name' } },
    iamId: { user: { login: 'me', iam_id: 'x' } },
  }
  for (const [kind, sample] of Object.entries(leaks)) assert.notDeepEqual(problems(sample), [], kind)
  const clean = {
    user: { login: 'user-a', name: 'user-a（机器人）', id: '0000000000000000000000a1' },
    sha: '64e5eb3455f4523a1f0d59914c4fc5a6f972c6c7',
    remote: 'git@gitcode.com:user-a/cli.git',
    header: 'Bearer <token>',
  }
  assert.deepEqual(problems(clean), [])
})
