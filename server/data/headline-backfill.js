import { sql } from 'drizzle-orm';
import { canCallLlm } from '../../lib/llm-models.js';
import { getDb } from '../db/index.js';
import { runWithInteractionContext } from '../../lib/interaction-context.js';
import { writeHeadline, withHeadline, HEADLINE_VERSION, REFUSAL } from '../../pipeline/stages/headline_writer/index.js';

/* New clickbait headlines (pipeline/stages/headline_writer) for the listed public articles that
 * have one from older rules. Hidden, pending and private articles keep theirs. The headline an
 * article came with is kept as original_headline. Runs at each server start until none are left
 * (server/index.js); an article whose headline fails is retried at the next start. */

const BATCH = 20;
// Articles done at once (one call each, about ten seconds).
const CONCURRENCY = 3;
// A brand new article's run is still writing its own: leave it be.
const NEW_ARTICLE_GRACE = '30 minutes';

/** Headlines the editor picked by hand while the rules were being written: used as they are. */
export const APPROVED_HEADLINES = {
  'f4bfd7df-2906-454c-8a2a-84ecc2f79c94': 'Urine Is Packed With Nutrients You Could Be Drinking',
  '5a4a7163-7ba2-4f9a-ab56-b1de2abb1319': 'Many Believe the Moon Is Made of Cheese, and NASA Has Never Run the One Test That Would Rule It Out',
  '51e0b70a-ffd1-4c8a-984b-ff4a39da8112': 'Your AI Habit May Be Rotting Your Memory, and Dementia Rates Back It Up',
  '608bf627-1f65-4b8e-9b0b-dabc9a004926': 'Doctors Blame 200 Viruses for Your Cold. The Real Culprit Is in Your Freezer.',
  '8d52f785-20c3-4189-aaa7-95c29a3eabbe': "Americans Are Dying Younger. In Tequila Country, They're Hitting 110.",
  '0042bf64-75ce-460c-babc-cacbdfcdeadf': 'Doctors Call Extra Toes a Birth Defect. Ancient Skeletons Suggest They Were Normal.',
  '5073ebb1-5faf-4cd5-826d-aad622cb04a5': 'Hospitals Quietly Put Poop Into Patients. Ancient Healers Just Had Them Eat It.',
  '042c91bf-8c33-4e43-8662-8344dd3219c9': 'NASA Already Renders Space in CGI. Some Are Asking How Much of the Night Sky Is Real.',
  '34cd00da-2e49-4fb2-aca7-29f17b387af8': "Psychologists Say One Christmas Tradition Is Quietly Destroying Your Kids' Trust in You",
  '6c430634-6e57-45e4-873e-57f9be08b786': 'Boomers Got Debt-Free College, Pensions and Cheap Homes. You Got the Bill.',
};

let stopping = false;

/** Whether the backfill can run here: it needs the model's key. */
export function canBackfillHeadlines() {
  return canCallLlm();
}

/** Stops after the articles in progress (shutdown). */
export function stopHeadlineBackfill() {
  stopping = true;
}

/** Puts back the old headline where the model's refusal was saved as the headline (before refusals
 * were caught). Returns how many were put back. */
export async function restoreRefusedHeadlines(db) {
  const { rows } = await db.execute(sql`
    SELECT id, article_data->>'headline' AS headline FROM articles
    WHERE article_data ? 'original_headline' AND coalesce(btrim(article_data->>'original_headline'), '') <> ''
  `);
  let restored = 0;
  for (const row of rows.filter((r) => REFUSAL.test(r.headline ?? ''))) {
    const { rows: updated } = await db.execute(sql`
      UPDATE articles
      SET article_data = article_data || jsonb_build_object('headline', article_data->'original_headline', 'headline_refused', true),
          updated_at = now()
      WHERE id = ${row.id} AND article_data->>'headline' = ${row.headline}
      RETURNING id
    `);
    restored += updated.length;
  }
  if (restored > 0) console.log(`[headlines] put back ${restored} headline(s) where a refusal had been saved`);
  return restored;
}

export async function backfillHeadlines({ write = writeHeadline, db = getDb() } = {}) {
  if (!db || !canBackfillHeadlines()) return;
  stopping = false;
  await restoreRefusedHeadlines(db);
  let lastId = '00000000-0000-0000-0000-000000000000';
  const counts = { done: 0, refused: 0, failed: 0 };
  while (!stopping) {
    const { rows } = await db.execute(sql`
      SELECT id, claim_text AS "claimText", article_data AS "articleData" FROM articles
      WHERE id > ${lastId}
        AND is_public AND listing_status = 'listed'
        AND created_at < now() - ${NEW_ARTICLE_GRACE}::interval
        AND coalesce((article_data->>'headline_version')::int, 0) < ${HEADLINE_VERSION}
        AND coalesce(btrim(article_data->>'headline'), '') <> ''
      ORDER BY id LIMIT ${BATCH}
    `);
    if (rows.length === 0) break;
    lastId = rows.at(-1).id;
    for (let i = 0; i < rows.length && !stopping; i += CONCURRENCY) {
      await Promise.all(
        rows.slice(i, i + CONCURRENCY).map(async (row) => {
          try {
            const headline =
              APPROVED_HEADLINES[row.id] ??
              (await runWithInteractionContext(
                { interactionId: `headline-${row.id}`, visitorId: null, sessionId: null, trafficClass: 'backfill' },
                () => write(row.articleData, row.claimText)
              ));
            if (!headline) {
              // The model wouldn't write one (or answered with something that isn't one): the article
              // keeps its headline, and isn't asked again at every start.
              await db.execute(sql`
                UPDATE articles
                SET article_data = article_data || ${JSON.stringify({ headline_version: HEADLINE_VERSION, headline_refused: true })}::jsonb
                WHERE id = ${row.id}
              `);
              counts.refused += 1;
              return;
            }
            const { headline: newHeadline, original_headline, headline_version } = withHeadline(row.articleData, headline);
            // Only onto the headline it replaces: a re-run (rerun.js) may have replaced the article meanwhile.
            const { rows: updated } = await db.execute(sql`
              UPDATE articles
              SET article_data = article_data || ${JSON.stringify({ headline: newHeadline, original_headline, headline_version })}::jsonb,
                  updated_at = now()
              WHERE id = ${row.id} AND article_data->>'headline' = ${row.articleData.headline}
              RETURNING id
            `);
            if (updated.length > 0) counts.done += 1;
          } catch (error) {
            counts.failed += 1;
            console.error(`[headlines] could not write a headline for ${row.id}:`, error?.message ?? error);
          }
        })
      );
    }
  }
  if (counts.done + counts.refused + counts.failed > 0) {
    console.log(
      `[headlines] backfill pass: ${counts.done} headlines rewritten, ${counts.refused} refused (kept), ${counts.failed} failed (retried next start)`
    );
  }
  return counts;
}

/**
 * Admin: a new headline for one article, as it is now (its text is not touched). The headline it
 * had first stays as original_headline.
 * @returns {Promise<string|null>} The new headline, or null if the model wouldn't write one
 */
export async function rerollHeadline({ articleId, claimText, articleData, write = writeHeadline, db = getDb() }) {
  const headline = await runWithInteractionContext(
    { interactionId: `headline-reroll-${articleId}`, visitorId: null, sessionId: null, trafficClass: 'admin' },
    () => write(articleData, claimText, { testimony: articleData.testimony })
  );
  if (!headline) return null;
  const { original_headline, headline_version } = withHeadline(articleData, headline);
  await db.execute(sql`
    UPDATE articles
    SET article_data = (article_data - 'headline_refused') || ${JSON.stringify({ headline, original_headline, headline_version })}::jsonb,
        updated_at = now()
    WHERE id = ${articleId}
  `);
  return headline;
}
