/**
 * Triage Desk — GitCode repository slugs: `owner/name`, where the owner is a
 * namespace path that may nest (`hf_mirrors/Qwen/Qwen3-0.6B`, see
 * `test/fixtures/gitcode/repo-nested-owner.json`).
 */

/** One namespace or repository path segment as GitCode spells it. */
export const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/
/** The longest slug kept; the launcher's repository keys allow 300 characters with the prefix. */
const MAX_SLUG = 255

/** `{ owner, name, slug }` for a GitCode slug (the owner may have several segments), else null. */
export function parseSlug(slug) {
  if (typeof slug !== 'string' || slug.length > MAX_SLUG) return null
  const segments = slug.split('/')
  if (segments.length < 2 || !segments.every((segment) => SEGMENT.test(segment))) return null
  const name = segments.pop()
  return { owner: segments.join('/'), name, slug }
}
