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

/**
 * Conspirator module: generates bad-faith argument angles for a topic,
 * then consolidates all per-angle search queries into a ranked top-8 list.
 * Uses Grok 4.1 fast non-reasoning via XAI API.
 *
 * @param {string} topic - The claim or topic to generate angles for
 * @param {object} [options] - Optional config
 * @param {string} [options.slug] - Filename-safe slug for saving raw input (e.g. for debug)
 * @param {string} [options.model] - Grok model override (defaults to lib/grok.js's DEFAULT_MODEL)
 * @param {string} [options.systemPrompt] - System prompt override (defaults to system_prompt.txt's contents)
 * @param {function} [options.onText] - Streams the responses: (textSoFar, 'angles' | 'queries')
 * @param {function} [options.onRawCapture] - Called once with { rawInput: {anglesMessages, consolidationMessages}, rawOutput } — same data the disk-write branch below captures, for callers (e.g. Workshop) that need it without passing a slug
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

  // Turn 1: generate angles with per-angle search queries.
  const anglesMessages = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: `Topic: ${topic}\n\n${testimonyBlock(options.testimony)}Generate bad-faith argument angles and search queries for this topic. Return a JSON array of objects, each with "argument" (string) and "search_queries" (array of strings).`,
    },
  ];

  const { parsed, rawContent: rawAnglesContent } = await callGrokJson(anglesMessages, {
    callerName: 'conspirator/angles',
    response_format: { type: 'json_object' },
    model: options.model,
    ...(options.onText && { onText: (text) => options.onText(text, 'angles') }),
  });

  const rawAngles = extractAnglesArray(parsed);
  if (rawAngles.length === 0) {
    throw new Error(`Grok returned empty angles. Raw response:\n${rawAnglesContent}`);
  }

  const angles = rawAngles.map((angle) => ({
    argument: angle.argument,
    search_queries: angle.search_queries ?? [],
  }));

  // Turn 2: consolidate all per-angle queries into a top-8 list.
  // Continue the same conversation so Grok has full context of what each query is for.
  const consolidationMessages = [
    ...anglesMessages,
    { role: 'assistant', content: rawAnglesContent },
    {
      role: 'user',
      content:
        'Now look at ALL the search queries you just generated across every angle. ' +
        'Consolidate them into exactly 8 of the highest-value, most distinct Wikipedia search queries. ' +
        'Deduplicate overlapping ones, combine similar ones into a single sharper query, ' +
        'and drop low-value or redundant ones. ' +
        'Return ONLY a JSON object with a "queries" key containing an array of exactly 8 strings.',
    },
  ];

  const { parsed: parsedConsolidated, rawContent: rawConsolidatedContent } = await callGrokJson(
    consolidationMessages,
    {
      callerName: 'conspirator/consolidation',
      response_format: { type: 'json_object' },
      model: options.model,
      ...(options.onText && { onText: (text) => options.onText(text, 'queries') }),
    }
  );

  let searchQueries;
  if (Array.isArray(parsedConsolidated)) {
    searchQueries = parsedConsolidated.slice(0, 8).filter((query) => typeof query === 'string' && query.trim());
  } else if (parsedConsolidated && typeof parsedConsolidated === 'object') {
    const arrayValue = parsedConsolidated.queries
      ?? parsedConsolidated.search_queries
      ?? Object.values(parsedConsolidated).find(Array.isArray);
    if (Array.isArray(arrayValue)) {
      searchQueries = arrayValue.slice(0, 8).filter((query) => typeof query === 'string' && query.trim());
    } else {
      searchQueries = [];
    }
  } else {
    searchQueries = [];
  }

  if (searchQueries.length === 0) {
    throw new Error(`Grok returned empty consolidated queries. Raw response:\n${rawConsolidatedContent}`);
  }

  options.onRawCapture?.({
    rawInput: { anglesMessages, consolidationMessages },
    rawOutput: `=== ANGLES ===\n${rawAnglesContent}\n\n=== CONSOLIDATED QUERIES ===\n${rawConsolidatedContent}`,
  });

  if (slug) {
    const rawOutputDir = path.join(__dirname, 'raw_output');
    fs.mkdirSync(rawOutputDir, { recursive: true });
    fs.writeFileSync(
      path.join(rawOutputDir, `${slug}.txt`),
      `=== ANGLES ===\n${rawAnglesContent}\n\n=== CONSOLIDATED QUERIES ===\n${rawConsolidatedContent}`,
      'utf8'
    );
    const rawInputDir = path.join(__dirname, 'raw_input');
    fs.mkdirSync(rawInputDir, { recursive: true });
    fs.writeFileSync(
      path.join(rawInputDir, `${slug}.json`),
      JSON.stringify({ anglesMessages, consolidationMessages }, null, 2),
      'utf8'
    );
  }

  return {
    topic,
    generated_at: new Date().toISOString(),
    search_queries: searchQueries,
    angles,
  };
}
