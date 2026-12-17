import { useLayoutEffect, useRef } from 'react';
import { decodeElement, GLITCH, prefersReducedMotion } from '../ui/glitchText.js';

/** Articles whose cards have already built in (or been shown) this visit:
 * coming back to the feed shows them at once instead of building them again. */
const seenArticles = new Set();

/** Cards arriving together start this far apart (ms). */
const CARD_STAGGER_MS = 110;

/** The home feed's cards build themselves in as they scroll into view
 * (glitch-text skins only), like an article page's body: the card prints in,
 * its photo loads top-down like a 90s modem and its headline decodes, quickly
 * and silently. The cards already on screen when the feed first arrives are
 * simply there (.is-instant), so they don't pull the eye from the title.
 * A card boots by getting .is-booted; the CSS holds back every card that
 * doesn't have it yet. Cards added later (Load more, a new tab) build in;
 * cards already seen this visit (coming back to the page) are just there.
 * `cardsKey` changes whenever the rendered cards do. */
export function useCardBoot(rootRef, { enabled, cardsKey }) {
  const firstBatchDone = useRef(false);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return undefined;
    const cards = [...root.querySelectorAll('.article-card:not(.is-booted)')];
    if (!cards.length) return undefined;
    const remember = (card) => card.dataset.articleId && seenArticles.add(card.dataset.articleId);
    const show = (card) => {
      card.classList.add('is-booted', 'is-instant');
      remember(card);
    };
    cards.forEach((card) => {
      if (seenArticles.has(card.dataset.articleId)) show(card);
    });
    if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
      cards.forEach(show);
      return undefined;
    }

    let pending = cards.filter((card) => !card.classList.contains('is-booted'));
    if (!firstBatchDone.current) {
      firstBatchDone.current = true;
      const height = window.innerHeight;
      pending = pending.filter((card) => {
        const r = card.getBoundingClientRect();
        if (r.top < height && r.bottom > 0) {
          show(card);
          return false;
        }
        return true;
      });
    }

    const cancels = [];
    const timers = [];
    const boot = (card, delay) => {
      if (card.classList.contains('is-booted') || card.dataset.booting) return;
      card.dataset.booting = '1';
      timers.push(
        window.setTimeout(() => {
          delete card.dataset.booting;
          card.classList.add('is-booted');
          remember(card);
          const title = card.querySelector('h3');
          if (title) {
            cancels.push(
              decodeElement(title, {
                delay: 80,
                ms: GLITCH.cardDecodeMs,
                scrambleMinMs: GLITCH.cardScrambleMinMs,
                scrambleMaxMs: GLITCH.cardScrambleMaxMs,
              })
            );
          }
        }, delay)
      );
    };

    // Several arriving together still go in reading order, a beat apart.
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
    pending.forEach((card) => observer.observe(card));

    return () => {
      observer.disconnect();
      timers.forEach((id) => window.clearTimeout(id));
      cancels.forEach((cancel) => cancel());
      // A card whose boot was cut short shows as it is rather than staying hidden.
      cards.forEach((card) => {
        if (card.dataset.booting) {
          delete card.dataset.booting;
          card.classList.add('is-booted');
        }
      });
    };
  }, [rootRef, enabled, cardsKey]);
}
