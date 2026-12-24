#!/usr/bin/env node
/**
 * Builds the link store (pipeline/stages/wiki_searcher/linkStore.js) from wiki_citation_spans: every
 * page's cited spans without their vectors, in 65,536 compressed files in a bucket. Only reads the
 * database.
 *
 * 1. READERS threads read the table by id range and file each row on local disk by its page's shard.
 * 2. WORKERS threads turn each of the 256 parts into its 256 shards and upload them.
 * Ends by writing links/manifest.json, with the counts.
 *
 * Usage: node tools/wiki-index/scripts/build-link-store.js
 *   DATABASE_URL and the LINK_STORE_* variables; WORK_DIR (default /tmp/link-store), READERS (default 4), WORKERS (default 6)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { createBucket, encodePage, encodeShard, pageKey, shardOf, shardPath } from '../../../pipeline/stages/wiki_searcher/linkStore.js';
import { createCopyReader, eachRow } from '../../../pipeline/stages/wiki_searcher/spanCopy.js';
import { SPANS_TABLE } from '../../../pipeline/stages/wiki_searcher/spansTable.js';

const WORK_DIR = process.env.WORK_DIR || '/tmp/link-store';
const WORKERS = Number(process.env.WORKERS) || 6;
const PARTS = 256;
const IDS_PER_READ = 200_000;
const READERS = Number(process.env.READERS) || 4;
const BLOCK_BYTES = 512 << 10;
const partFile = (part, reader) => path.join(WORK_DIR, `${part}.${reader}.rows`);

/** Pages from rows as COPY's binary format has them, each field a length (-1 for NULL) and its text ([page id, title, revision, unit, span, section, text, citations]): key → { title, revision, spans in page order }. */
export function pagesFromRows(buffer) {
  const pages = new Map();
  let p = 0;
  const field = () => {
    const length = Math.max(0, buffer.readInt32BE(p));
    const value = buffer.toString('utf8', p + 4, p + 4 + length);
    p += 4 + length;
    return value;
  };
  while (p < buffer.length) {
    const [pageId, title, revision, unit, span, section, text, citations] = [field(), field(), field(), field(), field(), field(), field(), field()];
    const key = pageKey(pageId, title);
    let page = pages.get(key);
    if (!page) pages.set(key, (page = { key, title, revision: 0, spans: [] }));
    page.revision = Math.max(page.revision, Number(revision) || 0);
    page.spans.push({ order: Number(unit) * 1000 + Number(span), section, text, citations: JSON.parse(citations) });
  }
  for (const page of pages.values()) page.spans.sort((a, b) => a.order - b.order);
  return pages;
}

/** Files the rows of one id range by the shard of their page: blocks[part] collects them, full ones go to disk. */
async function readRange(copyReader, from, count, reader, blocks) {
  const copied = await copyReader.copyAll(
    `COPY (SELECT page_id::text, title, version_identifier::text, unit_index::text, span_index::text, section, span_text, citations::text
           FROM ${SPANS_TABLE} WHERE id >= ${Number(from)} AND id < ${Number(from) + Number(count)}) TO STDOUT (FORMAT binary)`
  );
  let rows = 0;
  let lastKey = null;
  let part = 0;
  eachRow(copied, (fields) => {
    const [[idAt, idLength], [titleAt, titleLength]] = fields;
    const key = pageKey(idLength > 0 ? copied.latin1Slice(idAt, idAt + idLength) : '', copied.utf8Slice(titleAt, titleAt + titleLength));
    if (key !== lastKey) {
      lastKey = key;
      part = shardOf(key) >> 8;
    }
    // The row as it is, from its first field's length to its last field's end.
    const [lastAt, lastLength] = fields[fields.length - 1];
    const start = idAt - 4;
    const end = lastAt + Math.max(0, lastLength);
    let block = blocks[part];
    if (block && block.used + end - start > block.bytes.length) {
      writeBlock(part, reader, block);
      block = null;
    }
    block ??= blocks[part] = { bytes: Buffer.allocUnsafe(Math.max(BLOCK_BYTES, end - start)), used: 0 };
    copied.copy(block.bytes, block.used, start, end);
    block.used += end - start;
    rows++;
  });
  return rows;
}

function writeBlock(part, reader, { bytes, used }) {
  const packed = zlib.zstdCompressSync(bytes.subarray(0, used));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(packed.length);
  fs.appendFileSync(partFile(part, reader), Buffer.concat([length, packed]));
}

async function buildPart(part, bucket) {
  const files = Array.from({ length: READERS }, (_, reader) => partFile(part, reader)).filter((file) => fs.existsSync(file));
  const blocks = [];
  for (const file of files.map((name) => fs.readFileSync(name))) {
    for (let p = 0; p < file.length; ) {
      const length = file.readUInt32BE(p);
      blocks.push(zlib.zstdDecompressSync(file.subarray(p + 4, p + 4 + length)));
      p += 4 + length;
    }
  }
  const pages = pagesFromRows(Buffer.concat(blocks));
  const shards = new Map(Array.from({ length: 65536 / PARTS }, (_, i) => [part * (65536 / PARTS) + i, []]));
  const totals = { pages: 0, pagesWithoutId: 0, spans: 0, bytes: 0 };
  for (const page of pages.values()) {
    shards.get(shardOf(page.key)).push(encodePage(page));
    totals.pages++;
    totals.spans += page.spans.length;
    if (page.key.startsWith('t:')) totals.pagesWithoutId++;
  }
  const queue = [...shards];
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (queue.length) {
        const [shard, lines] = queue.pop();
        const body = await encodeShard(lines);
        await bucket.put(shardPath(shard), body);
        totals.bytes += body.length;
      }
    })
  );
  for (const file of files) fs.unlinkSync(file);
  return totals;
}

/** Gives `jobs` to `count` threads, one at a time each; onResult gets each answer. */
async function runThreads(count, data, jobs, onResult) {
  const queue = [...jobs];
  await Promise.all(
    Array.from({ length: Math.min(count, queue.length) }, (_, index) => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { ...data, linkStoreThread: true, index } });
      const next = () => worker.postMessage(queue.length ? { job: queue.shift() } : { end: true });
      worker.on('error', reject);
      worker.on('message', ({ result, error, ended }) => {
        if (error) return reject(new Error(error));
        if (ended) return worker.terminate().then(resolve);
        onResult(result, queue.length);
        next();
      });
      next();
    }))
  );
}

export async function buildLinkStore({ connectionString = process.env.DATABASE_URL, log = console.log, idsPerRead = IDS_PER_READ, workers = WORKERS } = {}) {
  const started = Date.now();
  const seconds = () => `${Math.round((Date.now() - started) / 1000)}s`;
  const bucket = createBucket();
  await bucket.put('links/started.json', Buffer.from(JSON.stringify({ at: new Date() }))); // fails now, not after the long read
  fs.rmSync(WORK_DIR, { recursive: true, force: true });
  fs.mkdirSync(WORK_DIR, { recursive: true });

  const db = createCopyReader({ connectionString, log });
  const { rows: [{ max }] } = await db.query(`SELECT max(id) AS max FROM ${SPANS_TABLE}`);
  await db.end();
  const ranges = [];
  for (let from = 0; from <= Number(max); from += idsPerRead) ranges.push(from);
  let done = 0;
  let rowCount = 0;
  await runThreads(READERS, { mode: 'read', connectionString, idsPerRead }, ranges, (rows, left) => {
    rowCount += rows;
    if (++done % 10 === 0) log(`[link-store] read ${rowCount.toLocaleString()} spans, ${left} reads left, ${seconds()}`);
  });
  log(`[link-store] read all ${rowCount.toLocaleString()} spans in ${seconds()}; uploading`);

  const manifest = { pages: 0, pagesWithoutId: 0, spans: 0, bytes: 0 };
  let built = 0;
  await runThreads(workers, { mode: 'build' }, Array.from({ length: PARTS }, (_, part) => part), (totals) => {
    for (const [name, value] of Object.entries(totals)) manifest[name] += value;
    if (++built % 16 === 0) log(`[link-store] ${built}/${PARTS} parts up, ${(manifest.bytes / 1e9).toFixed(2)} GB, ${seconds()}`);
  });
  if (manifest.spans !== rowCount) throw new Error(`stored ${manifest.spans} spans of ${rowCount}`);
  manifest.builtAt = new Date().toISOString();
  await bucket.put('links/manifest.json', Buffer.from(JSON.stringify(manifest)));
  log(`[link-store] done in ${seconds()}: ${JSON.stringify(manifest)}`);
  return manifest;
}

if (workerData?.linkStoreThread) {
  const { mode, index, connectionString, idsPerRead } = workerData;
  const blocks = [];
  const bucket = mode === 'build' ? createBucket() : null;
  const copyReader = mode === 'read' ? createCopyReader({ connectionString }) : null;
  parentPort.on('message', async ({ job, end }) => {
    try {
      if (end) {
        blocks.forEach((block, part) => writeBlock(part, index, block));
        await copyReader?.end();
        parentPort.postMessage({ ended: true });
      } else {
        parentPort.postMessage({ result: mode === 'read' ? await readRange(copyReader, job, idsPerRead, index, blocks) : await buildPart(job, bucket) });
      }
    } catch (error) {
      parentPort.postMessage({ error: error.stack });
    }
  });
} else if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await buildLinkStore();
}
