import { cardBlip } from '../../skins/crt/crtAudio.js';

/* Article cards light up under the pointer (the skins' :hover styles). On a
 * phone, :hover only follows a finished tap, so a touch that turns into a
 * scroll never lit the card it landed on. Here, the moment a finger touches
 * a card it gets .is-touched, which every skin styles like :hover, and keeps
 * it until another card is touched (or the touch lands elsewhere).
 *
 * Each card lighting up also plays a tiny crackle of static in skins with the CRT sound
 * (crtAudio.js cardBlip; a no-op elsewhere): a mouse entering a card, or a
 * finger touching one.
 *
 * Call once (App.jsx); returns a function that stops it. */

const CARD = '.article-card';

export function startCardHighlight() {
  let touched = null;

  const light = (card) => {
    if (touched === card) {
      // Touched again: replay its light-up animation.
      card.classList.remove('is-touched');
      void card.offsetWidth;
    } else {
      touched?.classList.remove('is-touched');
      touched = card;
    }
    card.classList.add('is-touched');
  };

  const onPointerDown = (event) => {
    if (event.pointerType === 'mouse') return;
    const card = event.target instanceof Element ? event.target.closest(CARD) : null;
    if (!card) {
      touched?.classList.remove('is-touched');
      touched = null;
      return;
    }
    light(card);
    cardBlip();
  };

  const onPointerOver = (event) => {
    if (event.pointerType !== 'mouse') return;
    const card = event.target instanceof Element ? event.target.closest(CARD) : null;
    if (!card) return;
    // Only on entering the card, not moving between things inside it.
    if (event.relatedTarget instanceof Node && card.contains(event.relatedTarget)) return;
    cardBlip();
  };

  document.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
  document.addEventListener('pointerover', onPointerOver, { passive: true });
  return () => {
    document.removeEventListener('pointerdown', onPointerDown, { capture: true });
    document.removeEventListener('pointerover', onPointerOver);
    touched?.classList.remove('is-touched');
  };
}
