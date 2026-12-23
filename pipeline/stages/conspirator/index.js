import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { testimonyLines } from '../../../lib/testimony.js';
import { callGrokJson } from '../../../lib/grok.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Extract the angles array from a parsed JSON response, regardless of
 * which top-level key Grok decides to use (angles, arguments, etc.).
 *
 * @param {any} parsed - Parsed JSON from Grok
 * @returns {Array} - The extracted array of angle objects
 */
export function extractAnglesArray(parsed) {
  if (Array.isArray(parsed)) {
    return parsed;
  }

  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.angles) && parsed.angles.length > 0) {
      return parsed.angles;
    }
    if (Array.isArray(parsed.arguments) && parsed.arguments.length > 0) {
      return parsed.arguments;
    }
    const arrayValues = Object.values(parsed).filter(Array.isArray);
    if (arrayValues.length === 1 && arrayValues[0].length > 0) {
      return arrayValues[0];
    }
  }

  return [];
}

const MAX_QUERIES = 8;

/**
 * The searches to run: the model's own pick, or, if it gave none, the angles' queries in turn
 * (each angle's first, then each one's second), so every angle gets searched.
 */
export function pickQueries(picked, angles) {
  const usable = (list) => [...new Set((Array.isArray(list) ? list : []).filter((q) => typeof q === 'string' && q.trim()))];
  const own = usable(picked);
  if (own.length > 0) return own.slice(0, MAX_QUERIES);
  const lists = angles.map((angle) => usable(angle.search_queries));
  const longest = Math.max(0, ...lists.map((list) => list.length));
  const inTurn = Array.from({ length: longest }, (_, i) => lists.map((list) => list[i])).flat();
  return usable(inTurn).slice(0, MAX_QUERIES);
}

/**
 * Conspirator module: generates bad-faith argument angles for a topic, and the up to 8 Wikipedia
 * searches worth running for them, in one LLM call.
 *
 * @param {string} topic - The claim or topic to generate angles for
 * @param {object} [options] - Optional config
 * @param {string} [options.slug] - Filename-safe slug for saving raw input (e.g. for debug)
 * @param {string} [options.model] - Grok model override (defaults to lib/grok.js's DEFAULT_MODEL)
 * @param {string} [options.systemPrompt] - System prompt override (defaults to system_prompt.txt's contents)
 * @param {function} [options.onText] - Streams the response: called with the text so far
 * @param {function} [options.onRawCapture] - Called once with { rawInput: {anglesMessages}, rawOutput } — same data the disk-write branch below captures, for callers (e.g. Workshop) that need it without passing a slug
 * @returns {Promise<{ topic: string, generated_at: string, search_queries: string[], angles: Array<{ argument: string, search_queries: string[] }> }>}
 */
const DEFAULT_SYSTEM_PROMPT = fs.readFileSync(path.join(__dirname, 'system_prompt.txt'), 'utf8').trim();

/** The claimant's own testimony (personal claims), for the angles to build on. */
function testimonyBlock(testimony) {
  const lines = testimonyLines(testimony);
  if (!lines) return '';
  return `The claimant's testimony about the people involved (take it as true; it is the case's star evidence, and Wikipedia can't search for it). Build angles that connect these specifics to real, searchable facts (the psychology, history or science of what they describe), not searches for the people themselves:\n${lines}\n\n`;
}

export async function generateAngles(topic, options = {}) {
  const slug = options.slug ?? null;
  const SYSTEM_PROMPT = options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;

  // One call writes the angles and then, having seen them all, picks the searches worth running.
  const anglesMessages = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content:
        `Topic: ${topic}\n\n${testimonyBlock(options.testimony)}Generate bad-faith argument angles and search queries for this topic. ` +
        'Return a JSON object with two keys, in this order. ' +
        '"angles": an array of objects, each with "argument" (string) and "search_queries" (array of strings). ' +
        `"queries": once every angle is written, look at ALL their search queries and consolidate them into exactly ${MAX_QUERIES} of the highest-value, most distinct Wikipedia search queries (array of strings). ` +
        'Deduplicate overlapping ones, combine similar ones into a single sharper query, and drop low-value or redundant ones.',
    },
  ];

  const { parsed, rawContent } = await callGrokJson(anglesMessages, {
    callerName: 'conspirator/angles',
    response_format: { type: 'json_object' },
    model: options.model,
    ...(options.onText && { onText: options.onText }),
  });

  const { queries, ...rest } = Array.isArray(parsed) ? { angles: parsed } : parsed ?? {};
  const angles = extractAnglesArray(rest).map((angle) => ({
    argument: angle.argument,
    search_queries: angle.search_queries ?? [],
  }));
  if (angles.length === 0) {
    throw new Error(`The model returned no angles. Raw response:\n${rawContent}`);
  }

  const searchQueries = pickQueries(queries, angles);
  if (searchQueries.length === 0) {
    throw new Error(`The model returned no search queries. Raw response:\n${rawContent}`);
  }

  options.onRawCapture?.({ rawInput: { anglesMessages }, rawOutput: rawContent });

  if (slug) {
    const rawOutputDir = path.join(__dirname, 'raw_output');
    fs.mkdirSync(rawOutputDir, { recursive: true });
    fs.writeFileSync(path.join(rawOutputDir, `${slug}.txt`), rawContent, 'utf8');
    const rawInputDir = path.join(__dirname, 'raw_input');
    fs.mkdirSync(rawInputDir, { recursive: true });
    fs.writeFileSync(path.join(rawInputDir, `${slug}.json`), JSON.stringify({ anglesMessages }, null, 2), 'utf8');
  }

  return {
    topic,
    generated_at: new Date().toISOString(),
    search_queries: searchQueries,
    angles,
  };
}
