/**
 * Image lab, v2: one Serper search + two free Pixabay searches per article, one judge call for all the
 * candidates, and several judge models scoring the SAME candidates so they can be compared.
 *
 *   NODE_USE_ENV_PROXY=1 node tools/image-lab/run.mjs <claims.json> <run-name> [judge name, ...]
 *
 * Writes runs/<run-name>.json (prompts, searches, every image, every judge's scores, timings, costs).
 * sheet.mjs turns that into a contact sheet. run-v1.mjs is the version runs 5 and 6 used.
 */
import os from 'os';
import { createHash } from 'crypto';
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

export const SEARCH_PROMPT = `You choose the photo searches for the lead image of a tabloid article. They run on free photo sites, so think of photos that plenty of people have taken.

"brand": the company, shop or product named in the claim, exactly as written, or null. Shops, chains, clothes and gadgets sold under a name are all brands, and free photo sites don't have them. Famous people, places, ships, films and fictional characters aren't brands.
"kind": what that brand is, in one or two everyday words ("coffee shop", "sneakers"), or null. Use it instead of the brand in everything below.

"safe": ONE word (a name can be longer), the main subject: whoever or whatever the claim is really about. If the claim puts something odd in an ordinary place, the subject is the odd thing, not the place or the people around it.

"proof": one short phrase: if the claim were true, the everyday photo people would hold up as proof of it.

"stretch": the search for that photo, 2-3 plain words: the subject, in the claim's own word, plus one thing. Use the first of these that fits:
1. The claim names a character, ship, building or famous event: the name, plus what kind of character it is ("Bugs Bunny cartoon", "Godzilla movie") or, for a thing, what happened to it ("Hindenburg fire"). Never swap the name for a description. This comes first even when the claim calls it good, bad or the best.
2. The claim calls a living thing or object a material or a machine (a liquid, a vacuum cleaner), so the two words together would only find something literal and beside the point: the shape, place or habit it's really photographed in that makes people say so, never the comparison word or a verb that goes with it ("dogs are vacuum cleaners" -> "dog eating crumbs", "snakes are rope" -> "coiled snake").
3. The claim joins two words that can each be photographed or drawn (a food, thing, device, place, colour, shape or state like hollow or round), however absurd together: exactly those two words from the claim, nothing else ("flat earth", "blue grass", "dog office"; for "wine is just grape water", "wine grapes"). No person, no verb.
4. The claim gives the subject a trait, mood or behaviour: the subject plus one word for the usual prop or look, not an action or a second person (genius -> glasses, evil -> angry, spying -> binoculars, holy -> glowing).
5. The claim says something is better or best: a person visibly happy with it or its result, in the plainest words ("happy person camping").
6. The claim says something should be banned or is a punishment: a person suffering it ("stressed commuter").
7. The claim says something isn't real or is a trick: a person looking at the subject ("man looking at clouds").
Take the most obvious leap and stop there: no third thing, metaphor, pun, or symbol that stands for an idea (chains, handcuffs, spirals, candles).

"ideal": 4 other searches you would try next, the surest to find photos first, 2-6 words each, for the photo editor to look out for in the results: other ways to show the proof, not rewordings of the claim. Same rules: ordinary photos that really exist, one simple twist each, and each different from the others. A pose, an expression or a mood is a good twist; a staged scene with several props is not.

Examples:
"grass is actually blue" -> {"brand": null, "kind": null, "safe": "grass", "proof": "a lawn that is plainly blue", "stretch": "blue grass", "ideal": ["blue meadow", "blue lawn close up", "field at blue hour", "person lying in blue grass"]}
"dogs secretly run the office" -> {"brand": null, "kind": null, "safe": "dog", "proof": "a dog sitting at an office desk", "stretch": "dog office", "ideal": ["dog in suit", "dog at desk", "stern dog", "dog in meeting"]}
"clouds are a lie" -> {"brand": null, "kind": null, "safe": "clouds", "proof": "someone squinting at the sky", "stretch": "man looking at clouds", "ideal": ["person pointing at sky", "strange cloud", "suspicious man looking up", "perfectly round cloud"]}
"hamsters are geniuses" -> {"brand": null, "kind": null, "safe": "hamster", "proof": "a hamster in reading glasses", "stretch": "hamster glasses", "ideal": ["hamster with book", "hamster in tiny hat", "curious hamster", "hamster on keyboard"]}
"Starbucks is a hoax" -> {"brand": "Starbucks", "kind": "coffee shop", "safe": "coffee", "proof": "someone peering into their cup", "stretch": "person staring at coffee", "ideal": ["suspicious barista", "man inspecting coffee cup", "empty coffee shop", "person sniffing coffee"]}

Return JSON with exactly those seven keys.`;

const BRIEF = ({ claim, headline, subject, proof, ideal }, n) => `You are the photo editor of a newspaper that reports absurd claims with a completely straight face. Choose the lead image for this story.

Claim: ${claim}${headline ? `\nHeadline: ${headline}` : ''}
Pictures that would work: ${ideal.map((x) => `"${x}"`).join('; ')}.
The point to get across: ${proof}. The subject is "${subject}": it has to be plainly recognisable, and the centre of the picture rather than a detail or a prop.

Those are examples of what to look for, not a checklist: a picture that makes the claim look true in some other way is just as good. Look at each of the ${n} candidates below (each comes after its number) with the claim in mind, and check for exactly the details that would support it: the shape, the material, the colour, and for people and animals the expression and mood.

- "fit" 0-10: how much it makes the claim look true at a glance. 9-10 = it shows one of those, or something as good; the claim's two halves side by side count in full; 6-8 = the claim's idea is there but weak; at most 6 if it leaves out a main thing in the claim that another candidate shows; 3-5 = only the subject, nothing about the claim; 0-2 = unrelated. What it looks like counts, not what it technically is. Don't argue a picture's case: if a reader wouldn't connect it to the claim's subject without you explaining, its fit is 0-2 and it can't win over one they would. Judge the point of the claim, not its wording: a literal match on a word that misses the point is 5 at most. Score from your caption: a claim about rats needs a picture whose caption says "rat". If the caption names neither the claim's subject nor an everyday stand-in for it, fit is 5 at most. A picture that is clearly about something else (a sport, a different shop) is 3 at most.
- "hero" 0-10: would it stop someone scrolling and make them smile? Funny beats eerie or merely striking. Personality scores high: a character with an expression, the claim's two things posed side by side as separate objects, a deadpan visual joke, a striking scene: 7-9. A correct but ordinary picture of the thing (a plain product shot, food on a plate, someone at a desk) is 5 at most, however well it fits. It has to pass as straight news, so fantasy art, heavy stylisation and clip art score 4 at most. Anything with words, labels or arrows as the main content (diagrams, charts, a calendar page, a sign), graffiti, watermarks and collages score 2 at most. (An old engraving, globe or model without labels is fine: it looks like evidence.)

Never choose a dead, injured or preserved animal or person (a specimen in a jar, taxidermy, a body), gore, or anything upsetting: fit 0, hero 0. If you can't tell whether an animal is alive, don't choose it.

Choosing the winner: fit gets a picture into the running, hero wins it. Among all the pictures with a fit of 7 or more, the one with the highest hero wins, even if another shows the claim more literally. If none reaches 7, take the best related photo. A picture with a hero of 2 or less only wins if nothing else is related to the claim.`;

export const JUDGE_PROMPT = (brief, n) => `${BRIEF(brief, n)}

For each, first "sees": 5-12 words, a plain caption of what is in the picture, including any expression or mood, written as if you had never heard the claim; only things that are there, never what is absent. Return JSON: {"images": [{"n": 1, "sees": "...", "fit": 0, "hero": 0}, ...]} with all ${n}.`;

/** The fast version, which the site would use: compares the 3 strongest and names the winner. */
export const QUICK_PROMPT = (brief, n) => `${BRIEF(brief, n)}

Don't score them all: name the 3 strongest: the best fit, the one with the most personality, and the next best (at least one a real photo of the claim's subject), each with "sees" (5-12 words: a plain caption of what is in the picture, including any expression or mood, and the feeling it gives (refreshed, smug, menacing), written as if you had never heard the claim; only things that are there, never what is absent), "words" (any words readable in the picture, exactly as written, or ""), "clash" (true if those words are about something other than the claim, like the name of a hotel, so they would confuse readers), "type" (photo: a real photo, also of a toy, model or costume; print: an old engraving, painting or map; art: a drawing, clip art, graffiti, 3D render or collage; text: a diagram, chart, calendar page or sign that is mostly words), score each, then apply the rule for the winner. Return JSON: {"finalists": [{"n": 1, "sees": "...", "words": "", "clash": false, "type": "photo", "fit": 0, "hero": 0}], "best": <the winner's number>}`;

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
async function serper(q) {
  const r = await fetch('https://google.serper.dev/images', { method: 'POST', headers: { 'X-API-KEY': process.env.SERPER_API_KEY || 'proxy-injected', 'Content-Type': 'application/json' }, body: JSON.stringify({ q: `${q} ${SITES}`, num: 10 }) });
  return ((await r.json()).images ?? []).filter((i) => FREE.test(i.domain ?? '') && !/plus\.unsplash/.test(i.imageUrl))
    .slice(0, 5).map((i) => ({ from: 'Google', url: i.imageUrl, page: i.link, thumb: i.thumbnailUrl, domain: i.domain, title: i.title }));
}
async function pixabay(q, from, max) {
  const body = await pixabayFetch(`https://pixabay.com/api/?key=${process.env.PIXABAY_API_KEY}&q=${encodeURIComponent(q)}&image_type=photo&safesearch=true&per_page=3`);
  return (JSON.parse(body).hits ?? []).slice(0, max).map((h) => ({ from, url: h.largeImageURL, page: h.pageURL, thumb: h.webformatURL.replace('_640', '_340'), domain: 'pixabay.com', title: h.tags }));
}
/** A 256px copy as a data URL, or null. Sent as data so no judge has to fetch a link. */
async function shrink(h) {
  try {
    let body;
    if (h.domain === 'pixabay.com') body = await pixabayFetch(h.thumb);
    else {
      const r = await fetch(h.thumb, { signal: AbortSignal.timeout(4000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      body = Buffer.from(await r.arrayBuffer());
    }
    const small = await sharp(body).resize(256, 256, { fit: 'inside' }).jpeg({ quality: 75 }).toBuffer();
    return `data:image/jpeg;base64,${small.toString('base64')}`;
  } catch (error) { h.dropped = String(error.message).slice(0, 80); return null; }
}
const QUICK_SCHEMA = { type: 'json_schema', json_schema: { name: 'pick', strict: true, schema: { type: 'object', additionalProperties: false, required: ['finalists', 'best'], properties: {
  finalists: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['n', 'sees', 'words', 'clash', 'type', 'fit', 'hero'], properties: { n: { type: 'integer' }, sees: { type: 'string' }, words: { type: 'string' }, clash: { type: 'boolean' }, type: { type: 'string', enum: ['photo', 'print', 'art', 'text'] }, fit: { type: 'integer' }, hero: { type: 'integer' } } } },
  best: { type: 'integer' } } } } };

/** Fit gets a picture into the running, hero wins it. Art, text and photos with misleading words lose to any photo of the subject, but beat unrelated ones. */
const rank = (s) => (!s ? -1 : s.type === 'art' || s.type === 'text' || s.clash ? s.fit * 0.29 : s.hero <= 2 ? s.fit / 10 : s.fit >= 7 ? 100 + s.hero * 2 + s.fit : s.fit);

/** Quick verdicts get one retry, then fall back to the first image (Google's top result). */
async function judge(j, brief, images, quick = false) {
  let v = await judgeOnce(j, brief, images, quick);
  if (v.error && quick) {
    const first = v;
    v = await judgeOnce(j, brief, images, quick);
    v = v.error ? { ms: first.ms + v.ms, tokensIn: 0, tokensOut: 0, costUsd: 0, pick: 0, scores: images.map(() => ({})), fallback: v.error } : { ...v, ms: first.ms + v.ms, retried: first.error };
  }
  return v;
}
async function judgeOnce(j, brief, images, quick) {
  const content = [{ type: 'text', text: (quick ? QUICK_PROMPT : JUDGE_PROMPT)(brief, images.length) }];
  images.forEach((h, i) => content.push({ type: 'text', text: `Image ${i + 1}:` }, { type: 'image_url', image_url: { url: h.data } }));
  const t = Date.now();
  try {
    const r = await fetch(j.url, { method: 'POST', signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${j.key()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...j.body, model: j.model, ...(j.maxTokensKey ? { [j.maxTokensKey]: 1500 } : { temperature: 0, max_tokens: 1500 }), response_format: quick && j.schema ? QUICK_SCHEMA : { type: 'json_object' }, messages: [{ role: 'user', content }] }) });
    const d = await r.json();
    if (!r.ok) throw new Error(`${r.status} ${JSON.stringify(d).slice(0, 120)}`);
    const text = d.choices[0].message.content;
    const answer = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    const usage = { ms: Date.now() - t, tokensIn: d.usage.prompt_tokens, tokensOut: d.usage.completion_tokens, costUsd: (d.usage.prompt_tokens * j.in + d.usage.completion_tokens * j.out) / 1e6 };
    if (quick) {
      if (!images[answer.best - 1]) throw new Error('named no image');
      // The rule is applied here, not trusted to the model; its own choice breaks ties.
      const scores = images.map((_, i) => answer.finalists.find((f) => f.n === i + 1) ?? {});
      const value = (i) => (scores[i].sees ? rank(scores[i]) : -1) + (i === answer.best - 1 ? 0.95 : 0);
      return { ...usage, pick: scores.reduce((best, _, i) => (value(i) > value(best) ? i : best), 0), scores };
    }
    const list = answer.images;
    const scores = images.map((_, i) => { const v = list.find((x) => Number(x.n) === i + 1); return v ? { sees: v.sees, fit: Number(v.fit), hero: Number(v.hero) } : null; });
    const pick = scores.reduce((best, s, i) => (rank(s) > rank(scores[best]) ? i : best), 0);
    return { ...usage, scores, pick };
  } catch (error) { return { ms: Date.now() - t, error: String(error.message).slice(0, 200) }; }
}

const claims = JSON.parse(fs.readFileSync(claimsFile, 'utf8'));
const rows = [];
async function run({ claim, headline, liveImage }, index) {
  const { parsed: s } = await callGrokJson([{ role: 'system', content: SEARCH_PROMPT }, { role: 'user', content: `Claim: ${claim}${headline ? `\nHeadline: ${headline}` : ''}` }], { temperature: 0, response_format: { type: 'json_object' } });
  if (s.brand && s.kind) {
    const swap = (q) => q.replace(new RegExp(s.brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), s.kind);
    Object.assign(s, { safe: swap(s.safe), proof: swap(s.proof ?? ''), stretch: swap(s.stretch), ideal: (s.ideal ?? []).map(swap) });
  }
  let t = Date.now();
  const google = async () => {
    const first = await serper(s.stretch);
    if (first.length >= 3 || !s.ideal?.[0]) return first;
    // Too little to choose from: one more try, with the next-best search.
    s.second = s.ideal[0];
    return [...first, ...(await serper(s.second))].slice(0, 6);
  };
  const found = (await Promise.all([google(), pixabay(s.stretch, 'Pixabay stretch', 3), pixabay(s.safe, 'Pixabay safe', 2)])).flat();
  const searchMs = Date.now() - t;
  t = Date.now();
  const seen = new Set();
  const images = (await Promise.all(found.filter((h) => !seen.has(h.page) && seen.add(h.page)).map(async (h) => { const data = await shrink(h); return { ...h, data }; }))).filter((h) => h.data);
  const downloadMs = Date.now() - t;
  const verdicts = Object.fromEntries(await Promise.all(judges.map(async ([name, j, quick]) => [name, await judge(j, { claim, headline, subject: s.safe, proof: s.proof, ideal: s.ideal ?? [] }, images, quick)])));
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
