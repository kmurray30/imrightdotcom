import fs from 'node:fs';
import path from 'node:path';

/**
 * Which build of the site this server serves: its main script's hashed file name (Vite names it
 * after its contents, so every change to the app makes a new one). Every API response carries it
 * as X-App-Version, so a tab still running an older build notices and loads the new one on its
 * next page change (client/src/appVersion.js). Null when there is no build (development).
 */
export function readAppVersion(clientDist) {
  try {
    return versionFromHtml(fs.readFileSync(path.join(clientDist, 'index.html'), 'utf8'));
  } catch {
    return null;
  }
}

export function versionFromHtml(html) {
  return html.match(/<script[^>]*\bsrc="\/assets\/(index-[\w-]+\.js)"/)?.[1] ?? null;
}
