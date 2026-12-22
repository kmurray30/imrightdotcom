/**
 * The site's picker (lib/hero-photo), as the lab runs it: the same prompts, searches and judge,
 * with Pixabay kept on disk between runs. run.mjs, rejudge.mjs and check-searches.mjs use it.
 */
import os from 'os';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { shrinkImage } from '../../lib/hero-photo/picker.js';

export { SEARCH_PROMPT, JUDGE_PROMPT, QUICK_PROMPT } from '../../lib/hero-photo/prompts.js';
export { searchQuery, planSearch, searchGoogle as serper, rank, judge } from '../../lib/hero-photo/picker.js';

/** Pixabay allows about 100 requests a minute and asks for results to be cached; a test run needs more, so keep them on disk and wait when refused. */
const CACHE = path.join(os.tmpdir(), 'image-lab-cache');
fs.mkdirSync(CACHE, { recursive: true });
async function pixabayFetch(url) {
  const file = path.join(CACHE, createHash('sha256').update(url).digest('hex'));
  if (fs.existsSync(file)) return fs.readFileSync(file);
  for (let tries = 0; ; tries++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (r.ok) { const body = Buffer.from(await r.arrayBuffer()); fs.writeFileSync(file, body); return body; }
    if (r.status !== 429 || tries >= 8) throw new Error(`HTTP ${r.status}`);
    await new Promise((ok) => setTimeout(ok, 8000 + Math.random() * 4000));
  }
}
export async function pixabay(q, from, max) {
  const body = await pixabayFetch(`https://pixabay.com/api/?key=${process.env.PIXABAY_API_KEY}&q=${encodeURIComponent(q)}&image_type=photo&safesearch=true&per_page=3`);
  return (JSON.parse(body).hits ?? []).slice(0, max).map((h) => ({ from, url: h.largeImageURL, page: h.pageURL, thumb: h.webformatURL.replace('_640', '_340'), domain: 'pixabay.com', title: h.tags }));
}
/** A 256px copy as a data URL, or null (h.dropped says why). */
export async function shrink(h) {
  try {
    let body;
    if (h.domain === 'pixabay.com') body = await pixabayFetch(h.thumb);
    else {
      const r = await fetch(h.thumb, { signal: AbortSignal.timeout(4000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      body = Buffer.from(await r.arrayBuffer());
    }
    return await shrinkImage(body);
  } catch (error) { h.dropped = String(error.message).slice(0, 80); return null; }
}
