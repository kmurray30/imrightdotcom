/** New articles a restart cut off half-written are made again, once. Needs DATABASE_URL. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';

const skip = !process.env.DATABASE_URL && 'needs DATABASE_URL';

test('only half-written articles old enough to be cut off are made again, once', { skip }, async () => {
  const { getDb, schema } = await import('../db/index.js');
  const { finishCutOffArticles } = await import('../data/rerun.js');
  const db = getDb();
  after(() => db.$client?.end());
  const [owner] = await db.insert(schema.users).values({}).returning();
  const add = async (claimText, articleData, minutesAgo) => {
    const [row] = await db
      .insert(schema.articles)
      .values({ ownerUserId: owner.id, claimText, articleData, isPublic: false, createdAt: new Date(Date.now() - minutesAgo * 60_000) })
      .returning();
    return row.id;
  };
  try {
    const cutOff = await add('cut off', { headline: 'h', writing: true }, 10);
    const broken = await add('broke down', { headline: 'h', writing: 'failed' }, 10);
    const others = [await add('being written now', { headline: 'h', writing: true }, 0), await add('whole', { headline: 'h' }, 10)];
    const pass = async () => {
      const made = [];
      await finishCutOffArticles({ regenerate: ({ articleId }) => made.push(articleId) });
      return made;
    };
    const made = await pass();
    assert.ok(made.includes(cutOff) && made.includes(broken));
    assert.ok(!others.some((id) => made.includes(id)));
    await db.execute(sql`
      INSERT INTO article_archives (batch, article_id, claim_text, article_data, listing_status, article_updated_at, attempts)
      VALUES ('admin-regenerate-test', ${cutOff}, 'cut off', '{}'::jsonb, 'pending', now(), 1)
    `);
    assert.ok(!(await pass()).includes(cutOff), 'its regeneration is resumeRegenerations’ to carry on');
  } finally {
    await db.execute(sql`DELETE FROM users WHERE id = ${owner.id}`);
  }
});
