/** The admin page's repeat-visitor report. Needs DATABASE_URL. It counts everyone, so it runs in a
 * database of its own on that server, away from the other tests' users. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { sql } from 'drizzle-orm';

const skip = !process.env.DATABASE_URL && 'needs DATABASE_URL';
const HOUR = 60 * 60 * 1000;
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Safari/604.1';
const NAME = `repeat_visitors_test_${process.pid}`;
const SERVER = process.env.DATABASE_URL;
let db, Report, start;

async function onServer(statement) {
  const client = new pg.Client({ connectionString: SERVER });
  await client.connect();
  await client.query(statement);
  await client.end();
}

before(async () => {
  if (skip) return;
  await onServer(`CREATE DATABASE ${NAME}`);
  const url = new URL(SERVER);
  url.pathname = `/${NAME}`;
  process.env.DATABASE_URL = url.href;
  await (await import('../db/migrate.js')).runMigrations();
  db = (await import('../db/index.js')).getDb();
  Report = await import('../data/repeat-visitors.js');
  start = await Report.repeatVisitorReport({ days: 30 });
});

after(async () => {
  if (skip) return;
  await db.$client?.end();
  await onServer(`DROP DATABASE ${NAME} WITH (FORCE)`);
});

/** A browser with a guest, which made articles this many hours ago. */
async function browser(hoursAgo = [], { isAdmin = false, userAgent = PHONE } = {}) {
  const cookie = crypto.randomUUID();
  const visitorId = crypto.randomUUID();
  const { rows: [{ id }] } = await db.execute(sql`INSERT INTO users (guest_cookie_id, is_admin) VALUES (${cookie}, ${isAdmin}) RETURNING id`);
  const articles = [];
  for (const h of hoursAgo) articles.push(await make(id, h));
  const req = { identity: { visitorId }, user: { id, isGuest: true }, headers: { cookie: `imright_guest=${cookie}`, 'user-agent': userAgent } };
  return { id, visitorId, req, articles };
}
async function make(owner, hoursAgo) {
  const at = new Date(Date.now() - hoursAgo * HOUR).toISOString();
  const { rows } = await db.execute(sql`INSERT INTO articles (owner_user_id, claim_text, article_data, created_at) VALUES (${owner}, 'x', '{}'::jsonb, ${at}) RETURNING id`);
  return rows[0].id;
}
const read = (visitorId, articleId, hoursAgo) =>
  db.execute(sql`INSERT INTO article_views (article_id, visitor_id, created_at) VALUES (${articleId}, ${visitorId}, ${new Date(Date.now() - hoursAgo * HOUR).toISOString()})`);
/** What the report counts since the last look. */
async function added(who = 'makers', days = 30) {
  const now = await Report.repeatVisitorReport({ days });
  const change = { people: now[who].people - start[who].people, returning: now[who].returning - start[who].returning };
  start = now;
  return change;
}

test('coming back is a visit after a gap, not a second article or a midnight', { skip }, async () => {
  await browser([50, 49, 45]);
  assert.deepEqual(await added(), { people: 1, returning: 0 });
  const regular = await browser([200, 100, 2]);
  assert.deepEqual(await added(), { people: 1, returning: 1 });
  const { regulars, makers } = await Report.repeatVisitorReport({ days: 7, timeZone: 'America/Los_Angeles' });
  assert.deepEqual([regulars.find((r) => r.name === `Guest ${regular.id.slice(0, 4)}`)?.visits], [3]);
  assert.ok(makers.cameBack[0].people >= 1 && makers.cameBack[0].people <= makers.cameBack[0].of);
});

test('a failed run counts, and one with an article counts once', { skip }, async () => {
  const { id, articles } = await browser([30]);
  await db.execute(sql`INSERT INTO pipeline_runs (id, owner_user_id, claim_text, article_id, created_at) VALUES (gen_random_uuid(), ${id}, 'x', ${articles[0]}, now() - interval '30 hours')`);
  assert.deepEqual(await added(), { people: 1, returning: 0 });
  await db.execute(sql`INSERT INTO pipeline_runs (id, owner_user_id, claim_text, status) VALUES (gen_random_uuid(), ${id}, 'x', 'error')`);
  assert.deepEqual(await added(), { people: 0, returning: 1 });
});

test("an admin's browser is left out signed out too, with what it did before and any later guest", { skip }, async () => {
  const mine = await browser([80, 1]);
  await read(mine.visitorId, mine.articles[0], 5);
  assert.deepEqual(await added('makers'), { people: 1, returning: 1 });

  await Report.noteAdminDevice({ ...mine.req, user: { id: crypto.randomUUID(), isGuest: false, isAdmin: true } });
  const now = await Report.repeatVisitorReport({ days: 30 });
  assert.equal(now.makers.people, start.makers.people - 1);
  assert.equal(now.leftOut, start.leftOut + 2);
  start = now;

  const laterGuest = await browser([1]);
  await Report.noteVisitor({ ...laterGuest.req, identity: { visitorId: mine.visitorId } });
  assert.deepEqual(await added(), { people: 0, returning: 0 });
});

test('scripts and admin accounts are left out; an ordinary visitor is not', { skip }, async () => {
  const script = await browser([1], { userAgent: 'node' });
  await Report.noteVisitor(script.req);
  await browser([1], { isAdmin: true });
  assert.deepEqual(await added(), { people: 0, returning: 0 });
  const person = await browser([1]);
  await Report.noteVisitor(person.req);
  assert.deepEqual(await added(), { people: 1, returning: 0 });
  await read(person.visitorId, person.articles[0], 1);
  assert.deepEqual(await added('readers'), { people: 1, returning: 0 });
});
