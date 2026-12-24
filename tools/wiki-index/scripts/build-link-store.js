#!/usr/bin/env node
/**
 * Builds the link store (pipeline/stages/wiki_searcher/linkStore.js) from wiki_citation_spans: every
 * page's cited spans without their vectors, in 65,536 compressed files in a bucket. Only reads the
 * database.
 *
 * 1. Reads the table by id range and files each row on local disk by its page's shard (about 15 GB).
 * 2. Worker threads turn each of the 256 parts into its 256 shards and upload them.
 * Ends by writing links/manifest.json, with the counts.
 *
 * Usage: node tools/wiki-index/scripts/build-link-store.js
 *   DATABASE_URL and the LINK_STORE_* variables; WORK_DIR (default /tmp/link-store), WORKERS (default 6)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { createBucket, encodePage, encodeShard, pageKey, shardOf, shardPath } from '../../../pipeline/stages/wiki_searcher/linkStore.js';
import { createCopyReader, eachRow } from '../../../pipeline/stages/wiki_searcher/spanCopy.js';
import { SPANS_TABLE } from '../../../pipeline/stages/wiki_searcher/spansTable.js';

const compress = promisify(zlib.zstdCompress);
const WORK_DIR = process.env.WORK_DIR || '/tmp/link-store';
const WORKERS = Number(process.env.WORKERS) || 6;
const PARTS = 256;
const IDS_PER_READ = 400_000;
const READERS = 3;
const FLUSH_BYTES = 4 << 20;
const partFile = (part) => path.join(WORK_DIR, `${part}.rows`);

/** Rows as length-prefixed fields (a NULL page id has length 0), several to a compressed block. */
export function packRow(fields) {
  const parts = [];
  for (const field of fields) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(field.length);
    parts.push(length, field);
  }
  return Buffer.concat(parts);
}

/** Pages from packed rows ([page id, title, revision, unit, span, section, text, citations]): key → { title, revision, spans in page order }. */
export function pagesFromRows(buffer) {
  const pages = new Map();
  let p = 0;
  const field = () => {
    const length = buffer.readUInt32BE(p);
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

async function buildPart(part, bucket) {
  const file = fs.readFileSync(partFile(part));
  const blocks = [];
  for (let p = 0; p < file.length; ) {
    const length = file.readUInt32BE(p);
    blocks.push(zlib.zstdDecompressSync(file.subarray(p + 4, p + 4 + length)));
    p += 4 + length;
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
  fs.unlinkSync(partFile(part));
  return totals;
}

export async function buildLinkStore({ connectionString = process.env.DATABASE_URL, log = console.log, idsPerRead = IDS_PER_READ, workers = WORKERS } = {}) {
  const started = Date.now();
  const seconds = () => `${Math.round((Date.now() - started) / 1000)}s`;
  const bucket = createBucket();
  await bucket.put('links/started.json', Buffer.from(JSON.stringify({ at: new Date() }))); // fails now, not after the long read
  fs.rmSync(WORK_DIR, { recursive: true, force: true });
  fs.mkdirSync(WORK_DIR, { recursive: true });

  const buffers = Array.from({ length: PARTS }, () => ({ rows: [], bytes: 0, writing: Promise.resolve() }));
  const flush = (part) => {
    const buffer = buffers[part];
    const block = Buffer.concat(buffer.rows);
    buffer.rows = [];
    buffer.bytes = 0;
    buffer.writing = buffer.writing.then(async () => {
      if (!block.length) return;
      const packed = await compress(block);
      const length = Buffer.alloc(4);
      length.writeUInt32BE(packed.length);
      await fs.promises.appendFile(partFile(part), Buffer.concat([length, packed]));
    });
    return buffer.writing;
  };

  const readers = Array.from({ length: READERS }, () => createCopyReader({ connectionString, log }));
  const { rows: [{ max }] } = await readers[0].query(`SELECT max(id) AS max FROM ${SPANS_TABLE}`);
  const ranges = [];
  for (let from = 0; from <= Number(max); from += idsPerRead) ranges.push(from);
  let done = 0;
  let rowCount = 0;
  await Promise.all(
    readers.map(async (reader) => {
      while (ranges.length) {
        const from = ranges.shift();
        const copied = await reader.copyAll(
          `COPY (SELECT page_id::text, title, version_identifier::text, unit_index::text, span_index::text, section, span_text, citations::text
                 FROM ${SPANS_TABLE} WHERE id >= ${from} AND id < ${from + idsPerRead}) TO STDOUT (FORMAT binary)`
        );
        let lastKey = null;
        let part = 0;
        const full = new Set();
        eachRow(copied, (fields) => {
          const values = fields.map(([offset, length]) => copied.subarray(offset, offset + Math.max(0, length)));
          const key = pageKey(values[0].toString(), values[1].toString());
          if (key !== lastKey) {
            lastKey = key;
            part = shardOf(key) >> 8;
          }
          const row = packRow(values);
          buffers[part].rows.push(row);
          buffers[part].bytes += row.length;
          if (buffers[part].bytes > FLUSH_BYTES) full.add(part);
          rowCount++;
        });
        await Promise.all([...full].map(flush));
        if (++done % 10 === 0) log(`[link-store] read ${rowCount.toLocaleString()} spans, ${ranges.length} reads left, ${seconds()}`);
      }
      await reader.end();
    })
  );
  await Promise.all(buffers.map((_, part) => flush(part)));
  log(`[link-store] read all ${rowCount.toLocaleString()} spans in ${seconds()}; uploading`);

  const parts = Array.from({ length: PARTS }, (_, i) => i).filter((part) => fs.existsSync(partFile(part)));
  const manifest = { pages: 0, pagesWithoutId: 0, spans: 0, bytes: 0 };
  let built = 0;
  await Promise.all(
    Array.from({ length: Math.min(workers, parts.length) }, () => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url));
      const next = () => (parts.length ? worker.postMessage(parts.shift()) : worker.terminate().then(resolve));
      worker.on('error', reject);
      worker.on('message', ({ totals, error }) => {
        if (error) return reject(new Error(error));
        for (const [name, value] of Object.entries(totals)) manifest[name] += value;
        if (++built % 16 === 0) log(`[link-store] ${built}/${PARTS} parts up, ${(manifest.bytes / 1e9).toFixed(2)} GB, ${seconds()}`);
        next();
      });
      next();
    }))
  );
  if (manifest.spans !== rowCount) throw new Error(`stored ${manifest.spans} spans of ${rowCount}`);
  manifest.builtAt = new Date().toISOString();
  await bucket.put('links/manifest.json', Buffer.from(JSON.stringify(manifest)));
  log(`[link-store] done in ${seconds()}: ${JSON.stringify(manifest)}`);
  return manifest;
}

if (!isMainThread) {
  const bucket = createBucket();
  parentPort.on('message', (part) =>
    buildPart(part, bucket).then((totals) => parentPort.postMessage({ totals }), (error) => parentPort.postMessage({ error: error.stack }))
  );
} else if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await buildLinkStore();
}
