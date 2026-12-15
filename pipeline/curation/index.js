/**
 * The site's editor: whether an article's claim is good enough to list on the public feed
 * (Discover, search, following, profiles). Every article is still made, and opens by its link,
 * whatever this says. Rules: system_prompt.txt.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { callGrokJson } from '../../lib/grok.js';
import { asText } from '../../lib/as-text.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SYSTEM_PROMPT = fs.readFileSync(path.join(__dirname, 'system_prompt.txt'), 'utf8').trim();

/**
 * @param {string} claim
 * @returns {Promise<{ listed: boolean, reason: string }>}
 */
export async function judgeClaim(claim) {
  const { parsed } = await callGrokJson(
    [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: `Claim: ${claim}` },
    ],
    { callerName: 'curation', response_format: { type: 'json_object' }, temperature: 0 }
  );
  if (typeof parsed?.listed !== 'boolean') throw new Error('The editor gave no listed/hidden verdict.');
  return { listed: parsed.listed, reason: asText(parsed.reason).slice(0, 300) };
}
