/**
 * Counterarguer: generates a debunk for each body section of a tabloid article, shown on the
 * article page as RealityCheck antivirus alerts (the kind of error, a blunt one-line
 * correction and a longer explanation).
 * One Grok call per section for reliable 1:1 mapping (batch calls often return only 1).
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { callGrokJson } from '../../../lib/grok.js';
import { asText } from '../../../lib/as-text.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SYSTEM_PROMPT = fs.readFileSync(
  path.join(__dirname, 'system_prompt.txt'),
  'utf8'
).trim();

/** One section's alert, from the model's JSON. A section that checks out
 * (verdict 'clean') is marked `verdict: 'clean'` and has no error type;
 * anything else is an ordinary alert, as before verdicts existed. */
export function toCounterargument(parsed) {
  const clean = asText(parsed?.verdict).trim().toLowerCase() === 'clean';
  const item = {
    type: clean ? '' : asText(parsed?.type),
    blurb: asText(parsed?.blurb),
    analysis: asText(parsed?.analysis),
  };
  if (clean) item.verdict = 'clean';
  return item;
}

/** Lowercased type names, for comparing. */
const typeKey = (item) => String(item?.type ?? '').trim().toLowerCase();

/** True when two or more alerts (not the all-clear ones) name the same kind of error. */
export function hasRepeatedTypes(items) {
  const keys = items.filter((item) => item.verdict !== 'clean' && typeKey(item)).map(typeKey);
  return new Set(keys).size < keys.length;
}

const MAX_SOURCE_CHARS = 400;

/** What the sources a section links to say, as lines for the prompt ('' when it links to none we
 * know): without them the model guesses, and "corrects" facts the source states.
 * @param {string} sectionText - With its [phrase](id) links
 * @param {Array<{ title?: string, content?: string }>} sources - In order: link id 1 is the first */
export function citedSources(sectionText, sources = []) {
  const ids = [...new Set([...sectionText.matchAll(/\]\((\d+)\)/g)].map((match) => Number(match[1])))];
  return ids
    .map((id) => ({ id, source: sources[id - 1] }))
    .filter(({ source }) => source?.title || source?.content)
    .map(({ id, source }) => `(${id}) ${[source.title, source.content].filter(Boolean).join(': ').slice(0, MAX_SOURCE_CHARS)}`)
    .join('\n');
}

const DIVERSIFY_PROMPT = `You label the reasoning errors in a satire article's sections. Each section was checked on its own, so several ended up with the same label. Give each alert the name of ITS OWN error, so a reader scrolling the article sees a variety of different mistakes. Use names a reader may have heard of, 1-4 words, Title Case: Cherry-Picking, Misleading Numbers, Out of Context, Fake Expert, Appeal to Authority, Anecdote Is Not Data, Correlation Is Not Causation, False Analogy, Equivocation, Moving the Goalposts, Appeal to Nature, Unfalsifiable, Slippery Slope, Survivorship Bias, Texas Sharpshooter, Begging the Question, False Premise, Hasty Generalization, Just Asking Questions, Appeal to Tradition, Overreach, Right Idea, Bad Argument. No made-up names. No label more than twice, and 'Non Sequitur' at most once: nearly every alert is one, so say which kind of leap it is. Each label must name a mistake its alert really describes. Return JSON: {"types": ["...", ...]} with exactly one label per alert, in order.`;

/**
 * The sections are checked one at a time (all at once), so each call picks its label without
 * knowing the others' and one page can end up saying "Strawman" six times. When labels repeat,
 * one small extra call relabels them together. Changes `items` in place; on any failure the
 * labels stay as they were.
 */
async function diversifyTypes(items, topic, options) {
  if (!hasRepeatedTypes(items)) return;
  const indexes = items.map((item, i) => i).filter((i) => items[i].verdict !== 'clean' && typeKey(items[i]));
  const list = indexes.map((i, n) => `${n + 1}. [${items[i].type}] ${items[i].blurb}\n${String(items[i].analysis ?? '').slice(0, 400)}`).join('\n\n');
  try {
    const { parsed } = await callGrokJson(
      [
        { role: 'system', content: DIVERSIFY_PROMPT },
        { role: 'user', content: `Claim: ${topic}\n\nAlerts:\n\n${list}` },
      ],
      { response_format: { type: 'json_object' }, callerName: 'counterarguer/labels', model: options.model, maxRetries: 2 }
    );
    const types = Array.isArray(parsed?.types) ? parsed.types.map((t) => asText(t).trim()) : [];
    if (types.length !== indexes.length || types.some((t) => !t || t.length > 40)) return;
    const repeats = (list) => list.length - new Set(list.map((t) => t.toLowerCase())).size;
    if (repeats(types) >= repeats(indexes.map((i) => items[i].type))) return;
    indexes.forEach((i, n) => {
      items[i].type = types[n];
    });
  } catch (error) {
    console.error(`Warning: counterarguer could not relabel repeated alerts: ${error.message}`);
  }
}

/**
 * Generate counterarguments for each body section of the article.
 * Uses one Grok call per section to guarantee exactly N results, all made at once.
 *
 * @param {object} article - Parsed tabloid article with sections array
 * @param {string} topic - The claim/topic (e.g. "dogs are bad for your mental health")
 * @param {string} [slug] - Filename-safe slug for saving raw input/output
 * @param {object} [options] - Optional config
 * @param {string} [options.model] - Grok model override (defaults to lib/grok.js's DEFAULT_MODEL)
 * @param {string} [options.systemPrompt] - System prompt override (defaults to system_prompt.txt's contents)
 * @param {function} [options.onText] - Streams each section's response: (textSoFar, { index, heading })
 * @param {function} [options.onRawCapture] - Called once (after the per-section loop) with { rawInput: {topic, sections}, rawOutput } — same data the disk-write branch below captures, for callers (e.g. Workshop) that need it without passing a slug
 * @returns {Promise<{ counterarguments: Array<{ type: string, blurb: string, analysis: string, verdict?: 'clean' }> }>}
 */
export async function generateCounterarguments(article, topic, slug = null, options = {}) {
  const sections = article?.sections ?? [];
  if (sections.length === 0) {
    return { counterarguments: [] };
  }

  const systemPrompt = options.systemPrompt ?? SYSTEM_PROMPT;
  const rawInputs = [];
  const rawOutputs = [];
  const counterarguments = [];

  // One call per section, all at once (they don't depend on each other): the
  // alerts are ready in about the time of the slowest section, not the sum.
  const results = await Promise.all(
    sections.map(async (section, index) => {
      const heading = section.heading ?? '';
      const sectionText = (section.paragraphs ?? [])
        .map((p) => (typeof p === 'string' ? p : p?.text ?? ''))
        .filter(Boolean)
        .join(' ');

      const cited = citedSources(sectionText, options.sources ?? article.citations);
      const userMessage = `Topic/claim the article is pushing: ${topic}

This section only (debunk just this one):

[Section ${index + 1}] ${heading}
${sectionText}
${cited ? `\nWhat the sources it links to say:\n${cited}\n` : ''}
Return the JSON object described in your instructions: verdict, type, blurb and analysis.`;

      const messages = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userMessage },
      ];
      const rawInput = { sectionIndex: index, heading, messages };

      try {
        const { parsed, rawContent } = await callGrokJson(messages, {
          response_format: { type: 'json_object' },
          callerName: `counterarguer/section-${index + 1}`,
          model: options.model,
          ...(options.onText && { onText: (text) => options.onText(text, { index, heading }) }),
        });
        return {
          rawInput,
          rawOutput: { sectionIndex: index, heading, rawContent },
          // Text, whatever shape the model used (a list of paragraphs, say): the article renders strings.
          counterargument: toCounterargument(parsed),
        };
      } catch (sectionError) {
        console.error(`Warning: counterarguer failed for section ${index + 1} ("${heading}"): ${sectionError.message}`);
        return {
          rawInput,
          rawOutput: { sectionIndex: index, heading, rawContent: `ERROR: ${sectionError.message}` },
          counterargument: { type: '', blurb: '', analysis: '' },
        };
      }
    })
  );
  for (const result of results) {
    rawInputs.push(result.rawInput);
    rawOutputs.push(result.rawOutput);
    counterarguments.push(result.counterargument);
  }

  await diversifyTypes(counterarguments, topic, options);

  options.onRawCapture?.({
    rawInput: { topic, sections: rawInputs },
    rawOutput: rawOutputs.map((out) => `--- Section ${out.sectionIndex}: ${out.heading} ---\n${out.rawContent}`).join('\n\n'),
  });

  if (slug) {
    const inputDir = path.join(__dirname, 'input');
    const outputDir = path.join(__dirname, 'output');
    fs.mkdirSync(inputDir, { recursive: true });
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(
      path.join(inputDir, `${slug}.json`),
      JSON.stringify({ topic, sections: rawInputs }, null, 2),
      'utf8'
    );
    fs.writeFileSync(
      path.join(outputDir, `${slug}.txt`),
      rawOutputs.map((out) => `--- Section ${out.sectionIndex}: ${out.heading} ---\n${out.rawContent}`).join('\n\n'),
      'utf8'
    );
  }

  return { counterarguments };
}
