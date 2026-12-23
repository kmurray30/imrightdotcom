import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAbTest } from '../../ab/abTests.js';
import { SkeletonLines } from '../ui/Skeleton.jsx';
import { ScrambleText } from '../ui/ScrambleText.jsx';
import { GLITCH, decodeElement, prefersReducedMotion } from '../ui/glitchText.js';
import { glitchTick } from '../../skins/crt/crtAudio.js';
import { useSkin } from '../../skins/skinState.js';
import { TEXT_GLITCH_SKINS } from '../../skins/skins.js';
import { usePageOnHold } from '../../skins/crt/gate.js';
import { HeroImage, SectionImage } from './ArticleImages.jsx';
import { SectionThreat, useRealityCheck } from '../antivirus/RealityCheck.jsx';
import { paragraphText, renderParagraphWithCitations } from './renderCitations.jsx';
import { useHealedCitations } from './useHealedCitations.js';
import { api } from '../../api/client.js';

function Paragraphs({ paragraphs, citations, className }) {
  const list = Array.isArray(paragraphs) ? paragraphs : paragraphs ? [paragraphs] : [];
  return list.map((paragraph, index) => (
    <p key={index} className={className}>
      {renderParagraphWithCitations(paragraphText(paragraph), citations)}
    </p>
  ));
}

/** Polls for counterarguments if they aren't attached yet (they're generated
 * async, after the article is already viewable — see the plan). Only when
 * `shouldPoll` (the article was just generated): an older article either
 * has them or never will. */
function useCounterarguments(articleId, initial, shouldPoll) {
  const [fetched, setCounterarguments] = useState(null);
  const counterarguments = initial ?? fetched;

  useEffect(() => {
    if (counterarguments || !shouldPoll) return undefined;
    let cancelled = false;
    let attempts = 0;
    const interval = setInterval(async () => {
      attempts += 1;
      if (attempts > 90) {
        clearInterval(interval); // ~3 minutes at 2s intervals, then give up
        return;
      }
      try {
        const { article } = await api.get(`/api/articles/${articleId}`);
        if (!cancelled && article?.articleData?.counterarguments) {
          setCounterarguments(article.articleData.counterarguments);
          clearInterval(interval);
        }
      } catch {
        // Keep trying until the attempt cap above.
      }
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [articleId, counterarguments, shouldPoll]);

  return counterarguments;
}

const NO_CITATIONS = [];

// The body's text blocks that decode as they scroll in (glitch-text skins).
const DECODE_BLOCKS = '.article-intro, .article-section > h2, .article-paragraph, .article-conclusion';

// A block resolves once its top is this far up from the bottom of the screen,
// or after this long on screen.
const DECODE_INTO_VIEW = '10%';
const DECODE_ON_SCREEN_MS = 800;
// A block that scrolls in resolves quicker than the ones the page opens on.
const DECODE_SCROLLED_MS = 500;

/** In the glitch-text skins, each text block of the article starts as
 * scrambled glyphs and resolves as it scrolls into view (once). Blocks
 * already on screen are scrambled before the first paint and resolve in
 * turn. See decodeElement in glitchText.js. */
function useDecodeOnScroll(articleRef, enabled, firstDelayMs = GLITCH.decodeFirstDelayMs, mode = 'scroll', blockCount = 0) {
  // Takes in blocks added since (an article opened while it's still being written).
  const takeInRef = useRef(null);
  useLayoutEffect(() => {
    takeInRef.current?.();
  }, [blockCount]);
  useLayoutEffect(() => {
    const root = articleRef.current;
    if (!enabled || !root || prefersReducedMotion() || typeof IntersectionObserver === 'undefined') return undefined;
    if (mode === 'load') {
      const load = decodeAllOnLoad(root, firstDelayMs);
      takeInRef.current = load.takeIn;
      return () => {
        takeInRef.current = null;
        load.cancel();
      };
    }
    const started = new WeakSet();
    const cancels = [];
    const held = new Map(); // block -> release, while it waits scrambled
    const timers = [];
    const run = (block, delay, hold = false, scrolled = false) => {
      if (started.has(block)) return;
      started.add(block);
      const cancel = decodeElement(block, { delay, onTick: glitchTick, held: hold, ...(scrolled ? { ms: DECODE_SCROLLED_MS, scrambleMaxMs: 140 } : {}) });
      cancels.push(cancel);
      if (hold) held.set(block, cancel.release);
    };
    const release = (block) => {
      held.get(block)?.();
      held.delete(block);
    };
    const height = window.innerHeight;
    let order = 0;
    root.querySelectorAll(DECODE_BLOCKS).forEach((block) => {
      const r = block.getBoundingClientRect();
      if (r.top < height && r.bottom > 0) run(block, firstDelayMs + order++ * GLITCH.decodeStaggerMs);
    });
    const watch = (options, onEnter) => {
      const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          onEnter(entry.target);
          observer.unobserve(entry.target);
        });
      }, options);
      return observer;
    };
    const observers = [
      // Scrambled just before a block scrolls in, so it arrives scrambled...
      watch({ rootMargin: '0px 0px 8% 0px' }, (block) => run(block, 0, true, true)),
      // ...and it resolves once it's well into view, where the reader sees it
      watch({ rootMargin: `0px 0px -${DECODE_INTO_VIEW} 0px` }, (block) => {
        run(block, 0, false, true);
        release(block);
      }),
      // (or after a moment on screen, if it never gets that far up).
      watch({}, (block) => {
        timers.push(window.setTimeout(() => release(block), DECODE_ON_SCREEN_MS));
      }),
    ];
    const watched = new WeakSet();
    const watchNew = () =>
      root.querySelectorAll(DECODE_BLOCKS).forEach((block) => {
        if (started.has(block) || watched.has(block)) return;
        watched.add(block);
        observers.forEach((observer) => observer.observe(block));
      });
    watchNew();
    // A block that turns up on screen is scrambled before it's first painted, and resolves at once.
    takeInRef.current = () => {
      root.querySelectorAll(DECODE_BLOCKS).forEach((block) => {
        if (started.has(block) || watched.has(block)) return;
        const r = block.getBoundingClientRect();
        if (r.top < window.innerHeight && r.bottom > 0) run(block, 0, false, true);
      });
      watchNew();
    };
    return () => {
      takeInRef.current = null;
      observers.forEach((observer) => observer.disconnect());
      timers.forEach((timer) => window.clearTimeout(timer));
      cancels.forEach((cancel) => cancel());
    };
  }, [articleRef, enabled, firstDelayMs, mode]);
}

/** The A/B alternative (abTests.js articleDecode 'load'): the whole article
 * decodes once as the page opens, the blocks on screen in turn and the rest
 * along with them, so nothing is left scrambled to decode later on scroll. */
function decodeAllOnLoad(root, firstDelayMs) {
  const cancels = [];
  const started = new WeakSet();
  const takeIn = (firstDelay) => {
    const height = window.innerHeight;
    let order = 0;
    root.querySelectorAll(DECODE_BLOCKS).forEach((block) => {
      if (started.has(block)) return;
      started.add(block);
      const top = block.getBoundingClientRect().top;
      const delay = firstDelay + (top < height ? order++ : order) * GLITCH.decodeStaggerMs;
      // Off-screen blocks don't tick (their sound would be for text nobody sees).
      cancels.push(decodeElement(block, { delay, ...(top < height ? { onTick: glitchTick } : {}) }));
    });
  };
  takeIn(firstDelayMs);
  return { takeIn: () => takeIn(0), cancel: () => cancels.forEach((cancel) => cancel()) };
}

/** In the glitch-text skins (GLITCH.article.sequence), an article page builds
 * itself in order: 'title' (the headline types in; everything else waits),
 * 'header' (the author card, action bar and photo appear), then 'body' (the
 * text decodes, block by block as it scrolls in). The stage is on the
 * <article> as data-boot, which the CSS uses to hold back and reveal things.
 * While `loading` (the page opened with only the headline, from the card that
 * was clicked), it stays at 'title' until the rest arrives, so the headline
 * typing covers the wait. Elsewhere it starts at 'body'. */
function useBootStage(sequence, hasHeadline, loading) {
  const [stage, setStage] = useState(() => (sequence ? 'title' : 'body'));
  const [typed, setTyped] = useState(!hasHeadline);
  useEffect(() => {
    if (stage === 'title' && typed && !loading) {
      const id = window.setTimeout(() => setStage('header'), 0);
      return () => window.clearTimeout(id);
    }
    if (stage !== 'header') return undefined;
    const id = window.setTimeout(() => setStage('body'), GLITCH.article.headerMs);
    return () => window.clearTimeout(id);
  }, [stage, typed, loading]);
  const titleDone = () => setTyped(true);
  return [stage, titleDone];
}

/** The headline. With a `claim`, clicking it shows or hides the claim the
 * article "proves", just under it. */
function Headline({ claim, children }) {
  const [showClaim, setShowClaim] = useState(false);
  const toggle = () => setShowClaim((shown) => !shown);
  // The same elements with or without a claim, so the headline isn't rebuilt
  // (restarting its typing) when the claim arrives after it.
  const control = claim
    ? {
        role: 'button',
        tabIndex: 0,
        'aria-expanded': showClaim,
        'aria-controls': 'article-claim',
        title: showClaim ? 'Hide the claim' : 'Show the claim',
        onClick: toggle,
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggle();
          }
        },
      }
    : {};
  return (
    <>
      <h1 className="article-headline">
        <span className={claim ? 'article-headline-toggle' : undefined} {...control}>
          {children}
        </span>
      </h1>
      {claim && showClaim && (
        <p className="article-claim" id="article-claim">
          Claim: “{claim}”
        </p>
      )}
    </>
  );
}

/** `loading`: only the headline is known yet (articleData is just
 * { headline }); the rest is on its way. articleData.writing: true while the article is still being
 * written (its finished sections are here, more keep coming), 'failed' if that broke down. */
export function ArticleBody({
  articleId,
  articleData,
  claim = null,
  pollForCounterarguments = false,
  kicker = null,
  header = null,
  loading = false,
}) {
  const { headline, intro, conclusion, sections = [], citations: savedCitations, images, slug, writing } = articleData ?? {};
  const citations = useHealedCitations(savedCitations ?? NO_CITATIONS);
  const counterarguments = useCounterarguments(articleId, articleData?.counterarguments, pollForCounterarguments);
  const glitch = TEXT_GLITCH_SKINS.includes(useSkin());
  const [sequence] = useState(() => glitch && GLITCH.article.sequence && !prefersReducedMotion());
  const [stage, titleDone] = useBootStage(sequence, Boolean(headline), loading);
  const articleRef = useRef(null);
  // Behind the "click to open" screen, the page waits for the click to build.
  const onHold = usePageOnHold();
  const decodeMode = useAbTest('articleDecode');
  useDecodeOnScroll(articleRef, glitch && stage === 'body', sequence ? 0 : GLITCH.decodeFirstDelayMs, decodeMode, sections.length + (conclusion ? 1 : 0));
  const rc = useRealityCheck({ articleRef, counterarguments, ready: stage === 'body' });

  return (
    <article className="article-body" ref={articleRef} data-boot={sequence ? stage : undefined}>
      {kicker}
      <Headline claim={claim}>
        {glitch && headline ? (
          <ScrambleText
            text={headline}
            delay={GLITCH.article.titleDelayMs}
            waiting={onHold}
            stepMs={GLITCH.article.typeStepMs}
            scrambleMinMs={GLITCH.article.scrambleMinMs}
            scrambleMaxMs={GLITCH.article.scrambleMaxMs}
            onTick={glitchTick}
            onDone={titleDone}
          />
        ) : (
          headline
        )}
      </Headline>
      {header}
      <HeroImage slug={slug} images={images} />
      {intro && <Paragraphs paragraphs={intro} citations={citations} className="article-intro" />}
      {sections.map((section, index) => (
        <section key={index} className="article-section">
          <h2>{section.heading}</h2>
          <SectionImage slug={slug} images={images} sectionIndex={index} />
          <Paragraphs paragraphs={section.paragraphs} citations={citations} className="article-paragraph" />
          <SectionThreat index={index} item={counterarguments?.[index]} rc={rc} />
        </section>
      ))}
      {!sections.length && articleData?.paragraphs && (
        <Paragraphs paragraphs={articleData.paragraphs} citations={citations} className="article-paragraph" />
      )}
      {conclusion && <Paragraphs paragraphs={conclusion} citations={citations} className="article-conclusion" />}
      {writing === true && (
        <div className="article-writing" role="status" aria-label="The rest of the article is on its way">
          <SkeletonLines count={4} />
        </div>
      )}
      {writing === 'failed' && <p className="article-writing-failed">Our printer jammed on this one, and the rest of the article is lost.</p>}
    </article>
  );
}
