import { sql } from 'drizzle-orm';
import { canCallLlm } from '../../lib/llm-models.js';
import { getDb } from '../db/index.js';
import { runWithInteractionContext } from '../../lib/interaction-context.js';
import { generateCounterarguments } from '../../pipeline/stages/counterarguer/index.js';

/* RealityCheck's alerts (the counterarguments) for articles whose alerts are
 * missing or out of date: none at all, not one per section, or from before
 * alerts said what kind of error they caught (no `type`, so every one of them
 * read "Suspicious Claim"). Made again from the article as it is, with today's
 * counterarguer prompt, and merged in. Runs at each server start until none
 * are left (server/index.js); an article whose alerts fail again is retried
 * at the next start. */

const BATCH = 20;
// Articles done at once (each makes one call per section, all at once).
const CONCURRENCY = 2;
// A brand new article's alerts are still being made by its own run: leave it be.
const NEW_ARTICLE_GRACE = '30 minutes';

let stopping = false;

/** Whether the backfill can run here: it needs the writer model's key. */
export function canBackfillCounterarguments() {
  return canCallLlm();
}

/** Stops after the articles in progress (shutdown). */
export function stopCounterargumentBackfill() {
  stopping = true;
}

/** True when every section has an alert that says what kind of error it is,
 * or that the section checks out (verdict 'clean', which has no kind). */
export function counterargumentsComplete(articleData) {
  const sections = articleData?.sections ?? [];
  const alerts = articleData?.counterarguments;
  if (!Array.isArray(alerts) || alerts.length !== sections.length) return false;
  return alerts.every(
    (alert) => alert?.verdict === 'clean' || (typeof alert?.type === 'string' && alert.type.trim() !== '')
  );
}

export async function backfillCounterarguments({ generate = generateCounterarguments } = {}) {
  const db = getDb();
  if (!db || !canBackfillCounterarguments()) return;
  stopping = false;
  let lastId = '00000000-0000-0000-0000-000000000000';
  const counts = { done: 0, failed: 0 };
  while (!stopping) {
    const { rows } = await db.execute(sql`
      SELECT id, claim_text AS "claimText", article_data AS "articleData" FROM articles
      WHERE id > ${lastId}
        AND created_at < now() - ${NEW_ARTICLE_GRACE}::interval
        AND NOT (article_data ? 'writing')
        AND jsonb_typeof(article_data->'sections') = 'array'
        AND jsonb_array_length(article_data->'sections') > 0
        AND (
          jsonb_typeof(article_data->'counterarguments') IS DISTINCT FROM 'array'
          OR jsonb_array_length(article_data->'counterarguments') <> jsonb_array_length(article_data->'sections')
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(article_data->'counterarguments') AS alert
            WHERE coalesce(btrim(alert->>'type'), '') = ''
              AND coalesce(alert->>'verdict', '') <> 'clean'
          )
        )
      ORDER BY id LIMIT ${BATCH}
    `);
    if (rows.length === 0) break;
    lastId = rows.at(-1).id;
    for (let i = 0; i < rows.length && !stopping; i += CONCURRENCY) {
      await Promise.all(
        rows.slice(i, i + CONCURRENCY).map(async (row) => {
          try {
            const { counterarguments } = await runWithInteractionContext(
              { interactionId: `alerts-${row.id}`, visitorId: null, sessionId: null, trafficClass: 'backfill' },
              () => generate(row.articleData, row.claimText)
            );
            // Keep the old alerts if the new ones came back empty (the model failed every section).
            if (!counterarguments?.some((alert) => alert.type || alert.blurb)) throw new Error('no alerts came back');
            // Only onto the article they were written for: a re-run (rerun.js) may have replaced it meanwhile.
            const { rows: updated } = await db.execute(sql`
              UPDATE articles
              SET article_data = article_data || ${JSON.stringify({ counterarguments })}::jsonb, updated_at = now()
              WHERE id = ${row.id} AND article_data->'sections' = ${JSON.stringify(row.articleData.sections)}::jsonb
              RETURNING id
            `);
            if (updated.length === 0) return;
            counts.done += 1;
          } catch (error) {
            counts.failed += 1;
            console.error(`[alerts] could not remake the alerts for ${row.id}:`, error?.message ?? error);
          }
        })
      );
    }
  }
  if (counts.done + counts.failed > 0) {
    console.log(`[alerts] backfill pass: ${counts.done} articles' alerts remade, ${counts.failed} failed (retried next start)`);
  }
}
