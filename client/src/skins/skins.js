/** Reskin options for the whole site, previewable live in the /skins gallery
 * (SkinsPage.jsx). A skin is a set of CSS overrides scoped under
 * :root[data-skin='<id>'] (one file per skin, next to this one) plus, when it
 * needs them, the web fonts listed here, loaded only once that skin is on.
 *
 * Classic is the original look: no data-skin attribute, no extra fonts.
 *
 * Everyone gets DEFAULT_SKIN. Only admins can switch: the nav menu's "Skins"
 * link (to /skins, an admin-only page), or ?skin=<id> in the URL. An admin's
 * choice is remembered per browser in localStorage (skinState.js). */

/** The skins the /skins gallery shows first (the ones in use or being worked on), so they're at
 * the top without scrolling. The rest follow in SKINS order. */
export const FEATURED_SKINS = ['redstring', 'hacker', 'terminal'];

/** Skins with the glitch-text effects: the home and article titles typing
 * themselves out, the article body decoding as it scrolls in, and glitches in
 * link text (components/ui/glitchText.js, whose GLITCH settings they all
 * share). Empty this list to turn them off. */
export const TEXT_GLITCH_SKINS = ['hacker'];

/** Skins with the CRT monitor's sound: a hum from the first click on, and
 * keystroke clicks as the example beliefs type out (skins/crt/). Empty this
 * list to turn the sound off. */
export const CRT_SOUND_SKINS = ['hacker'];

/** Skins whose colours now and then fade to gray and get smacked back with
 * static (skins/crt/colorGlitch.js). Empty this list to turn it off. */
export const COLOR_GLITCH_SKINS = ['hacker'];

export const SKINS = [
  {
    id: 'classic',
    name: 'Classic',
    blurb: 'Today’s look: pastel gradient, floating white cards, brand red.',
    swatches: ['#fff4ea', '#ffffff', '#ee3322', '#1d1d1f'],
  },
  {
    id: 'tabloid',
    name: 'Tabloid',
    blurb: 'Supermarket-checkout energy: shouty condensed caps, red and yellow, halftone newsprint.',
    swatches: ['#f4efe4', '#111111', '#e10600', '#ffd400'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Anton&family=Libre+Franklin:ital,wght@0,400;0,600;0,800;1,400&display=swap',
  },
  {
    id: 'broadsheet',
    name: 'Broadsheet',
    blurb: 'A deadpan serious newspaper: masthead, serif type, column rules. The joke is the gravity.',
    swatches: ['#faf8f2', '#121212', '#7a1f1f', '#d8d2c4'],
    fonts:
      'https://fonts.googleapis.com/css2?family=UnifrakturMaguntia&family=Playfair+Display:ital,wght@0,700;0,900;1,400;1,700&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;1,8..60,400&family=Libre+Franklin:wght@500;700&display=swap',
  },
  {
    id: 'pop',
    name: 'Pop',
    blurb: 'Loud and playful: thick outlines, hard shadows, candy colors, chunky grotesk type.',
    swatches: ['#fff1d0', '#7c5cff', '#ff5c8a', '#b8f35d'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;700&family=DM+Sans:ital,opsz,wght@0,9..40,400;0,9..40,600;1,9..40,400&display=swap',
  },
  {
    id: 'midnight',
    name: 'Midnight',
    blurb: 'Sleek dark mode: deep navy glass, coral glow, elegant serif headlines.',
    swatches: ['#0b0d14', '#151925', '#ff6a4d', '#e9ebf2'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Inter:wght@400;500;600;700&display=swap',
  },
  {
    id: 'casefile',
    name: 'Case File',
    blurb: 'A detective’s dossier: cork board, manila folders, typewritten reports, red CONFIDENTIAL stamps.',
    swatches: ['#b98a5a', '#f1e2bf', '#b3261e', '#2b2620'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Special+Elite&family=Courier+Prime:ital,wght@0,400;0,700;1,400&display=swap',
  },
  {
    id: 'terminal',
    name: 'Terminal',
    blurb: 'Green phosphor on black: a retro computer screen with scanlines, glow and command prompts.',
    swatches: ['#050a05', '#0c1a0c', '#39ff6a', '#b6ffc6'],
    fonts:
      'https://fonts.googleapis.com/css2?family=VT323&family=IBM+Plex+Mono:ital,wght@0,400;0,600;1,400&display=swap',
  },
  {
    id: 'hacker',
    name: 'Hacker',
    blurb: 'A modern cyberdeck: cyan, magenta, violet and green on blue-black, monospace type, window bars and glitchy headlines.',
    swatches: ['#090c14', '#00e5ff', '#ff3ea5', '#3dff9a'],
    fonts: 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:ital,wght@0,400;0,600;0,700;0,800;1,400&display=swap',
  },
  {
    id: 'outrun',
    name: 'Outrun',
    blurb: '80s synthwave: neon magenta and cyan, a striped sunset and a perspective grid racing to the horizon.',
    swatches: ['#1a0b2e', '#ff2bd6', '#22e4ff', '#ffb86b'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Monoton&family=Audiowide&family=Chakra+Petch:ital,wght@0,400;0,600;1,400&display=swap',
  },
  {
    id: 'swiss',
    name: 'Swiss',
    blurb: 'Modernist poster design: stark white, black and one red, huge tight sans-serif type on a strict grid.',
    swatches: ['#ffffff', '#111111', '#e3000f', '#e6e6e6'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Inter+Tight:ital,wght@0,400;0,500;0,700;0,800;0,900;1,400&display=swap',
  },
  {
    id: 'zine',
    name: 'Zine',
    blurb: 'A punk photocopied zine: ransom-note letters, tape strips, marker scrawl, black and white with highlighter.',
    swatches: ['#f2f0eb', '#141414', '#fff200', '#ff3d7f'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Archivo+Black&family=Permanent+Marker&family=Courier+Prime:ital,wght@0,400;0,700;1,400&display=swap',
  },
  {
    id: 'sprinkles',
    name: 'Sprinkles',
    blurb: 'Bubblegum kawaii: soft pastels, rounded everything, sparkles and squishy buttons.',
    swatches: ['#fff0f6', '#ffd1e8', '#b8f0e0', '#c9b8ff'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Fredoka:wght@500;600;700&family=Nunito:ital,wght@0,400;0,700;0,800;1,400&display=swap',
  },
  {
    id: 'peerreview',
    name: 'Peer Review',
    blurb: 'A very official academic paper: abstract box, numbered sections, footnote citations, Figure 1.',
    swatches: ['#ffffff', '#1a1a1a', '#1f3f8f', '#f3f1ea'],
    fonts:
      'https://fonts.googleapis.com/css2?family=STIX+Two+Text:ital,wght@0,400;0,600;0,700;1,400&family=Source+Code+Pro:wght@400;600&display=swap',
  },
  {
    id: 'gilded',
    name: 'Gilded',
    blurb: 'Black-and-gold luxury magazine: high-contrast Didone serifs, gold foil, wide-spaced capitals.',
    swatches: ['#0b0a08', '#1a1712', '#d4af37', '#f3ead3'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Bodoni+Moda:ital,opsz,wght@0,6..96,400;0,6..96,700;1,6..96,400&family=Cormorant+Garamond:ital,wght@0,400;0,500;0,600;1,400;1,500&family=Montserrat:wght@500;600&display=swap',
  },
  {
    id: 'notebook',
    name: 'Notebook',
    blurb: 'A lined school notebook: handwriting, a red margin, highlighter swipes and sticky notes.',
    swatches: ['#fdfcf7', '#9cc3e6', '#e2574c', '#fff27a'],
    fonts: 'https://fonts.googleapis.com/css2?family=Caveat:wght@500;700&family=Patrick+Hand&display=swap',
  },
  {
    id: 'dialup',
    name: 'Dial-Up',
    blurb: 'A 90s personal homepage: tiled background, bevelled gray buttons, blue links, under construction.',
    swatches: ['#000080', '#c0c0c0', '#0000ee', '#ffff00'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Comic+Neue:ital,wght@0,400;0,700;1,400&family=Tinos:ital,wght@0,400;0,700;1,400&display=swap',
  },
  // Hybrids of the favorites above.
  {
    id: 'redstring',
    name: 'Red String',
    blurb: 'A conspiracy wall: cork board, red string between pinned tabloid clippings, frantic marker notes. It’s all connected.',
    swatches: ['#a87a4f', '#f6f1e3', '#d7261e', '#ffd400'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Anton&family=Special+Elite&family=Permanent+Marker&family=Courier+Prime:ital,wght@0,400;0,700;1,400&family=Newsreader:opsz,wght@6..72,800&display=swap',
  },
  {
    id: 'bbs',
    name: 'BBS',
    blurb: 'A 90s dial-up bulletin board: DOS blue, ANSI colors, box-drawing borders and a modem handshake.',
    swatches: ['#0000aa', '#000000', '#55ffff', '#ffff55'],
    fonts: 'https://fonts.googleapis.com/css2?family=VT323&family=IBM+Plex+Mono:ital,wght@0,400;0,600;1,400&display=swap',
  },
  {
    id: 'arcade',
    name: 'Arcade',
    blurb: 'An 80s arcade cabinet: pixel type, neon on black, CRT glow, chunky shadows and INSERT COIN.',
    swatches: ['#07051a', '#ff2bd6', '#22e4ff', '#ffe600'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Press+Start+2P&family=Chakra+Petch:ital,wght@0,400;0,600;0,700;1,400&display=swap',
  },
  {
    id: 'gelpen',
    name: 'Gel Pen',
    blurb: 'A 90s school binder: a doodled-on cover, notebook paper written in glitter gel pen, puffy stickers.',
    swatches: ['#1d1430', '#fffefa', '#ff1fa8', '#8fe6ff'],
    fonts: 'https://fonts.googleapis.com/css2?family=Patrick+Hand&family=Caveat:wght@500;700&family=Chewy&display=swap',
  },
  {
    id: 'infomercial',
    name: 'Infomercial',
    blurb: 'Late-night TV at 2 a.m.: VHS tracking lines, chrome type, CALL NOW! starbursts. But wait, there’s more!',
    swatches: ['#0b1f8f', '#ffd400', '#e10600', '#22e4ff'],
    fonts:
      'https://fonts.googleapis.com/css2?family=Anton&family=Bungee&family=VT323&family=Libre+Franklin:ital,wght@0,400;0,600;0,800;0,900;1,400;1,800;1,900&display=swap',
  },
];

/** The skin everyone gets. Only admins can pick another (the /skins gallery). */
export const DEFAULT_SKIN = 'hacker';

/** The original look: no data-skin attribute, no skin stylesheet. */
export const CLASSIC_SKIN = 'classic';

// Skins that were folded into another one: a browser that saved the old id
// (or a link that names it) gets the skin that replaced it. (Also used by
// index.html's early skin script, via skin-css-plugin.js.)
export const RETIRED = {
  redstringlite: 'redstring',
};

export function findSkin(id) {
  const current = RETIRED[id] ?? id;
  return SKINS.find((skin) => skin.id === current);
}
