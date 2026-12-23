/** New lead photos for the public articles. Needs DATABASE_URL. Everything it writes to the database is rolled back. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { sql } from 'drizzle-orm';

const skip = !process.env.DATABASE_URL && 'needs DATABASE_URL';

test('a public article gets a new photo and credit once, and the old ones are kept', { skip }, async () => {
  const dir = path.join(os.tmpdir(), 'imright-redo-heroes-test');
  process.env.IMAGE_CACHE_DIR = dir;
  process.env.SERPER_API_KEY ||= 'test';
  const { getDb, schema } = await import('../db/index.js');
  const { getArticleImagesRoot } = await import('../../lib/image-cache.js');
  const { redoHeroes } = await import('../data/image-backfill.js');
  const db = getDb();
  after(() => db.$client?.end());
  fs.mkdirSync(dir, { recursive: true });
  const fresh = path.join(dir, 'fresh.webp');
  fs.writeFileSync(fresh, 'new');
  // Long ago, so no other article in this database is old enough to be picked up.
  const redo = { batch: 'test', madeBefore: '2001-01-01T00:00:00Z', file: 'hero-3.webp', concurrency: 2, maxFailures: 10 };
  const asked = [];
  const pick = async (claim) => {
    asked.push(claim);
    if (claim === 'nothing') return { photo: null, details: {} };
    if (claim === 'unjudged') return { photo: { id: 2, filePath: fresh }, details: { judgeFailed: '401' } };
    return { photo: { id: 1, filePath: fresh, credit: { site: 'Pexels', required: true } }, details: {}, usage: { costUsd: 0.001 } };
  };
  const rolledBack = new Error('roll back');
  await assert.rejects(
    db.transaction(async (tx) => {
      const [owner] = await tx.insert(schema.users).values({}).returning();
      const add = async (claim, isPublic = true) => {
        const slug = `test-redo-${claim}`;
        fs.mkdirSync(path.join(getArticleImagesRoot(), slug), { recursive: true });
        fs.writeFileSync(path.join(getArticleImagesRoot(), slug, 'hero.webp'), 'old');
        const data = { slug, headline: 'h', images: { hero: 'hero.webp', 'hero-credit': { site: 'Old' }, 'section-0': 's.webp' } };
        await tx.execute(sql`INSERT INTO articles (owner_user_id, claim_text, is_public, listing_status, article_data, created_at)
          VALUES (${owner.id}, ${claim}, ${isPublic}, 'listed', ${JSON.stringify(data)}::jsonb, '2000-01-01')`);
      };
      const read = async (claim) => (await tx.execute(sql`SELECT article_data AS d FROM articles WHERE owner_user_id = ${owner.id} AND claim_text = ${claim}`)).rows[0].d;
      for (const claim of ['sky', 'nothing', 'unjudged']) await add(claim);
      await add('private', false);
      assert.deepEqual(await redoHeroes({ pick, db: tx, redo }), { changed: 1, kept: 1, failed: 1 });
      await redoHeroes({ pick, db: tx, redo });
      const sky = await read('sky');
      assert.deepEqual(sky.images, { hero: 'hero-3.webp', 'hero-credit': { site: 'Pexels' }, 'section-0': 's.webp' });
      assert.deepEqual(sky.hero_before, { hero: 'hero.webp', 'hero-credit': { site: 'Old' } });
      const folder = path.join(getArticleImagesRoot(), sky.slug);
      assert.equal(fs.readFileSync(path.join(folder, 'hero.webp'), 'utf8'), 'old');
      assert.equal(fs.readFileSync(path.join(folder, 'hero-3.webp'), 'utf8'), 'new');
      for (const claim of ['nothing', 'unjudged']) assert.equal((await read(claim)).images.hero, 'hero.webp');
      // Done ones aren't asked for again; the one whose judge failed is.
      assert.deepEqual(asked.sort(), ['nothing', 'sky', 'unjudged', 'unjudged']);
      throw rolledBack;
    }),
    (error) => error === rolledBack || Promise.reject(error)
  );
});
