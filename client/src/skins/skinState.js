import { useSyncExternalStore } from 'react';
import { DEFAULT_SKIN, findSkin } from './skins.js';

/* The active skin, kept on <html data-skin="..."> so the scoped skin CSS
 * applies everywhere. index.html sets the attribute in an inline script
 * before first paint (no flash of Classic); this module takes over from
 * there: loads the skin's fonts, remembers choices, notifies React.
 *
 * URL params:
 *   ?skin=<id>        switch to that skin, remember it, and add "Skins"
 *                     (a link to the /skins gallery) to the nav menu
 *   ?skins            just add the "Skins" menu link (remembered)
 *   ?skin-frame=<id>  preview only, for the /skins gallery's iframes:
 *                     nothing is remembered */

const SKIN_KEY = 'imright-skin';
// Named for the floating picker this replaced; kept so browsers that already
// unlocked skins keep the menu link.
const UNLOCK_KEY = 'imright-skin-picker';

function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode etc.): the choice lasts this page view.
  }
}

const params = new URLSearchParams(window.location.search);
const frameSkin = params.get('skin-frame');
export const isFramePreview = Boolean(frameSkin && findSkin(frameSkin));

let skinsUnlocked = false;
let currentSkin = DEFAULT_SKIN;
const listeners = new Set();

function loadFonts(skin) {
  const existing = document.getElementById('skin-fonts');
  if (!skin?.fonts) {
    existing?.remove();
    return;
  }
  if (existing?.getAttribute('href') === skin.fonts) return;
  const link = existing ?? document.createElement('link');
  link.id = 'skin-fonts';
  link.rel = 'stylesheet';
  link.href = skin.fonts;
  if (!existing) document.head.appendChild(link);
}

function apply(id) {
  const skin = findSkin(id) ?? findSkin(DEFAULT_SKIN);
  currentSkin = skin.id;
  if (skin.id === DEFAULT_SKIN) document.documentElement.removeAttribute('data-skin');
  else document.documentElement.setAttribute('data-skin', skin.id);
  loadFonts(skin);
}

function emit() {
  listeners.forEach((listener) => listener());
}

/** Runs once at startup, before React renders. */
export function initSkin() {
  if (isFramePreview) {
    apply(frameSkin);
    return;
  }
  const fromUrl = params.get('skin');
  if (fromUrl && findSkin(fromUrl)) {
    writeStorage(SKIN_KEY, findSkin(fromUrl).id);
    writeStorage(UNLOCK_KEY, '1');
  } else if (params.has('skins')) {
    writeStorage(UNLOCK_KEY, '1');
  }
  skinsUnlocked = readStorage(UNLOCK_KEY) === '1';
  const saved = readStorage(SKIN_KEY);
  const savedSkin = saved && findSkin(saved);
  if (savedSkin && savedSkin.id !== saved) writeStorage(SKIN_KEY, savedSkin.id);
  apply(saved ?? DEFAULT_SKIN);
}

export function setSkin(id) {
  if (!findSkin(id)) return;
  writeStorage(SKIN_KEY, id === DEFAULT_SKIN ? null : id);
  apply(id);
  emit();
}

export function unlockSkins() {
  if (isFramePreview || skinsUnlocked) return;
  writeStorage(UNLOCK_KEY, '1');
  skinsUnlocked = true;
  emit();
}

/** Back to Classic and drop the "Skins" menu link again (for a non-admin previewer). */
export function exitSkinPreview() {
  writeStorage(UNLOCK_KEY, null);
  skinsUnlocked = false;
  setSkin(DEFAULT_SKIN);
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSkin() {
  return useSyncExternalStore(subscribe, () => currentSkin);
}

export function useSkinsUnlocked() {
  return useSyncExternalStore(subscribe, () => skinsUnlocked);
}
