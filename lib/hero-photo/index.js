/**
 * Finds the photo that leads an article, from its claim alone, so it can run while the article is
 * being written: a model writes a short search, the search runs on Google's photos (Serper), on
 * Pixabay and on our own cache, and a vision model chooses the winner. About 0.12 cents a photo.
 *
 * It never throws and never takes longer than DEADLINE_MS. Without an answer it returns null, and
 * the article gets the photo its writer asked for instead (lib/image-cache.js's getCachedImage).
 */

import { getContext, runWithInteractionContext, addTokenUsage } from '../interaction-context.js';
import { log, recordLlmTokensMetric } from '../observability.js';
import {
  commonsFile,
  findCachedPhotos,
  findGooglePhotos,
  findPixabayPhotos,
  getPhotoFile,
  markHeroUse,
  photoCredit,
  photosWithoutCaption,
  saveCaption,
  saveCredit,
} from '../image-cache.js';
import { BACKUP_JUDGE, SITE_JUDGE, askVision, judge, numberedImages, planSearch, rank, searchGoogle, shrinkImage } from './picker.js';
import { fetchCommonsCredit } from './commons-credit.js';

// A run takes longer than this to write its article, so waiting for the photo adds nothing to it.
const DEADLINE_MS = 20_000;
const JUDGE_TIMEOUT_MS = 6000;
const THUMB_TIMEOUT_MS = 3000;
// Below this the winner has nothing to do with the claim: the writer's own photo is a better bet.
const MIN_FIT = 3;
// Good runners-up are kept, for later articles to choose from.
const KEEP_FIT = 6;
const CAPTIONS_PER_RUN = 8;

/** Whether the picker can run here (it needs the paid Google search). */
export function canPickHeroPhoto() {
  return Boolean(process.env.SERPER_API_KEY?.trim());
}

/**
 * @param {string} claim
 * @returns {Promise<null | { photo: null | { id, filePath, credit }, details: object, usage: object }>}
 *   details is everything that was searched, found and scored, for the debug data.
 */
export async function pickHeroPhoto(claim, { deadlineMs = DEADLINE_MS } = {}) {
  if (!canPickHeroPhoto()) return null;
  const { interactionId, visitorId, sessionId, trafficClass } = getContext();
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => {
      log('warn', 'hero photo took too long', { deadlineMs });
      resolve(null);
    }, deadlineMs);
  });
  // Its own context: it runs alongside the article's stages, and each of those reports its own cost.
  const work = runWithInteractionContext({ interactionId, visitorId, sessionId, trafficClass }, async () => {
    try {
      return { ...(await pick(claim)), usage: { ...getContext().tokenUsage } };
    } catch (error) {
      log('warn', 'hero photo failed', { error: error?.message ?? String(error) });
      return { photo: null, details: { error: error?.message ?? String(error) }, usage: { ...getContext().tokenUsage } };
    }
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

async function pick(claim) {
  const start = Date.now();
  const plan = await planSearch(claim);
  const searchedAt = Date.now();
  const subject = String(plan.subject ?? '').trim() || plan.stretch;
  // Google first: if the judge fails, its top result is used.
  const found = (
    await Promise.all(
      [
        ['Google', () => findGooglePhotos(plan.stretch, searchGoogle)],
        ['Pixabay', () => findPixabayPhotos(plan.stretch, 3)],
        ['Pixabay', () => findPixabayPhotos(subject, 2)],
        ['the cache', () => findCachedPhotos(plan.stretch, 3)],
      ].map(([source, search]) =>
        search().catch((error) => {
          log('warn', `hero photo search failed on ${source}`, { error: error?.message ?? String(error) });
          return [];
        })
      )
    )
  ).flat();
  const seen = new Set();
  const unique = found.filter(({ id }) => !seen.has(id) && seen.add(id));
  const images = (await Promise.all(unique.map(async (photo) => ({ ...photo, data: await thumbnail(photo) })))).filter(({ data }) => data);
  const foundAt = Date.now();
  const details = { claim, search: plan, photos: [], ms: { plan: searchedAt - start, search: foundAt - searchedAt } };
  if (images.length === 0) return { photo: null, details };

  const verdict = await choose({ claim, subject, proof: plan.point, ideal: plan.ideal }, images);
  details.ms.judge = verdict.ms;
  if (verdict.fallback) details.judgeFailed = verdict.fallback;
  details.photos = images.map(({ id, from, page, thumb, title }, i) => ({ id, from, page, thumb, title, ...verdict.scores[i] }));
  images.forEach(({ id }, i) => {
    const { sees, type, words } = verdict.scores[i];
    if (sees) saveCaption(id, { caption: sees, type, words });
  });

  // The winner, then the next best if its file can't be had.
  const order = images
    .map((image, i) => ({ image, score: verdict.scores[i], value: i === verdict.pick ? Infinity : verdict.scores[i].sees ? rank(verdict.scores[i]) : -1 - i }))
    .filter(({ score }) => verdict.fallback || score.fit >= MIN_FIT)
    .sort((a, b) => b.value - a.value);
  for (const { image } of order.slice(0, 3)) {
    const [file] = await Promise.all([getPhotoFile(image.id).catch(() => null), creditCommons(image)]);
    if (!file) continue;
    markHeroUse(image.id);
    details.picked = image.id;
    details.ms.total = Date.now() - start;
    return { photo: { ...file, credit: photoCredit(image.id) }, details };
  }
  return { photo: null, details };
}

async function choose(brief, images) {
  const ideal = Array.isArray(brief.ideal) ? brief.ideal : [];
  const ask = async (model) => {
    if (!model.key()) return { ms: 0, pick: 0, scores: images.map(() => ({})), fallback: 'no key set' };
    const verdict = await judge(model, { ...brief, ideal }, images, true, { timeoutMs: JUDGE_TIMEOUT_MS });
    countTokens(model, verdict, 'hero_photo/judge');
    return verdict;
  };
  const verdict = await ask(SITE_JUDGE);
  if (!verdict.fallback) return verdict;
  log('warn', `hero photo judge ${SITE_JUDGE.model} failed, asking ${BACKUP_JUDGE.model}: ${verdict.fallback}`);
  const backup = await ask(BACKUP_JUDGE);
  if (backup.fallback) log('warn', `hero photo backup judge failed too, using the first result: ${backup.fallback}`);
  return { ...backup, ms: verdict.ms + backup.ms };
}

function countTokens(model, { tokensIn = 0, tokensOut = 0, costUsd = 0 }, pipelineStep) {
  addTokenUsage(tokensIn, tokensOut, costUsd);
  recordLlmTokensMetric({ provider: new URL(model.url).hostname.split('.').at(-2), model: model.model, pipelineStep, inputTokens: tokensIn, outputTokens: tokensOut, cost: costUsd });
}

/** The small copy the judge sees, or null. */
async function thumbnail({ file, thumb }) {
  try {
    if (file) return await shrinkImage(file);
    const response = await fetch(thumb, { signal: AbortSignal.timeout(THUMB_TIMEOUT_MS) });
    return response.ok ? await shrinkImage(Buffer.from(await response.arrayBuffer())) : null;
  } catch {
    return null;
  }
}

/** Commons photos need their author and licence shown. Without them the credit still links to the
 * photo's page, which has both. */
async function creditCommons({ id, page, url }) {
  if (!/commons\.wikimedia\.org/.test(page ?? '')) return;
  const credit = await fetchCommonsCredit(commonsFile(url) ?? page).catch(() => null);
  if (credit) saveCredit(id, credit);
}

const CAPTION_SCHEMA = {
  type: 'json_schema',
  json_schema: {
    name: 'captions',
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['images'],
      properties: {
        images: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['n', 'sees', 'words', 'type'],
            properties: {
              n: { type: 'integer' },
              sees: { type: 'string' },
              words: { type: 'string' },
              type: { type: 'string', enum: ['photo', 'print', 'art', 'text'] },
            },
          },
        },
      },
    },
  },
};

/**
 * After an article is out: keeps the good photos that didn't win, and describes a few downloaded
 * photos that have no caption yet, so later searches of the cache find them. Never throws.
 * @param {object} [picked] - What pickHeroPhoto returned
 */
export async function stockPhotoCache(picked) {
  if (!canPickHeroPhoto()) return;
  try {
    const { photos = [], picked: winner } = picked?.details ?? {};
    const keep = photos.filter((p) => p.id !== winner && p.fit >= KEEP_FIT && !p.clash && (p.type === 'photo' || p.type === 'print'));
    await Promise.all(keep.map(({ id }) => getPhotoFile(id).catch(() => null)));
    await captionPhotos();
  } catch (error) {
    log('warn', 'could not stock the photo cache', { error: error?.message ?? String(error) });
  }
}

async function captionPhotos() {
  const photos = photosWithoutCaption(CAPTIONS_PER_RUN);
  const images = (await Promise.all(photos.map(async (photo) => ({ id: photo.id, data: await thumbnail(photo) })))).filter(({ data }) => data);
  if (images.length === 0) return;
  const prompt = `Describe each of these ${images.length} pictures for a photo library's search. For each: "sees" (8-15 words: a plain caption naming the main subject, what it is doing, any expression or mood, and the setting; only things that are there), "words" (any words readable in it, exactly as written, or ""), "type" (photo: a real photo, also of a toy, model or costume; print: an old engraving, painting or map; art: a drawing, clip art, graffiti, 3D render or collage; text: a diagram, chart, calendar page or sign that is mostly words).`;
  const ask = async (model) => {
    const { answer, usage } = await askVision(model, [{ type: 'text', text: prompt }, ...numberedImages(images)], CAPTION_SCHEMA);
    countTokens(model, usage, 'hero_photo/captions');
    return answer;
  };
  const answer = await ask(SITE_JUDGE).catch(() => ask(BACKUP_JUDGE));
  for (const { n, sees, words, type } of answer.images) {
    if (images[n - 1] && sees) saveCaption(images[n - 1].id, { caption: sees, type, words });
  }
}
