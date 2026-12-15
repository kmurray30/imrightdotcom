/**
 * English Wikipedia requests for the refresher, all through one throttle:
 * at most `perMinute` request starts a minute and `concurrency` in flight.
 * Wikimedia allows a client that identifies itself (a User-Agent naming
 * the site) about 200 requests a minute and an anonymous one about 10, so
 * WIKIMEDIA_USER_AGENT must be set. A 429, a 503 or an API maxlag error
 * holds every request back for its Retry-After and slows the pace, which
 * recovers as requests succeed. Waiting requests with a lower `priority`
 * number start first.
 */

const API_URL = 'https://en.wikipedia.org/w/api.php';
const REST_URL = 'https://en.wikipedia.org/w/rest.php/v1';
const TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 6;
const MAX_GAP_MS = 10_000;

export function createWikimediaClient({
  userAgent,
  perMinute = 180,
  concurrency = 3,
  fetch = globalThis.fetch,
  log = console.error,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (!userAgent) throw new Error('a User-Agent naming the site is required (WIKIMEDIA_USER_AGENT)');
  const headers = { 'User-Agent': userAgent, 'Api-User-Agent': userAgent };
  const minGap = 60_000 / perMinute;
  let gap = minGap;
  let nextStart = 0;
  let inFlight = 0;
  let order = 0;
  let timer = null;
  const waiting = [];
  const stats = { requests: 0, throttled: 0, failed: 0 };

  function pump() {
    while (waiting.length > 0 && inFlight < concurrency) {
      const wait = nextStart - Date.now();
      if (wait > 0) {
        if (!timer) {
          timer = setTimeout(() => {
            timer = null;
            pump();
          }, wait);
        }
        return;
      }
      let best = 0;
      for (let i = 1; i < waiting.length; i++) {
        const a = waiting[i];
        const b = waiting[best];
        if (a.priority < b.priority || (a.priority === b.priority && a.order < b.order)) best = i;
      }
      const [next] = waiting.splice(best, 1);
      inFlight++;
      nextStart = Math.max(Date.now(), nextStart) + gap;
      next.resolve();
    }
  }

  function acquire(priority) {
    return new Promise((resolve) => {
      waiting.push({ priority, order: order++, resolve });
      pump();
    });
  }

  function release() {
    inFlight--;
    pump();
  }

  function holdBack(retryAfterSeconds) {
    stats.throttled++;
    gap = Math.min(MAX_GAP_MS, gap * 1.5);
    const seconds = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? retryAfterSeconds : 30;
    nextStart = Math.max(nextStart, Date.now() + seconds * 1000);
    log(`[wiki-refresh] Wikimedia asked us to slow down; pausing ${seconds}s, then one request every ${Math.round(gap)} ms`);
  }

  async function once(url, priority) {
    await acquire(priority);
    try {
      stats.requests++;
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      return { status: response.status, retryAfter: Number(response.headers.get('retry-after')), body: await response.text() };
    } finally {
      release();
    }
  }

  /** GET with retries; resolves to { status, body } for any answer that isn't a throttle or a server error. */
  async function get(url, priority, isThrottled = () => false) {
    for (let attempt = 1; ; attempt++) {
      let result = null;
      let failure = null;
      try {
        result = await once(url, priority);
      } catch (error) {
        failure = error;
      }
      let throttled = false;
      if (result && (result.status === 429 || result.status === 503 || isThrottled(result))) {
        holdBack(result.retryAfter); // the next start waits for Retry-After
        throttled = true;
        failure = new Error(`HTTP ${result.status} (throttled)`);
      } else if (result && result.status >= 500) {
        failure = new Error(`HTTP ${result.status}`);
      } else if (result) {
        gap = Math.max(minGap, gap * 0.97);
        return result;
      }
      if (attempt >= MAX_ATTEMPTS) {
        stats.failed++;
        throw new Error(`${url}: ${failure.message}`);
      }
      if (!throttled) await sleep(Math.min(60_000, 1000 * 2 ** attempt));
    }
  }

  return {
    stats,

    /** An Action API query (formatversion 2): the parsed response. */
    async api(params, { priority = 1 } = {}) {
      const query = new URLSearchParams({ format: 'json', formatversion: '2', maxlag: '5', ...params });
      const isLagged = (result) => result.status === 200 && result.body.includes('"maxlag"') && JSON.parse(result.body).error?.code === 'maxlag';
      const { status, body } = await get(`${API_URL}?${query}`, priority, isLagged);
      if (status !== 200) throw new Error(`api.php: HTTP ${status}`);
      const json = JSON.parse(body);
      if (json.error) throw new Error(`api.php: ${json.error.code}: ${json.error.info}`);
      return json;
    },

    /** A revision's Parsoid HTML, or null when the revision can't be read (deleted or hidden). */
    async html(revisionId, { priority = 1 } = {}) {
      const { status, body } = await get(`${REST_URL}/revision/${Number(revisionId)}/html`, priority);
      if (status === 404 || status === 403) return null;
      if (status !== 200) throw new Error(`revision ${revisionId} html: HTTP ${status}`);
      return body;
    },
  };
}
