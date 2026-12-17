import { useLayoutEffect } from 'react';
import { decodeElement, prefersReducedMotion } from '../ui/glitchText.js';
import { glitchTick } from '../../skins/crt/crtAudio.js';

/** Cards on screen when the feed boots start this far apart (ms). */
const CARD_STAGGER_MS = 110;

/** The landing page builds itself like an article page does (glitch-text
 * skins only): the feed waits (data-boot="wait") until `ready`, then each
 * card boots in order as it scrolls in: the card prints in, its photo loads
 * top-down like a 90s modem and its headline decodes (the article body's fast
 * bulk decode). A card boots by getting .is-booted; the CSS holds back every
 * card that doesn't have it yet. Cards added later (Load more, a new tab)
 * boot the same way. `cardsKey` changes whenever the rendered cards do. */
export function useCardBoot(rootRef, { enabled, ready, cardsKey }) {
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!enabled || !ready || !root) return undefined;
    const cards = [...root.querySelectorAll('.article-card:not(.is-booted)')];
    if (!cards.length) return undefined;
    const cancels = [];
    const timers = [];
    const boot = (card, delay) => {
      if (card.classList.contains('is-booted') || card.dataset.booting) return;
      card.dataset.booting = '1';
      timers.push(
        window.setTimeout(() => {
          delete card.dataset.booting;
          card.classList.add('is-booted');
          const title = card.querySelector('h3');
          if (title) cancels.push(decodeElement(title, { delay: 120, onTick: glitchTick }));
        }, delay)
      );
    };
    if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
      cards.forEach((card) => card.classList.add('is-booted'));
      return undefined;
    }
    // Cards already on screen go in reading order, a beat apart.
    const height = window.innerHeight;
    let order = 0;
    cards.forEach((card) => {
      const r = card.getBoundingClientRect();
      if (r.top < height && r.bottom > 0) boot(card, order++ * CARD_STAGGER_MS);
    });
    // The rest as they scroll in; several arriving together still stagger.
    const observer = new IntersectionObserver(
      (entries) => {
        let batch = 0;
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          observer.unobserve(entry.target);
          boot(entry.target, batch++ * CARD_STAGGER_MS);
        });
      },
      { rootMargin: '0px 0px -6% 0px' }
    );
    cards.forEach((card) => {
      if (!card.classList.contains('is-booted') && !card.dataset.booting) observer.observe(card);
    });
    return () => {
      observer.disconnect();
      timers.forEach((id) => window.clearTimeout(id));
      cancels.forEach((cancel) => cancel());
      // A card whose boot was cancelled shows as it is rather than staying hidden.
      cards.forEach((card) => {
        if (card.dataset.booting) {
          delete card.dataset.booting;
          card.classList.add('is-booted');
        }
      });
    };
  }, [rootRef, enabled, ready, cardsKey]);
}
