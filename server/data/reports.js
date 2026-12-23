/**
 * Readers' reports of articles. Enough of them take an article off the public feeds until an admin
 * decides; it still opens by its link, and an admin's earlier decision stands.
 */

import crypto from 'crypto';
import { sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { HttpError } from '../http-error.js';
import { setListing } from './listing.js';

const REASONS = ['hateful', 'private_person', 'dangerous', 'sexual', 'other'];
const HIDE_AT = 3;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function reportArticle({ articleId, reason, address }) {
  if (!REASONS.includes(reason)) throw new HttpError(400, 'invalid_reason');
  if (!UUID.test(articleId)) throw new HttpError(404, 'article_not_found');
  const db = getDb();
  const { rows: found } = await db.execute(sql`SELECT listing_status AS status FROM articles WHERE id = ${articleId}`);
  if (!found[0]) throw new HttpError(404, 'article_not_found');

  const reporter = crypto.createHash('sha256').update(`${articleId} ${address}`).digest('hex');
  await db.execute(sql`
    INSERT INTO article_reports (article_id, reporter, reason) VALUES (${articleId}, ${reporter}, ${reason})
    ON CONFLICT DO NOTHING
  `);
  if (found[0].status !== 'listed') return;
  const { rows } = await db.execute(sql`
    SELECT count(*)::int AS open FROM article_reports WHERE article_id = ${articleId} AND resolved_at IS NULL
  `);
  if (rows[0].open >= HIDE_AT) {
    await setListing(articleId, { listed: false, reason: `Reported by ${rows[0].open} readers.`, decidedBy: 'reports' });
  }
}

/** An admin has decided on the article. */
export async function resolveReports(articleId) {
  await getDb().execute(sql`UPDATE article_reports SET resolved_at = now() WHERE article_id = ${articleId} AND resolved_at IS NULL`);
}

/** Articles with reports nobody has decided on, most reported first. */
export async function listOpenReports({ limit = 100 } = {}) {
  const { rows } = await getDb().execute(sql`
    SELECT a.id AS "articleId", a.claim_text AS "claimText", a.article_data->>'headline' AS headline,
           (a.is_public AND a.listing_status = 'listed') AS "onFeed",
           count(*)::int AS count, array_agg(DISTINCT r.reason) AS reasons
    FROM article_reports r JOIN articles a ON a.id = r.article_id
    WHERE r.resolved_at IS NULL
    GROUP BY a.id ORDER BY count(*) DESC, max(r.created_at) DESC LIMIT ${limit}
  `);
  return rows;
}
