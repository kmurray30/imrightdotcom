/** New lead photos for the picked older articles. Needs DATABASE_URL. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { sql } from 'drizzle-orm';

const skip = !process.env.DATABASE_URL && 'needs DATABASE_URL';
const ID = '8ba93548-7b9b-454d-8e11-b77e51baf031'; // on the list

test('a listed older article gets the new photo and its credit once; the old file stays', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heroes-'));
  process.env.IMAGE_CACHE_DIR = dir;
  const { getDb, schema } = await import('../db/index.js');
  const { getArticleImagesRoot } = await import('../../lib/image-cache.js');
  const { replaceWeakHeroes } = await import('../data/image-backfill.js');
  process.env.SERPER_API_KEY ||= 'test';
  const db = getDb();
  after(() => db.$client?.end());
  const slug = 'test-weak-hero';
  const folder = path.join(getArticleImagesRoot(), slug);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'hero.webp'), 'old');
  const fresh = path.join(dir, 'fresh.webp');
  fs.writeFileSync(fresh, 'new');
  let picks = 0;
  const pick = async () => (picks++, { photo: { id: 1, filePath: fresh, credit: { site: 'Pexels', url: 'https://pexels.com/1', required: true } } });
  const [owner] = await db.insert(schema.users).values({}).returning();
  try {
    await db.execute(sql`INSERT INTO articles (id, owner_user_id, claim_text, article_data) VALUES (${ID}, ${owner.id}, 'The sky is yellow', ${JSON.stringify({ slug, headline: 'h', images: { hero: 'hero.webp', 'section-0': 's.webp' } })}::jsonb)`);
    await replaceWeakHeroes({ pick, db });
    await replaceWeakHeroes({ pick, db });
    const { rows } = await db.execute(sql`SELECT article_data->'images' AS images FROM articles WHERE id = ${ID}`);
    assert.deepEqual(rows[0].images, { hero: 'hero-2.webp', 'hero-credit': { site: 'Pexels', url: 'https://pexels.com/1' }, 'section-0': 's.webp' });
    assert.equal(picks, 1);
    assert.equal(fs.readFileSync(path.join(folder, 'hero.webp'), 'utf8'), 'old');
    assert.equal(fs.readFileSync(path.join(folder, 'hero-2.webp'), 'utf8'), 'new');
  } finally {
    await db.execute(sql`DELETE FROM users WHERE id = ${owner.id}`);
    fs.rmSync(folder, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
