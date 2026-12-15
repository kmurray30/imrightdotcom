/**
 * Bulk reads for the offline span-index scripts (compare-quantization.js,
 * build-span-index.js): one dedicated connection with no statement timeout
 * (a slow disk makes a read slow, never cancelled), binary COPY streams
 * collected whole, and retries on a dropped connection. Each COPY is read in
 * full before it is used, so a retry never yields a row twice.
 */
import pg from 'pg';
import copyStreams from 'pg-copy-streams';
import { shouldUseSsl } from '../../../server/db/pool.js';

const MAX_ATTEMPTS = 8;

/**
 * @param {{ connectionString: string, log?: (text: string) => void, readOnly?: boolean }} options
 */
export function createCopyReader({ connectionString, log = console.log, readOnly = true }) {
  let client = null;

  async function connect() {
    if (client) await client.end().catch(() => {});
    client = new pg.Client({ connectionString, ssl: shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : false, keepAlive: true });
    client.on('error', () => {}); // surfaced by the failing query instead
    await client.connect();
    await client.query('SET statement_timeout = 0');
    if (readOnly) await client.query('SET default_transaction_read_only = on');
  }

  async function withRetry(label, fn) {
    for (let attempt = 1; ; attempt++) {
      try {
        if (!client) await connect();
        return await fn(client);
      } catch (error) {
        if (attempt >= MAX_ATTEMPTS) throw error;
        const pause = Math.min(60_000, 2000 * 2 ** (attempt - 1));
        log(`${label}: ${error.message} — retrying in ${pause / 1000}s (attempt ${attempt + 1})`);
        await new Promise((resolve) => setTimeout(resolve, pause));
        await client?.end().catch(() => {});
        client = null;
      }
    }
  }

  return {
    withRetry,
    /** A plain query, retried on a dropped connection. */
    query: (sql, params) => withRetry('query', (c) => c.query(sql, params)),
    /** The whole output of a `COPY ... TO STDOUT (FORMAT binary)`. */
    copyAll: (sql) =>
      withRetry('copy', (c) => new Promise((resolve, reject) => {
        const parts = [];
        const stream = c.query(copyStreams.to(sql));
        stream.on('data', (part) => parts.push(part));
        stream.on('end', () => resolve(Buffer.concat(parts)));
        stream.on('error', reject);
      })),
    end: async () => {
      await client?.end().catch(() => {});
      client = null;
    },
  };
}

/** Calls onRow(fields) for each row of a binary COPY output, with [offset, length] per field (length -1 for NULL). */
export function eachRow(buffer, onRow) {
  let p = 11; // signature
  p += 4; // flags
  p += 4 + buffer.readInt32BE(p); // header extension
  for (;;) {
    const fieldCount = buffer.readInt16BE(p);
    p += 2;
    if (fieldCount === -1) break;
    const fields = [];
    for (let f = 0; f < fieldCount; f++) {
      const length = buffer.readInt32BE(p);
      p += 4;
      fields.push([p, length]);
      p += Math.max(0, length);
    }
    onRow(fields);
  }
}
