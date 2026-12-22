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

export const SEARCH_PROMPT = `You pick the photo search for a tabloid article. It runs on free photo sites, so it has to be as short and plain as what a person would type: one or two concepts, never three.

"kind": which of these the claim is, the first that fits.
"query": the search, made the way that kind's examples are.

A. Names a shop or restaurant chain. What kind of place it is, plus the claim's other thing; or, if the claim is about something the place sells or owns, that thing alone. The chain's name is never searched.
Starbucks is a church -> coffee shop church
Burger King hides its toilets -> burger restaurant toilet
Costco is a personality test -> warehouse store shoppers
Starbucks waters down its lattes -> watery latte
B. Calls an animal a substance. The everyday thing it squeezes into or lies on that makes people say so.
hamsters are a gas -> hamster box
my dog is a rug -> dog floor
C. Its other half is something you could point at: an object, food, place, colour, shape, gadget or disaster. Both words, however absurd the pair. (Punishments, experiments and other ideas can't be pointed at.)
grass is actually blue -> blue grass
the earth is flat -> flat earth
wine is just grape water -> wine grapes
burgers are sandwiches -> burger sandwich
vampires live in my attic -> vampire attic
pigeons are police cameras -> pigeon camera
the Hindenburg was burned for the insurance -> Hindenburg fire
D. Says the subject isn't real: fake, imaginary, a lie, a scam, a dream. (Being secretly some other thing is C.) Someone looking at it.
clouds are a lie -> person looking at clouds
gravity is fake -> person looking at apple
fruit is a scam -> person looking at fruit
E. About a fictional character or series. The name, plus cartoon, anime, movie or game.
Bugs Bunny is a hero -> Bugs Bunny cartoon
F. Says what the subject is like (clever, stupid, evil, holy), what it has inside (a mind, a spirit, feelings) or what it secretly does. The subject plus its one most obvious sign.
hamsters are geniuses -> hamster glasses
my goldfish is cleverer than my boss -> goldfish glasses
swans are evil -> angry swan
my dog hates me -> angry dog
pigeons are losers -> sad pigeon
trees have souls -> glowing tree
there is a ghost inside every lamp -> glowing lamp
the walls can hear us -> wall ears
paintings follow you around the room -> painting eyes
sandals are fancy -> sandals suit
G. Anything else, such as nicer, worse, too long, or should be banned, and anything at all about a day, a month or a season. The subject alone.
Fridays should be longer -> Friday
winter is a punishment -> winter
exams should be banned -> exam
baths are better than showers -> bath

Two concepts at most. Never a scene, a second person, or an extra word like "close up" or "microscope". Products, characters, people, ships and buildings keep their names, spelled as in the claim (Legos, not Lego).

"subject": the claim's main subject on its own, singular ("hamster", "Bugs Bunny"). For a shop or restaurant chain, the kind of place ("coffee shop"), never its name.

Then, for the photo editor who will choose among the results (none of this is searched):
"point": in one short phrase, what the picture should make a reader believe.
"ideal": 4 different ordinary photos that would do that, 2-6 words each.

Return JSON with exactly those five keys, in that order.`;

/** Whatever the model says, a search stays short: no more than two concepts fit in this. */
export function searchQuery({ subject, query }) {
  const q = String(query ?? '').replace(/["\u201c\u201d]/g, '').trim();
  const extra = q.split(/\s+/).length - String(subject ?? '').trim().split(/\s+/).length;
  return q && extra <= 3 ? q : subject;
}

export async function planSearch(claim) {
  const { parsed } = await callGrokJson([{ role: 'system', content: SEARCH_PROMPT }, { role: 'user', content: `Claim: ${claim}` }], { temperature: 0, response_format: { type: 'json_object' } });
  return { ...parsed, stretch: searchQuery(parsed) };
}

const BRIEF = ({ claim, headline, subject, proof, ideal }, n) => `You are the photo editor of a newspaper that reports absurd claims with a completely straight face. Choose the lead image for this story.

Claim: ${claim}${headline ? `\nHeadline: ${headline}` : ''}
Pictures that would work: ${ideal.map((x) => `"${x}"`).join('; ')}.
The point to get across: ${proof}. The subject is "${subject}": it has to be plainly recognisable, and the centre of the picture rather than a detail or a prop.

Those are examples of what to look for, not a checklist: a picture that makes the claim look true in some other way is just as good. Look at each of the ${n} candidates below (each comes after its number) with the claim in mind, and check for exactly the details that would support it: the shape, the material, the colour, and for people and animals the expression and mood.

- "fit" 0-10: how much it makes the claim look true at a glance. 9-10 = it shows one of those, or something as good; the claim's two halves side by side count in full; 6-8 = the claim's idea is there but weak; at most 6 if it leaves out a main thing in the claim that another candidate shows; 3-5 = only the subject, nothing about the claim; 0-2 = unrelated. What it looks like counts, not what it technically is. Don't argue a picture's case: if a reader wouldn't connect it to the claim's subject without you explaining, its fit is 0-2 and it can't win over one they would. Judge the point of the claim, not its wording: a literal match on a word that misses the point is 5 at most. Score from your caption: a claim about rats needs a picture whose caption says "rat". If the caption names neither the claim's subject nor an everyday stand-in for it, fit is 5 at most. A picture that is clearly about something else (a sport, a different shop) is 3 at most.
- "hero" 0-10: would it stop someone scrolling and make them smile? Funny beats eerie or merely striking. Personality scores high: a character with an expression, the claim's two things posed side by side as separate objects, a deadpan visual joke, a striking scene: 7-9. A correct but ordinary picture of the thing (a plain product shot, food on a plate, someone at a desk) is 5 at most, however well it fits. It has to pass as straight news, so fantasy art, heavy stylisation and clip art score 4 at most. Anything with words, labels or arrows as the main content (diagrams, charts, a calendar page, a sign), graffiti, watermarks and collages score 2 at most. (An old engraving, globe or model without labels is fine: it looks like evidence.)

If a reader glancing at it couldn't tell it shows the subject, fit is 3 at most.

Never choose a dead, injured or preserved animal or person (a specimen in a jar, taxidermy, a body), gore, or anything upsetting: fit 0, hero 0. If you can't tell whether an animal is alive, don't choose it.

Choosing the winner: fit gets a picture into the running, hero wins it. Among all the pictures with a fit of 7 or more, the one with the highest hero wins, even if another shows the claim more literally. If none reaches 7, take the best related photo. A picture with a hero of 2 or less only wins if nothing else is related to the claim.`;

export const JUDGE_PROMPT = (brief, n) => `${BRIEF(brief, n)}

For each, first "sees": 5-12 words, a plain caption of what is in the picture, including any expression or mood, written as if you had never heard the claim; only things that are there, never what is absent. Return JSON: {"images": [{"n": 1, "sees": "...", "fit": 0, "hero": 0}, ...]} with all ${n}.`;

/** The fast version, which the site would use: compares the 3 strongest and names the winner. */
export const QUICK_PROMPT = (brief, n) => `${BRIEF(brief, n)}

Don't score them all: name the 3 strongest: the best fit, the one with the most personality, and the next best (at least one a real photo of the claim's subject), each with "sees" (5-12 words: a plain caption of what is in the picture, including any expression or mood, and the feeling it gives (refreshed, smug, menacing), written as if you had never heard the claim; only things that are there, never what is absent. Say what it plainly is, not what the claim makes you expect: a wrap is a wrap unless you can see the sausage), "words" (any words readable in the picture, exactly as written, or ""), "clash" (true if those words are about something other than the claim, like the name of a hotel, so they would confuse readers), "type" (photo: a real photo, also of a toy, model or costume; print: an old engraving, painting or map; art: a drawing, clip art, graffiti, 3D render or collage; text: a diagram, chart, calendar page or sign that is mostly words), score each, then apply the rule for the winner. Return JSON: {"finalists": [{"n": 1, "sees": "...", "words": "", "clash": false, "type": "photo", "fit": 0, "hero": 0}], "best": <the winner's number>}`;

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
const rank = (s) => (!s ? -1 : s.clash ? s.fit / 100 : s.type === 'art' || s.type === 'text' ? s.fit * 0.29 : s.hero <= 2 ? s.fit / 10 : s.fit >= 7 ? 100 + s.hero * 2 + s.fit : s.fit);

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
      const value = (i) => (scores[i].sees ? rank(scores[i]) : -1) + (i === answer.best - 1 && !scores[i].clash ? 0.95 : 0);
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
