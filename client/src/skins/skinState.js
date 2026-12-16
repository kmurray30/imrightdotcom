import { useSyncExternalStore } from 'react';
import { CLASSIC_SKIN, DEFAULT_SKIN, findSkin } from './skins.js';

/* The active skin, kept on <html data-skin="..."> so the scoped skin CSS
 * applies everywhere. index.html sets the attribute and loads the skin's
 * stylesheet before first paint (no flash of Classic); this module takes
 * over from there: swaps stylesheets and fonts, remembers choices, notifies
 * React.
 *
 * Everyone gets DEFAULT_SKIN. Only admins can switch (the /skins gallery,
 * admin-only), so a remembered choice only counts in a browser an admin uses:
 * ADMIN_KEY is set once the account loads as an admin's, and cleared (back to
 * the default) when it loads as anyone else's (setSkinAdmin, from App.jsx).
 * The early script in index.html reads the same keys.
 *
 * URL params:
 *   ?skin=<id>        (admins) switch to that skin and remember it
 *   ?skin-frame=<id>  preview only, for the /skins gallery's iframes:
 *                     nothing is remembered */

const SKIN_KEY = 'imright-skin';
const ADMIN_KEY = 'imright-skin-admin';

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

let isAdminBrowser = false;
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
  if (skinId === CLASSIC_SKIN) document.documentElement.removeAttribute('data-skin');
  else document.documentElement.setAttribute('data-skin', skinId);
  syncThemeColor();
}

/** The phone's status bar and browser bars (index.html's theme-color) in the skin's background. */
function syncThemeColor() {
  const meta = document.querySelector('meta[name="theme-color"]');
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  if (meta && bg) meta.setAttribute('content', bg);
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
  isAdminBrowser = readStorage(ADMIN_KEY) === '1';
  apply(adminChoice() ?? DEFAULT_SKIN);
}

/** The skin an admin picked in this browser (?skin= first, then the
 * remembered one), or null. */
function adminChoice() {
  if (!isAdminBrowser) return null;
  const fromUrl = params.get('skin');
  if (fromUrl && findSkin(fromUrl)) writeStorage(SKIN_KEY, findSkin(fromUrl).id);
  const saved = readStorage(SKIN_KEY);
  const savedSkin = saved && findSkin(saved);
  if (savedSkin && savedSkin.id !== saved) writeStorage(SKIN_KEY, savedSkin.id);
  return savedSkin ? savedSkin.id : null;
}

/** Once the account has loaded: an admin's browser gets their own pick of
 * skin; anyone else's goes back to the default. */
export function setSkinAdmin(isAdmin) {
  if (isFramePreview || isAdmin === isAdminBrowser) return;
  isAdminBrowser = isAdmin;
  writeStorage(ADMIN_KEY, isAdmin ? '1' : null);
  const next = adminChoice() ?? DEFAULT_SKIN;
  if (next !== currentSkin) {
    apply(next);
    emit();
  }
}

export function setSkin(id) {
  if (!findSkin(id) || !isAdminBrowser) return;
  writeStorage(SKIN_KEY, id === DEFAULT_SKIN ? null : id);
  apply(id);
  emit();
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSkin() {
  return useSyncExternalStore(subscribe, () => currentSkin);
}

