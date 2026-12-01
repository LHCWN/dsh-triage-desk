/**
 * Triage Desk launcher — prompt rendering: item tokens, the section `{links}`
 * block, and size-bounded rendering of a scenario prompt. An item's link is
 * parsed by its forge (`parseForgeUrl`); the template and the tooling note
 * follow the forge (`scenarioTemplate`).
 */

import { asObject, sanitizePromptValue } from './common.js'
import { FORGE_LAUNCH, forgeLaunch, parseForgeUrl } from './forges.js'
import { SCENARIO_REASON_LABELS, SCENARIO_SECTION_IDS, SCENARIO_SECTION_LABELS, scenarioTemplate } from './scenarios.js'

export const MAX_RENDERED_PROMPT = 16_000

/** Login of an item author, which is either a login string or a user object. */
function itemAuthorLogin(item) {
  const author = asObject(item).author
  if (typeof author === 'string') return author
  if (author !== null && typeof author === 'object' && typeof author.login === 'string') return author.login
  return ''
}

/**
 * The link of an item, parsed by its forge: the item's `forge` when it names
 * one (a row from the snapshot), else the forge whose hosts the URL names.
 */
function itemLink(item, forges) {
  const input = asObject(item)
  const forge = typeof input.forge === 'string' && input.forge !== '' ? input.forge : undefined
  return parseForgeUrl(input.url, forges, forge)
}

export function promptVars(item, forges = FORGE_LAUNCH) {
  const parsed = itemLink(item, forges)
  return parsed === null ? null : linkVars(item, parsed)
}

/** The item tokens of `item`, whose link its forge parsed as `parsed`. */
function linkVars(item, parsed) {
  const input = asObject(item)
  let canonical = input.url.trim()
  try {
    canonical = new URL(canonical).href
  } catch {
    return null
  }
  return {
    url: sanitizePromptValue(canonical),
    repo: parsed.slug,
    owner: parsed.owner,
    name: parsed.name,
    number: sanitizePromptValue(input.number) || parsed.number,
    title: sanitizePromptValue(input.title),
    branch: sanitizePromptValue(input.headRefName),
    kind: sanitizePromptValue(input.kind),
    ref: sanitizePromptValue(input.ref),
    author: sanitizePromptValue(itemAuthorLogin(input)),
    reason: sanitizePromptValue(input.reason),
  }
}

function canonicalUrl(value) {
  if (typeof value !== 'string') return null
  try {
    return new URL(value.trim()).href
  } catch {
    return null
  }
}

/**
 * `{ item, link, bullet }` for each item with a link of a known forge, in
 * order: each URL is parsed once per render, whatever the trimming tries.
 */
function linkedItems(items, forges) {
  const entries = []
  for (const item of items) {
    const link = itemLink(item, forges)
    if (link !== null) entries.push({ item, link, bullet: itemBullet(item, link) })
  }
  return entries
}

function todayStamp() {
  return new Date().toISOString().slice(0, 10)
}

function reasonLabel(value) {
  const code = sanitizePromptValue(value)
  if (code === '') return ''
  return SCENARIO_REASON_LABELS[code] || code
}

function sectionLabels(items) {
  const labels = []
  for (const id of SCENARIO_SECTION_IDS) {
    if (items.some((item) => asObject(item).section === id)) labels.push(SCENARIO_SECTION_LABELS[id])
  }
  return labels
}

/** One markdown bullet for an item whose link its forge parsed as `parsed`, or null without a usable URL. */
function itemBullet(item, parsed) {
  const input = asObject(item)
  const url = canonicalUrl(input.url)
  if (url === null) return null
  const repo = parsed.slug
  const title = sanitizePromptValue(input.title) || repo
  const number = sanitizePromptValue(input.number === undefined || input.number === null ? '' : input.number)
  const kind = sanitizePromptValue(input.kind)
  let target = repo
  if (kind === 'branch') {
    const ref = sanitizePromptValue(input.ref)
    if (ref !== '') target += ' branch ' + ref
  } else if (number !== '') {
    target += '#' + number
  }
  let line = `- [${title}](${url}) — ${target}`
  const author = sanitizePromptValue(itemAuthorLogin(input))
  if (author !== '') line += ', author ' + author
  const reason = reasonLabel(input.reason)
  if (reason !== '') line += ', reason: ' + reason
  return line
}

function itemsHeader(items, shown, total) {
  const labels = sectionLabels(items)
  const sections = labels.length > 0 ? labels.join(' + ') : 'unknown'
  const count = shown < total ? `first ${shown} of ${total}` : String(total)
  return `Items: ${count} · sections: ${sections} · date: ${todayStamp()}`
}

/**
 * The header and the bullets of the first `limit` entries (`linkedItems`).
 * `groups`, for entries spanning forges, lists each forge with its tooling
 * note: its shown bullets then follow a heading with its label, and its note.
 */
function itemsBlock(entries, limit, groups = null) {
  const total = entries.length
  const shown = Math.max(0, Math.min(Number.isInteger(limit) ? limit : total, total))
  const lines = [itemsHeader(entries.map((entry) => entry.item), shown, total)]
  const bullets = (list) => list.map((entry) => entry.bullet).filter((bullet) => bullet !== null)
  const included = entries.slice(0, shown)
  if (groups === null) {
    if (shown > 0) lines.push('', ...bullets(included))
  } else {
    for (const { forge, note } of groups) {
      const own = included.filter((entry) => entry.link.forge === forge.id)
      if (own.length === 0) continue
      lines.push('', '### ' + forge.label, '')
      if (note !== '') lines.push(note, '')
      lines.push(...bullets(own))
    }
  }
  return { text: lines.join('\n'), shown, total }
}

/**
 * English item list for section prompts: a header line with the section labels
 * and the date, then one markdown bullet per item. Items without a link of a
 * known forge are skipped.
 */
export function buildItemsBlock(items, forges = FORGE_LAUNCH) {
  const block = itemsBlock(linkedItems(Array.isArray(items) ? items : [], forges))
  return { text: block.text, shown: block.shown, total: block.total }
}

/**
 * What forge `forge` tells an agent whose template (`scenarioTemplate`) is
 * not its `own` text. `linkOnly` tells the forge the template is only the
 * link (`{url}`, `{links}`), where it may say nothing (`''`).
 */
function toolingNote(forge, { text, own }, target) {
  if (own || typeof forge.toolingNote !== 'function') return ''
  return forge.toolingNote({ ...target, linkOnly: text.replace(/\{(?:url|links)\}/g, '').trim() === '' })
}

const SCENARIO_TOKEN_PATTERN = /\{([A-Za-z0-9_-]+)\}/g

/**
 * Replaces only tokens that have a value; any other `{...}` text is kept as-is.
 * The substitution is done in one pass, so rendered values (item titles, links
 * blocks) are never scanned for more tokens.
 */
function renderScenarioTemplate(template, vars) {
  return String(template).replace(SCENARIO_TOKEN_PATTERN, (match, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match,
  )
}

function codePointLength(text) {
  return Array.from(text).length
}

/** Truncates to `limit` Unicode code points without splitting surrogate pairs. */
function truncatePrompt(text, limit = MAX_RENDERED_PROMPT) {
  const points = Array.from(text)
  if (points.length <= limit) return text
  return points.slice(0, limit - 1).join('') + '…'
}

function scenarioSectionLabel(context, items) {
  const wanted = context !== null && typeof context === 'object' && typeof context.section === 'string'
    ? context.section.trim()
    : ''
  if (SCENARIO_SECTION_LABELS[wanted] !== undefined) return SCENARIO_SECTION_LABELS[wanted]
  const labels = sectionLabels(items)
  if (labels.length > 0) return labels.join(' + ')
  return 'unknown'
}

/**
 * Renders a scenario prompt for one item or for a section item list.
 * Returns `{prompt, trimmed}` where `trimmed` is `{shown, total}` only when
 * section bullets had to be dropped to stay under `MAX_RENDERED_PROMPT`.
 * `context.forges` are the registered forges (`FORGE_LAUNCH`); `context.shell`
 * is where the agent runs commands (`posix`, the default, or `powershell`).
 * Rows of one forge get that forge's template (`scenarioTemplate`) and, when
 * it is not the forge's own text, its tooling note at the end. A group that
 * spans forges keeps the scenario's template and lists each forge's links
 * under a heading with that forge's note.
 */
export function buildScenarioPrompt(scenario, context) {
  if (scenario === null || typeof scenario !== 'object' || Array.isArray(scenario)) {
    throw new Error('a scenario is required')
  }
  if (scenario.scope !== 'item' && scenario.scope !== 'section') throw new Error('the scenario scope is invalid')
  const input = context !== null && typeof context === 'object' ? context : {}
  const forges = Array.isArray(input.forges) ? input.forges : FORGE_LAUNCH
  const target = { shell: input.shell === 'powershell' ? 'powershell' : 'posix' }
  const withNote = (text, note) => (note === '' ? text : text + '\n\n' + note)

  if (scenario.scope === 'item') {
    const item = input.item
    if (item === null || item === undefined) throw new Error('an item scenario needs an item')
    const entries = linkedItems([item], forges)
    if (entries.length === 0) throw new Error('the item has no link of a known forge')
    const { link } = entries[0]
    const vars = linkVars(item, link)
    if (vars === null) throw new Error('the item has no link of a known forge')
    const forge = forgeLaunch(link.forge, forges)
    const chosen = scenarioTemplate(scenario, forge, target)
    const template = chosen.text
    const block = itemsBlock(entries, 1).text
    const rendered = renderScenarioTemplate(template, { ...vars, links: block, count: '1', date: todayStamp() })
    let text = rendered.trim()
    if (text === '') text = block
    else if (!template.includes('{url}') && !template.includes('{links}')) text = text + '\n\n' + block
    // The note is kept whole: a long text is cut before it.
    const note = toolingNote(forge, chosen, target)
    const room = note === '' ? MAX_RENDERED_PROMPT : MAX_RENDERED_PROMPT - codePointLength(note) - 2
    return { prompt: withNote(truncatePrompt(text, room), note), trimmed: null }
  }

  if (!Array.isArray(input.items)) throw new Error('a section scenario needs an item list')
  const entries = linkedItems(input.items, forges)
  const items = entries.map((entry) => entry.item)
  const total = entries.length
  const spanned = [...new Set(entries.map((entry) => entry.link.forge))].map((id) => forgeLaunch(id, forges))
  const single = spanned.length === 1 ? spanned[0] : null
  const chosen = scenarioTemplate(scenario, single, target)
  const template = chosen.text
  const note = single === null ? '' : toolingNote(single, chosen, target)
  const groups = spanned.length > 1 ? spanned.map((forge) => ({ forge, note: toolingNote(forge, chosen, target) })) : null
  const hasLinks = template.includes('{links}')
  const vars = {
    section: scenarioSectionLabel(input, items),
    date: todayStamp(),
  }
  const render = (shown) => {
    const block = itemsBlock(entries, shown, groups)
    let text = renderScenarioTemplate(template, { ...vars, count: String(shown), links: block.text }).trim()
    if (!hasLinks) text = text === '' ? block.text : text + '\n\n' + block.text
    text = withNote(text, note)
    if (shown < total) {
      const omitted = total - shown
      text =
        (text === '' ? '' : text + '\n\n') +
        `${omitted} more item(s) were omitted to fit the prompt limit; narrow the filter to include them.`
    }
    return text
  }
  if (total === 0) return { prompt: truncatePrompt(render(0)), trimmed: null }
  for (let shown = total; shown >= 1; shown -= 1) {
    const text = render(shown)
    if (codePointLength(text) <= MAX_RENDERED_PROMPT) {
      return { prompt: text, trimmed: shown < total ? { shown, total } : null }
    }
  }
  throw Object.assign(new Error('No items fit within the prompt limit. Shorten the scenario template or include {links} only once.'), { code: 'no-items-fit' })
}
