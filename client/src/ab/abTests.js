import { useSyncExternalStore } from 'react';

/* A/B settings: variants of a feature an admin can switch between on this
 * device, to try both out with people in person (Header's "A/B tests" menu
 * item, AbTestsModal.jsx). Each choice is kept in this browser only, so it
 * stays set after signing out (handing the phone to someone).
 *
 * Add a test here and read it with useAbTest(name). */
export const AB_TESTS = {
  articleDecode: {
    label: 'Article text decode',
    hint: 'How the glitch decode plays on article text.',
    options: [
      { value: 'load', label: 'All at once when the page opens' },
      { value: 'scroll', label: 'Block by block as you scroll' },
    ],
    defaultValue: 'load',
  },
};

const KEY = 'imright-ab';
const listeners = new Set();
let cache = null;

function readAll() {
  if (cache) return cache;
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    cache = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    cache = {};
  }
  return cache;
}

export function getAbTest(name) {
  const test = AB_TESTS[name];
  const stored = readAll()[name];
  return test?.options.some((option) => option.value === stored) ? stored : test?.defaultValue;
}

export function setAbTest(name, value) {
  cache = { ...readAll(), [name]: value };
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    // Storage unavailable: the choice lasts this page view.
  }
  listeners.forEach((fn) => fn());
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useAbTest(name) {
  return useSyncExternalStore(subscribe, () => getAbTest(name), () => AB_TESTS[name]?.defaultValue);
}
