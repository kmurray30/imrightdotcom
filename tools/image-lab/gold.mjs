// Grades winners against gold.json: the photos the site's owner named as the best ones, by claim.
//   node tools/image-lab/gold.mjs run30 [run29 ...]
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const gold = JSON.parse(fs.readFileSync(path.join(here, 'gold.json'), 'utf8'));
// Google sometimes links a search page, which can hold any photo, so those also need the same picture.
const isSearchPage = (page) => page.includes('/search/') || page.includes('/s/photos/');
const isGold = (g, image) => g.page === image.page && (!isSearchPage(g.page) || g.picture === image.url.split('?')[0]);

/** null: no gold photo known for this claim. Otherwise whether one won, and whether one was there to win. */
export function grade(claim, images, pick) {
  if (!gold[claim]) return null;
  return { won: gold[claim].some((g) => isGold(g, images[pick])), offered: images.some((i) => gold[claim].some((g) => isGold(g, i))) };
}

export const lunaVerdict = (row) => Object.entries(row.verdicts).find(([name]) => name.includes('luna (quick)'))?.[1];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const run of process.argv.slice(2)) {
    const { rows } = JSON.parse(fs.readFileSync(path.join(here, 'runs', `${run}.json`), 'utf8'));
    const all = rows.map((r) => [r.claim, grade(r.claim, r.images, lunaVerdict(r).pick)]).filter(([, g]) => g);
    const missed = all.filter(([, g]) => !g.won).map(([c, g]) => `${c.slice(0, 32)} (${g.offered ? 'lost' : 'not found'})`);
    console.log(`${run}: ${all.length - missed.length} of ${all.length}. Missed: ${missed.join(', ') || 'none'}`);
  }
}
