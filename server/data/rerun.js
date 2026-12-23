/**
 * Re-runs the listed articles through today's pipeline (prompts, span search), in place: each
 * keeps its id, link, likes, comments and listing verdict, and gets new article data and debug
 * data. Its old version goes into article_archives first (schema.js's articleArchives), which also
 * tracks each article's re-run, so a restart resumes where it stopped.
 */

import { canCallLlm } from '../../lib/llm-models.js';
import crypto from 'crypto';
import { sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { runPipeline } from '../../pipeline/index.js';
import { runWithInteractionContext } from '../../lib/interaction-context.js';
import { systemPromptsFromDebugData } from '../../pipeline/workshop/prompts.js';
import { recheckHeadline } from './listing.js';
import { recordPromptVersions } from './prompt-versions.js';
import { createRunState, broadcastEvent, finishRun, progressCallbacks } from './run-events.js';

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
  return canCallLlm();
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
export async function rerunArticle({ articleId, claimText, batch = RERUN_BATCH, pipeline = runPipeline, onProgress, onStepComplete }) {
  const db = getDb();
  if (!(await archiveArticle(db, batch, articleId))) throw new Error('the article is gone');

  // What the claimant told us when the article was first made (personal claims), used again.
  const { rows: [current] = [] } = await db.execute(sql`SELECT article_data->'testimony' AS testimony FROM articles WHERE id = ${articleId}`);
  const testimony = current?.testimony ?? undefined;

  let articleData = null;
  const result = await runWithInteractionContext(
    { interactionId: `rerun-${articleId}`, visitorId: null, sessionId: null, trafficClass: 'rerun' },
    () => pipeline(claimText, { onProgress, onStepComplete, testimony, onPageReady: (_slug, data) => (articleData = data) })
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
  await recheckHeadline(articleId, articleData.headline);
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

// Admin "Regenerate" (POST /api/articles/:id/regenerate): one article, now, in the background, so
// the admin can close the page. Each one is an article_archives row under its own batch name (the
// old version, plus how the run went), so it outlives the server: the page shows its progress on
// any later visit, and one a restart cut off starts again (resumeRegenerations).
const REGENERATE_BATCH_PREFIX = 'admin-regenerate-';
const regenerations = new Map(); // articleId -> { status: 'running' | 'failed', startedAt, error? }

/** A failure, in words an admin can act on. */
export function describeFailure(error) {
  const message = String(error?.message ?? error);
  if (/used all available credits|spending limit/i.test(message)) {
    return 'The xAI account (the writer model) is out of credits or at its monthly spending limit.';
  }
  return message.slice(0, 200);
}

/** Where an admin regeneration of this article stands: { status: 'running' | 'failed', startedAt,
 * error? }, or null when none is running and the last one (in the past day) didn't fail. */
export async function regenerationState(articleId, db = null) {
  const live = regenerations.get(articleId);
  if (live) return live;
  try {
    const { rows } = await (db ?? getDb()).execute(sql`
      SELECT status, error, archived_at AS "startedAt"
      FROM article_archives
      WHERE article_id = ${articleId} AND batch LIKE ${REGENERATE_BATCH_PREFIX + '%'}
        AND archived_at > now() - interval '1 day'
      ORDER BY archived_at DESC
      LIMIT 1
    `);
    const row = rows[0];
    if (!row || row.status === 'done') return null;
    return { status: row.status, startedAt: row.startedAt, ...(row.error ? { error: describeFailure(row.error) } : {}) };
  } catch {
    return null;
  }
}

/** Starts making the article again from its claim, in the background. Returns false if it is
 * already being made again here. `batch` resumes a run a restart cut off. Its progress goes to
 * GET /api/stream/:runId (run-events.js), like a new article's: `runId` names it (one is made up
 * if not given), and regenerationState() tells it to a page that comes back to the article. */
export function regenerateArticle({ articleId, claimText, batch = null, rerun = rerunArticle, runId = null }) {
  if (regenerations.get(articleId)?.status === 'running') return false;
  const startedAt = new Date().toISOString();
  const runBatch = batch ?? `${REGENERATE_BATCH_PREFIX}${startedAt}`;
  const streamId = runId ?? crypto.randomUUID();
  const runState = createRunState(streamId);
  regenerations.set(articleId, { status: 'running', startedAt, runId: streamId });
  inFlight += 1;
  rerun({ articleId, claimText, batch: runBatch, ...progressCallbacks(runState) })
    .then((cost) => {
      regenerations.delete(articleId);
      console.log(`[regenerate] ${articleId} done ($${Number(cost).toFixed(3)})`);
      broadcastEvent(runState, { type: 'ready', articleId, url: `/a/${articleId}` });
      broadcastEvent(runState, { type: 'done' });
    })
    .catch(async (error) => {
      regenerations.set(articleId, { status: 'failed', startedAt, error: describeFailure(error) });
      console.error(`[regenerate] ${articleId} failed:`, error?.message ?? error);
      broadcastEvent(runState, { type: 'error', message: describeFailure(error) });
      await Promise.resolve()
        .then(() => markFailed(getDb(), runBatch, articleId, error))
        .catch(() => {});
    })
    .finally(() => {
      inFlight -= 1;
      finishRun(streamId, runState);
    });
  return streamId;
}

/**
 * Starts again the regenerations a restart cut off: rows still 'running' that this server isn't
 * running. Call it once the server has been up longer than the old one's shutdown drain
 * (railway.toml's drainingSeconds), so a run the old server is still finishing isn't doubled.
 * One that has had MAX_ATTEMPTS goes is marked failed instead.
 */
export async function resumeRegenerations({ db = getDb(), regenerate = regenerateArticle } = {}) {
  const { rows } = await db.execute(sql`
    SELECT r.article_id AS "articleId", r.batch, r.claim_text AS "claimText", r.attempts
    FROM article_archives r
    JOIN articles a ON a.id = r.article_id
    WHERE r.batch LIKE ${REGENERATE_BATCH_PREFIX + '%'} AND r.status = 'running'
      AND r.archived_at > now() - interval '1 day'
  `);
  let resumed = 0;
  for (const row of rows) {
    if (regenerations.get(row.articleId)?.status === 'running') continue;
    if (row.attempts >= MAX_ATTEMPTS) {
      await markFailed(db, row.batch, row.articleId, new Error('Cut off by restarts too many times.'));
      continue;
    }
    if (regenerate({ articleId: row.articleId, claimText: row.claimText, batch: row.batch })) resumed += 1;
  }
  if (resumed) console.log(`[regenerate] resumed ${resumed} regeneration(s) a restart cut off`);
  return resumed;
}

/**
 * Makes again the new articles a restart cut off while they were being written (their pages opened
 * before the end: article_data.writing), and those whose run broke down. Call it when
 * resumeRegenerations is called, before it: after that the regenerations are its to resume.
 */
export async function finishCutOffArticles({ db = getDb(), regenerate = regenerateArticle } = {}) {
  const { rows } = await db.execute(sql`
    SELECT a.id AS "articleId", a.claim_text AS "claimText"
    FROM articles a
    WHERE a.article_data ? 'writing' AND a.created_at BETWEEN now() - interval '1 day' AND now() - interval '4 minutes'
      AND NOT EXISTS (SELECT 1 FROM article_archives r WHERE r.article_id = a.id AND r.batch LIKE ${REGENERATE_BATCH_PREFIX + '%'})
  `);
  for (const { articleId, claimText } of rows) regenerate({ articleId, claimText });
  if (rows.length) console.log(`[regenerate] making ${rows.length} article(s) again that were cut off while being written`);
  return rows.length;
}
