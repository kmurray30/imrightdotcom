/**
 * Headline writer. A new article's headline is written from the article's plan, while the article
 * itself is still being written: five of them, and the best one runs (writeHeadlineFromPlan;
 * five_prompt.txt, pick_prompt.txt). In a blind test in December 2026 those did as well as ones
 * written from the finished article (tools/writing-lab/titles). A finished article gets its headline
 * from writeHeadline (system_prompt.txt): a new title for an old article, or when the first way fails.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { callGrokJson } from '../../../lib/grok.js';
import { asText } from '../../../lib/as-text.js';
import { fallbackModels, headlineModel } from '../../../lib/llm-models.js';
import { testimonyLines } from '../../../lib/testimony.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const readPrompt = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8').trim();
const SYSTEM_PROMPT = readPrompt('system_prompt.txt');
const FIVE_PROMPT = readPrompt('five_prompt.txt');
const PICK_PROMPT = readPrompt('pick_prompt.txt');

/** How hard the headline model thinks (lib/llm-models.js picks the model): low keeps it quick. */
const REASONING_EFFORT = 'low';
// It runs while the images load, and the page waits for it: past this, the article keeps its own headline.
const TIMEOUT_MS = 30_000;
// The page can't open before it has its title.
const FROM_PLAN_TIMEOUT_MS = 10_000;
const PICK_TIMEOUT_MS = 4_000;
const MAX_LENGTH = 160;

/** Which version of the headline rules an article's headline came from (articleData.headline_version). */
export const HEADLINE_VERSION = 1;

/** What the claimant told us (personal claims), as a block of the model's message, or none. */
function toldBlock(testimony) {
  const told = testimonyLines(testimony);
  return told ? [`What the claimant told us (the funniest specifics are here; if the claim is about themselves, they are "you" or "local genius" and the like, and nobody's gender is guessed):\n${told}`] : [];
}

/** The article as the model reads it: the claim, intro and sections, without citation link markup. */
function articleText(article, topic, testimony) {
  const plain = (value) => asText(value).replace(/\[([^\]]+)\]\(\d+\)/g, '$1').trim();
  const sections = (article?.sections ?? []).map((section) => {
    const paragraphs = (section.paragraphs ?? []).map((p) => plain(typeof p === 'string' ? p : p?.text)).join(' ');
    return `## ${plain(section.heading)}\n${paragraphs}`;
  });
  return [`Claim: ${topic}`, ...toldBlock(testimony), `Intro: ${plain(article?.intro)}`, ...sections].join('\n\n');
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
  const headline = value.trim().replace(/^(["'“”‘’])(.+)["'“”‘’]$/, '$2').replace(/\s+/g, ' ').trim();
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
      onUsage: options.onUsage,
    });
    options.onRawCapture?.({ rawInput: messages, rawOutput: rawContent });
    const headline = cleanHeadline(parsed?.headline);
    if (headline) return headline;
    console.warn(`[headline_writer] no usable headline from ${model}:`, String(parsed?.headline ?? rawContent).slice(0, 120));
  }
  return null;
}

/** The plan as the model reads it. */
function planText(plan, topic, testimony) {
  const list = (items) => (Array.isArray(items) ? items : []).map((item) => `- ${asText(item).trim()}`).join('\n');
  return [
    `Claim: ${topic}`,
    ...toldBlock(testimony),
    `The article's theory: ${asText(plan?.theory).trim()}`,
    `Its best facts:\n${list(plan?.facts)}`,
    `Its sections:\n${list(plan?.sections)}`,
  ].join('\n\n');
}

/**
 * The headline for an article that is still being written: five from its plan, then a second call
 * picks the one to run (the first of them, if that call fails).
 * @param {{ theory: string, facts: string[], sections: string[] }} plan - tabloid_generator's plan
 * @param {string} topic - The claim
 * @param {object} [options]
 * @param {Array} [options.testimony]
 * @param {function} [options.onUsage] - As callGrok's
 * @param {function} [options.onRawCapture] - Called with { rawInput, rawOutput }
 * @returns {Promise<string|null>} The headline, or null if the answer had none
 */
export async function writeHeadlineFromPlan(plan, topic, options = {}) {
  const ask = (messages, timeoutMs) =>
    callGrokJson(messages, {
      model: headlineModel(),
      reasoning_effort: REASONING_EFFORT,
      response_format: { type: 'json_object' },
      callerName: 'headline_writer',
      timeoutMs,
      maxTransportRetries: 0,
      maxRetries: 2,
      onUsage: options.onUsage,
    });
  const messages = [
    { role: 'system', content: FIVE_PROMPT },
    { role: 'user', content: planText(plan, topic, options.testimony) },
  ];
  const { parsed, rawContent } = await ask(messages, FROM_PLAN_TIMEOUT_MS);
  const headlines = [...new Set((Array.isArray(parsed?.headlines) ? parsed.headlines : []).map(cleanHeadline).filter(Boolean))];
  let headline = headlines[0] ?? null;
  if (headlines.length > 1) {
    try {
      const { parsed: answer } = await ask(
        [
          { role: 'system', content: PICK_PROMPT },
          { role: 'user', content: `Claim: ${topic}\n\n${headlines.map((h, i) => `${i + 1}. ${h}`).join('\n')}` },
        ],
        PICK_TIMEOUT_MS
      );
      headline = headlines[Number(answer?.pick) - 1] ?? headline;
    } catch (error) {
      console.warn('[headline_writer] could not pick a headline, running the first:', String(error?.message ?? error).slice(0, 160));
    }
  }
  options.onRawCapture?.({ rawInput: messages, rawOutput: `${rawContent}\n\nPicked: ${headline ?? 'none'}` });
  return headline;
}

/** The article with its new headline; the one it came with is kept as original_headline. */
export function withHeadline(article, headline) {
  if (!headline) return article;
  const original = article.original_headline ?? article.headline;
  return {
    ...article,
    headline,
    ...(original && { original_headline: original }),
    headline_version: HEADLINE_VERSION,
  };
}
