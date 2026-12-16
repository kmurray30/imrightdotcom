/**
 * Re-runs the listed articles through today's pipeline (prompts, span search), in place: each
 * keeps its id, link, likes, comments and listing verdict, and gets new article data and debug
 * data. Its old version goes into article_archives first (schema.js's articleArchives), which also
 * tracks each article's re-run, so a restart resumes where it stopped.
 */

import { sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { runPipeline } from '../../pipeline/index.js';
import { runWithInteractionContext } from '../../lib/interaction-context.js';
import { systemPromptsFromDebugData } from '../../pipeline/workshop/prompts.js';
import { recordPromptVersions } from './prompt-versions.js';

/** This re-run's name. A new name re-runs the listed articles again (each archived once per name). */
export const RERUN_BATCH = '2026-12-15-new-prompts-span-search';
// Articles made from this time on already came from today's pipeline: they aren't re-run.
const MADE_BEFORE = '2026-12-15T14:45:00Z';
const CONCURRENCY = 2;
const MAX_ATTEMPTS = 3;

let stopping = false;
let inFlight = 0;
let running = null;

/** Re-runs in progress (the server lets them finish before it exits). */
export function rerunsInFlight() {
  return inFlight;
}

/** Starts no more re-runs (the server is shutting down). */
export function stopReruns() {
  stopping = true;
}

/** Whether re-runs can happen here: they need the writer model's key. */
export function canRerun() {
  return Boolean(process.env.XAI_API_KEY?.trim());
}

/** The listed public articles this batch has not re-run yet, most liked first. */
async function articlesToRerun(db, batch, madeBefore) {
  const { rows } = await db.execute(sql`
    SELECT a.id, a.claim_text AS "claimText"
    FROM articles a
    LEFT JOIN article_archives r ON r.article_id = a.id AND r.batch = ${batch}
    WHERE a.is_public AND a.listing_status = 'listed' AND a.created_at < ${madeBefore}
      AND (r.id IS NULL OR (r.status <> 'done' AND r.attempts < ${MAX_ATTEMPTS}))
    ORDER BY a.like_count DESC, a.created_at DESC
  `);
  return rows;
}

/** Copies the article's current version into the archive, once per batch: a retry keeps the copy
 * made before the first attempt. Returns false if the article is gone. */
async function archiveArticle(db, batch, articleId) {
  const { rows } = await db.execute(sql`
    INSERT INTO article_archives (batch, article_id, claim_text, article_data, debug_data, listing_status,
      listing_reason, listing_decided_by, listing_rules_version, article_updated_at, attempts)
    SELECT ${batch}, a.id, a.claim_text, a.article_data, d.debug_data, a.listing_status,
      a.listing_reason, a.listing_decided_by, a.listing_rules_version, a.updated_at, 1
    FROM articles a LEFT JOIN pipeline_debug d ON d.article_id = a.id
    WHERE a.id = ${articleId}
    ON CONFLICT (batch, article_id) DO UPDATE
      SET attempts = article_archives.attempts + 1, status = 'running', error = NULL
    RETURNING id
  `);
  return rows.length > 0;
}

/**
 * Makes the article again from its claim and saves the new version over the old one.
 * @returns {Promise<number>} what the run cost, in US dollars
 */
export async function rerunArticle({ articleId, claimText, batch = RERUN_BATCH, pipeline = runPipeline }) {
  const db = getDb();
  if (!(await archiveArticle(db, batch, articleId))) throw new Error('the article is gone');

  let articleData = null;
  const result = await runWithInteractionContext(
    { interactionId: `rerun-${articleId}`, visitorId: null, sessionId: null, trafficClass: 'rerun' },
    () => pipeline(claimText, { onPageReady: (_slug, data) => (articleData = data) })
  );
  if (!articleData) throw new Error('the pipeline made no article');
  // An article without its rebuttal would be worse than the old one: keep the old one and try again.
  if (!result?.counterarguments) throw new Error('the rebuttal failed');

  const costUsd = result.tokenUsage?.totalCost ?? null;
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      UPDATE articles SET article_data = ${JSON.stringify({ ...articleData, counterarguments: result.counterarguments })}::jsonb,
        updated_at = now()
      WHERE id = ${articleId}
    `);
    await tx.execute(sql`
      INSERT INTO pipeline_debug (article_id, debug_data) VALUES (${articleId}, ${JSON.stringify(result.debugData)}::jsonb)
      ON CONFLICT (article_id) DO UPDATE SET debug_data = EXCLUDED.debug_data
    `);
    await tx.execute(sql`
      UPDATE article_archives SET status = 'done', error = NULL, cost_usd = ${costUsd}, finished_at = now()
      WHERE batch = ${batch} AND article_id = ${articleId}
    `);
  });
  await recordPromptVersions(systemPromptsFromDebugData(result.debugData)).catch((error) =>
    console.error('[rerun] could not record prompt versions:', error?.message ?? error)
  );
  return costUsd ?? 0;
}

async function markFailed(db, batch, articleId, error) {
  await db
    .execute(sql`
      UPDATE article_archives SET status = 'failed', error = ${String(error?.message ?? error).slice(0, 500)}
      WHERE batch = ${batch} AND article_id = ${articleId}
    `)
    .catch(() => {});
}

/**
 * Re-runs every listed public article this batch hasn't yet, a couple at a time, in the background,
 * until none are left: articles listed while it runs join it. Call once the span index is loaded,
 * so runs don't fall back to MediaWiki search. A call while it runs returns the running pass.
 */
export function rerunListedArticles(options = {}) {
  running ??= rerunUntilDone(options).finally(() => (running = null));
  return running;
}

async function rerunUntilDone({ batch = RERUN_BATCH, concurrency = CONCURRENCY, rerun = rerunArticle, madeBefore = MADE_BEFORE } = {}) {
  const db = getDb();
  if (!db || !canRerun()) return;
  const counts = { done: 0, failed: 0, cost: 0 };
  const tried = new Set();
  let total = 0;
  while (!stopping) {
    // Each article is tried once per pass; a failure waits for the next start.
    const queue = (await articlesToRerun(db, batch, madeBefore)).filter(({ id }) => !tried.has(id));
    if (queue.length === 0) break;
    for (const { id } of queue) tried.add(id);
    total += queue.length;
    console.log(`[rerun] ${batch}: ${queue.length} article(s) to re-run, ${concurrency} at a time`);

    const worker = async () => {
      while (!stopping && queue.length > 0) {
        const { id, claimText } = queue.shift();
        inFlight += 1;
        const start = Date.now();
        try {
          const cost = await rerun({ articleId: id, claimText, batch });
          counts.done += 1;
          counts.cost += cost;
          console.log(
            `[rerun] ${counts.done + counts.failed}/${total} done in ${((Date.now() - start) / 1000).toFixed(0)} s, $${cost.toFixed(4)}: "${claimText}" (${id})`
          );
        } catch (error) {
          counts.failed += 1;
          await markFailed(db, batch, id, error);
          console.error(`[rerun] ${counts.done + counts.failed}/${total} failed: "${claimText}" (${id}): ${error?.message ?? error}`);
        } finally {
          inFlight -= 1;
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  }
  if (total > 0) {
    console.log(
      `[rerun] ${batch} ${stopping ? 'stopped (resumes at the next start)' : 'finished'}: ${counts.done} re-run, ${counts.failed} failed, $${counts.cost.toFixed(2)}`
    );
  }
}

// Admin "Regenerate" (POST /api/articles/:id/regenerate): one article, now, archived under its own
// batch name like the bulk re-run. Kept in memory: a restart mid-run just leaves the old version.
const regenerations = new Map(); // articleId -> { status: 'running' | 'failed', startedAt, error? }

/** Where an admin regeneration of this article stands: null when none has run since the server
 * started, or the last one finished. */
export function regenerationState(articleId) {
  return regenerations.get(articleId) ?? null;
}

/** Starts making the article again from its claim, in the background. Returns false if it is
 * already being made again. */
export function regenerateArticle({ articleId, claimText, rerun = rerunArticle }) {
  if (regenerations.get(articleId)?.status === 'running') return false;
  const startedAt = new Date().toISOString();
  const batch = `admin-regenerate-${startedAt}`;
  regenerations.set(articleId, { status: 'running', startedAt });
  inFlight += 1;
  rerun({ articleId, claimText, batch })
    .then((cost) => {
      regenerations.delete(articleId);
      console.log(`[regenerate] ${articleId} done ($${Number(cost).toFixed(3)})`);
    })
    .catch(async (error) => {
      regenerations.set(articleId, { status: 'failed', startedAt, error: String(error?.message ?? error).slice(0, 200) });
      console.error(`[regenerate] ${articleId} failed:`, error?.message ?? error);
      await Promise.resolve()
        .then(() => markFailed(getDb(), batch, articleId, error))
        .catch(() => {});
    })
    .finally(() => (inFlight -= 1));
  return true;
}
