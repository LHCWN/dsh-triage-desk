/**
 * The name rule both forges use to tell a bot account (`forges/bots.js`):
 * `bot`, `bots`, `robot` or `robots` as a whole word of the login, or a
 * `（机器人）` display name.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { namedBot } from '../forges/bots.js'

test('a login with bot or robot as a word between separators, or before a digit, names a bot', () => {
  for (const login of ['bot', 'Bot', 'ci-bot', 'ci-bot-a', 'Docs-Bot', 'deploy-bots', 'bot2', 'release-robot', 'robot-c', 'cann_robot', 'robots_x', 'ci.bot']) {
    assert.equal(namedBot(login), true, login)
  }
})

test('bot inside a word names no bot', () => {
  for (const login of ['abbott', 'bottle', 'robotics', 'talbot', 'cibot', 'botany', '2bot', 'user-a', '', null, undefined]) {
    assert.equal(namedBot(login), false, String(login))
  }
})

test('a display name ending in （机器人）, with full-width or ASCII parentheses, names a bot', () => {
  assert.equal(namedBot('user-bc', 'user-bc（机器人）'), true)
  assert.equal(namedBot('user-bc', 'user-bc (机器人) '), true)
  assert.equal(namedBot('user-bc', '机器人 user-bc'), false)
  assert.equal(namedBot('user-bc', null), false)
})
