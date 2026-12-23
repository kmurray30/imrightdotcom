/**
 * The parts of the hero photo picker: write the search, search Google's photos, shrink the results
 * and have a vision model judge them. index.js puts them together for the site; tools/image-lab
 * runs the same functions to try changes.
 */

import sharp from 'sharp';
import { callGrokJson } from '../grok.js';
import { callExternalApi, HttpStatusError, timeoutSignal } from '../external-api.js';
import { SEARCH_PROMPT, JUDGE_PROMPT, QUICK_PROMPT, QUICK_SCHEMA } from './prompts.js';

/** The vision model that judges on the site. Prices are per million tokens. */
export const SITE_JUDGE = {
  url: 'https://api.openai.com/v1/chat/completions',
  key: () => process.env.OPENAI_API_KEY?.trim(),
  model: 'gpt-6-luna',
  in: 0.1,
  out: 0.5,
  body: { reasoning_effort: 'none' },
  maxTokensKey: 'max_completion_tokens',
  schema: true,
};

/** Judges when that one can't (no key, a key refused, an outage): the site's own writing model, which
 * sees pictures too. In the image lab it chose about as well (rejudge.mjs: 71% to 77% on the graded claims). */
export const BACKUP_JUDGE = {
  url: 'https://api.deepinfra.com/v1/openai/chat/completions',
  key: () => process.env.DEEPINFRA_API_KEY?.trim(),
  model: 'deepseek-ai/DeepSeek-V4.1-Flash-1214',
  in: 0.2,
  out: 0.6,
  body: { reasoning_effort: 'none' },
  schema: true,
};

/** Whatever the model says, a search stays short: no more than two concepts fit in this. */
export function searchQuery({ subject, query }) {
  const q = String(query ?? '').replace(/["\u201c\u201d]/g, '').trim();
  const name = String(subject ?? '').trim();
  const extra = q.split(/\s+/).length - name.split(/\s+/).length;
  return q && extra <= 3 ? q : name;
}

/** What to search for a claim, and what the photo should show: { kind, query, subject, point, ideal, stretch }. */
export async function planSearch(claim) {
  const { parsed } = await callGrokJson(
    [
      { role: 'system', content: SEARCH_PROMPT },
      { role: 'user', content: `Claim: ${claim}` },
    ],
    { temperature: 0, response_format: { type: 'json_object' }, callerName: 'hero_photo/search', timeoutMs: 10_000 }
  );
  return { ...parsed, stretch: searchQuery(parsed) };
}

// Free to use, all three. Not wikipedia.org: its pages also hold non-free images.
const FREE = /^(www\.)?(commons\.wikimedia\.org|pexels\.com|unsplash\.com)$/;
const SITES = '(site:pexels.com OR site:unsplash.com OR site:commons.wikimedia.org)';
const GOOGLE_RESULTS = 5;

/** Google's photo results (through Serper) from the free photo sites. One paid search. */
export async function searchGoogle(query) {
  const data = await callExternalApi({
    service: 'serper',
    operation: 'images',
    pipelineStep: 'hero_photo',
    fn: async () => {
      const response = await fetch('https://google.serper.dev/images', {
        method: 'POST',
        signal: timeoutSignal(5000),
        headers: { 'X-API-KEY': process.env.SERPER_API_KEY?.trim() || 'proxy-injected', 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: `${query} ${SITES}`, num: 10 }),
      });
      if (!response.ok) throw new HttpStatusError(response.status, `Serper error ${response.status}`);
      return response.json();
    },
  });
  return (data.images ?? [])
    // plus.unsplash.com is Unsplash's paid collection.
    .filter((i) => i.imageUrl && i.thumbnailUrl && FREE.test(i.domain ?? '') && !/plus\.unsplash/.test(i.imageUrl))
    .slice(0, GOOGLE_RESULTS)
    .map((i) => ({ from: 'Google', url: i.imageUrl, page: i.link, thumb: i.thumbnailUrl, domain: i.domain.replace(/^www\./, ''), title: i.title }));
}

/** A 256px copy of an image (bytes or a file path) as a data URL, so the judge never has to fetch a link. */
export async function shrinkImage(input) {
  const small = await sharp(input).resize(256, 256, { fit: 'inside' }).jpeg({ quality: 75 }).toBuffer();
  return `data:image/jpeg;base64,${small.toString('base64')}`;
}

/** Fit gets a picture into the running, hero wins it. Art, text and photos with misleading words
 * lose to any photo of the subject, but beat unrelated ones. */
export function rank(s) {
  if (!s) return -1;
  if (s.clash) return s.fit / 100;
  if (s.type === 'art' || s.type === 'text') return s.fit * 0.29;
  if (s.hero <= 2) return s.fit / 10;
  return s.fit >= 7 ? 100 + s.hero * 2 + s.fit : s.fit;
}

/**
 * Has a vision model choose among images ([{ data }]). Quick verdicts get one retry, then fall back
 * to the first image (Google's top result).
 * @returns {Promise<{ pick: number, scores: object[], ms: number, costUsd: number, fallback?: string }>}
 */
export async function judge(model, brief, images, quick = false, { timeoutMs = 15_000 } = {}) {
  const first = await judgeOnce(model, brief, images, quick, timeoutMs);
  if (!first.error || !quick) return first;
  // Asking again doesn't mend a refused key.
  const second = /^40[13] /.test(first.error) ? { ms: 0, error: first.error } : await judgeOnce(model, brief, images, quick, timeoutMs);
  const ms = first.ms + second.ms;
  if (second.error) {
    return { ms, tokensIn: 0, tokensOut: 0, costUsd: 0, pick: 0, scores: images.map(() => ({})), fallback: second.error };
  }
  return { ...second, ms, retried: first.error };
}

/** One chat request with images. `content` is OpenAI-style message parts. */
export async function askVision(model, content, responseFormat, { timeoutMs = 15_000, maxTokens = 1500 } = {}) {
  const start = Date.now();
  const response = await fetch(model.url, {
    method: 'POST',
    signal: timeoutSignal(timeoutMs),
    headers: { Authorization: `Bearer ${model.key()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...model.body,
      model: model.model,
      ...(model.maxTokensKey ? { [model.maxTokensKey]: maxTokens } : { temperature: 0, max_tokens: maxTokens }),
      response_format: responseFormat,
      messages: [{ role: 'user', content }],
    }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${response.status} ${JSON.stringify(data).slice(0, 120)}`);
  const text = data.choices[0].message.content;
  const tokensIn = data.usage.prompt_tokens;
  const tokensOut = data.usage.completion_tokens;
  return {
    answer: JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)),
    usage: { ms: Date.now() - start, tokensIn, tokensOut, costUsd: (tokensIn * model.in + tokensOut * model.out) / 1e6 },
  };
}

/** Each image after its number, as message parts. */
export function numberedImages(images) {
  return images.flatMap((image, i) => [
    { type: 'text', text: `Image ${i + 1}:` },
    { type: 'image_url', image_url: { url: image.data } },
  ]);
}

async function judgeOnce(model, brief, images, quick, timeoutMs) {
  const prompt = (quick ? QUICK_PROMPT : JUDGE_PROMPT)(brief, images.length);
  const start = Date.now();
  try {
    const { answer, usage } = await askVision(
      model,
      [{ type: 'text', text: prompt }, ...numberedImages(images)],
      quick && model.schema ? QUICK_SCHEMA : { type: 'json_object' },
      { timeoutMs }
    );
    if (quick) {
      if (!images[answer.best - 1]) throw new Error('named no image');
      // The rule is applied here, not trusted to the model; its own choice breaks ties.
      const scores = images.map((_, i) => answer.finalists.find((f) => f.n === i + 1) ?? {});
      const value = (i) => (scores[i].sees ? rank(scores[i]) : -1) + (i === answer.best - 1 && !scores[i].clash ? 0.95 : 0);
      return { ...usage, pick: scores.reduce((best, _, i) => (value(i) > value(best) ? i : best), 0), scores };
    }
    const scores = images.map((_, i) => {
      const score = answer.images.find((x) => Number(x.n) === i + 1);
      return score ? { sees: score.sees, fit: Number(score.fit), hero: Number(score.hero) } : null;
    });
    return { ...usage, scores, pick: scores.reduce((best, s, i) => (rank(s) > rank(scores[best]) ? i : best), 0) };
  } catch (error) {
    return { ms: Date.now() - start, error: String(error.message).slice(0, 200) };
  }
}
