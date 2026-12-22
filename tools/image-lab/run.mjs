/**
 * Image lab, v2: one Serper search + two free Pixabay searches per article, one judge call for all the
 * candidates, and several judge models scoring the SAME candidates so they can be compared.
 *
 *   NODE_USE_ENV_PROXY=1 node tools/image-lab/run.mjs <claims.json> <run-name> [judge name, ...]
 *
 * Writes runs/<run-name>.json (prompts, searches, every image, every judge's scores, timings, costs).
 * sheet.mjs turns that into a contact sheet. run-v1.mjs is the version runs 5 and 6 used.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defaultModel } from '../../lib/llm-models.js';
import { JUDGES } from './judge-models.mjs';
import { SEARCH_PROMPT, QUICK_PROMPT, planSearch, serper, pixabay, shrink, judge } from './picker.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const [claimsFile, runName, ...only] = process.argv.slice(2);
const judges = Object.entries(JUDGES).filter(([name]) => !only.length || only.includes(name))
  .flatMap(([name, j]) => [...(name.startsWith('openai') ? [[name, j, false]] : []), [`${name} (quick)`, j, true]]);

const claims = JSON.parse(fs.readFileSync(claimsFile, 'utf8'));
const rows = [];
async function run({ claim, headline, liveImage }, index) {
  const s = await planSearch(claim);
  s.safe = s.subject;
  let t = Date.now();
  const found = (await Promise.all([serper(s.stretch), pixabay(s.stretch, 'Pixabay stretch', 3), pixabay(s.safe, 'Pixabay safe', 2)])).flat();
  const searchMs = Date.now() - t;
  t = Date.now();
  const seen = new Set();
  const images = (await Promise.all(found.filter((h) => !seen.has(h.page) && seen.add(h.page)).map(async (h) => { const data = await shrink(h); return { ...h, data }; }))).filter((h) => h.data);
  const downloadMs = Date.now() - t;
  const verdicts = Object.fromEntries(await Promise.all(judges.map(async ([name, j, quick]) => [name, await judge(j, { claim, headline, subject: s.safe, proof: s.point, ideal: s.ideal ?? [] }, images, quick)])));
  const dropped = found.filter((h) => h.dropped).map(({ from, thumb, dropped: why }) => ({ from, thumb, why }));
  rows[index] = { claim, headline, liveImage, searches: s, searchMs, downloadMs, images, dropped, verdicts };
  console.log(`${claim.slice(0, 40).padEnd(40)} | ${s.safe} | ${s.stretch} | ${images.length} images | search ${searchMs} download ${downloadMs}`);
}
const queue = claims.map((c, i) => [c, i]);
await Promise.all(Array.from({ length: 8 }, async () => { while (queue.length) await run(...queue.shift()); }));
const summary = judges.map(([name]) => {
  const ok = rows.map((r) => r.verdicts[name]).filter((v) => !v.error);
  const ms = ok.map((v) => v.ms).sort((a, b) => a - b);
  return { judge: name, ok: ok.length, medianMs: ms[ms.length >> 1], maxMs: ms.at(-1), costPerArticle: ok.reduce((a, v) => a + v.costUsd, 0) / (ok.length || 1), missingScores: ok.reduce((a, v) => a + v.scores.filter((x) => !x).length, 0), error: rows.map((r) => r.verdicts[name].error).find(Boolean) };
});
console.table(summary);
fs.writeFileSync(path.join(__dirname, 'runs', `${runName}.json`), JSON.stringify({ run: runName, at: new Date().toISOString(), searchModel: defaultModel(), prompts: { SEARCH_PROMPT, JUDGE_PROMPT: QUICK_PROMPT({ claim: '<claim>', headline: '<headline>', subject: '<subject>', proof: '<proof>', ideal: ['<ideal>'] }, '<n>') }, summary, rows }, null, 1));
