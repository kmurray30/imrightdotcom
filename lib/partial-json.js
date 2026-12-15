/**
 * Best-effort parse of JSON that is still being written (an LLM response mid-stream): whatever
 * complete keys and values it holds so far, plus the string it is in the middle of. For showing
 * output as it arrives; never for the final result, which goes through parse-json.js.
 *
 * '{"headline": "Birds Ar'           → { headline: 'Birds Ar' }
 * '{"sections": [{"heading": "A"}, {' → { sections: [{ heading: 'A' }, {}] }
 */

const CLOSER = { '{': '}', '[': ']' };

function tryParse(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/**
 * @param {string} text
 * @returns {any} what parses so far, or undefined when nothing does yet
 */
export function parsePartialJson(text) {
  if (typeof text !== 'string') return undefined;
  const start = text.search(/[{[]/);
  if (start < 0) return undefined;
  const s = text.slice(start);

  const stack = [];
  // Places the text can be cut and still be valid once closed: just after an opening bracket, or
  // just before a comma (dropping it), with the brackets open there.
  const cuts = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{' || c === '[') {
      stack.push(c);
      cuts.push({ end: i + 1, closers: stack.map((b) => CLOSER[b]).reverse().join('') });
    } else if (c === '}' || c === ']') {
      stack.pop();
      if (stack.length === 0) {
        // A complete value: anything after it is not part of it.
        return tryParse(s.slice(0, i + 1)).value;
      }
    } else if (c === ',') {
      cuts.push({ end: i, closers: stack.map((b) => CLOSER[b]).reverse().join('') });
    }
  }

  // First try closing everything right where the text stops (keeps a string being written).
  let tail = s;
  if (inString) {
    tail = tail.replace(/\\u[0-9a-fA-F]{0,3}$/, '').replace(/\\$/, '') + '"';
  }
  tail = tail.replace(/,\s*$/, '');
  const closers = stack.map((b) => CLOSER[b]).reverse().join('');
  const whole = tryParse(tail + closers);
  if (whole.ok) return whole.value;

  // Otherwise (a key with no value yet, half a number or literal) fall back to the last clean cut.
  for (let k = cuts.length - 1; k >= 0 && k >= cuts.length - 50; k--) {
    const attempt = tryParse(s.slice(0, cuts[k].end) + cuts[k].closers);
    if (attempt.ok) return attempt.value;
  }
  return undefined;
}
