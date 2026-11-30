/**
 * Triage Desk — GitHub repository slugs: always `owner/name`, two segments.
 */

const SLUG = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/

/** `{ owner, name, slug }` for a GitHub slug, else null. */
export function parseSlug(slug) {
  const match = typeof slug === 'string' ? SLUG.exec(slug) : null
  return match === null ? null : { owner: match[1], name: match[2], slug }
}
