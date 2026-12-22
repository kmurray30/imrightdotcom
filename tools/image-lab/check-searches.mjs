// Asks for each claim's search a few times and compares it with searches that are known to work.
//   node tools/image-lab/check-searches.mjs [times]
// Run it after every change to SEARCH_PROMPT. Don't put these claims in the prompt.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { callGrokJson } from '../../lib/grok.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const times = Number(process.argv[2] ?? 4);
// run.mjs runs a test when imported, so take the search part from its text.
const src = fs.readFileSync(path.join(here, 'run.mjs'), 'utf8');
const from = src.indexOf('export const SEARCH_PROMPT'), to = src.indexOf('const BRIEF =');
const planSearch = new Function('callGrokJson', `${src.slice(from, to).replaceAll('export ', '')}; return planSearch;`)(callGrokJson);

const approved = JSON.parse(fs.readFileSync(path.join(here, 'approved-searches.json'), 'utf8'));
const extra = ['Godzilla was framed', 'Target is a cult', 'Snakes are just tails', 'Breakfast is a scam', 'Legos are a weapon', 'Clouds taste like cotton candy', 'Walmart is a social experiment', 'Clowns control the weather', 'Lamps are judging me', 'Bread is a conspiracy', 'Ducks are better than dogs', 'Batman is a villain'];
const queue = [...Object.entries(approved), ...extra.map((c) => [c, null])];
let good = 0, total = 0;
const lines = [];
await Promise.all(Array.from({ length: 12 }, async () => {
  while (queue.length) {
    const [claim, ok] = queue.shift();
    const got = await Promise.all(Array.from({ length: times }, () => planSearch(claim).then((p) => p.stretch)));
    const key = (q) => q.toLowerCase().replace(/\b(man|woman|staring)\b/g, (w) => (w === 'staring' ? 'looking' : 'person')).split(/\s+/).map((w) => w.replace(/s$/, '')).sort().join(' ');
    const hits = ok ? got.filter((q) => ok.some((o) => key(o) === key(q))).length : null;
    if (ok) { good += hits; total += times; }
    lines.push(`${ok ? (hits === times ? 'ok  ' : `${hits}/${times} `) : 'new '} ${claim.slice(0, 48).padEnd(49)} ${[...new Set(got)].join(' | ')}`);
  }
}));
console.log(lines.sort().join('\n'));
console.log(`${good}/${total} match a search known to work`);
process.exit(0);
