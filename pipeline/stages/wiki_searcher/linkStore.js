/**
 * The link store: Wikipedia's cited spans (the text a footnote supports, with its links) by page,
 * in cold storage (an S3-compatible bucket). WikiVectors finds the paragraph; this says what the
 * paragraph's footnotes link to. No vectors and nothing in RAM: it only answers "this page's spans".
 *
 * Built from wiki_citation_spans by tools/wiki-index/scripts/build-link-store.js:
 * - links/v1/<shard>.zst: every page in 65,536 shards by a hash of its key, each a zstd-compressed
 *   file of one JSON line per page (encodePage), so a page costs one small GET.
 * - live/v1/<page id>.zst: a page fetched from Wikipedia since, because its stored copy was too old
 *   (providers/hybrid.js). It wins over the shard.
 *
 * Needs LINK_STORE_ENDPOINT, _BUCKET, _REGION, _ACCESS_KEY_ID and _SECRET_ACCESS_KEY.
 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { AwsClient } from 'aws4fetch';
import { HttpStatusError, callExternalApi, timeoutSignal } from '../../../lib/external-api.js';

const compress = promisify(zlib.zstdCompress);
const decompress = promisify(zlib.zstdDecompress);
const TIMEOUT_MS = 10_000;

/** A page's key: its Wikipedia page id, or its title for the rows stored without one. */
export const pageKey = (pageId, title) => (pageId ? String(pageId) : `t:${title}`);

/** 0–65535. */
export const shardOf = (key) => crypto.createHash('md5').update(key).digest().readUInt16BE(0);

export const shardPath = (shard) => `links/v1/${shard.toString(16).padStart(4, '0')}.zst`;
const livePath = (pageId) => `live/v1/${pageId}.zst`;

const CITATION_FIELDS = ['url', 'type', 'title', 'archive_url', 'publisher', 'date'];

/** One page as a line of JSON: only the spans with a link, and only what a citation needs. */
export function encodePage({ key, title, revision, spans }) {
  const kept = [];
  for (const { section, text, citations } of spans) {
    const links = (citations ?? []).filter((c) => c?.url).map((c) => CITATION_FIELDS.map((field) => c[field] ?? null));
    if (links.length) kept.push([section ?? '', text, links]);
  }
  return JSON.stringify([key, title, Number(revision) || 0, kept]);
}

export function decodePage(line) {
  const [key, title, revision, spans] = JSON.parse(line);
  return {
    key,
    title,
    revision,
    spans: spans.map(([section, text, links]) => ({
      section,
      text,
      citations: links.map((values) => Object.fromEntries(CITATION_FIELDS.map((field, i) => [field, values[i]]))),
    })),
  };
}

export const encodeShard = (lines) => compress(Buffer.from(lines.join('\n')));

/** The line of `key` in a shard's text, without parsing the other pages. */
export function findPage(text, key) {
  const start = `[${JSON.stringify(key)},`;
  let at = text.startsWith(start) ? 0 : text.indexOf(`\n${start}`);
  if (at < 0) return null;
  if (at > 0 || !text.startsWith(start)) at += 1;
  const end = text.indexOf('\n', at);
  return decodePage(text.slice(at, end < 0 ? undefined : end));
}

/** The bucket: get(path) → Buffer or null, put(path, body). */
export function createBucket(env = process.env, fetchImpl = null) {
  const { LINK_STORE_ENDPOINT: endpoint, LINK_STORE_BUCKET: bucket } = env;
  if (!endpoint || !bucket) throw new Error('The link store needs LINK_STORE_ENDPOINT and LINK_STORE_BUCKET.');
  const client = new AwsClient({
    accessKeyId: env.LINK_STORE_ACCESS_KEY_ID,
    secretAccessKey: env.LINK_STORE_SECRET_ACCESS_KEY,
    region: env.LINK_STORE_REGION || 'auto',
    service: 's3',
    retries: 0, // callExternalApi does them
  });
  const base = new URL(endpoint);
  base.hostname = `${bucket}.${base.hostname}`;
  const request = (operation, path, init) =>
    callExternalApi({
      service: 'link_store',
      operation,
      pipelineStep: 'wiki_search',
      maxRetries: 3,
      fn: async () => {
        const signed = await client.sign(new URL(path, base).href, init);
        const response = await (fetchImpl ?? fetch)(signed, { signal: timeoutSignal(operation === 'put' ? 60_000 : TIMEOUT_MS) });
        const body = Buffer.from(await response.arrayBuffer());
        if (response.status === 404) return null;
        if (!response.ok) throw new HttpStatusError(response.status, `link store ${operation} ${path}: HTTP ${response.status} ${body.toString('utf8', 0, 200)}`);
        return body;
      },
    });
  return {
    get: (path) => request('get', path, { method: 'GET' }),
    put: (path, body) => request('put', path, { method: 'PUT', body }),
  };
}

export function createLinkStore(bucket) {
  return {
    /** The page's stored spans ({ title, revision, spans }), or null when it isn't stored. */
    async getPage(pageId, title) {
      const fromShard = async (key) => {
        const shard = await bucket.get(shardPath(shardOf(key)));
        return shard && findPage((await decompress(shard)).toString('utf8'), key);
      };
      const [live, page] = await Promise.all([pageId ? bucket.get(livePath(pageId)) : null, fromShard(pageKey(pageId, title))]);
      if (live) return decodePage((await decompress(live)).toString('utf8'));
      if (page) return page;
      return pageId ? fromShard(pageKey(null, title)) : null;
    },
    /** Keeps a page fetched from Wikipedia, for the next time. */
    async savePage({ pageId, title, revision, spans }) {
      await bucket.put(livePath(pageId), await encodeShard([encodePage({ key: pageKey(pageId, title), title, revision, spans })]));
    },
  };
}
