import { useSyncExternalStore } from 'react';
import { DEFAULT_SKIN, findSkin } from './skins.js';

/* The active skin, kept on <html data-skin="..."> so the scoped skin CSS
 * applies everywhere. index.html sets the attribute and loads the skin's
 * stylesheet before first paint (no flash of Classic); this module takes
 * over from there: swaps stylesheets and fonts, remembers choices, notifies
 * React.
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

// Each skin file built as its own stylesheet (see skin-css-plugin.js): id -> URL.
const SKIN_CSS = Object.fromEntries(
  Object.entries(
    import.meta.glob(['./*.css', '!./skin-ui.css'], { query: '?url', import: 'default', eager: true })
  ).map(([file, url]) => [file.slice(2, -'.css'.length), url])
);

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

function skinStylesheets() {
  return [...document.querySelectorAll('link[data-skin-css]')];
}

function setSkinAttribute(skinId) {
  if (skinId === DEFAULT_SKIN) document.documentElement.removeAttribute('data-skin');
  else document.documentElement.setAttribute('data-skin', skinId);
}

let switchToken = 0;

/** Points <html data-skin> and the skin stylesheet at `skinId`. A new
 * stylesheet is appended last in <head> (after the main one, as in the
 * build) and the attribute only flips once it has loaded, so switching never
 * shows the new skin half-styled; the old stylesheet goes at the same time. */
function applySkinCss(skinId) {
  const token = ++switchToken;
  const href = SKIN_CSS[skinId];
  const current = skinStylesheets();
  if (!href || current.some((link) => link.getAttribute('href') === href)) {
    current.filter((link) => link.getAttribute('href') !== href).forEach((link) => link.remove());
    setSkinAttribute(skinId);
    return;
  }
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.setAttribute('data-skin-css', '');
  const done = () => {
    if (token !== switchToken) {
      link.remove(); // another switch started meanwhile and owns the page now
      return;
    }
    skinStylesheets()
      .filter((other) => other !== link)
      .forEach((other) => other.remove());
    setSkinAttribute(skinId);
  };
  link.addEventListener('load', done);
  link.addEventListener('error', done);
  document.head.appendChild(link);
}

function apply(id) {
  const skin = findSkin(id) ?? findSkin(DEFAULT_SKIN);
  currentSkin = skin.id;
  applySkinCss(skin.id);
  loadFonts(skin);
}

function emit() {
  listeners.forEach((listener) => listener());
}

/** Runs once at startup, before React renders. */
export function initSkin() {
  // In dev, Vite injects index.css and skin-ui.css as <style> tags from
  // JS, after the skin <link> index.html wrote; move the link back after
  // them so the cascade order matches the build.
  if (import.meta.env.DEV) skinStylesheets().forEach((link) => document.head.appendChild(link));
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
