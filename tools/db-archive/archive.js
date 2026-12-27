#!/usr/bin/env node
/**
 * A complete copy of the database in files, and back: every table, index, constraint and sequence.
 * See README.md here for the commands.
 *
 *   dump      database → bucket. One snapshot, so the copy is one moment in time.
 *   links     writes download.sh, which fetches the whole archive with curl (links last 7 days)
 *   restore   bucket or folder → an EMPTY database
 *   verify    compares a database with the archive, byte for byte, table by table
 *
 * Each table is read in the order of its primary key with COPY … (FORMAT binary) and compressed with
 * zstd; the big ones in chunks. manifest.json has each file's size and checksum, and the checksum of
 * its uncompressed rows, which `verify` recomputes from the restored database.
 *
 * DATABASE_URL; ARCHIVE_DIR (a folder) or ARCHIVE_ENDPOINT, _BUCKET, _REGION, _ACCESS_KEY_ID and
 * _SECRET_ACCESS_KEY; JOBS (default 6); EXTRAS_DIR, files to add to the dump;
 * TABLES, a regular expression, to restore and verify only some tables. `dump` needs pg_dump 18, `restore` psql.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { AwsClient } from 'aws4fetch';
import pg from 'pg';
import copyStreams from 'pg-copy-streams';
import { shouldUseSsl } from '../../server/db/pool.js';

const JOBS = Number(process.env.JOBS) || 6;
const PREFIX = 'archive/v1/';
const PIECE = 16 << 20;
/** Tables too big for one file: the column to split on, and how much of it goes in one file. */
const CHUNKS = {
  'public.wiki_citation_spans': ['id', 400_000],
  'public.wiki_citation_spans_unembedded': ['id', 1_000_000],
  'public.wiki_span_index_lists': ['list_id', 128],
};

/** Restore and verify only the tables whose name matches, e.g. ^public\.wiki_ */
const wanted = (name) => new RegExp(process.env.TABLES || '.').test(name);

const sha256 = () => crypto.createHash('sha256');
const log = (...args) => console.log(`[archive ${new Date().toISOString().slice(11, 19)}]`, ...args);

// --- where the files are -------------------------------------------------------------------------

export function createStore(env = process.env) {
  if (env.ARCHIVE_DIR) {
    const at = (name) => path.join(env.ARCHIVE_DIR, name);
    return {
      async put(name, body) {
        fs.mkdirSync(path.dirname(at(name)), { recursive: true });
        fs.writeFileSync(at(name), body);
      },
      get: async (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name)) : null),
    };
  }
  const client = new AwsClient({ accessKeyId: env.ARCHIVE_ACCESS_KEY_ID, secretAccessKey: env.ARCHIVE_SECRET_ACCESS_KEY, region: env.ARCHIVE_REGION || 'auto', service: 's3', retries: 0 });
  const base = new URL(env.ARCHIVE_ENDPOINT);
  base.hostname = `${env.ARCHIVE_BUCKET}.${base.hostname}`;
  const url = (name) => new URL(PREFIX + name, base).href;
  /** One request, tried again soon if it hangs: this storage sometimes stops answering in the middle of one. */
  async function request(method, target, { body, headers } = {}) {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(await client.sign(target, { method, body, headers }), { signal: AbortSignal.timeout(45_000) });
        const received = Buffer.from(await response.arrayBuffer());
        if (response.status === 404 && method === 'GET') return null;
        if (!response.ok) throw new Error(`HTTP ${response.status} ${received.toString('utf8', 0, 200)}`);
        return { body: received, headers: response.headers };
      } catch (error) {
        if (attempt === 10) throw new Error(`${method} ${new URL(target).pathname}: ${error.message}`);
        await new Promise((resolve) => setTimeout(resolve, Math.min(20_000, 500 * 2 ** attempt)));
      }
    }
  }
  /** fn(i) for 0…count-1, 4 at a time, in order of i. */
  async function pieces(count, fn) {
    const results = new Array(count);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, count) }, async () => {
      while (next < count) {
        const i = next++;
        results[i] = await fn(i);
      }
    }));
    return results;
  }
  return {
    /** Big files go up in pieces (S3's multipart upload). */
    async put(name, body) {
      if (body.length <= PIECE) return void (await request('PUT', url(name), { body }));
      const started = await request('POST', `${url(name)}?uploads=`);
      const id = encodeURIComponent(/<UploadId>(.*?)<\/UploadId>/.exec(started.body.toString())[1]);
      const tags = await pieces(Math.ceil(body.length / PIECE), async (i) =>
        (await request('PUT', `${url(name)}?partNumber=${i + 1}&uploadId=${id}`, { body: body.subarray(i * PIECE, (i + 1) * PIECE) })).headers.get('etag'));
      const list = tags.map((tag, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${tag}</ETag></Part>`).join('');
      const done = await request('POST', `${url(name)}?uploadId=${id}`, { body: `<CompleteMultipartUpload>${list}</CompleteMultipartUpload>` });
      if (!done.body.includes('CompleteMultipartUploadResult')) throw new Error(`${name}: ${done.body.toString('utf8', 0, 200)}`); // it can fail with HTTP 200
    },
    async get(name) {
      const range = (i) => request('GET', url(name), { headers: { Range: `bytes=${i * PIECE}-${(i + 1) * PIECE - 1}` } });
      const first = await range(0);
      if (!first) return null;
      const total = Number(/\/(\d+)$/.exec(first.headers.get('content-range') ?? '')?.[1] ?? first.body.length);
      const rest = await pieces(Math.max(0, Math.ceil(total / PIECE) - 1), async (i) => (await range(i + 1)).body);
      return Buffer.concat([first.body, ...rest]);
    },
    async link(name, seconds) {
      const target = new URL(url(name));
      target.searchParams.set('X-Amz-Expires', String(seconds));
      return (await client.sign(target.href, { method: 'GET', aws: { signQuery: true } })).url;
    },
  };
}

async function getChecked(store, { file, sha256: expected }) {
  const body = await store.get(file);
  if (!body) throw new Error(`${file} is missing`);
  if (sha256().update(body).digest('hex') !== expected) throw new Error(`${file} is damaged: its checksum is wrong`);
  return body;
}

// --- the database --------------------------------------------------------------------------------

async function connect(setup = []) {
  const connectionString = process.env.DATABASE_URL;
  const client = new pg.Client({ connectionString, ssl: shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : false, keepAlive: true });
  client.on('error', () => {}); // surfaced by the failing query
  await client.connect();
  for (const sql of ['SET statement_timeout = 0', 'SET idle_in_transaction_session_timeout = 0', ...setup]) await client.query(sql);
  return client;
}

/** Every table with its columns (not the generated ones) and the order to read it in. */
async function listTables(client) {
  const { rows } = await client.query(`
    SELECT format('%I.%I', n.nspname, c.relname) AS name,
      (SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) FROM pg_attribute a
        WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '') AS columns,
      (SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY k.n) FROM pg_index i
        CROSS JOIN unnest(i.indkey::int[]) WITH ORDINALITY AS k(attnum, n)
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
        WHERE i.indrelid = c.oid AND i.indisprimary) AS key
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%'
    ORDER BY 1`);
  return rows;
}

/** Reads a chunk's part of the table in big blocks and then sorts it: over 10 times faster than row by row through the index. */
const READ_IN_BLOCKS = ['SET enable_indexscan = off', "SET work_mem = '768MB'", 'SET effective_io_concurrency = 128'];

const copyOutSql = ({ table, columns, order, where }) =>
  `COPY (SELECT ${columns} FROM ${table} ${where ? `WHERE ${where}` : ''} ORDER BY ${order}) TO STDOUT (FORMAT binary)`;

/** Runs `COPY … TO STDOUT` through `sink`, measuring the bytes. */
async function copyOut(client, part, sink) {
  const hash = sha256();
  let bytes = 0;
  const query = client.query(copyStreams.to(copyOutSql(part)));
  await pipeline(query, new Transform({
    transform(chunk, _, done) {
      hash.update(chunk);
      bytes += chunk.length;
      done(null, chunk);
    },
  }), ...sink);
  return { rows: query.rowCount, rawBytes: bytes, rawSha256: hash.digest('hex') };
}

/** Runs fn(client, item) over the items, JOBS at a time, each worker with its own connection. */
async function withClients(items, setup, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(JOBS, items.length) }, async () => {
    const client = await connect(setup);
    try {
      while (next < items.length) await fn(client, items[next++]);
    } finally {
      await client.end().catch(() => {});
    }
  }));
}

function progress(what, total) {
  const started = Date.now();
  let done = 0;
  let bytes = 0;
  return (size) => {
    done += 1;
    bytes += size;
    if (done % 10 === 0 || done === total) log(`${what}: ${done}/${total} files, ${(bytes / 1e9).toFixed(1)} GB, ${Math.round((Date.now() - started) / 1000)} s`);
  };
}

// --- commands ------------------------------------------------------------------------------------

export async function dump(store) {
  const holder = await connect(['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY']);
  const { rows: [{ snapshot }] } = await holder.query('SELECT pg_export_snapshot() AS snapshot');
  const files = [];
  const add = async (name, body, more = {}) => {
    await store.put(name, body);
    files.push({ file: name, bytes: body.length, sha256: sha256().update(body).digest('hex'), ...more });
  };

  const pgDump = (...args) => execFileSync('pg_dump', [...args, `--snapshot=${snapshot}`, '--no-owner', '--no-privileges', process.env.DATABASE_URL], { maxBuffer: 2 ** 30 });
  await add('schema/1-before-data.sql', pgDump('--section=pre-data'));
  await add('schema/3-after-data.sql', pgDump('--section=post-data'));
  const { rows: sequences } = await holder.query('SELECT format(\'%I.%I\', schemaname, sequencename) AS name, last_value::text AS last FROM pg_sequences ORDER BY 1');
  await add('schema/2-sequences.sql', Buffer.from(sequences.filter((s) => s.last != null).map((s) => `SELECT setval('${s.name.replaceAll("'", "''")}', ${s.last}, true);\n`).join('')));
  const { rows: settings } = await holder.query("SELECT name, setting, unit FROM pg_settings WHERE source NOT IN ('default', 'override', 'client') AND name !~ 'ssl|password|key|file|directory|application_name' ORDER BY 1");
  const { rows: extensions } = await holder.query('SELECT extname AS name, extversion AS version FROM pg_extension ORDER BY 1');
  const { rows: [server] } = await holder.query("SELECT version(), pg_database_size(current_database())::text AS bytes, current_setting('server_encoding') AS encoding, (SELECT datcollate FROM pg_database WHERE datname = current_database()) AS collation");
  await add('schema/server.json', Buffer.from(JSON.stringify({ server, settings, extensions }, null, 2)));

  // What else a restored site needs (EXTRAS_DIR): the query model, the code.
  if (process.env.EXTRAS_DIR) {
    for (const name of fs.readdirSync(process.env.EXTRAS_DIR)) await add(`extras/${name}`, fs.readFileSync(path.join(process.env.EXTRAS_DIR, name)));
  }

  const parts = [];
  for (const { name, columns, key } of await listTables(holder)) {
    const part = { table: name, columns, order: key ?? columns };
    const base = `data/${name.replaceAll('"', '')}`;
    if (!CHUNKS[name]) {
      parts.push({ ...part, file: `${base}.zst` });
      continue;
    }
    const [column, size] = CHUNKS[name];
    const { rows: [{ low, high }] } = await holder.query(`SELECT min(${column})::bigint AS low, max(${column})::bigint AS high FROM ${name}`);
    if (low == null) parts.push({ ...part, file: `${base}.zst` });
    else {
      for (let from = Math.floor(Number(low) / size) * size, i = 0; from <= Number(high); from += size, i++) {
        parts.push({ ...part, where: `${column} >= ${from} AND ${column} < ${from + size}`, file: `${base}/${String(i).padStart(4, '0')}.zst` });
      }
    }
  }
  log(`${parts.length} files to write`);
  const step = progress('dumped', parts.length);
  await withClients(parts, [...READ_IN_BLOCKS, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', `SET TRANSACTION SNAPSHOT '${snapshot}'`], async (client, part) => {
    const chunks = [];
    const measured = await copyOut(client, part, [
      zlib.createZstdCompress({ params: { [zlib.constants.ZSTD_c_compressionLevel]: 5 } }),
      async function* (source) { for await (const chunk of source) chunks.push(chunk); },
    ]);
    const body = Buffer.concat(chunks);
    await add(part.file, body, { ...part, ...measured });
    step(body.length);
  });

  // The totals, counted by the database itself, against what was written.
  const tables = {};
  for (const f of files) if (f.table) tables[f.table] = (tables[f.table] ?? 0) + f.rows;
  for (const [table, rows] of Object.entries(tables)) {
    const { rows: [{ count }] } = await holder.query(`SELECT count(*) FROM ${table}`);
    if (Number(count) !== rows) throw new Error(`${table} has ${count} rows but ${rows} were written`);
  }
  await holder.end();
  files.sort((a, b) => (a.file < b.file ? -1 : 1));
  const manifest = { madeAt: new Date().toISOString(), bytes: files.reduce((n, f) => n + f.bytes, 0), tables, files };
  await store.put('manifest.json', Buffer.from(JSON.stringify(manifest, null, 1)));
  log(`done: ${files.length} files, ${(manifest.bytes / 1e9).toFixed(2)} GB, rows ${JSON.stringify(tables)}`);
  return manifest;
}

const readManifest = async (store) => JSON.parse((await store.get('manifest.json')) ?? 'null') ?? (() => { throw new Error('there is no manifest.json: the dump did not finish'); })();

const psql = (sql) => execFileSync('psql', [process.env.DATABASE_URL, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { input: sql, stdio: ['pipe', 'ignore', 'inherit'], maxBuffer: 2 ** 30 });

/** A pg_dump script without the entries of tables that aren't wanted. An entry starts with "-- Name: <object>; Type: <type>; Schema: <schema>". */
function onlyWanted(sql) {
  if (!process.env.TABLES) return sql;
  const [head, ...entries] = sql.split(/^--\n(?=-- Name: )/m);
  return [head, ...entries.filter((entry) => {
    const [, name, type, schema] = /^-- Name: (.*?); Type: (.*?); Schema: (.*?);/.exec(entry);
    if (type === 'EXTENSION' || type === 'SCHEMA') return true;
    // Indexes, constraints and sequences: by the table (or table-named sequence) they mention.
    const table = /(?:CREATE TABLE|ALTER TABLE(?: ONLY)?|CREATE (?:UNIQUE )?INDEX \S+ ON) (?:ONLY )?([\w".]+)/.exec(entry)?.[1] ?? `${schema}.${name}`;
    return wanted(table);
  })].join('--\n');
}
const sequenceLines = (sql) => String(sql).split('\n').filter((line) => line && wanted(/setval\('(.*?)'/.exec(line)[1]));

export async function restore(store) {
  const manifest = await readManifest(store);
  const byName = Object.fromEntries(manifest.files.map((f) => [f.file, f]));
  const client = await connect();
  const existing = await listTables(client);
  await client.end();
  const inTheWay = existing.filter((t) => wanted(t.name));
  if (inTheWay.length) throw new Error(`the database is not empty (it has ${inTheWay.map((t) => t.name).slice(0, 5).join(', ')}…): restore into a new one`);

  psql(onlyWanted((await getChecked(store, byName['schema/1-before-data.sql'])).toString('utf8').replace(/^CREATE SCHEMA /gm, 'CREATE SCHEMA IF NOT EXISTS ')));
  const parts = manifest.files.filter((f) => f.table && wanted(f.table));
  const step = progress('restored', parts.length);
  await withClients(parts, ['SET synchronous_commit = off'], async (db, part) => {
    const body = await getChecked(store, part);
    const query = db.query(copyStreams.from(`COPY ${part.table} (${part.columns}) FROM STDIN (FORMAT binary)`));
    await pipeline(Readable.from([body]), zlib.createZstdDecompress(), query);
    if (query.rowCount !== part.rows) throw new Error(`${part.file}: ${query.rowCount} rows went in, not ${part.rows}`);
    step(part.bytes);
  });
  log('building indexes and constraints');
  psql(sequenceLines(await getChecked(store, byName['schema/2-sequences.sql'])).join('\n'));
  psql(`SET maintenance_work_mem = '1GB';\n${onlyWanted((await getChecked(store, byName['schema/3-after-data.sql'])).toString('utf8'))}\nANALYZE;`);
  log('restored');
}

/** Every row of every table read back and compared by checksum; also the indexes, constraints and sequences. */
export async function verify(store) {
  const manifest = await readManifest(store);
  const parts = manifest.files.filter((f) => f.table && wanted(f.table));
  const step = progress('compared', parts.length);
  const wrong = [];
  await withClients(parts, [...READ_IN_BLOCKS, 'SET default_transaction_read_only = on'], async (client, part) => {
    const sink = new PassThrough();
    sink.resume();
    const got = await copyOut(client, part, [sink]);
    if (got.rows !== part.rows || got.rawSha256 !== part.rawSha256) wrong.push(`${part.file}: ${got.rows} rows, expected ${part.rows}${got.rows === part.rows ? ', and the contents differ' : ''}`);
    step(got.rawBytes);
  });
  const client = await connect();
  for (const [table, rows] of Object.entries(manifest.tables).filter(([name]) => wanted(name))) {
    const { rows: [{ count }] } = await client.query(`SELECT count(*) FROM ${table}`);
    if (Number(count) !== rows) wrong.push(`${table}: ${count} rows, expected ${rows}`);
  }
  for (const line of sequenceLines(await store.get('schema/2-sequences.sql'))) {
    const [, name, last] = /setval\('(.*)', (\d+), true\)/.exec(line);
    const { rows: [now] } = await client.query(`SELECT last_value::text AS last FROM ${name}`);
    if (now.last !== last) wrong.push(`sequence ${name}: ${now.last}, expected ${last}`);
  }
  // Names of what the archive's schema creates after the data, against what the database has.
  const after = onlyWanted((await store.get('schema/3-after-data.sql')).toString());
  const { rows: have } = await client.query("SELECT indexname AS name FROM pg_indexes UNION SELECT conname FROM pg_constraint UNION SELECT tgname FROM pg_trigger");
  const names = new Set(have.map((r) => r.name));
  const expected = [...after.matchAll(/^(?:CREATE (?:UNIQUE )?INDEX|\s+ADD CONSTRAINT|CREATE TRIGGER) "?([^\s"]+)"?/gm)].map((m) => m[1]);
  for (const name of expected) if (!names.has(name)) wrong.push(`${name} is missing`);
  await client.end();
  if (wrong.length) throw new Error(`the database differs from the archive:\n${wrong.join('\n')}`);
  log(`identical: ${parts.length} files, ${new Set(parts.map((p) => p.table)).size} tables, ${parts.reduce((n, p) => n + p.rows, 0)} rows, ${expected.length} indexes and constraints`);
}

/** A script for any Mac or Linux computer: fetches what is missing, checks every file. */
export async function links(store, { days = 7 } = {}) {
  const manifest = await readManifest(store);
  const manifestBody = await store.get('manifest.json');
  const all = [...manifest.files, { file: 'manifest.json', bytes: manifestBody.length, sha256: sha256().update(manifestBody).digest('hex') }];
  const lines = await Promise.all(all.map(async (f) => `${f.sha256} ${f.bytes} ${f.file} ${await store.link(f.file, days * 86400)}`));
  const gigabytes = Math.ceil(all.reduce((n, f) => n + f.bytes, 0) / 1e9);
  return fs.readFileSync(new URL('./download-template.sh', import.meta.url), 'utf8').replaceAll('@GIGABYTES@', String(gigabytes)).replaceAll('@COUNT@', String(all.length)).replace('@FILES@', () => lines.join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const store = createStore();
  const commands = { dump, restore, verify, links: async () => fs.writeFileSync('download.sh', await links(store), { mode: 0o700 }) };
  const command = commands[process.argv[2]];
  if (!command) {
    console.error(`Usage: archive.js ${Object.keys(commands).join(' | ')}`);
    process.exit(2);
  }
  await command(store);
}
