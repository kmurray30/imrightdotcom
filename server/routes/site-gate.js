/**
 * The site-wide password gate and the /admin dashboard: the shared-password login, the admin
 * login, the lock settings, and the placeholder-ideas admin. Unrelated to user accounts
 * (auth/accounts.js).
 *
 * siteGateRouter holds the routes that must work without a session; requireSiteSession is the
 * middleware that guards everything registered after it.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import {
  safeCompare,
  safeCompareHash,
  hashPassword,
  isLockedOut,
  recordLoginFailure,
  recordLoginSuccess,
  createSessionToken,
  verifySessionToken,
  parseCookies,
  buildSessionCookie,
  buildExpiredCookie,
  getClientIp,
} from '../auth/password-gate.js';
import { readSiteLock, writeSiteLock } from '../data/site-lock.js';
import {
  listPlaceholderSuggestions,
  addPlaceholderSuggestion,
  updatePlaceholderSuggestion,
  deletePlaceholderSuggestion,
} from '../data/placeholder-suggestions.js';
import { repeatVisitorReport } from '../data/repeat-visitors.js';
import { recordTrafficRequest } from '../../lib/observability.js';
import { appendSetCookie } from '../auth/identity.js';
import { PROJECT_ROOT, IS_SECURE } from '../config.js';

// Whether the main site is password-gated at all, and the hash of that
// password, live in Postgres (see site-lock.js) so they can be changed from
// /admin without a restart or a redeploy.
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
if (!ADMIN_PASSWORD) {
  console.error(
    '[serve-site] ADMIN_PASSWORD is not set — /admin is disabled until it is set in env.local (or the deploy environment) and the server is restarted.'
  );
}
// Generated fresh per process: signs the login cookie so it can't be forged.
// Restarting the server invalidates existing sessions, which is fine for a
// simple password gate like this one. (Real account sessions, added by this
// feature, are opaque DB-backed tokens instead — see auth/accounts.js.)
const SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const SESSION_COOKIE_NAME = 'imright_session';
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const ADMIN_SESSION_COOKIE_NAME = 'imright_admin_session';
const ADMIN_SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;

const APP_CONFIG_PATH = path.join(PROJECT_ROOT, 'config', 'app_config.json');
const COLOR_SCHEMES_PATH = path.join(PROJECT_ROOT, 'config', 'color_schemes.json');
const DEFAULT_COLOR_SCHEME_NAME = 'home_background_1';
const ACTIVE_HOME_BACKGROUND_PLACEHOLDER = 'ACTIVE_HOME_BACKGROUND_LAYERS';

/**
 * Hard-coded backstop for the home background. Used only if config files are
 * missing, malformed, or point at a scheme that no longer exists. Kept
 * identical to home_background_1 in config/color_schemes.json so the page
 * still looks correct in failure modes.
 */
const FALLBACK_HOME_BACKGROUND_LAYERS = [
  'radial-gradient(circle at 18% 12%, rgba(255, 196, 120, 0.65), transparent 55%)',
  'radial-gradient(circle at 82% 8%, rgba(255, 130, 140, 0.55), transparent 55%)',
  'radial-gradient(circle at 90% 90%, rgba(148, 182, 255, 0.55), transparent 55%)',
  'radial-gradient(circle at 10% 85%, rgba(178, 240, 200, 0.55), transparent 55%)',
  'linear-gradient(180deg, #fff4ea 0%, #f1ebff 55%, #eaf1ff 100%)',
];

/**
 * Read `config/app_config.json` and `config/color_schemes.json` and return the
 * CSS `background` value (layers joined with ', ') for the currently active
 * scheme. Any failure (missing file, invalid JSON, unknown scheme, missing
 * layers) logs a warning and falls back to the hard-coded default so the
 * landing page never breaks on a config typo.
 */
let activeHomeBackground = null;

/** The active home background, read from the config files once (they change only with a deploy). */
function resolveActiveHomeBackground() {
  activeHomeBackground ??= readActiveHomeBackground();
  return activeHomeBackground;
}

function readActiveHomeBackground() {
  let activeSchemeName = DEFAULT_COLOR_SCHEME_NAME;
  try {
    const appConfigRaw = fs.readFileSync(APP_CONFIG_PATH, 'utf8');
    const appConfig = JSON.parse(appConfigRaw);
    if (typeof appConfig.activeColorScheme === 'string' && appConfig.activeColorScheme.trim()) {
      activeSchemeName = appConfig.activeColorScheme.trim();
    }
  } catch (appConfigError) {
    console.error(
      `[serve-site] could not read ${APP_CONFIG_PATH}; using default scheme "${DEFAULT_COLOR_SCHEME_NAME}":`,
      appConfigError?.message ?? appConfigError
    );
  }

  let schemes;
  try {
    const colorSchemesRaw = fs.readFileSync(COLOR_SCHEMES_PATH, 'utf8');
    const parsed = JSON.parse(colorSchemesRaw);
    schemes = parsed && typeof parsed === 'object' ? parsed.schemes : null;
  } catch (colorSchemesError) {
    console.error(
      `[serve-site] could not read ${COLOR_SCHEMES_PATH}; using hard-coded fallback layers:`,
      colorSchemesError?.message ?? colorSchemesError
    );
    return FALLBACK_HOME_BACKGROUND_LAYERS.join(', ');
  }

  if (!schemes || typeof schemes !== 'object') {
    console.error(`[serve-site] ${COLOR_SCHEMES_PATH} has no "schemes" object; using hard-coded fallback layers.`);
    return FALLBACK_HOME_BACKGROUND_LAYERS.join(', ');
  }

  const activeScheme = schemes[activeSchemeName] ?? schemes[DEFAULT_COLOR_SCHEME_NAME];
  if (!activeScheme) {
    console.error(
      `[serve-site] active color scheme "${activeSchemeName}" not found and default "${DEFAULT_COLOR_SCHEME_NAME}" is missing too; using hard-coded fallback layers.`
    );
    return FALLBACK_HOME_BACKGROUND_LAYERS.join(', ');
  }

  if (!activeScheme.background || !Array.isArray(activeScheme.background) || activeScheme.background.length === 0) {
    console.error(
      `[serve-site] color scheme "${activeSchemeName}" is missing a non-empty "background" array; using hard-coded fallback layers.`
    );
    return FALLBACK_HOME_BACKGROUND_LAYERS.join(', ');
  }

  return activeScheme.background.join(', ');
}

/** Renders login.html, admin-login.html and admin.html the same way: read,
 * substitute the background placeholder, send. */
function renderTemplatedPage(pagePath, response, { statusCode = 200, cacheControl = 'no-cache', extraSubstitutions = [] } = {}) {
  fs.readFile(pagePath, 'utf8', (readError, rawHtml) => {
    if (readError) {
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(`Failed to read ${path.basename(pagePath)}`);
      return;
    }
    let renderedHtml = rawHtml.split(ACTIVE_HOME_BACKGROUND_PLACEHOLDER).join(resolveActiveHomeBackground());
    for (const [placeholder, value] of extraSubstitutions) {
      renderedHtml = renderedHtml.split(placeholder).join(value);
    }
    response.writeHead(statusCode, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': cacheControl });
    response.end(renderedHtml);
  });
}

function serveLoginPage(response, statusCode = 200) {
  renderTemplatedPage(path.join(PROJECT_ROOT, 'server', 'pages', 'login.html'), response, { statusCode, cacheControl: 'no-store' });
}

function serveAdminLoginPage(response, statusCode = 200) {
  renderTemplatedPage(path.join(PROJECT_ROOT, 'server', 'pages', 'admin-login.html'), response, {
    statusCode,
    cacheControl: 'no-store',
  });
}

function isAuthenticated(request) {
  const cookies = parseCookies(request.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return false;
  return verifySessionToken(token, SESSION_SECRET);
}

export function isAdminAuthenticated(request) {
  const cookies = parseCookies(request.headers.cookie);
  const token = cookies[ADMIN_SESSION_COOKIE_NAME];
  if (!token) return false;
  return verifySessionToken(token, ADMIN_SESSION_SECRET);
}

/**
 * Render admin.html with the current site-lock state (protection on/off,
 * whether a password is set — never the password or its hash) inlined as
 * JSON, so the dashboard shows correct state on first paint.
 */
async function serveAdminDashboardPage(response) {
  const siteLock = await readSiteLock();
  const adminStateJson = JSON.stringify({
    passwordProtectionEnabled: siteLock.passwordProtectionEnabled,
    passwordSet: Boolean(siteLock.passwordHash),
  });
  renderTemplatedPage(path.join(PROJECT_ROOT, 'server', 'pages', 'admin.html'), response, {
    cacheControl: 'no-store',
    extraSubstitutions: [['ADMIN_STATE_JSON', adminStateJson]],
  });
}

/**
 * Lets Google's crawlers (AdSense review + ad-serving bots) read the site
 * without a session, since the password gate would otherwise 401 them and
 * block AdSense verification/ad delivery entirely. User-Agent sniffing is
 * spoofable, so this only ever grants read access (GET/HEAD), never bypasses
 * auth for POST endpoints like /api/run.
 */
const GOOGLE_BOT_USER_AGENT_PATTERN = /Googlebot|Mediapartners-Google|Google-Display-Ads-Bot|AdsBot-Google|APIs-Google/i;

function isGoogleBotRequest(request) {
  const userAgent = request.headers['user-agent'] || '';
  return GOOGLE_BOT_USER_AGENT_PATTERN.test(userAgent);
}

// ---------------------------------------------------------------------------
// Site-wide password gate + admin dashboard — unrelated to the new account
// system (see auth/accounts.js) and deliberately left alone.
// ---------------------------------------------------------------------------

async function handleApiLogin(request, response) {
  const clientIp = getClientIp(request);
  const lockoutKey = `site:${clientIp}`;

  if (isLockedOut(lockoutKey)) {
    recordTrafficRequest('blocked');
    response.status(429).json({ error: 'too_many_attempts' });
    return;
  }

  const siteLock = await readSiteLock();
  const password = typeof request.body?.password === 'string' ? request.body.password : '';
  if (!password || !safeCompareHash(password, siteLock.passwordHash)) {
    recordLoginFailure(lockoutKey);
    response.status(401).json({ error: 'invalid_password' });
    return;
  }

  recordLoginSuccess(lockoutKey);
  const token = createSessionToken(SESSION_SECRET, SESSION_MAX_AGE_MS);
  appendSetCookie(response, buildSessionCookie(SESSION_COOKIE_NAME, token, SESSION_MAX_AGE_MS, IS_SECURE));
  response.json({ ok: true });
}

function handleApiLogout(response) {
  appendSetCookie(response, buildExpiredCookie(SESSION_COOKIE_NAME, IS_SECURE));
  response.json({ ok: true });
}

async function handleApiAdminLogin(request, response) {
  if (!ADMIN_PASSWORD) {
    response.status(503).json({ error: 'admin_disabled' });
    return;
  }

  const clientIp = getClientIp(request);
  const lockoutKey = `admin:${clientIp}`;

  if (isLockedOut(lockoutKey)) {
    recordTrafficRequest('blocked');
    response.status(429).json({ error: 'too_many_attempts' });
    return;
  }

  const password = typeof request.body?.password === 'string' ? request.body.password : '';
  if (!password || !safeCompare(password, ADMIN_PASSWORD)) {
    recordLoginFailure(lockoutKey);
    response.status(401).json({ error: 'invalid_password' });
    return;
  }

  recordLoginSuccess(lockoutKey);
  const token = createSessionToken(ADMIN_SESSION_SECRET, ADMIN_SESSION_MAX_AGE_MS);
  appendSetCookie(response, buildSessionCookie(ADMIN_SESSION_COOKIE_NAME, token, ADMIN_SESSION_MAX_AGE_MS, IS_SECURE));
  response.json({ ok: true });
}

function handleApiAdminLogout(response) {
  appendSetCookie(response, buildExpiredCookie(ADMIN_SESSION_COOKIE_NAME, IS_SECURE));
  response.json({ ok: true });
}

async function handleApiAdminSettings(request, response) {
  if (!isAdminAuthenticated(request)) {
    response.status(401).json({ error: 'unauthenticated' });
    return;
  }

  const body = request.body ?? {};
  const patch = {};
  if (typeof body.passwordProtectionEnabled === 'boolean') {
    patch.passwordProtectionEnabled = body.passwordProtectionEnabled;
  }
  if (typeof body.newPassword === 'string') {
    if (!body.newPassword) {
      response.status(400).json({ error: 'empty_password' });
      return;
    }
    patch.passwordHash = hashPassword(body.newPassword);
  }

  const updated = await writeSiteLock(patch);
  response.json({
    passwordProtectionEnabled: updated.passwordProtectionEnabled,
    passwordSet: Boolean(updated.passwordHash),
  });
}

// ---------------------------------------------------------------------------
// Placeholder-ideas admin CRUD — the pool of example beliefs the landing
// page's animated placeholder cycles through (see placeholder-suggestions.js).
// The read used by the animation itself (no admin auth needed) is
// GET /api/placeholder-suggestions, registered alongside /api/run below.
// ---------------------------------------------------------------------------

async function handleApiAdminListPlaceholderSuggestions(request, response) {
  if (!isAdminAuthenticated(request)) {
    response.status(401).json({ error: 'unauthenticated' });
    return;
  }
  const suggestions = await listPlaceholderSuggestions();
  response.json({ suggestions });
}

async function handleApiAdminAddPlaceholderSuggestion(request, response) {
  if (!isAdminAuthenticated(request)) {
    response.status(401).json({ error: 'unauthenticated' });
    return;
  }
  const text = typeof request.body?.text === 'string' ? request.body.text.trim() : '';
  if (!text) {
    response.status(400).json({ error: 'empty_text' });
    return;
  }
  const created = await addPlaceholderSuggestion(text);
  response.status(201).json({ suggestion: created });
}

async function handleApiAdminUpdatePlaceholderSuggestion(request, response) {
  if (!isAdminAuthenticated(request)) {
    response.status(401).json({ error: 'unauthenticated' });
    return;
  }
  const id = Number.parseInt(request.params.id, 10);
  const text = typeof request.body?.text === 'string' ? request.body.text.trim() : '';
  if (!Number.isInteger(id) || !text) {
    response.status(400).json({ error: 'invalid_request' });
    return;
  }
  const updated = await updatePlaceholderSuggestion(id, text);
  if (!updated) {
    response.status(404).json({ error: 'not_found' });
    return;
  }
  response.json({ suggestion: updated });
}

async function handleApiAdminDeletePlaceholderSuggestion(request, response) {
  if (!isAdminAuthenticated(request)) {
    response.status(401).json({ error: 'unauthenticated' });
    return;
  }
  const id = Number.parseInt(request.params.id, 10);
  if (!Number.isInteger(id)) {
    response.status(400).json({ error: 'invalid_request' });
    return;
  }
  const deleted = await deletePlaceholderSuggestion(id);
  if (!deleted) {
    response.status(404).json({ error: 'not_found' });
    return;
  }
  response.json({ ok: true });
}

async function handleApiAdminRepeatVisitors(request, response) {
  if (!isAdminAuthenticated(request)) {
    response.status(401).json({ error: 'unauthenticated' });
    return;
  }
  response.set('Cache-Control', 'no-store').json(await repeatVisitorReport({ days: request.query.days, timeZone: request.query.tz }));
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const siteGateRouter = Router();
siteGateRouter.post('/api/login', (req, res, next) => handleApiLogin(req, res).catch(next));
siteGateRouter.post('/api/logout', (req, res) => handleApiLogout(res));
siteGateRouter.post('/api/admin/login', (req, res, next) => handleApiAdminLogin(req, res).catch(next));
siteGateRouter.post('/api/admin/logout', (req, res) => handleApiAdminLogout(res));
siteGateRouter.post('/api/admin/settings', (req, res, next) => handleApiAdminSettings(req, res).catch(next));
siteGateRouter.get('/api/admin/placeholder-suggestions', (req, res, next) =>
  handleApiAdminListPlaceholderSuggestions(req, res).catch(next)
);
siteGateRouter.post('/api/admin/placeholder-suggestions', (req, res, next) =>
  handleApiAdminAddPlaceholderSuggestion(req, res).catch(next)
);
siteGateRouter.patch('/api/admin/placeholder-suggestions/:id', (req, res, next) =>
  handleApiAdminUpdatePlaceholderSuggestion(req, res).catch(next)
);
siteGateRouter.delete('/api/admin/placeholder-suggestions/:id', (req, res, next) =>
  handleApiAdminDeletePlaceholderSuggestion(req, res).catch(next)
);

siteGateRouter.get('/api/admin/repeat-visitors', (req, res, next) =>
  handleApiAdminRepeatVisitors(req, res).catch(next)
);

siteGateRouter.get('/admin', async (request, response, next) => {
  try {
    if (!ADMIN_PASSWORD) {
      response.status(503).type('text/plain').send('Admin panel disabled: ADMIN_PASSWORD is not configured.');
      return;
    }
    if (isAdminAuthenticated(request)) {
      await serveAdminDashboardPage(response);
    } else {
      serveAdminLoginPage(response);
    }
  } catch (error) {
    next(error);
  }
});

/** Everything registered after this requires a session when protection is on, except a couple of
 * narrow, read-only carve-outs for Google's crawlers. */
export async function requireSiteSession(request, response, next) {
  try {
    const siteLock = await readSiteLock();
    if (!siteLock.passwordProtectionEnabled || isAuthenticated(request)) {
      next();
      return;
    }
    const isBotReadRequest =
      (request.method === 'GET' || request.method === 'HEAD') &&
      (request.path === '/ads.txt' || isGoogleBotRequest(request));
    if (isBotReadRequest) {
      next();
      return;
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      serveLoginPage(response);
    } else {
      response.status(401).json({ error: 'unauthenticated' });
    }
  } catch (error) {
    next(error);
  }
}
