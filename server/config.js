/**
 * Server settings read from the environment: the serve mode, host and port, and the project paths.
 * Shared by server/index.js and its routes. Loads env.local first, since importing modules read their
 * settings before server/index.js's own body runs.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import { loadEnv } from '../lib/load-env.js';

loadEnv();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const CLIENT_DIST = path.join(PROJECT_ROOT, 'client', 'dist');

/**
 * High-level mode the server runs in. See MODE_DEFAULTS below for what each
 * mode implies (bind host, port).
 *   local - 127.0.0.1 (default). Only reachable from this machine.
 *   lan   - 0.0.0.0. Reachable from any host on the local network.
 *   prod  - 0.0.0.0. Production defaults.
 */
const MODE_DEFAULTS = {
  local: { host: '127.0.0.1', port: 3758 },
  lan: { host: '0.0.0.0', port: 3758 },
  prod: { host: '0.0.0.0', port: 3758 },
};
const DEFAULT_SERVE_MODE = 'local';

const requestedServeMode = (process.env.SERVE_MODE || DEFAULT_SERVE_MODE).trim().toLowerCase();
export const SERVE_MODE = Object.prototype.hasOwnProperty.call(MODE_DEFAULTS, requestedServeMode)
  ? requestedServeMode
  : DEFAULT_SERVE_MODE;
if (SERVE_MODE !== requestedServeMode) {
  console.error(
    `[serve-site] unknown SERVE_MODE "${requestedServeMode}"; valid: ${Object.keys(MODE_DEFAULTS).join(', ')}. Falling back to "${DEFAULT_SERVE_MODE}".`
  );
}
const modeConfig = MODE_DEFAULTS[SERVE_MODE];
export const IS_SECURE = SERVE_MODE === 'prod';

// Postgres now backs both the site-lock state (as before) and the whole
// social layer (accounts/articles/etc.) — required in prod for the same
// reason as before (Railway's app filesystem doesn't survive redeploys),
// and now for a second reason too (articles/accounts have nowhere else to live).
if (!process.env.DATABASE_URL) {
  if (SERVE_MODE === 'prod') {
    console.error(
      '[serve-site] DATABASE_URL is not set. Refusing to start in prod without it — the site password lock and the entire social layer (accounts, articles, likes, etc.) live in Postgres so they survive redeploys. Add a Postgres database in Railway (New -> Database -> PostgreSQL; it injects DATABASE_URL automatically) and restart.'
    );
    process.exit(1);
  }
  console.error(
    '[serve-site] DATABASE_URL is not set — site-lock state and the entire social layer will not work. Fine for exercising just the idea-input pipeline locally; required for everything else.'
  );
}

// Precedence: explicit CLI arg (port) > env var > mode default.
export const PORT = parseInt(process.argv[2] || process.env.PORT || String(modeConfig.port), 10);
export const SERVE_HOST = (process.env.SERVE_HOST || modeConfig.host).trim();
