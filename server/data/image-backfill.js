import { sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { fetchAndDownloadImages } from '../../pipeline/stages/tabloid_generator/index.js';

/* Photos for articles whose run found none (Pixabay had nothing for its term, before the image
 * cache fell back to other terms: lib/image-cache.js). Only the missing ones are fetched; an
 * article's other photos stay as they are. Runs at each server start (server/index.js); an
 * article that still gets none is tried again at the next start. */

// Articles done at once (a few Pixabay searches each).
const CONCURRENCY = 2;
// A brand new article's run is still fetching its own: leave it be.
const NEW_ARTICLE_GRACE = '10 minutes';

let stopping = false;

/** Whether the backfill can run here: it needs Pixabay's key. */
export function canBackfillImages() {
  return Boolean(process.env.PIXABAY_API_KEY?.trim());
}

/** Stops after the articles in progress (shutdown). */
export function stopImageBackfill() {
  stopping = true;
}

/** The article with only the photos it's missing asked for. */
function missingOnly(articleData) {
  const images = articleData.images ?? {};
  return {
    photo_query: images.hero ? null : articleData.photo_query,
    photo_description: articleData.photo_description,
    sections: (articleData.sections ?? []).map((section, index) =>
      images[`section-${index}`] ? {} : { photo_query: section?.photo_query, photo_description: section?.photo_description }
    ),
  };
}

export async function backfillImages() {
  const db = getDb();
  if (!db) return;
  const { rows } = await db.execute(sql`
    SELECT id, article_data AS "articleData" FROM articles
    WHERE coalesce(btrim(article_data->>'photo_query'), '') <> ''
      AND article_data#>>'{images,hero}' IS NULL
      AND article_data->>'slug' IS NOT NULL
      AND created_at < now() - ${NEW_ARTICLE_GRACE}::interval
    ORDER BY created_at DESC
  `);
  if (rows.length === 0) return;
  const counts = { fixed: 0, none: 0, failed: 0 };
  for (let i = 0; i < rows.length && !stopping; i += CONCURRENCY) {
    await Promise.all(
      rows.slice(i, i + CONCURRENCY).map(async ({ id, articleData }) => {
        try {
          const found = Object.fromEntries(await fetchAndDownloadImages(missingOnly(articleData), articleData.slug));
          if (!found.hero) {
            counts.none += 1;
            return;
          }
          // Photos the article already has win, so nothing it shows changes but the missing ones.
          await db.execute(sql`
            UPDATE articles
            SET article_data = jsonb_set(article_data, '{images}', ${JSON.stringify(found)}::jsonb || coalesce(article_data->'images', '{}'::jsonb)),
                updated_at = now()
            WHERE id = ${id}
          `);
          counts.fixed += 1;
          console.log(`[images] found photos for ${id}: ${Object.keys(found).join(', ')}`);
        } catch (error) {
          counts.failed += 1;
          console.error(`[images] could not find photos for ${id}:`, error?.message ?? error);
        }
      })
    );
  }
  console.log(`[images] backfill finished: ${counts.fixed} fixed, ${counts.none} still none, ${counts.failed} failed`);
}
