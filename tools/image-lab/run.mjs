/**
 * Image lab: tries hero-image searches for real claims and has a vision model judge the results,
 * so we can choose how the pipeline picks pictures. Not part of the site.
 *
 *   NODE_USE_ENV_PROXY=1 node tools/image-lab/run.mjs <claims.json> <run-name>
 *
 * claims.json: [{ claim, liveImage? }]. Needs PIXABAY_API_KEY, XAI_API_KEY and a Serper key
 * (SERPER_API_KEY, or a proxy that injects it). Writes runs/<run-name>.json (everything: queries,
 * every image, scores, reasons, timings, costs) and runs/<run-name>.html (the contact sheet).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { callGrokJson } from '../../lib/grok.js';
import { defaultModel } from '../../lib/llm-models.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const [claimsFile, runName] = process.argv.slice(2);
const N = 3;
const JUDGE_MODEL = 'grok-4-1-fast-non-reasoning';
const USABLE = /(^|\.)(wikimedia\.org|wikipedia\.org|pexels\.com|unsplash\.com|pixabay\.com|nasa\.gov|noaa\.gov|nih\.gov|cdc\.gov|usda\.gov|fws\.gov|nps\.gov)$/;
const usable = (h) => h.domain && h.url && USABLE.test(h.domain.replace(/^www\./, '')) && !/plus\.unsplash\.com/.test(h.url);
const SOURCES = ['Pixabay', 'Wikimedia Commons', 'Serper, free-to-use sites only'];
const stats = { serperSearches: 0, pixabaySearches: 0, judgeCalls: 0, judgeCostUsd: 0, judgeMs: [], searchMs: [] };

async function timed(list, fn) {
  const t = Date.now();
  try { return await fn(); } finally { list.push(Date.now() - t); }
}
async function serper(q) {
  stats.serperSearches += 1;
  return timed(stats.searchMs, async () => {
    const r = await fetch('https://google.serper.dev/images', {
      method: 'POST',
      headers: { 'X-API-KEY': process.env.SERPER_API_KEY || 'proxy-injected', 'Content-Type': 'application/json' },
      body: JSON.stringify({ q, num: 10 }),
    });
    return ((await r.json()).images ?? []).map((i) => ({ url: i.imageUrl, thumb: i.thumbnailUrl, domain: i.domain, title: i.title }));
  });
}
async function pixabay(q) {
  stats.pixabaySearches += 1;
  return timed(stats.searchMs, async () => {
    const r = await fetch(`https://pixabay.com/api/?key=${process.env.PIXABAY_API_KEY}&q=${encodeURIComponent(q)}&image_type=photo&safesearch=true&per_page=${N}`);
    return ((await r.json()).hits ?? []).map((h) => ({ url: h.largeImageURL, thumb: h.webformatURL, domain: 'pixabay.com', title: h.tags }));
  });
}
async function serperUsable(q) {
  const seen = new Set(), out = [];
  for (const query of [q, `${q} site:pexels.com`, `${q} site:unsplash.com`]) {
    for (const h of await serper(query)) if (usable(h) && !seen.has(h.url)) (seen.add(h.url), out.push(h));
    if (out.length >= N) break;
  }
  return out.slice(0, N);
}

const SEARCH_PROMPT = `You choose two image searches for the hero photo of a deadpan tabloid article "proving" a claim.

"safe": ONE word, the claim's main subject.
"stretch": 2-3 words: the main subject plus ONE twist from the claim that makes it look true. The ideal hero image, a slight stretch but simple: it keeps the subject recognisable and adds the one visual detail that sells the claim, preferably a sight people have actually photographed (a hat or outfit that marks a role, a colour, a material, a setting). At most 3 words. The twist must change how the subject normally looks: "cereal in bowl" is just cereal, not a twist. Not the claim's literal action or mechanism, which nobody photographs. Not a different subject. Nothing that would be disturbing.

To choose it, first list 4 candidate stretches in "ideas", then pick the one most likely to exist as a real photo while still clearly showing the claim.

Examples (claim -> safe / stretch):
"dogs secretly run the office" -> dog / dog in tie (not "dog typing at desk")
"pigeons are government drones" -> pigeon / robot pigeon
"the ocean is just a big soup" -> ocean / ocean soup bowl
"grass is actually blue" -> grass / blue grass
"cats are the real doctors" -> cat / cat in scrubs

Return {"ideas": ["..."], "safe": "...", "stretch": "..."}`;

// One call per search: every candidate side by side, so scores are relative and a much more
// purple sky beats a slightly purple one.
const JUDGE_PROMPT = (query, count) => `These are ${count} candidate hero images (numbered 1-${count} in order) for a tabloid article. The image search was: "${query}".

For each image give:
- "match" 0-10: would a reader glancing at it read it as "${query}"? What it LOOKS like is what counts, not what it literally is: oil droplets that look like cells are a decent "cell" (6). Every part of the search counts: for "rat chefs hat", a rat alone is 4, a rat in a chef's hat is 10. A more vivid, more obvious version scores higher than a weak one: compare the images with each other. Photos, illustrations, 3D renders and cartoons are all fine; only score down for a visible watermark or for being mostly text.
- "looks" 0-10: how striking it would be as a hero image: composition, colour, sharpness, a clear subject. Bland stock or muddy, cluttered or low-res images score low.
- "why": under 12 words.

Return {"images": [{"n": 1, "match": 0, "looks": 0, "why": "..."}, ...]}`;

async function judgeCall(query, images) {
  stats.judgeCalls += 1;
  const r = await fetch('https://api.x.ai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.XAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: JUDGE_MODEL,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: [{ type: 'text', text: JUDGE_PROMPT(query, images.length) }, ...images.map((h) => ({ type: 'image_url', image_url: { url: h.thumb || h.url } }))] }],
    }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(JSON.stringify(d).slice(0, 200));
  stats.judgeCostUsd += ((d.usage?.prompt_tokens ?? 0) * 0.2 + (d.usage?.completion_tokens ?? 0) * 0.5) / 1e6;
  return JSON.parse(d.choices[0].message.content).images ?? [];
}

async function judge(query, images) {
  if (!images.length) return;
  const t = Date.now();
  let verdicts;
  try {
    verdicts = await judgeCall(query, images);
  } catch (error) {
    // One image the judge can't fetch fails the whole call: judge them one by one instead.
    verdicts = [];
    for (const [i, h] of images.entries()) {
      try {
        verdicts.push({ ...(await judgeCall(query, [h]))[0], n: i + 1 });
      } catch {
        verdicts.push({ n: i + 1, match: null, looks: null, why: 'judge could not open this image' });
      }
    }
  }
  stats.judgeMs.push(Date.now() - t);
  images.forEach((h, i) => {
    const v = verdicts.find((x) => Number(x.n) === i + 1) ?? verdicts[i] ?? {};
    h.match = v.match == null ? null : Math.max(0, Math.min(10, Number(v.match)));
    h.looks = v.looks == null ? null : Math.max(0, Math.min(10, Number(v.looks)));
    h.why = v.why ?? '';
  });
}

const claims = JSON.parse(fs.readFileSync(claimsFile, 'utf8'));
const started = Date.now();
const rows = [];
for (const { claim, liveImage } of claims) {
  const t = Date.now();
  const { parsed } = await callGrokJson([{ role: 'system', content: SEARCH_PROMPT }, { role: 'user', content: `Claim: ${claim}` }], { response_format: { type: 'json_object' } });
  const searchWriteMs = Date.now() - t;
  const cells = {};
  // Both searches and all sources at once, as the site would.
  await Promise.all(
    [['Safe', parsed.safe], ['Stretch', parsed.stretch]].map(async ([name, q]) => {
      const [p, c, s] = await Promise.all([
        pixabay(q),
        serper(`${q} site:commons.wikimedia.org`).then((hits) => hits.filter((h) => /wikimedia/.test(h.domain ?? '')).slice(0, N)),
        serperUsable(q),
      ]);
      cells[name] = { q, Pixabay: p, 'Wikimedia Commons': c, 'Serper, free-to-use sites only': s };
    })
  );
  const searchedMs = Date.now() - t;
  await Promise.all(Object.values(cells).map((c) => judge(c.q, SOURCES.flatMap((s) => c[s]))));
  // The pick: the best stretch image if it's a real match, else the best safe one.
  const score = (h) => (h.match ?? 0) * 0.7 + (h.looks ?? 0) * 0.3;
  const bestOf = (c) => SOURCES.flatMap((s) => c[s]).filter((h) => h.match != null).sort((a, b) => score(b) - score(a))[0];
  const stretchBest = bestOf(cells.Stretch);
  const pick = stretchBest && stretchBest.match >= 7 ? { ...stretchBest, from: 'Stretch' } : { ...(bestOf(cells.Safe) ?? {}), from: 'Safe' };
  rows.push({ claim, liveImage, searches: parsed, cells, pick, timingsMs: { writeSearches: searchWriteMs, searchAndFetch: searchedMs - searchWriteMs, judge: Date.now() - t - searchedMs, total: Date.now() - t } });
  console.log(`${claim} -> safe "${parsed.safe}", stretch "${parsed.stretch}" | pick ${pick.from} ${pick.match}/${pick.looks} | ${Date.now() - t} ms`);
}

const summary = {
  run: runName,
  at: new Date().toISOString(),
  searchModel: defaultModel(),
  judgeModel: JUDGE_MODEL,
  claims: rows.length,
  ...stats,
  judgeMsAvg: Math.round(stats.judgeMs.reduce((a, b) => a + b, 0) / (stats.judgeMs.length || 1)),
  perClaimMsAvg: Math.round(rows.reduce((a, r) => a + r.timingsMs.total, 0) / rows.length),
  wallMs: Date.now() - started,
};
delete summary.judgeMs;
delete summary.searchMs;
fs.mkdirSync(path.join(__dirname, 'runs'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'runs', `${runName}.json`), JSON.stringify({ summary, prompts: { SEARCH_PROMPT, JUDGE_PROMPT: JUDGE_PROMPT('<query>', '<n>') }, rows }, null, 1));

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const color = (s) => (s == null ? '#555' : `hsl(${s * 12}, 85%, 50%)`);
const img = (h, picked) => `<figure class="${picked ? 'picked' : ''}"><a href="${esc(h.url)}" target=_blank><img src="${esc(h.thumb || h.url)}" referrerpolicy="no-referrer" style="border-color:${color(h.match)}" title="${esc(h.title)}"></a><figcaption><b style="color:${color(h.match)}">match ${h.match ?? '?'}</b> · looks ${h.looks ?? '?'} · ${esc(h.domain.replace(/^www\./, ''))}${picked ? ' · <b class=pk>PICKED</b>' : ''}<br>${esc(h.why)}</figcaption></figure>`;
const html = `<!doctype html><meta charset=utf-8><title>Image lab: ${esc(runName)}</title><style>
body{font:13px system-ui;background:#111;color:#ddd;margin:16px}h2{margin:28px 0 6px}table{border-collapse:collapse}td,th{vertical-align:top;padding:4px 6px;border-top:1px solid #333}th{text-align:left;color:#9ab;font-weight:600}
figure{display:inline-block;margin:0 4px 0 0;width:156px;vertical-align:top}figcaption{font-size:10px;color:#888;line-height:1.3}img{height:110px;width:150px;object-fit:cover;border-radius:6px;background:#222;border:3px solid #555}
.picked img{outline:3px solid #fff;outline-offset:2px}.pk{color:#fff}.q{width:130px;font-size:12px}.q b{display:block;color:#9ab}.none{color:#666;font-size:11px}.live img{border-color:#333}.meta{color:#888}</style>
<h1>Image lab: ${esc(runName)}</h1>
<p>Every image is free to use. Border colour = <b>match</b> (would a reader see it as the search?): <b style="color:${color(10)}">green 10</b> → <b style="color:${color(7)}">yellow</b> → <b style="color:${color(4)}">orange</b> → <b style="color:${color(0)}">red 0</b>. <b>looks</b> = how striking it is as a hero image. The white outline is the image the site would pick: the best stretch image if its match is 7+, else the best safe one (best = 70% match, 30% looks).</p>
<p class=meta>Judge: ${JUDGE_MODEL}, one call per search with all candidates side by side: ${summary.judgeCalls} calls, $${summary.judgeCostUsd.toFixed(4)} in all, ${summary.judgeMsAvg} ms a call. Per claim, all in parallel: ${summary.perClaimMsAvg} ms on average. Search writer: ${esc(summary.searchModel)}. Serper searches: ${summary.serperSearches}.</p>
${rows.map((r) => `<h2>${esc(r.claim)}</h2><p class="live meta">${r.liveImage ? `Live on the site today: <img src="${esc(r.liveImage)}"> ` : ''}${r.timingsMs.total} ms (write searches ${r.timingsMs.writeSearches}, search ${r.timingsMs.searchAndFetch}, judge ${r.timingsMs.judge})</p><table><tr><th>Search</th>${SOURCES.map((s) => `<th>${s}</th>`).join('')}</tr>
${Object.entries(r.cells).sort(([a], [b]) => (a === 'Safe' ? -1 : 1)).map(([name, c]) => `<tr><td class=q><b>${name}</b>"${esc(c.q)}"</td>${SOURCES.map((s) => `<td>${c[s].length ? c[s].map((h) => img(h, r.pick.url === h.url)).join('') : '<span class=none>no results</span>'}</td>`).join('')}</tr>`).join('')}</table>`).join('')}`;
fs.writeFileSync(path.join(__dirname, 'runs', `${runName}.html`), html);
console.log(JSON.stringify(summary));
process.exit(0);
