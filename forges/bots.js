/**
 * Triage Desk — telling a bot account by its name, for every forge.
 *
 * GitCode has no bot flag (#70), and GitHub calls a machine user (a bot that
 * runs as an ordinary account) a `User`, so both adapters fall back on the
 * account's name. Each adapter decides what a name that says nothing means:
 * unknown on GitCode, a person on GitHub, whose `User` type is known.
 */

/**
 * `bot`, `bots`, `robot` or `robots` as a whole word of a login: at its start
 * or after a `-`, `_` or `.`, and at its end or before one of those or a
 * digit (`bot`, `ci-bot-a`, `release-robot`, `cann_robot`, `bot2`). Inside a
 * word it says nothing (`abbott`, `bottle`, `robotics`, `talbot`, `cibot`).
 */
const BOT_WORD = /(?:^|[-_.])(?:ro)?bots?(?:$|[-_.\d])/i
/** A display name ending in `（机器人）` ("robot"), as some GitCode bots have, with ASCII or full-width parentheses. */
const ROBOT_SUFFIX = /[(（]\s*机器人\s*[)）]\s*$/

/**
 * Whether an account's login, or its display name when the forge sends one,
 * marks it as a bot. Generic: no login is named.
 * @param {string | null | undefined} login
 * @param {string | null | undefined} [name]
 */
export function namedBot(login, name) {
  return (typeof login === 'string' && BOT_WORD.test(login)) || (typeof name === 'string' && ROBOT_SUFFIX.test(name))
}
