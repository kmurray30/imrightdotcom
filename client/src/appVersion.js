/**
 * Keeps an open tab on the live build. A phone keeps a tab's app running for hours or days, so
 * after a deploy it would go on running the old code (an old fix missing, an old bug back). The
 * server says which build is live on every API response (server/app-version.js); when that isn't
 * the one running here, the next page change loads the page fresh instead (App.jsx's
 * StaleBuildReload), which picks up the new build without interrupting anything mid-page.
 */

// This build: the hashed name of the script the page loaded (null in development, where Vite
// serves unbundled modules and there is nothing to compare).
const RUNNING = (() => {
  const src = document.querySelector('script[type="module"][src*="/assets/index-"]')?.getAttribute('src') ?? '';
  return src.match(/index-[\w-]+\.js/)?.[0] ?? null;
})();

let stale = false;

/** Called with each API response's X-App-Version. */
export function noteLiveVersion(version) {
  if (RUNNING && version && version !== RUNNING) stale = true;
}

export function isStaleBuild() {
  return stale;
}

/** Asks which build is live (when the tab comes back into view). */
export async function checkLiveVersion() {
  if (!RUNNING) return;
  try {
    const response = await fetch('/api/version', { cache: 'no-store', credentials: 'include' });
    noteLiveVersion(response.headers.get('X-App-Version'));
  } catch {
    // Offline: check again next time.
  }
}
