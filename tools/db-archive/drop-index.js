#!/usr/bin/env node
/**
 * Takes the self-hosted Wikipedia index off a database: drops its wiki_* tables, and nothing else.
 * Only after `archive.js verify` found a restored archive identical (README.md here).
 * Lists what it would drop; DROP=yes drops it. DATABASE_URL.
 */
import pg from 'pg';

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const tables = async () => (await db.query(`
  SELECT c.relname AS name, pg_total_relation_size(c.oid)::float8 / 1e9 AS gb FROM pg_class c
  WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace ORDER BY c.relname`)).rows;
const report = async (title) => {
  const { rows: [{ gb }] } = await db.query('SELECT pg_database_size(current_database())::float8 / 1e9 AS gb');
  console.log(`${title}: ${gb.toFixed(2)} GB\n${(await tables()).map((t) => `  ${t.name}  ${t.gb.toFixed(3)} GB`).join('\n')}`);
};

await report('before');
const index = (await tables()).filter(({ name }) => name.startsWith('wiki_')).map(({ name }) => `public."${name}"`);
if (index.length && process.env.DROP === 'yes') {
  // Without CASCADE: fails, dropping nothing, if one of the site's own tables depends on these.
  await db.query("SET lock_timeout = '20s'");
  await db.query(`DROP TABLE ${index.join(', ')}`);
  await db.query('CHECKPOINT');
  await report(`dropped ${index.length} tables; after`);
} else console.log(`would drop: ${index.join(', ') || 'nothing'}`);
await db.end();
