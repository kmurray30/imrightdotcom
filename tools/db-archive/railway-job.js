#!/usr/bin/env node
/**
 * Runs one job on a temporary Railway service (README.md here) and serves its log and output files,
 * to whoever has TOKEN: GET /log?token=…, GET /out/<file>?token=…. Stays up when the job is done, so
 * delete the service afterwards.
 *
 * JOB: dump | restore | verify | links (tools/db-archive/archive.js), or a script's path;
 * several with commas run one after the other, until one fails.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const { JOB, TOKEN, PORT = '8080', OUT_DIR = '/out' } = process.env;
if (!JOB || !TOKEN) throw new Error('JOB and TOKEN are needed');
fs.mkdirSync(OUT_DIR, { recursive: true });
const secret = crypto.createHash('sha256').update(TOKEN).digest();
const allowed = (token) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(token)).digest(), secret);
let log = '';
let state = 'running';

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (!allowed(url.searchParams.get('token') ?? '')) return res.writeHead(404).end();
  if (url.pathname === '/log') return res.end(`${state}\n${log.slice(-20_000)}`);
  const file = path.join(OUT_DIR, path.basename(url.pathname));
  if (!url.pathname.startsWith('/out/') || !fs.existsSync(file)) return res.writeHead(404).end();
  fs.createReadStream(file).pipe(res);
}).listen(Number(PORT));

const run = (args) => new Promise((resolve) => {
  const child = spawn(process.execPath, args, { cwd: OUT_DIR, env: process.env });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { log += data; process.stdout.write(data); });
  child.on('exit', (code) => resolve(code));
});
const archive = new URL('./archive.js', import.meta.url).pathname;
let code = 0;
for (const job of JOB.split(',')) {
  code = job.includes('/') ? await run([path.resolve(job)]) : await run([archive, job]);
  if (code !== 0) break;
}
state = code === 0 ? 'done' : `failed (${code})`;
console.log(`[job] ${JOB}: ${state}`);
