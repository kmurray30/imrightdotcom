/**
 * A daily backup of the site's own data: every table except the Wikipedia
 * ones (wiki_*: ~100 GB, and rebuildable). A gzipped SQL script of COPYs,
 * all from one moment, written to the web server's volume, which is not the
 * database's. Each file is read back before older ones are let go.
 *
 * To restore: create an empty database, run the migrations of the time
 * (server/db/migrate.js), then `gunzip -c site-<time>.sql.gz | psql <url>`.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';
import copyStreams from 'pg-copy-streams';
import { shouldUseSsl } from '../db/pool.js';

const EVERY_MS = 24 * 60 * 60 * 1000;
const CHECK_MS = 60 * 60 * 1000;
const KEEP = 7;
const KEEP_AT_LEAST = 2; // even when over MAX_BYTES
const MAX_BYTES = 1.5e9;
const FILE = /^site-.*\.sql\.gz$/;

/** Next to the image cache, on the volume; null when there is none. */
export function backupDir() {
  return process.env.IMAGE_CACHE_DIR ? path.resolve(process.env.IMAGE_CACHE_DIR, '../site-backups') : null;
}

const backups = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => FILE.test(name)).sort() : []);

async function* script(client, tables, counts) {
  yield "SET client_encoding = 'UTF8';\nSET session_replication_role = replica;\nBEGIN;\n";
  yield `TRUNCATE ${tables.map((t) => t.name).join(', ')};\n`;
  for (const { name, columns } of tables) {
    yield `COPY ${name} (${columns}) FROM stdin;\n`;
    const copy = client.query(copyStreams.to(`COPY ${name} (${columns}) TO STDOUT`));
    yield* copy;
    counts[name] = copy.rowCount;
    yield '\\.\n';
  }
  const { rows } = await client.query(
    "SELECT format('%I.%I', schemaname, sequencename) AS name, last_value FROM pg_sequences WHERE schemaname IN ('public', 'drizzle') AND sequencename NOT LIKE 'wiki\\_%' AND last_value IS NOT NULL"
  );
  for (const { name, last_value: value } of rows) yield `SELECT setval('${name}', ${value});\n`;
  yield 'COMMIT;\n-- complete\n';
}

/** Reads a backup back: the rows it has per table. Throws when it is damaged or cut short. */
export async function readBackup(file) {
  const counts = {};
  let table = null;
  let last = '';
  const source = fs.createReadStream(file);
  const gunzip = zlib.createGunzip();
  source.on('error', (error) => gunzip.destroy(error));
  // COPY's text format escapes newlines, so a row is always one line.
  for await (const line of readline.createInterface({ input: source.pipe(gunzip), crlfDelay: Infinity })) {
    if (table && line === '\\.') table = null;
    else if (table) counts[table] += 1;
    else {
      const start = /^COPY (\S+) \(.*\) FROM stdin;$/.exec(line);
      if (start) counts[(table = start[1])] = 0;
    }
    last = line;
  }
  if (last !== '-- complete') throw new Error('the backup is cut short');
  return counts;
}

/** Writes one backup and checks it. @returns {Promise<{ file: string, bytes: number, counts: object }>} */
export async function backUpSiteData({ dir = backupDir(), connectionString = process.env.DATABASE_URL } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(dir)) if (name.endsWith('.sql.gz.part')) fs.rmSync(path.join(dir, name));
  const file = path.join(dir, `site-${new Date().toISOString().replace(/[:.]/g, '-')}.sql.gz`);
  const part = `${file}.part`;
  const client = new pg.Client({ connectionString, ssl: shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : false, keepAlive: true });
  client.on('error', () => {}); // surfaced by the failing query instead
  await client.connect();
  const counts = {};
  try {
    await client.query('SET statement_timeout = 0');
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: tables } = await client.query(`
      SELECT format('%I.%I', n.nspname, c.relname) AS name, string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) AS columns
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE c.relkind = 'r' AND n.nspname IN ('public', 'drizzle') AND c.relname NOT LIKE 'wiki\\_%'
        AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
      GROUP BY 1 ORDER BY 1`);
    await pipeline(Readable.from(script(client, tables, counts)), zlib.createGzip(), fs.createWriteStream(part, { mode: 0o600 }));
    const read = await readBackup(part);
    for (const { name } of tables) {
      if (read[name] !== counts[name]) throw new Error(`${name}: wrote ${counts[name]} rows, read back ${read[name]}`);
    }
    fs.renameSync(part, file);
  } catch (error) {
    fs.rmSync(part, { force: true });
    throw error;
  } finally {
    await client.end().catch(() => {});
  }
  prune(dir);
  return { file, bytes: fs.statSync(file).size, counts };
}

function prune(dir) {
  let bytes = 0;
  backups(dir).reverse().forEach((name, i) => {
    const file = path.join(dir, name);
    bytes += fs.statSync(file).size;
    if (i >= KEEP || (i >= KEEP_AT_LEAST && bytes > MAX_BYTES)) fs.rmSync(file);
  });
}

/** Backs up now if the newest backup is over a day old, then keeps checking. */
export function startBackups({ dir = backupDir() } = {}) {
  if (!dir || !process.env.DATABASE_URL) return;
  let busy = false;
  const check = async () => {
    const newest = backups(dir).at(-1);
    if (busy || (newest && Date.now() - fs.statSync(path.join(dir, newest)).mtimeMs < EVERY_MS)) return;
    busy = true;
    try {
      const started = Date.now();
      const { file, bytes, counts } = await backUpSiteData({ dir });
      const rows = Object.entries(counts).map(([name, n]) => `${name.replace(/^public\./, '')} ${n}`).join(', ');
      console.log(`[backup] ${path.basename(file)}: ${(bytes / 1e6).toFixed(1)} MB in ${Math.round((Date.now() - started) / 1000)} s, read back whole; ${backups(dir).length} kept. Rows: ${rows}`);
    } catch (error) {
      console.error('[backup] failed (tried again in an hour):', error?.message ?? error);
    } finally {
      busy = false;
    }
  };
  check();
  setInterval(check, CHECK_MS).unref();
}
