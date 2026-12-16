import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SKIN, RETIRED, SKINS } from './src/skins/skins.js';

/* Each skin's CSS is its own stylesheet, loaded only while that skin is on,
 * instead of all ~20 being in the main bundle.
 *
 * How the pieces fit:
 * - src/skins/skinState.js imports every skin file with `?url`, so Vite
 *   builds each one into its own hashed CSS asset, and swaps the <link> when
 *   the skin changes.
 * - Before first paint, the early script in index.html looks the remembered
 *   skin up in a skin -> URL map (the SKIN_CSS_URLS placeholder, filled in
 *   here from the build output; a retired skin id is first swapped for its
 *   replacement, via RETIRED_SKINS) and preloads it. A second script,
 *   inserted here right after the main stylesheet, writes the skin's
 *   <link>. Written by the parser, so it blocks rendering like the main
 *   stylesheet does (no flash of Classic), and it sits after the main
 *   stylesheet in the cascade, as the skin files did when they were
 *   bundled after index.css.
 * - skin-ui.css stays in the main bundle (the /skins gallery needs it in
 *   Classic too), and is also appended to the end of every skin file (the
 *   transform below). Some skin-ui.css rules tie on specificity with skin
 *   rules and won only because skin-ui.css was imported last; the copy at
 *   the end of each skin file keeps that true. */

const SKINS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'src/skins');
const SKIN_UI_FILE = path.join(SKINS_DIR, 'skin-ui.css');
export const URLS_PLACEHOLDER = '/*SKIN_CSS_URLS*/ {}';
export const RETIRED_PLACEHOLDER = '/*RETIRED_SKINS*/ {}';
export const FONTS_PLACEHOLDER = '/*SKIN_FONT_URLS*/ {}';
export const DEFAULT_PLACEHOLDER = "/*DEFAULT_SKIN*/ 'hacker'";

/** The skin id for a skin stylesheet path (query string allowed), or null. */
export function skinIdForFile(file) {
  const clean = file.split('?')[0];
  if (path.dirname(clean) !== SKINS_DIR || path.extname(clean) !== '.css') return null;
  if (clean === SKIN_UI_FILE) return null;
  return path.basename(clean, '.css');
}

/** Writes the skin's stylesheet link while the page is still parsing. The
 * href comes from the map above, never from the URL or storage directly. */
const WRITE_LINK_SCRIPT =
  '<script>if (window.__skinCssHref) document.write(\'<link rel="stylesheet" data-skin-css href="\' + window.__skinCssHref + \'">\');</script>';

/** Fills the URL map into the early script and adds the link-writing script
 * right after the main stylesheet (or at the end of <head> in dev, where
 * Vite injects CSS from JS instead; skinState.js reorders it there). */
export function injectSkinCss(html, urls, mainCssHref) {
  for (const placeholder of [URLS_PLACEHOLDER, RETIRED_PLACEHOLDER, FONTS_PLACEHOLDER, DEFAULT_PLACEHOLDER]) {
    if (!html.includes(placeholder)) throw new Error(`index.html is missing the ${placeholder} placeholder`);
  }
  // Each skin's web fonts, so the early script can start them before the app's script loads.
  const fonts = Object.fromEntries(SKINS.filter((skin) => skin.fonts).map((skin) => [skin.id, skin.fonts]));
  const out = html
    .replace(URLS_PLACEHOLDER, JSON.stringify(urls))
    .replace(RETIRED_PLACEHOLDER, JSON.stringify(RETIRED))
    .replace(FONTS_PLACEHOLDER, JSON.stringify(fonts))
    .replace(DEFAULT_PLACEHOLDER, JSON.stringify(DEFAULT_SKIN));
  const mainLink = mainCssHref && out.match(new RegExp(`<link rel="stylesheet"[^>]*href="${escapeRegExp(mainCssHref)}"[^>]*>`));
  if (mainLink) {
    const end = mainLink.index + mainLink[0].length;
    return `${out.slice(0, end)}\n    ${WRITE_LINK_SCRIPT}${out.slice(end)}`;
  }
  return out.replace('</head>', `  ${WRITE_LINK_SCRIPT}\n  </head>`);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function skinCssPlugin() {
  let base = '/';
  return {
    name: 'imright-skin-css',
    enforce: 'pre',
    configResolved(config) {
      base = config.base;
    },
    transform(code, id) {
      // Only the stylesheet itself: `?url` and friends are JS wrappers.
      if (!skinIdForFile(id) || /[?&](url|raw|inline)\b/.test(id)) return null;
      this.addWatchFile(SKIN_UI_FILE);
      return { code: `${code}\n${fs.readFileSync(SKIN_UI_FILE, 'utf8')}`, map: null };
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const urls = {};
        let mainCssHref = null;
        if (ctx.bundle) {
          for (const output of Object.values(ctx.bundle)) {
            if (output.type !== 'asset' || !output.fileName.endsWith('.css')) continue;
            const skinId = (output.originalFileNames ?? [])
              .map((name) => skinIdForFile(path.resolve(SKINS_DIR, '..', '..', name)))
              .find(Boolean);
            if (skinId) urls[skinId] = `${base}${output.fileName}`;
          }
          const entry = Object.values(ctx.bundle).find((output) => output.type === 'chunk' && output.isEntry);
          const mainCss = entry?.viteMetadata?.importedCss ? [...entry.viteMetadata.importedCss].at(-1) : null;
          if (mainCss) mainCssHref = `${base}${mainCss}`;
        } else {
          for (const file of fs.readdirSync(SKINS_DIR)) {
            const skinId = skinIdForFile(path.join(SKINS_DIR, file));
            if (skinId) urls[skinId] = `${base}src/skins/${file}`;
          }
        }
        return injectSkinCss(html, urls, mainCssHref);
      },
    },
  };
}
