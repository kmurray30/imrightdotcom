/** Thin fetch wrapper: JSON in/out, cookies always sent (session/guest
 * identity is cookie-based, never a token the client manages), typed errors
 * so components can branch on `error.code` (the `{ error: 'code' }` shape
 * every backend route returns on failure). */

import { noteLiveVersion } from '../appVersion.js';

export class ApiError extends Error {
  constructor(status, code) {
    super(code || `http_${status}`);
    this.status = status;
    this.code = code || `http_${status}`;
  }
}

/** A GET that index.html already started, before this script had loaded (the page's first
 * data: its article, the Discover feed, who is signed in). Each is used once, and only soon after
 * the page loaded; a failed one is simply fetched again. */
const PREFETCH_MAX_AGE_MS = 15_000;
function takePrefetched(method, path) {
  if (method !== 'GET') return null;
  const store = typeof window !== 'undefined' ? window.__imrightPrefetch : null;
  const entry = store?.[path];
  if (!entry) return null;
  delete store[path];
  if (Date.now() - entry.at > PREFETCH_MAX_AGE_MS) return null;
  return entry.response.catch(() => null);
}

async function request(method, path, body) {
  const response =
    (await takePrefetched(method, path)) ??
    (await fetch(path, {
      method,
      credentials: 'include',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }));

  noteLiveVersion(response.headers.get('X-App-Version'));
  let payload = null;
  const text = await response.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    throw new ApiError(response.status, payload?.error);
  }
  return payload;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body ?? {}),
  patch: (path, body) => request('PATCH', path, body ?? {}),
  put: (path, body) => request('PUT', path, body ?? {}),
  delete: (path) => request('DELETE', path),
};
