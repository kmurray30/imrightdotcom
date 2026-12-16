import { sag, smack } from './crtAudio.js';

/* Every 10-30 seconds the screen slowly, barely perceptibly, loses some of
 * its colour, as if the tube were
 * dying, then gets smacked back into colour: a flash, colour fringing,
 * a little static and a tear line, with a thump and crackle (crtAudio.js).
 *
 * It works with a full-screen, click-through overlay whose backdrop-filter
 * grays out whatever is under it (styles: .crt-fx in the skin's CSS), so the
 * page itself is never touched. Skipped for people who ask for reduced
 * motion and while the tab is hidden. */

const GAP_MIN_MS = 10_000;
const GAP_MAX_MS = 30_000;
const FADE_MS = 18_000;
const HOLD_MIN_MS = 1_500;
const HOLD_MAX_MS = 4_000;
const SMACK_MS = 560;

function between(min, max) {
  return min + Math.random() * (max - min);
}

export function startColorGlitch() {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return () => {};
  let timer = 0;
  let overlay = null;
  let stopped = false;

  const later = (fn, ms) => {
    timer = window.setTimeout(fn, ms);
  };

  const scheduleNext = () => later(episode, between(GAP_MIN_MS, GAP_MAX_MS));

  function episode() {
    if (stopped) return;
    if (document.hidden) {
      scheduleNext();
      return;
    }
    overlay = document.createElement('div');
    overlay.className = 'crt-fx';
    overlay.setAttribute('aria-hidden', 'true');
    document.body.appendChild(overlay);
    overlay.getBoundingClientRect(); // start the fade from full colour
    overlay.classList.add('is-fading');
    sag(FADE_MS / 1000);

    later(() => {
      overlay.classList.remove('is-fading');
      overlay.classList.add('is-smack');
      smack();
      later(() => {
        overlay?.remove();
        overlay = null;
        scheduleNext();
      }, SMACK_MS);
    }, FADE_MS + between(HOLD_MIN_MS, HOLD_MAX_MS));
  }

  scheduleNext();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    overlay?.remove();
  };
}
