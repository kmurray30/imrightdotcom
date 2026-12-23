import { useSyncExternalStore } from 'react';
import { useSkin } from '../skinState.js';
import { CRT_SOUND_SKINS } from '../skins.js';
import { isMuted } from './crtAudio.js';

/* The "click to open" screen (CrtEffects.jsx). Browsers won't let a page make
 * sound before a click, tap or keypress, so in the CRT sound skins, whenever
 * sound is on but the browser hasn't let it start, the site opens on a gray
 * screen asking for a click; that click starts the sound.
 *
 *   'checking'  just opened: seeing whether the browser allows sound anyway
 *   'shown'     the screen is up, waiting for a click
 *   'passed'    open
 *
 * On the first open in a tab, and again when the visitor refreshes the page (a
 * refresh silences it, so without the screen the sound just seems broken).
 * Coming back from the background never shows it: the next tap restarts the
 * sound.
 *
 * Until the first open, the page's own intro animations (the titles typing,
 * an article building itself) hold back via usePageOnHold(), so they play
 * after the click rather than unseen behind the screen. */

// A refresh happens while the page is on screen. An iPhone reloading a page it
// dropped in the background also counts as a "reload", but that page was hidden
// when it went, so it leaves no mark here.
const LEFT_ON_SCREEN_KEY = 'imright-left-on-screen';
function readRefreshed() {
  try {
    const leftOnScreen = sessionStorage.getItem(LEFT_ON_SCREEN_KEY) === '1';
    window.addEventListener('pagehide', () => {
      if (!document.hidden) sessionStorage.setItem(LEFT_ON_SCREEN_KEY, '1');
    });
    window.addEventListener('pageshow', () => sessionStorage.removeItem(LEFT_ON_SCREEN_KEY));
    return leftOnScreen && performance.getEntriesByType('navigation')[0]?.type === 'reload';
  } catch {
    return false;
  }
}
const refreshed = readRefreshed();

// Opened once already in this tab (kept when the browser reloads the page after
// it sat in the background): no screen again; the next tap anywhere restarts
// the sound instead (CrtEffects.jsx).
const PASSED_KEY = 'imright-gate-passed';
function readPassed() {
  if (refreshed) return false;
  try {
    return sessionStorage.getItem(PASSED_KEY) === '1';
  } catch {
    return false;
  }
}

let state = 'checking';
let everPassed = false;

/** Whether the screen was already passed in this tab. */
export function passedThisSession() {
  return everPassed || readPassed();
}
const listeners = new Set();

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getGate() {
  return state;
}

export function setGate(next) {
  if (next === state) return;
  state = next;
  if (next === 'passed') {
    everPassed = true;
    try {
      sessionStorage.setItem(PASSED_KEY, '1');
    } catch {
      // Private mode or storage off: it just asks again after a reload.
    }
  }
  listeners.forEach((fn) => fn());
}

export function useGate() {
  return useSyncExternalStore(subscribe, getGate);
}

/** True while intro animations should wait for the first "click to open". */
export function usePageOnHold() {
  const skin = useSkin();
  const gate = useGate();
  return CRT_SOUND_SKINS.includes(skin) && !isMuted() && !everPassed && gate !== 'passed';
}
