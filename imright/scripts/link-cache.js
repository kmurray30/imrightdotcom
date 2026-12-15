/**
 * Shared cache of citation link checks (table `link_checks`, see db/schema.js), used two ways:
 *
 * 1. While an article is generated (ref_extractor): a link is HEAD-checked only if it isn't in
 *    the cache yet, or if it last passed more than RECHECK_AFTER_MS ago. Results are shared by
 *    every later article that cites the same URL.
 * 2. While an article is read (POST /api/link-status): links on the page that last passed more
 *    than RECHECK_AFTER_MS ago are rechecked in the background, and any link known to be dead is
 *    swapped for its Wikipedia archive copy, when one exists.
 *
 * A dead link is final and never checked again: with an archive copy, the archive is used from
 * then on; without one, the link is unusable and citations that need it are skipped. Timeouts,
 * rate limits, server errors and generic connection failures are not verdicts, so they are never
 * cached.
 *
 * Everything here is best-effort: without DATABASE_URL, or on a database error, it behaves as if
 * the cache were empty, and article generation and pages work exactly as without it.
 */

import { getPool } from './db.js';
import { checkUrl, LinkStatus, IssueType } from '../../utils/linkChecker.js';

export const RECHECK_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** Whether a check result counts as a working link (the citation step's own rule). */
export function isWorkingLink(result) {
  return result.linkStatus === LinkStatus.PROBABLY_VALID || result.linkStatus === LinkStatus.WHITELISTED;
}

/** Whether a check result is a verdict worth remembering, rather than a passing problem. */
export function isCacheableResult(result) {
  if (result.linkStatus === LinkStatus.WHITELISTED) return false; // never HEAD-checked anyway
  if (result.linkStatus === LinkStatus.TIMEOUT) return false;
  return ![IssueType.HTTP_429, IssueType.HTTP_5XX, IssueType.CONNECTION_FAILED].includes(result.issueType);
}

function logFailure(what, error) {
  console.error(`[link-cache] ${what} failed, continuing without the cache:`, error?.message ?? error);
}

/**
 * Cached results that are still trusted: every dead link, and working links checked in the last
 * RECHECK_AFTER_MS. Returns a Map of url -> { linkStatus, issueType: null, detail, cached: true }.
 *
 * @param {string[]} urls
 */
export async function getTrustedResults(urls) {
  const results = new Map();
  const pool = getPool();
  if (!pool || urls.length === 0) return results;
  try {
    const { rows } = await pool.query(
      `SELECT url, link_status, detail FROM link_checks
       WHERE url = ANY($1::text[]) AND (NOT ok OR checked_at > $2)`,
      [urls, new Date(Date.now() - RECHECK_AFTER_MS)]
    );
    for (const row of rows) {
      results.set(row.url, { linkStatus: row.link_status, issueType: null, detail: row.detail ?? '', cached: true });
    }
  } catch (error) {
    logFailure('read', error);
  }
  return results;
}

/**
 * Stores fresh check results (skipping the ones that aren't verdicts), with each URL's archive
 * copy when known. An archive URL already stored is kept if none is given.
 *
 * @param {Array<{ url: string, linkStatus: string, issueType: string | null, detail: string, archiveUrl?: string | null }>} results
 */
export async function recordResults(results) {
  const rows = results.filter(isCacheableResult);
  const pool = getPool();
  if (!pool || rows.length === 0) return;
  try {
    await pool.query(
      `INSERT INTO link_checks (url, ok, link_status, detail, archive_url, checked_at)
       SELECT u, o, s, d, a, now() FROM UNNEST($1::text[], $2::boolean[], $3::text[], $4::text[], $5::text[]) AS t(u, o, s, d, a)
       ON CONFLICT (url) DO UPDATE SET
         ok = EXCLUDED.ok,
         link_status = EXCLUDED.link_status,
         detail = EXCLUDED.detail,
         archive_url = COALESCE(EXCLUDED.archive_url, link_checks.archive_url),
         checked_at = EXCLUDED.checked_at`,
      [
        rows.map((row) => row.url),
        rows.map((row) => isWorkingLink(row)),
        rows.map((row) => row.linkStatus),
        rows.map((row) => row.detail || null),
        rows.map((row) => row.archiveUrl ?? null),
      ]
    );
  } catch (error) {
    logFailure('write', error);
  }
}

/**
 * Remembers archive copies for links that are already cached but had none stored (a link can be
 * cited with an archive copy by one article and without by another).
 *
 * @param {Array<{ url: string, archiveUrl: string }>} pairs
 */
export async function recordArchiveUrls(pairs) {
  const pool = getPool();
  if (!pool || pairs.length === 0) return;
  try {
    await pool.query(
      `UPDATE link_checks SET archive_url = t.a
       FROM UNNEST($1::text[], $2::text[]) AS t(u, a)
       WHERE link_checks.url = t.u AND link_checks.archive_url IS NULL`,
      [pairs.map((pair) => pair.url), pairs.map((pair) => pair.archiveUrl)]
    );
  } catch (error) {
    logFailure('archive write', error);
  }
}

/**
 * For a page being read: returns a Map of url -> archive URL for its links that are known to be
 * dead and have an archive copy. Also starts (never awaited) a recheck of its working links that
 * are due, so a link that has died since is healed for the next reader.
 *
 * @param {string[]} urls
 * @returns {Promise<Map<string, string>>}
 */
export async function resolveLinks(urls) {
  const replacements = new Map();
  const uniqueUrls = [...new Set(urls)].filter(Boolean);
  const pool = getPool();
  if (!pool || uniqueUrls.length === 0) return replacements;

  try {
    const { rows } = await pool.query(
      `SELECT url, ok, archive_url, checked_at FROM link_checks WHERE url = ANY($1::text[])`,
      [uniqueUrls]
    );
    const dueBefore = Date.now() - RECHECK_AFTER_MS;
    const dueUrls = [];
    for (const row of rows) {
      if (!row.ok && row.archive_url) replacements.set(row.url, row.archive_url);
      if (row.ok && new Date(row.checked_at).getTime() < dueBefore) dueUrls.push(row.url);
    }
    for (const url of dueUrls) {
      claimAndRecheck(pool, url).catch((error) => logFailure(`recheck of ${url}`, error));
    }
  } catch (error) {
    logFailure('page lookup', error);
  }
  return replacements;
}

/**
 * Claims a due link before checking it (the UPDATE only matches while it is still due), so many
 * readers of the same page don't all send the same request to the same site.
 */
async function claimAndRecheck(pool, url) {
  const { rowCount } = await pool.query(
    `UPDATE link_checks SET checked_at = now() WHERE url = $1 AND ok AND checked_at < $2`,
    [url, new Date(Date.now() - RECHECK_AFTER_MS)]
  );
  if (rowCount === 0) return;
  const result = await checkUrl(url);
  if (isCacheableResult(result)) await recordResults([{ url, ...result }]);
}
