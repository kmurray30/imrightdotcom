/** Asks the server what to do with a claim before writing (pipeline/router/). Never fails: on
 * any problem, or if it takes too long, the article is simply written. */
const TIMEOUT_MS = 15_000;

export async function triageClaim(claim) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch('/api/triage', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ claim }),
      signal: controller.signal,
    });
    if (!response.ok) return { route: 'build' };
    const result = await response.json();
    return result?.route && result.reply ? result : { route: 'build' };
  } catch {
    return { route: 'build' };
  } finally {
    clearTimeout(timer);
  }
}
