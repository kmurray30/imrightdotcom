// Judges the photos of an earlier run again, to test a change to the judge on its own: no searches, no search writer.
//   node tools/image-lab/rejudge.mjs <run> [times] [only claims containing this, or gold]
// JUDGE='deepinfra deepseek-v4.1-flash' asks another model (judge-models.mjs).
// PICKER=./other-picker.mjs judges with another version, to compare.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { JUDGES } from './judge-models.mjs';
import { grade, lunaVerdict } from './gold.mjs';

const { judge, shrink } = await import(process.env.PICKER ?? './picker.mjs');
const [run, timesText = '3', only = ''] = process.argv.slice(2);
const times = Number(timesText);
const here = path.dirname(fileURLToPath(import.meta.url));
const rows = JSON.parse(fs.readFileSync(path.join(here, 'runs', `${run}.json`), 'utf8')).rows.filter((r) => (only === 'gold' ? grade(r.claim, r.images, 0) : r.claim.includes(only)));
let won = 0, total = 0, cost = 0, majorityWon = 0, majorityTotal = 0;
const lines = [];
const tookMs = [];
let failed = 0;
const queue = [...rows];

async function one(r) {
  const s = r.searches;
  const images = (await Promise.all(r.images.map(async (h) => ({ ...h, data: await shrink(h) })))).filter((h) => h.data);
  const brief = { claim: r.claim, headline: r.headline, subject: s.safe, proof: s.point ?? s.proof ?? r.claim, ideal: s.ideal ?? [] };
  const all = await Promise.all(Array.from({ length: times }, () => judge(JUDGES[process.env.JUDGE ?? 'openai gpt-6-luna'], brief, images, true)));
  tookMs.push(...all.map((v) => v.ms));
  failed += all.filter((v) => v.fallback).length;
  if (all[0].fallback) console.log(all[0].fallback);
  cost += all.reduce((sum, v) => sum + v.costUsd, 0);
  const graded = all.map((v) => grade(r.claim, images, v.pick));
  const before = r.images[lunaVerdict(r)?.pick]?.page;
  let label = `same as ${run} ${all.filter((v) => images[v.pick].page === before).length}/${times}`;
  if (graded[0]) {
    const hits = graded.filter((g) => g.won).length;
    won += hits;
    total += times;
    label = `gold ${hits}/${times}`;
    // What the majority of three opinions would have chosen, over every group of three.
    for (let a = 0; a < times; a++) for (let b = a + 1; b < times; b++) for (let c = b + 1; c < times; c++) {
      const group = [all[a], all[b], all[c]];
      const votes = (v) => group.filter((o) => o.pick === v.pick).length;
      const best = group.reduce((x, y) => (votes(y) > votes(x) ? y : x));
      majorityTotal++;
      if (grade(r.claim, images, best.pick).won) majorityWon++;
    }
  }
  const picks = new Map();
  for (const v of all) {
    const n = r.images.findIndex((i) => i.page === images[v.pick].page) + 1;
    const x = v.scores[v.pick] ?? {};
    const p = picks.get(n) ?? { count: 0, text: `${x.sees} ${x.fit}/${x.hero}` };
    p.count++;
    picks.set(n, p);
  }
  const chosen = [...picks].map(([n, p]) => `#${n} x${p.count} ${p.text}`).join(' ; ');
  lines.push(`${label} | ${r.claim.slice(0, 28)} | ${images.length}/${r.images.length} photos | ${chosen}`);
}

await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await one(queue.shift()); }));
console.log(lines.sort().join('\n'));
const ms = tookMs.sort((a, b) => a - b);
console.log(`fell back ${failed}, median ${ms[ms.length >> 1]} ms, slowest ${ms.at(-1)} ms`);
console.log(`gold ${won} of ${total} (${Math.round((100 * won) / total)}%), majority of three ${Math.round((100 * majorityWon) / majorityTotal)}%, cost $${cost.toFixed(4)}`);
