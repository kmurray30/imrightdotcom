/* The site's glitch-text effects, and every setting they share. Change a
 * number here and it changes everywhere: the home and article titles
 * (ScrambleText.jsx), the article body decoding as it scrolls in
 * (decodeElement) and the little glitches in link text (startLinkGlitches).
 * Article pages type faster and in order (GLITCH.article).
 * Which skins get them: TEXT_GLITCH_SKINS in skins/skins.js. */

export const GLITCH = {
  /** The characters a scrambling letter flickers through. */
  glyphs: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!<>-_\\/[]{}=+*^?#$%&@~|;:',
  /** A scrambling letter changes glyph this often (ms). */
  flickerMs: 28,
  /** The chatter sound fires at most this often (ms). */
  tickMs: 45,

  // Titles type themselves out: a new letter every typeStepMs, and each
  // flickers for scrambleMinMs-scrambleMaxMs before it locks in.
  typeStepMs: 32,
  scrambleMinMs: 110,
  scrambleMaxMs: 260,
  /** The pause between the home title's two lines. */
  lineBeatMs: 420,

  // Article pages: faster than the home title, and in order: the title types
  // in, then the author card, action bar and photo appear, then the body
  // decodes. Set sequence to false to have them all start at once instead.
  article: {
    sequence: true,
    titleDelayMs: 150,
    typeStepMs: 9,
    scrambleMinMs: 50,
    scrambleMaxMs: 130,
    /** From when the author card starts appearing to when the body starts. */
    headerMs: 950,
  },

  // Article body: each block starts as scrambled glyphs and resolves left to
  // right as it scrolls into view, over decodeMs (however long it is), each
  // letter flickering for decodeScrambleMinMs-decodeScrambleMaxMs more.
  decodeMs: 800,
  decodeScrambleMinMs: 60,
  decodeScrambleMaxMs: 200,
  /** Home feed card headlines: quicker and smoother than the article body,
   * and silent (a landing page, not something being hacked together). */
  cardDecodeMs: 420,
  cardScrambleMinMs: 30,
  cardScrambleMaxMs: 90,
  /** Blocks already on screen when the page opens start this far apart. */
  decodeStaggerMs: 140,
  /** ...after this long. */
  decodeFirstDelayMs: 250,

  // Link text: every linkGlitchEveryMinMs-linkGlitchEveryMaxMs, a link on
  // screen glitches for linkGlitchMinMs-linkGlitchMaxMs: each frame, this
  // share of its letters (across the whole link) shows a random glyph.
  linkGlitchEveryMinMs: 2500,
  linkGlitchEveryMaxMs: 6500,
  linkGlitchMinMs: 160,
  linkGlitchMaxMs: 300,
  linkGlitchShare: 0.45,
};

export function randomGlyph() {
  return GLITCH.glyphs[Math.floor(Math.random() * GLITCH.glyphs.length)];
}

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

function between(min, max) {
  return min + Math.random() * (max - min);
}

// Text nodes an effect is rewriting right now, so two never fight over one.
const busy = new WeakSet();

function textNodes(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  return nodes;
}

/**
 * Scrambles every letter in `el` at once, then resolves them left to right.
 * The text is rewritten in place (spaces and punctuation widths stay put, so
 * in a monospace font nothing reflows) and put back exactly at the end. If
 * React changes a text node meanwhile, that node is left alone. Returns a
 * cancel function, which puts the text back. With `held`, it stays scrambled
 * (flickering) until the returned function's release() is called.
 */
export function decodeElement(
  el,
  {
    delay = 0,
    onTick,
    ms = GLITCH.decodeMs,
    scrambleMinMs = GLITCH.decodeScrambleMinMs,
    scrambleMaxMs = GLITCH.decodeScrambleMaxMs,
    held = false,
  } = {}
) {
  const nodes = textNodes(el).filter((node) => !busy.has(node));
  if (!nodes.length) return () => {};
  const entries = nodes.map((node) => ({ node, original: node.nodeValue, written: null }));
  const total = entries.reduce((n, e) => n + e.original.length, 0);
  let offset = 0;
  for (const entry of entries) {
    busy.add(entry.node);
    entry.settleAt = [...entry.original].map((_, i) => {
      const at = delay + ((offset + i) / total) * ms;
      return at + between(scrambleMinMs, scrambleMaxMs);
    });
    entry.glyphs = [...entry.original].map(() => randomGlyph());
    offset += entry.original.length;
  }

  let start = null;
  let lastFlicker = -Infinity;
  let lastTick = 0;
  let raf = 0;

  const write = (entry, text) => {
    if (entry.written !== null && entry.node.nodeValue !== entry.written) {
      entry.dropped = true; // React rewrote it: hands off
      return;
    }
    entry.node.nodeValue = text;
    entry.written = text;
  };

  const finish = () => {
    for (const entry of entries) {
      if (!entry.dropped && entry.node.nodeValue === entry.written) entry.node.nodeValue = entry.original;
      busy.delete(entry.node);
    }
  };

  const draw = (t, now) => {
    const flick = now - lastFlicker >= GLITCH.flickerMs;
    if (flick) lastFlicker = now;
    let done = true;
    for (const entry of entries) {
      if (entry.dropped) continue;
      const chars = [...entry.original];
      const out = chars.map((ch, i) => {
        if (/\s/.test(ch) || t >= entry.settleAt[i]) return ch;
        done = false;
        if (flick) entry.glyphs[i] = randomGlyph();
        return entry.glyphs[i];
      });
      write(entry, out.join(''));
    }
    return done;
  };

  let released = !held;
  const tick = (now) => {
    if (!released) {
      draw(-1, now);
      raf = requestAnimationFrame(tick);
      return;
    }
    if (start === null) start = now;
    const t = now - start;
    const done = draw(t, now);
    if (done) {
      finish();
      return;
    }
    if (t >= delay && now - lastTick >= GLITCH.tickMs) {
      lastTick = now;
      onTick?.();
    }
    raf = requestAnimationFrame(tick);
  };

  draw(-1, performance.now()); // scrambled before the next paint
  raf = requestAnimationFrame(tick);
  const cancel = () => {
    cancelAnimationFrame(raf);
    finish();
  };
  cancel.release = () => {
    released = true;
  };
  return cancel;
}

/**
 * Now and then, the text of a link on screen (inside <main>) glitches: a share
 * of its letters, across the whole link, flicker to glyphs and back. Returns
 * a stop function.
 */
export function startLinkGlitches({ onGlitch } = {}) {
  if (prefersReducedMotion()) return () => {};
  let timer = 0;
  let raf = 0;
  let active = null; // [{ node, original, written, picked }]
  let stopped = false;

  const restore = () => {
    if (!active) return;
    for (const entry of active) {
      if (entry.node.nodeValue === entry.written) entry.node.nodeValue = entry.original;
      busy.delete(entry.node);
    }
    active = null;
  };

  const schedule = () => {
    timer = window.setTimeout(glitch, between(GLITCH.linkGlitchEveryMinMs, GLITCH.linkGlitchEveryMaxMs));
  };

  function glitch() {
    if (stopped) return;
    if (document.hidden) {
      schedule();
      return;
    }
    const height = window.innerHeight;
    const candidates = [...document.querySelectorAll('main a')].filter((a) => {
      const r = a.getBoundingClientRect();
      return r.bottom > 0 && r.top < height && r.width > 0 && a.textContent.trim();
    });
    const link = candidates[Math.floor(Math.random() * candidates.length)];
    const nodes = link ? textNodes(link) : [];
    if (!nodes.length || nodes.some((n) => busy.has(n))) {
      schedule();
      return;
    }
    active = nodes.map((node) => {
      busy.add(node);
      const original = node.nodeValue;
      const letters = [...original].map((ch, i) => (/\s/.test(ch) ? -1 : i)).filter((i) => i >= 0);
      return { node, original, written: original, letters };
    });
    onGlitch?.();
    const until = performance.now() + between(GLITCH.linkGlitchMinMs, GLITCH.linkGlitchMaxMs);
    let last = 0;
    const frame = (now) => {
      if (!active) return;
      if (active.some((e) => e.node.nodeValue !== e.written)) {
        // React rewrote the link: let go of it.
        active.forEach((e) => busy.delete(e.node));
        active = null;
        schedule();
        return;
      }
      if (now >= until) {
        restore();
        schedule();
        return;
      }
      if (now - last >= GLITCH.flickerMs * 2) {
        last = now;
        for (const entry of active) {
          const chars = [...entry.original];
          entry.letters.forEach((i) => {
            if (Math.random() < GLITCH.linkGlitchShare) chars[i] = randomGlyph();
          });
          entry.written = chars.join('');
          entry.node.nodeValue = entry.written;
        }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  }

  schedule();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    cancelAnimationFrame(raf);
    restore();
  };
}
