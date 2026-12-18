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

      const userMessage = `Topic/claim the article is pushing: ${topic}

This section only (debunk just this one):

[Section ${index + 1}] ${heading}
${sectionText}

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
