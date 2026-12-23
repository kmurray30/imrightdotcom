/** Readers' reports of articles. Needs DATABASE_URL. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';

const skip = !process.env.DATABASE_URL && 'needs DATABASE_URL';
let db, owner, Reports, Listing, Articles;

before(async () => {
  if (skip) return;
  const { getDb, schema } = await import('../db/index.js');
  Reports = await import('../data/reports.js');
  Listing = await import('../data/listing.js');
  Articles = await import('../data/articles.js');
  db = getDb();
  [owner] = await db.insert(schema.users).values({}).returning();
});

after(async () => {
  if (skip) return;
  await db.execute(sql`DELETE FROM users WHERE id = ${owner.id}`);
  await db.$client?.end();
});

async function article(decidedBy = 'editor') {
  const { rows } = await db.execute(sql`
    INSERT INTO articles (owner_user_id, claim_text, article_data, is_public, listing_status, listing_decided_by)
    VALUES (${owner.id}, 'reported claim', '{"headline":"Reported"}'::jsonb, true, 'listed', ${decidedBy}) RETURNING id`);
  return rows[0].id;
}
const status = async (id) => (await db.execute(sql`SELECT listing_status AS s FROM articles WHERE id = ${id}`)).rows[0].s;
const report = (articleId, address, reason = 'hateful') => Reports.reportArticle({ articleId, address, reason });
const open = async (id) => (await Reports.listOpenReports()).find((r) => r.articleId === id);

test('three readers hide an article; one reader reporting again counts once; an admin has the last word', { skip }, async () => {
  const id = await article();
  await report(id, '1.1.1.1');
  await report(id, '1.1.1.1');
  await report(id, '1.1.1.1', 'other');
  await report(id, '1.1.1.2', 'dangerous');
  assert.equal(await status(id), 'listed');
  await report(id, '1.1.1.3');
  assert.equal(await status(id), 'hidden');
  assert.deepEqual([(await open(id)).count, (await open(id)).reasons], [3, ['dangerous', 'hateful']]);

  await Listing.setListing(id, { listed: true, reason: null, decidedBy: 'editor' });
  assert.equal(await status(id), 'hidden');

  await Listing.setListing(id, { listed: true, reason: null, decidedBy: 'admin' });
  await Reports.resolveReports(id);
  assert.equal(await open(id), undefined);
  for (const address of ['2.1.1.1', '2.1.1.2', '2.1.1.3']) await report(id, address);
  assert.equal(await status(id), 'listed');
});

test('bad reports are refused', { skip }, async () => {
  const id = await article();
  await assert.rejects(report(id, '1.1.1.1', 'boring'), { status: 400 });
  await assert.rejects(report('nope', '1.1.1.1'), { status: 404 });
  await assert.rejects(report('00000000-0000-4000-8000-000000000000', '1.1.1.1'), { status: 404 });
});

test('an admin can delete an article they do not own; another reader cannot', { skip }, async () => {
  const id = await article();
  const other = crypto.randomUUID();
  await assert.rejects(Articles.deleteArticle({ articleId: id, userId: other }), { status: 403 });
  await Articles.deleteArticle({ articleId: id, userId: other, isAdmin: true });
  assert.equal(await Articles.getArticleById(id), null);
});
