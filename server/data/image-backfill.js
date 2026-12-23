import fs from 'fs';
import path from 'path';
import { sql } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { fetchAndDownloadImages } from '../../pipeline/stages/tabloid_generator/index.js';
import { getArticleImagesRoot } from '../../lib/image-cache.js';
import { canPickHeroPhoto, pickHeroPhoto } from '../../lib/hero-photo/index.js';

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

/** Older articles whose lead photo missed the point, where today's picker (lib/hero-photo) found a
 * clearly better one in a side by side of the whole feed (December 2026). */
const BETTER_HERO_IDS = [
  '8ba93548-7b9b-454d-8e11-b77e51baf031', // The sky is yellow
  'eae9c7e0-e702-4a36-baa0-83decaea03de', // 1+1=3
  '346fda18-6bc5-4e91-be2d-196fc46f0f06', // 6=7
  'c660eade-703f-4643-8947-50d5cb29c182', // Is the sky purple?
  '3f72cd82-09c0-45b0-819e-a8a2e1150e1e', // WiFi and Bluetooth can effect your mood
  '8d2d8067-1680-4231-ad7b-1c8ba085cd17', // Most restaurants have a rat controlling the chefs by pulling
  '1adc9aaf-ab39-4dca-81ff-f9ed0b8f8809', // Putin has the goods on Donald trump
  '90a3243b-52b8-4417-931f-df0e20253b05', // wow players are the biggest larpers and i as a new player co
  'c5c0415a-3bc4-4fe6-adf8-da05914a7687', // DrAndral sekiro playthrough is invalid for skipping prime ow
  '8b589a94-8639-42a9-94a4-bffbbf9aeea2', // Every cell in your body has its own soul
  '1258a7c9-f9c4-45c4-b108-9eb588fd8be0', // Dust mites are killing us
  '5a4a7163-7ba2-4f9a-ab56-b1de2abb1319', // The moon is made of cheese
];
// The new photo gets its own file, so the old one stays on disk.
const NEW_HERO_FILE = 'hero-2.webp';

/** Gives those articles the picker's photo, once each. A failed one is tried at the next start. */
export async function replaceWeakHeroes({ pick = pickHeroPhoto, db = getDb() } = {}) {
  if (!db || !canPickHeroPhoto()) return;
  const { rows } = await db.execute(sql`
    SELECT id, claim_text AS "claimText", article_data->>'slug' AS slug FROM articles
    WHERE id IN (${sql.join(BETTER_HERO_IDS.map((id) => sql`${id}`), sql`, `)}) AND article_data#>>'{images,hero}' = 'hero.webp'
      AND article_data#>'{images,hero-credit}' IS NULL
  `);
  for (const { id, claimText, slug } of rows) {
    if (stopping) return;
    const photo = (await pick(claimText))?.photo;
    if (!photo) continue;
    const dir = path.join(getArticleImagesRoot(), slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(photo.filePath, path.join(dir, NEW_HERO_FILE));
    const { required, ...credit } = photo.credit ?? {};
    const images = { hero: NEW_HERO_FILE, ...(photo.credit && { 'hero-credit': credit }) };
    await db.execute(sql`
      UPDATE articles SET article_data = jsonb_set(article_data, '{images}', article_data->'images' || ${JSON.stringify(images)}::jsonb)
      WHERE id = ${id} AND article_data#>>'{images,hero}' = 'hero.webp'
    `);
    console.log(`[images] new lead photo for "${claimText}": ${credit.url ?? credit.site ?? photo.id}`);
  }
}

/* New lead photos for the public articles, once each (December 2026): they date from before today's
 * picker (lib/hero-photo), or from the hours when its judge was refused and Google's first result was
 * used. The new photo gets its own file, and the old one's name and credit stay in the article data
 * (hero_before), so any of them can be put back. */
const HERO_REDO = { batch: '2026-12-23', madeBefore: '2026-12-23T15:04:00Z', file: 'hero-3.webp', concurrency: 4, maxFailures: 10 };

/**
 * Redoes them, most liked first. An article the picker finds nothing for keeps its photo. One that
 * fails (or whose judge does) is tried again at the next start, and several failures end the pass.
 */
export async function redoHeroes({ pick = pickHeroPhoto, db = getDb(), redo = HERO_REDO } = {}) {
  if (!db || !canPickHeroPhoto()) return null;
  const { rows } = await db.execute(sql`
    SELECT id, claim_text AS "claimText", article_data->>'slug' AS slug FROM articles
    WHERE is_public AND listing_status = 'listed' AND created_at < ${redo.madeBefore}
      AND article_data->>'slug' IS NOT NULL AND article_data->>'hero_redo' IS DISTINCT FROM ${redo.batch}
    ORDER BY like_count DESC, created_at DESC
  `);
  const counts = { changed: 0, kept: 0, failed: 0 };
  if (rows.length === 0) return counts;
  let costUsd = 0;
  const redoOne = async ({ id, claimText, slug }) => {
    const picked = await pick(claimText);
    costUsd += picked?.usage?.costUsd ?? 0;
    const failure = picked ? (picked.details?.error ?? picked.details?.judgeFailed) : 'no answer';
    if (failure) throw new Error(String(failure));
    const { photo } = picked;
    if (!photo) {
      await db.execute(sql`UPDATE articles SET article_data = article_data || ${JSON.stringify({ hero_redo: redo.batch })}::jsonb WHERE id = ${id}`);
      counts.kept += 1;
      return;
    }
    const dir = path.join(getArticleImagesRoot(), slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(photo.filePath, path.join(dir, redo.file));
    const { required, ...credit } = photo.credit ?? {};
    const images = { hero: redo.file, 'hero-credit': photo.credit ? credit : null };
    await db.execute(sql`
      UPDATE articles SET article_data = article_data || jsonb_build_object(
        'hero_redo', ${redo.batch}::text,
        'hero_before', jsonb_build_object('hero', article_data#>'{images,hero}', 'hero-credit', article_data#>'{images,hero-credit}'),
        'images', coalesce(article_data->'images', '{}'::jsonb) || ${JSON.stringify(images)}::jsonb)
      WHERE id = ${id}
    `);
    counts.changed += 1;
  };
  await Promise.all(
    Array.from({ length: redo.concurrency }, async () => {
      while (rows.length > 0 && !stopping && counts.failed < redo.maxFailures) {
        const row = rows.shift();
        try {
          await redoOne(row);
        } catch (error) {
          counts.failed += 1;
          console.error(`[images] no new lead photo for ${row.id}:`, error?.message ?? error);
        }
      }
    })
  );
  console.log(`[images] lead photo redo: ${counts.changed} changed, ${counts.kept} kept, ${counts.failed} failed, ${rows.length} left, $${costUsd.toFixed(3)} for the models`);
  return counts;
}
