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
 * Until the first open, the page's own intro animations (the titles typing,
 * an article building itself) hold back via usePageOnHold(), so they play
 * after the click rather than unseen behind the screen. */

let state = 'checking';
let everPassed = false;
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
  if (next === 'passed') everPassed = true;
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
