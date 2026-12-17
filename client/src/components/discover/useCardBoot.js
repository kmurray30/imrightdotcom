import { useLayoutEffect, useRef } from 'react';
import { decodeElement, GLITCH, prefersReducedMotion } from '../ui/glitchText.js';

/** Cards on screen when the feed boots start this far apart (ms). */
const CARD_STAGGER_MS = 110;
/** The longest the cards on screen wait for their photos before booting. */
const IMAGE_WAIT_MS = 1500;
/** How long a card's boot animation runs (the photo is the slowest part). */
const CARD_BOOT_MS = 1000;

/** Resolves once every image is loaded (or failed), or after `capMs`. */
function imagesLoaded(images, capMs) {
  const pending = images.filter((img) => !img.complete);
  if (!pending.length) return Promise.resolve();
  return new Promise((resolve) => {
    let left = pending.length;
    const done = () => {
      left -= 1;
      if (left <= 0) resolve();
    };
    pending.forEach((img) => {
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
    });
    window.setTimeout(resolve, capMs);
  });
}

/** The landing page builds itself like an article page does (glitch-text
 * skins only): the feed waits (data-boot="wait") until `ready`, then each
 * card boots in order as it scrolls in: the card prints in, its photo loads
 * top-down like a 90s modem and its headline decodes, quickly and silently.
 * The cards on screen first wait for their photos to arrive. A card boots by
 * getting .is-booted; the CSS holds back every card that doesn't have it yet.
 * Cards added later (Load more, a new tab) boot the same way. `cardsKey`
 * changes whenever the rendered cards do; `loaded` is false while the feed is
 * fetching. `onSettled` is called once, when the cards on screen have
 * finished booting (or there are none), so the page can start what comes
 * next without the two talking over each other. */
export function useCardBoot(rootRef, { enabled, ready, loaded, cardsKey, onSettled }) {
  const settledRef = useRef(false);
  const onSettledRef = useRef(onSettled);
  useLayoutEffect(() => {
    onSettledRef.current = onSettled;
  }, [onSettled]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const settle = () => {
      if (settledRef.current) return;
      settledRef.current = true;
      onSettledRef.current?.();
    };
    if (!enabled) {
      settle();
      return undefined;
    }
    if (!ready || !root) return undefined;
    const cards = [...root.querySelectorAll('.article-card:not(.is-booted)')];
    if (!cards.length) {
      if (loaded) settle();
      return undefined;
    }
    if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
      cards.forEach((card) => card.classList.add('is-booted'));
      settle();
      return undefined;
    }

    let cancelled = false;
    const cancels = [];
    const timers = [];
    const later = (fn, ms) => timers.push(window.setTimeout(fn, ms));
    const boot = (card, delay) => {
      if (card.classList.contains('is-booted') || card.dataset.booting) return;
      card.dataset.booting = '1';
      later(() => {
        delete card.dataset.booting;
        card.classList.add('is-booted');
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
      }, delay);
    };

    // Cards already on screen: wait for their photos, then boot them in
    // reading order, a beat apart.
    const height = window.innerHeight;
    const inView = cards.filter((card) => {
      const r = card.getBoundingClientRect();
      return r.top < height && r.bottom > 0;
    });
    inView.forEach((card) => {
      card.dataset.booting = 'waiting';
    });
    imagesLoaded(
      inView.flatMap((card) => [...card.querySelectorAll('img')]),
      IMAGE_WAIT_MS
    ).then(() => {
      if (cancelled) return;
      inView.forEach((card, order) => {
        delete card.dataset.booting;
        boot(card, order * CARD_STAGGER_MS);
      });
      later(settle, Math.max(0, inView.length - 1) * CARD_STAGGER_MS + CARD_BOOT_MS);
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
      if (!inView.includes(card)) observer.observe(card);
    });

    return () => {
      cancelled = true;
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
  }, [rootRef, enabled, ready, loaded, cardsKey]);
}
