import fs from 'fs';
import path from 'path';

/**
 * Convert claim/topic to a safe filename slug: lowercase, spaces to hyphens, strip non-alphanumeric.
 *
 * @param {string} claim - The claim or topic string
 * @returns {string} - Filename-safe slug (e.g. "Foo Bar!" -> "foo-bar")
 */
export function slugify(claim) {
  return (
    claim
      .toLowerCase()
      .trim()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9-]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
    || 'untitled'
  );
}

/**
 * The newest run saved in any of `dirs` for a claim. Runs are saved as <slugified claim>-<8 hex
 * characters> (older ones without the suffix), so a claim can match several; a full slug matches
 * exactly. Returns the slug, or null.
 *
 * @param {string} claimOrSlug
 * @param {string[]} dirs - Absolute paths of folders holding <slug>.<ext> files
 */
export function findSavedSlug(claimOrSlug, dirs) {
  const base = slugify(claimOrSlug);
  const pattern = new RegExp(`^${base}(-[0-9a-f]{8})?\\.[a-z]+$`); // slugs are only [a-z0-9-]
  let newest = null;
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!pattern.test(name)) continue;
      const mtimeMs = fs.statSync(path.join(dir, name)).mtimeMs;
      if (!newest || mtimeMs > newest.mtimeMs) newest = { slug: name.replace(/\.[a-z]+$/, ''), mtimeMs };
    }
  }
  return newest?.slug ?? null;
}
