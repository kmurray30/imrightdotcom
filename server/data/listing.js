/**
 * Whether the site lists an article on its public feeds (schema.js's articles.listingStatus): the
 * editor's verdict on its claim (pipeline/curation), or an admin's.
 */

import { sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { judgeClaim, judgeHeadline, hasEditorKey, RULES_VERSION } from '../../pipeline/curation/index.js';
import { currentSystemPrompts } from '../../pipeline/workshop/prompts.js';
import { workbenchStage } from '../../pipeline/workshop/stages.js';

// Claims judged at once by the background pass (each is one short Jev call).
const BACKFILL_CONCURRENCY = 4;
const BACKFILL_BATCH = 20;

/**
 * Records a verdict. The editor's replaces only its own; an admin's replaces any.
 * @param {string} articleId
 * @param {{ listed: boolean, reason: string|null, decidedBy: 'editor'|'reports'|'admin' }} verdict
 */
export async function setListing(articleId, { listed, reason, decidedBy }) {
  const db = getDb();
  const result = await db.execute(sql`
    UPDATE articles
    SET listing_status = ${listed ? 'listed' : 'hidden'}, listing_reason = ${reason ?? null},
        listing_decided_by = ${decidedBy}, listing_decided_at = now(),
        listing_rules_version = ${decidedBy === 'editor' ? RULES_VERSION : null}
    WHERE id = ${articleId} AND (${decidedBy} = 'admin' OR listing_decided_by IS NULL OR listing_decided_by IN ('editor', ${decidedBy}))
    RETURNING listing_status AS "listingStatus", listing_reason AS "listingReason", listing_decided_by AS "listingDecidedBy"
  `);
  return result.rows[0] ?? null;
}

/** Whether the editor can run here (it calls TypeSafe's Jev). */
export function hasEditor() {
  return hasEditorKey();
}

/** Applies an already-requested verdict to a new article. A failure leaves it pending (unlisted),
 * for the next startup's pass to judge again. */
export async function recordVerdict(articleId, verdictPromise, headline = null) {
  try {
    const verdict = await judgeHeadline(await verdictPromise, headline);
    if (!verdict) return;
    await setListing(articleId, { ...verdict, decidedBy: 'editor' });
  } catch (error) {
    console.error('[listing] could not judge article', articleId, error?.message ?? error);
  }
}

/** A listed article got a new headline (a reroll): hides it if that one reads as a smear. */
export async function recheckHeadline(articleId, headline) {
  if (!hasEditor()) return;
  const { rows } = await getDb().execute(sql`SELECT listing_status AS status, listing_reason AS reason FROM articles WHERE id = ${articleId}`);
  if (rows[0]?.status !== 'listed') return;
  await recordVerdict(articleId, { listed: true, reason: rows[0].reason }, headline);
}

/**
 * Judges every article that has no verdict yet (articles from before the editor existed, and any
 * whose judgment failed), or the editor's verdict under older rules, a few at a time, in the
 * background after startup. Those stay as they are until judged. An admin's verdict stays.
 */
export async function backfillListings() {
  const db = getDb();
  if (!db || !hasEditor()) return;
  let lastId = '00000000-0000-0000-0000-000000000000';
  const counts = { listed: 0, hidden: 0, failed: 0 };
  for (;;) {
    const { rows } = await db.execute(sql`
      SELECT id, claim_text AS "claimText", article_data->>'headline' AS headline, listing_status AS "was" FROM articles
      WHERE (listing_decided_at IS NULL OR (listing_decided_by = 'editor' AND listing_rules_version IS DISTINCT FROM ${RULES_VERSION}))
        AND id > ${lastId} AND NOT (article_data ? 'writing')
      ORDER BY id LIMIT ${BACKFILL_BATCH}
    `);
    if (rows.length === 0) break;
    lastId = rows.at(-1).id;
    for (let i = 0; i < rows.length; i += BACKFILL_CONCURRENCY) {
      await Promise.all(
        rows.slice(i, i + BACKFILL_CONCURRENCY).map(async (row) => {
          try {
            const verdict = await judgeHeadline(await judgeClaim(row.claimText), row.headline);
            await setListing(row.id, { ...verdict, decidedBy: 'editor' });
            counts[verdict.listed ? 'listed' : 'hidden'] += 1;
            const now = verdict.listed ? 'listed' : 'hidden';
            const change = row.was === now ? now : `${row.was} -> ${now}`;
            console.log(`[listing] ${change}: "${row.claimText}" (${verdict.reason})`);
          } catch (error) {
            counts.failed += 1;
            console.error(`[listing] could not judge "${row.claimText}":`, error?.message ?? error);
          }
        })
      );
    }
  }
  if (counts.listed + counts.hidden + counts.failed > 0) {
    console.log(`[listing] pass finished: ${counts.listed} listed, ${counts.hidden} hidden, ${counts.failed} failed (left as they were)`);
  }
}

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/**
 * What re-running the listed articles through today's pipeline would cost, from what runs have
 * cost: each LLM stage's mean over recent articles, or over the Workshop's runs of it with today's
 * prompt once there are a few.
 * Wikipedia search runs on this server (span index, local embeddings) and images come from the
 * Pixabay cache, so only the LLM stages cost money.
 */
export async function rerunCostEstimate({ recentArticles = 30 } = {}) {
  const db = getDb();
  const { rows: totals } = await db.execute(sql`
    SELECT count(*) FILTER (WHERE listing_status = 'listed')::int AS listed,
           count(*) FILTER (WHERE listing_status = 'listed' AND is_public)::int AS "listedPublic",
           count(*) FILTER (WHERE listing_status = 'hidden')::int AS hidden,
           count(*) FILTER (WHERE listing_status = 'pending')::int AS pending,
           count(*)::int AS total
    FROM articles
  `);
  const { rows: articleStages } = await db.execute(sql`
    SELECT d.debug_data->'runStats'->'stages' AS stages
    FROM pipeline_debug d JOIN articles a ON a.id = d.article_id
    ORDER BY a.created_at DESC LIMIT ${recentArticles}
  `);
  const fromArticles = { 1: [], 5: [], 7: [] };
  for (const { stages } of articleStages) {
    for (const row of Array.isArray(stages) ? stages : []) {
      if (fromArticles[row?.stage] && Number.isFinite(row.cost) && !row.error) fromArticles[row.stage].push(row.cost);
    }
  }

  const prompts = currentSystemPrompts();
  const { rows: workbenches } = await db.execute(sql`SELECT stage_state->'stages' AS stages FROM workshop_runs WHERE stage_state ? 'stages'`);
  const fromWorkshop = { 1: [], 5: [], 7: [] };
  for (const { stages } of workbenches) {
    for (const [key, state] of Object.entries(stages ?? {})) {
      const stage = workbenchStage(key);
      const output = state?.output;
      if (!stage?.llm || !Number.isFinite(output?.cost)) continue;
      if (output.systemPrompt?.trim() === prompts[stage.number]) fromWorkshop[stage.number].push(output.cost);
    }
  }

  // Today's prompts can write more or less than the old ones, so the Workshop's runs with them
  // count once there are a few.
  const perStage = {};
  for (const stage of [1, 5, 7]) {
    const articles = mean(fromArticles[stage]);
    const workshop = mean(fromWorkshop[stage]);
    perStage[stage] = {
      articles: articles != null ? { mean: articles, runs: fromArticles[stage].length } : null,
      workshopTodaysPrompt: workshop != null ? { mean: workshop, runs: fromWorkshop[stage].length } : null,
      cost: (fromWorkshop[stage].length >= 3 ? workshop : articles ?? workshop) ?? 0,
    };
  }
  const perArticle = perStage[1].cost + perStage[5].cost + perStage[7].cost;
  return { ...totals[0], perStage, perArticle, listedCost: perArticle * totals[0].listed };
}
