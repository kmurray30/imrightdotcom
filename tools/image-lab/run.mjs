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
import sharp from 'sharp';
import { callGrokJson } from '../../lib/grok.js';
import { defaultModel } from '../../lib/llm-models.js';
import { JUDGES } from './judge-models.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const [claimsFile, runName, ...only] = process.argv.slice(2);
const judges = Object.entries(JUDGES).filter(([name]) => !only.length || only.includes(name))
  .flatMap(([name, j]) => [...(name.startsWith('openai') ? [[name, j, false]] : []), [`${name} (quick)`, j, true]]);

// Not wikipedia.org: its pages also hold non-free images. Commons files need a credit line.
const FREE = /^(www\.)?(commons\.wikimedia\.org|pexels\.com|unsplash\.com)$/;
const SITES = '(site:pexels.com OR site:unsplash.com OR site:commons.wikimedia.org)';

export const SEARCH_PROMPT = `You choose the photo searches for the lead image of a tabloid article.

"safe": ONE word, the main subject: whoever or whatever the claim is really about. If the claim puts something odd in an ordinary place, the subject is the odd thing, not the place or the people around it.
"stretch": the subject plus ONE simple idea from the headline or claim. Two concepts at most, joined in the plainest words someone would type into a photo site, 2-3 words. If the claim says X is Y (or is made of Y, or is run by Y), those two concepts are X and Y, both in the search. But if Y can't be photographed (an illusion, a punishment, a feeling), don't search for the word: use a person looking at or reacting to X instead. A longer or more exact search finds nothing, so leave out positions, poses and extra details; those belong in "ideal". Take the single most obvious leap and stop there: if the claim itself names a look (a colour, a material, a food), that is the idea; otherwise put the subject next to the one person, object or outfit the claim is about. It must be something a camera can see: for an idea that isn't visible (a soul, a belief, an illusion), use its plainest visible sign, such as a glow, or a person looking at the subject. Never search for the claim's action (controlling, plotting, pulling): nobody has photographed it, so show who does it, next to or dressed as what it affects. Never add a third concept, a metaphor, a pun or a prop the claim doesn't suggest.

Examples (claim -> safe / stretch):
"grass is actually blue" -> grass / blue grass
"the ocean is a soup" -> ocean / ocean soup
"clouds are painted on" -> clouds / man painting clouds
"dogs secretly run the office" -> dog / dog in suit
"coffee makes you taller" -> coffee / tall man coffee
"owls are spies" -> owl / owl binoculars
"every bank is run by a raccoon in the vault" -> raccoon / raccoon banker (not "raccoon inside bank vault")

"ideal": 4 pictures, 3-8 words each, that would each make a perfect lead image, for the photo editor to look out for in the results. Each one alone should make a reader think "huh, so it IS true". Make them really different from each other: different objects, settings or moods, not one scene reworded. Real things a camera could catch, nothing staged beyond a costume or a prop.
For "dogs secretly run the office": ["dog sitting in an office chair", "dog wearing a tie", "dog at the head of a meeting table", "stern dog staring down a person"]

Return {"safe": "...", "stretch": "...", "ideal": ["...", "...", "...", "..."]}`;

const BRIEF = ({ claim, headline, stretch, ideal }, n) => `You are the photo editor of a newspaper that reports absurd claims with a completely straight face. Choose the lead image for this story.

Claim: ${claim}${headline ? `\nHeadline: ${headline}` : ''}
Pictures that would be perfect: ${ideal.map((x) => `"${x}"`).join('; ')}; or simply "${stretch}".

Those are examples of what to look for, not a checklist: a picture that makes the claim look true in some other way is just as good. Look at each of the ${n} candidates below (each comes after its number) with the claim in mind, and check for exactly the details that would support it: the shape, the material, the colour, and for people and animals the expression and mood.

- "fit" 0-10: how much it makes the claim look true at a glance. 9-10 = it shows a perfect picture, or one as good; 6-8 = the claim's idea is there but weak or partial; 3-5 = only the subject, nothing about the claim; 0-2 = unrelated. What it looks like counts, not what it technically is. Don't argue a picture's case: if a reader wouldn't connect it to the claim's subject without you explaining, its fit is 0-2 and it can't win over one they would.
- "hero" 0-10: would you run it big? One clear subject, good light and colour. It has to pass as straight news, so a believable photo beats fantasy art, heavy stylisation or clip art, which score 5 at most. A lead image is a picture, not a figure: anything with words, labels or arrows printed on it, charts, watermarks and collages score 2 at most, and lose to a clean picture whose fit is close. (Still better than an unrelated picture.) (An old engraving, globe or model without labels is fine: it looks like evidence.)`;

export const JUDGE_PROMPT = (brief, n) => `${BRIEF(brief, n)}

For each, first "sees": 5-12 words on what's in it that matters for the claim, including any expression or mood. Return JSON: {"images": [{"n": 1, "sees": "...", "fit": 0, "hero": 0}, ...]} with all ${n}.`;

/** The fast version, which the site would use: compares the 3 strongest and names the winner. */
export const QUICK_PROMPT = (brief, n) => `${BRIEF(brief, n)}

Weigh fit 70% and hero 30%. Don't score them all: name the 3 strongest, each with "sees" (5-12 words: what is plainly in it, including any expression or mood, and what part of the claim is missing), compare them, then choose. Return JSON: {"finalists": [{"n": 1, "sees": "..."}], "best": <the winner's number>, "fit": 0, "hero": 0}`;

async function serper(q) {
  const r = await fetch('https://google.serper.dev/images', { method: 'POST', headers: { 'X-API-KEY': process.env.SERPER_API_KEY || 'proxy-injected', 'Content-Type': 'application/json' }, body: JSON.stringify({ q: `${q} ${SITES}`, num: 10 }) });
  return ((await r.json()).images ?? []).filter((i) => FREE.test(i.domain ?? '') && !/plus\.unsplash/.test(i.imageUrl))
    .slice(0, 5).map((i) => ({ from: 'Google', url: i.imageUrl, page: i.link, thumb: i.thumbnailUrl, domain: i.domain, title: i.title }));
}
async function pixabay(q, from, max) {
  const r = await fetch(`https://pixabay.com/api/?key=${process.env.PIXABAY_API_KEY}&q=${encodeURIComponent(q)}&image_type=photo&safesearch=true&per_page=3`);
  return ((await r.json()).hits ?? []).slice(0, max).map((h) => ({ from, url: h.largeImageURL, page: h.pageURL, thumb: h.webformatURL.replace('_640', '_340'), domain: 'pixabay.com', title: h.tags }));
}
/** A 256px copy as a data URL, or null. Sent as data so no judge has to fetch a link. */
async function shrink(h) {
  try {
    const r = await fetch(h.thumb, { signal: AbortSignal.timeout(4000) });
    const small = await sharp(Buffer.from(await r.arrayBuffer())).resize(256, 256, { fit: 'inside' }).jpeg({ quality: 75 }).toBuffer();
    return `data:image/jpeg;base64,${small.toString('base64')}`;
  } catch { return null; }
}
async function judge(j, brief, images, quick = false) {
  const content = [{ type: 'text', text: (quick ? QUICK_PROMPT : JUDGE_PROMPT)(brief, images.length) }];
  images.forEach((h, i) => content.push({ type: 'text', text: `Image ${i + 1}:` }, { type: 'image_url', image_url: { url: h.data } }));
  const t = Date.now();
  try {
    const r = await fetch(j.url, { method: 'POST', signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${j.key()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...j.body, model: j.model, ...(j.maxTokensKey ? { [j.maxTokensKey]: 1500 } : { temperature: 0, max_tokens: 1500 }), response_format: { type: 'json_object' }, messages: [{ role: 'user', content }] }) });
    const d = await r.json();
    if (!r.ok) throw new Error(`${r.status} ${JSON.stringify(d).slice(0, 120)}`);
    const text = d.choices[0].message.content;
    const answer = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    const usage = { ms: Date.now() - t, tokensIn: d.usage.prompt_tokens, tokensOut: d.usage.completion_tokens, costUsd: (d.usage.prompt_tokens * j.in + d.usage.completion_tokens * j.out) / 1e6 };
    if (quick) {
      if (!images[answer.best - 1]) throw new Error('named no image');
      return { ...usage, pick: answer.best - 1, scores: images.map((_, i) => (i === answer.best - 1 ? { ...answer, sees: answer.finalists?.find((f) => f.n === answer.best)?.sees } : {})) };
    }
    const list = answer.images;
    const scores = images.map((_, i) => { const v = list.find((x) => Number(x.n) === i + 1); return v ? { sees: v.sees, fit: Number(v.fit), hero: Number(v.hero) } : null; });
    const rank = (s) => (s ? s.fit * 0.7 + s.hero * 0.3 : -1);
    const pick = scores.reduce((best, s, i) => (rank(s) > rank(scores[best]) ? i : best), 0);
    return { ...usage, scores, pick };
  } catch (error) { return { ms: Date.now() - t, error: String(error.message).slice(0, 200) }; }
}

const claims = JSON.parse(fs.readFileSync(claimsFile, 'utf8'));
const rows = [];
async function run({ claim, headline, liveImage }, index) {
  const { parsed: s } = await callGrokJson([{ role: 'system', content: SEARCH_PROMPT }, { role: 'user', content: `Claim: ${claim}${headline ? `\nHeadline: ${headline}` : ''}` }], { response_format: { type: 'json_object' } });
  let t = Date.now();
  const found = (await Promise.all([serper(s.stretch), pixabay(s.stretch, 'Pixabay stretch', 3), pixabay(s.safe, 'Pixabay safe', 2)])).flat();
  const searchMs = Date.now() - t;
  t = Date.now();
  const seen = new Set();
  const images = (await Promise.all(found.filter((h) => !seen.has(h.page) && seen.add(h.page)).map(async (h) => ({ ...h, data: await shrink(h) })))).filter((h) => h.data);
  const downloadMs = Date.now() - t;
  const verdicts = Object.fromEntries(await Promise.all(judges.map(async ([name, j, quick]) => [name, await judge(j, { claim, headline, stretch: s.stretch, ideal: s.ideal ?? [] }, images, quick)])));
  rows[index] = { claim, headline, liveImage, searches: s, searchMs, downloadMs, images, verdicts };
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
fs.writeFileSync(path.join(__dirname, 'runs', `${runName}.json`), JSON.stringify({ run: runName, at: new Date().toISOString(), searchModel: defaultModel(), prompts: { SEARCH_PROMPT, JUDGE_PROMPT: QUICK_PROMPT({ claim: '<claim>', headline: '<headline>', stretch: '<stretch>', ideal: ['<ideal>'] }, '<n>') }, summary, rows }, null, 1));
