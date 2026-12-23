/** Search on the public feed. Needs DATABASE_URL. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';

const skip = !process.env.DATABASE_URL && 'needs DATABASE_URL';

test('search finds words of the headline and the claim, in any order, and takes % literally', { skip }, async () => {
  const { getDb, schema } = await import('../db/index.js');
  const { searchArticles } = await import('../data/articles.js');
  const db = getDb();
  after(() => db.$client?.end());
  const [owner] = await db.insert(schema.users).values({}).returning();
  const data = JSON.stringify({ headline: 'Volcanoes Keep Turning It Zyellow' });
  try {
    await db.execute(sql`INSERT INTO articles (owner_user_id, claim_text, article_data, is_public, listing_status) VALUES (${owner.id}, 'the zsky is odd', ${data}::jsonb, true, 'listed')`);
    const found = async (query) => (await searchArticles({ query })).filter((a) => a.claimText === 'the zsky is odd').length;
    assert.equal(await found('zyellow volcanoes'), 1);
    assert.equal(await found('zsky volcanoes'), 1);
    assert.equal(await found('zsky penguins'), 0);
    assert.equal(await found('zsk%odd'), 0);
  } finally {
    await db.execute(sql`DELETE FROM users WHERE id = ${owner.id}`);
  }
});
