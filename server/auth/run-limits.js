/**
 * Stops one visitor, or one bad day, from running up the bill: each article costs real money.
 * The numbers are in config/telemetry_thresholds.json. Only enforced on the live site.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { log } from '../../lib/observability.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const THRESHOLDS = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../config/telemetry_thresholds.json'), 'utf8'));

const REFUSALS = {
  too_many_runs: 'You are right faster than our presses can print it. Give the newsroom an hour to catch up.',
  site_busy: 'Too many people were right today and the presses are out of ink. Come back tomorrow.',
};

/**
 * Why this visitor can't start another article right now ({ code, message }), or null if they can.
 * @param {boolean} params.suspectedAbuse - Over the hourly limit (server/auth/identity.js's checkRunAbuse)
 * @param {() => Promise<number>} params.countToday - Articles started in the past 24 hours, by everyone
 */
export async function tooManyRuns({ suspectedAbuse, countToday, enforce = process.env.SERVE_MODE === 'prod', maxPerDay = THRESHOLDS.abuseHeuristics.maxRunsPerDaySitewide }) {
  if (!enforce) return null;
  let code = null;
  if (suspectedAbuse) code = 'too_many_runs';
  // A count that fails never stops anyone.
  else if ((await countToday().catch(() => 0)) >= maxPerDay) code = 'site_busy';
  if (!code) return null;
  log('warn', 'article refused', { reason: code });
  return { code, message: REFUSALS[code] };
}
