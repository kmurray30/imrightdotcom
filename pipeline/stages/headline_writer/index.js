/**
 * Headline writer: rewrites a finished article's headline as clickbait, with a stronger model than
 * the one that writes the article (the article's own headline is the fallback). Its rules and the
 * editor-approved examples are in system_prompt.txt.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { callGrokJson } from '../../../lib/grok.js';
import { asText } from '../../../lib/as-text.js';
import { fallbackModels, headlineModel } from '../../../lib/llm-models.js';
import { testimonyLines } from '../../../lib/testimony.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SYSTEM_PROMPT = fs.readFileSync(path.join(__dirname, 'system_prompt.txt'), 'utf8').trim();

/** How hard the headline model thinks (lib/llm-models.js picks the model): low keeps it quick. */
const REASONING_EFFORT = 'low';
// It runs while the images load, and the page waits for it: past this, the article keeps its own headline.
const TIMEOUT_MS = 30_000;
const MAX_LENGTH = 160;

/** Which version of the headline rules an article's headline came from (articleData.headline_version). */
export const HEADLINE_VERSION = 1;

/** The article as the model reads it: the claim, intro and sections, without citation link markup. */
function articleText(article, topic, testimony) {
  const plain = (value) => asText(value).replace(/\[([^\]]+)\]\(\d+\)/g, '$1').trim();
  const sections = (article?.sections ?? []).map((section) => {
    const paragraphs = (section.paragraphs ?? []).map((p) => plain(typeof p === 'string' ? p : p?.text)).join(' ');
    return `## ${plain(section.heading)}\n${paragraphs}`;
  });
  const told = testimonyLines(testimony);
  return [`Claim: ${topic}`, ...(told ? [`What the claimant told us (the funniest specifics are here; if the claim is about themselves, they are "you" or "local genius" and the like, and nobody's gender is guessed):\n${told}`] : []), `Intro: ${plain(article?.intro)}`, ...sections].join('\n\n');
}

// The model talking to us instead of writing one ("I can't write a headline that..."): not a headline.
// A refusal or a note about the task, not a headline. Only phrases a model uses to decline or to
// talk about its answer: a headline may well start with "I" ("I Was Right About Cereal") or
// contain the word "headline", and those used to be thrown away (the "model wouldn't write a
// title" error).
export const REFUSAL =
  /^(?:sorry\b|i'm sorry|i’m sorry|i am sorry|as an ai\b|unfortunately,? i\b|here(?:'s| is| are) (?:a|an|the|your|some)\b)|\b(?:i can(?:'|’)?t|i cannot|i won(?:'|’)t|i will not|i'm not able|i’m not able|i am not able|i'm unable|i’m unable|i am unable)\b/i;

/** A usable headline from the model's answer, or null: one line of text, without wrapping quotes. */
export function cleanHeadline(value) {
  if (typeof value !== 'string') return null;
  const headline = value.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').replace(/\s+/g, ' ').trim();
  if (!headline || headline.length > MAX_LENGTH || /[\r\n]/.test(value.trim())) return null;
  if (REFUSAL.test(headline)) return null;
  return headline;
}

/**
 * @param {object} article - The article (its intro and sections are read)
 * @param {string} topic - The claim
 * @param {object} [options]
 * @param {string} [options.model]
 * @param {function} [options.onRawCapture] - Called with { rawInput, rawOutput }
 * @returns {Promise<string|null>} The new headline, or null if the answer had none
 */
export async function writeHeadline(article, topic, options = {}) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: articleText(article, topic, options.testimony) },
  ];
  // An answer without a usable headline (a refusal, two lines, too long) gets a second try on the
  // next model in the chain, before giving up.
  const first = options.model ?? headlineModel();
  const second = fallbackModels().find((model) => model !== first);
  for (const model of [first, second].filter(Boolean)) {
    const { parsed, rawContent } = await callGrokJson(messages, {
      model,
      reasoning_effort: REASONING_EFFORT,
      response_format: { type: 'json_object' },
      callerName: 'headline_writer',
      timeoutMs: TIMEOUT_MS,
      maxTransportRetries: 1,
      maxRetries: 2,
    });
    options.onRawCapture?.({ rawInput: messages, rawOutput: rawContent });
    const headline = cleanHeadline(parsed?.headline);
    if (headline) return headline;
    console.warn(`[headline_writer] no usable headline from ${model}:`, String(parsed?.headline ?? rawContent).slice(0, 120));
  }
  return null;
}

/** The article with its new headline; the one it came with is kept as original_headline. */
export function withHeadline(article, headline) {
  if (!headline) return article;
  return {
    ...article,
    headline,
    original_headline: article.original_headline ?? article.headline ?? null,
    headline_version: HEADLINE_VERSION,
  };
}
