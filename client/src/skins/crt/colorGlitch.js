import { sag, smack } from './crtAudio.js';

/* Every 10-30 seconds the screen slowly, barely perceptibly, loses some of
 * its colour, as if the tube were dying, then glitches back: a soft flash, a
 * wobble of colour fringing and a burst of messy electric static, with a soft
 * crackle (crtAudio.js).
 *
 * The graying is a full-screen, click-through overlay whose backdrop-filter
 * grays out whatever is under it (styles: .crt-fx in the skin's CSS), so the
 * page itself is never touched. The static is drawn fresh on a canvas every
 * frame (drawStatic), so no two bursts look alike. Skipped for people who
 * ask for reduced motion and while the tab is hidden.
 *
 * triggerPop() fires the pop at once (unused now; wire it to a button to
 * debug the pop). */

const GAP_MIN_MS = 10_000;
const GAP_MAX_MS = 30_000;
const FADE_MS = 18_000;
const HOLD_MIN_MS = 1_500;
const HOLD_MAX_MS = 4_000;
const SMACK_MS = 680;
const STATIC_MS = 520; // how long the static lasts, within SMACK_MS

function between(min, max) {
  return min + Math.random() * (max - min);
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// Static colours: mostly white, sometimes the skin's cyan or magenta.
const TINTS = ['255,255,255', '255,255,255', '255,255,255', '200,255,255', '0,229,255', '255,62,165'];

/** Messy electric static over the whole screen for `ms`: streaks, clusters
 * of speckle and the odd spark, different every frame, in uneven pulses that
 * fizzle out, with some frames dropping out entirely. */
function drawStatic(overlay, ms) {
  const canvas = document.createElement('canvas');
  canvas.className = 'crt-static';
  // Half resolution: chunky enough to read as static, cheap to draw.
  const scale = 0.5;
  const w = Math.ceil(window.innerWidth * scale);
  const h = Math.ceil(window.innerHeight * scale);
  canvas.width = w;
  canvas.height = h;
  overlay.appendChild(canvas);
  const g = canvas.getContext('2d');
  if (!g) return;
  const start = performance.now();
  // A few pulses at random moments, so it stutters rather than fading evenly.
  const pulses = Array.from({ length: 2 + Math.floor(Math.random() * 3) }, () => Math.random() * 0.8);

  const frame = (now) => {
    const t = (now - start) / ms;
    if (t >= 1 || !canvas.isConnected) {
      canvas.remove();
      return;
    }
    g.clearRect(0, 0, w, h);
    const pulse = Math.max(0, ...pulses.map((p) => 1 - Math.abs(t - p) * 7));
    const energy = Math.min(1, (1 - t) ** 1.6 * (0.45 + pulse * 0.8));
    if (Math.random() < 0.22 + t * 0.4) {
      requestAnimationFrame(frame); // a dropout frame
      return;
    }

    // Streaks: thin horizontal scratches of random length and brightness.
    const streaks = Math.floor(energy * (6 + Math.random() * 22));
    for (let i = 0; i < streaks; i++) {
      const y = Math.random() * h;
      const len = w * (0.05 + Math.random() ** 2 * 0.9);
      const x = Math.random() * (w - len * 0.5) - len * 0.25;
      g.fillStyle = `rgba(${pick(TINTS)},${(0.12 + Math.random() * 0.55) * energy})`;
      g.fillRect(x, y, len, Math.random() < 0.8 ? 1 : 2);
    }

    // Clusters: irregular patches of speckle, denser in the middle.
    const clusters = Math.floor(energy * (1 + Math.random() * 4));
    for (let c = 0; c < clusters; c++) {
      const cx = Math.random() * w;
      const cy = Math.random() * h;
      const rx = 20 + Math.random() * w * 0.25;
      const ry = 4 + Math.random() * h * 0.08;
      const dots = Math.floor(rx * ry * 0.14 * energy);
      for (let i = 0; i < dots; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() ** 0.6;
        const x = cx + Math.cos(a) * rx * r;
        const y = cy + Math.sin(a) * ry * r;
        g.fillStyle = `rgba(${pick(TINTS)},${(0.2 + Math.random() * 0.6) * energy})`;
        const size = Math.random() < 0.15 ? 2 : 1;
        g.fillRect(x, y, size, size);
      }
    }

    // Sparks: now and then a short jagged bolt.
    if (Math.random() < energy * 0.35) {
      let x = Math.random() * w;
      let y = Math.random() * h;
      g.strokeStyle = `rgba(220,255,255,${0.35 + Math.random() * 0.4 * energy})`;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, y);
      const steps = 3 + Math.floor(Math.random() * 5);
      for (let i = 0; i < steps; i++) {
        x += (Math.random() - 0.3) * 18;
        y += (Math.random() - 0.5) * 8;
        g.lineTo(x, y);
      }
      g.stroke();
    }

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

let pending = 0; // the running episode's next step, if any
let current = null; // the overlay on screen, if any
let resume = null; // what triggerPop() hands back to when it's done

function makeOverlay() {
  const overlay = document.createElement('div');
  overlay.className = 'crt-fx';
  overlay.setAttribute('aria-hidden', 'true');
  document.body.appendChild(overlay);
  return overlay;
}

/** The pop back to colour, on `overlay` (already gray, or graying). */
function pop(overlay, then) {
  overlay.classList.remove('is-fading');
  overlay.classList.add('is-smack');
  smack();
  drawStatic(overlay, STATIC_MS);
  window.clearTimeout(pending);
  pending = window.setTimeout(() => {
    overlay.remove();
    if (current === overlay) current = null;
    then?.();
  }, SMACK_MS);
}

export function startColorGlitch() {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return () => {};
  let stopped = false;

  const scheduleNext = () => {
    window.clearTimeout(pending);
    pending = window.setTimeout(episode, between(GAP_MIN_MS, GAP_MAX_MS));
  };
  resume = scheduleNext;

  function episode() {
    if (stopped) return;
    if (document.hidden) {
      scheduleNext();
      return;
    }
    const overlay = makeOverlay();
    current = overlay;
    overlay.getBoundingClientRect(); // start the fade from full colour
    overlay.classList.add('is-fading');
    sag(FADE_MS / 1000);
    pending = window.setTimeout(() => pop(overlay, scheduleNext), FADE_MS + between(HOLD_MIN_MS, HOLD_MAX_MS));
  }

  scheduleNext();
  return () => {
    stopped = true;
    resume = null;
    window.clearTimeout(pending);
    current?.remove();
    current = null;
  };
}

/** Fires the pop back to colour now (from wherever the fade has got to),
 * then carries on with the usual timing. */
export function triggerPop() {
  const overlay = current ?? makeOverlay();
  if (!current) {
    overlay.classList.add('is-gray');
    current = overlay;
  }
  overlay.getBoundingClientRect();
  pop(overlay, () => resume?.());
}
