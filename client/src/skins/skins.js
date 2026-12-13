/** Reskin options for the whole site, previewable live (see SkinPicker.jsx
 * and the /skins gallery). A skin is a set of CSS overrides scoped under
 * :root[data-skin='<id>'] (one file per skin, next to this one) plus, when it
 * needs them, the web fonts listed here, loaded only once that skin is on.
 *
 * Classic is today's look: no data-skin attribute, no extra fonts.
 *
 * Who sees the picker: admins, and anyone who opens a page with ?skins or
 * ?skin=<id> in the URL (remembered in this browser). Everyone else keeps
 * Classic and never sees a picker. The chosen skin is remembered per browser
 * in localStorage. */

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
];

export const DEFAULT_SKIN = 'classic';

export function findSkin(id) {
  return SKINS.find((skin) => skin.id === id);
}
