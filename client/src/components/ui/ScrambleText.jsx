import { useEffect, useRef, useState } from 'react';
import { GLITCH, prefersReducedMotion, randomGlyph } from './glitchText.js';

/* "Hyperglitch" text: the words type themselves out left to right, and each
 * letter flickers through random glyphs for a split second before it locks
 * in, so a short tail of scrambling characters chases the typing head.
 *
 * Screen readers get the plain text (the animated copy is aria-hidden), and
 * people who ask for reduced motion just see the text. Letters not typed yet
 * keep their space (visibility: hidden), so nothing reflows while it plays.
 *
 * Props: text; delay (ms before the first letter); waiting (hold every letter
 * back until it turns false, e.g. until the line above is done); onDone;
 * onTick (called as letters flicker, at most every GLITCH.tickMs, e.g. for a
 * sound); replayKey (change it to play again); stepMs, scrambleMinMs,
 * scrambleMaxMs (default: the shared timings). Timings: GLITCH in
 * glitchText.js, shared with every other glitch-text effect. */

export function ScrambleText({
  text,
  delay = 0,
  waiting = false,
  onDone,
  onTick,
  replayKey = 0,
  stepMs = GLITCH.typeStepMs,
  scrambleMinMs = GLITCH.scrambleMinMs,
  scrambleMaxMs = GLITCH.scrambleMaxMs,
}) {
  // null = show the plain text. It starts with every letter hidden (not the
  // plain text), so the whole line doesn't flash up for a frame before it types.
  const [frame, setFrame] = useState(() =>
    prefersReducedMotion() ? null : [...text].map((ch) => ({ ch, state: ch === ' ' ? 'set' : 'hidden' }))
  );
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const onTickRef = useRef(onTick);
  onTickRef.current = onTick;

  useEffect(() => {
    if (waiting && !prefersReducedMotion()) {
      setFrame([...text].map((ch) => ({ ch, state: ch === ' ' ? 'set' : 'hidden' })));
      return undefined;
    }
    if (prefersReducedMotion()) {
      setFrame(null);
      onDoneRef.current?.();
      return undefined;
    }
    const chars = [...text];
    const settleAt = chars.map(
      (_, i) => delay + i * stepMs + scrambleMinMs + Math.random() * (scrambleMaxMs - scrambleMinMs)
    );
    const glyphs = chars.map(() => randomGlyph());
    const lastFlick = chars.map(() => 0);
    let start = null;
    let lastTick = 0;
    let raf = 0;

    const tick = (now) => {
      if (start === null) start = now;
      const t = now - start;
      let done = true;
      const next = chars.map((ch, i) => {
        const appearAt = delay + i * stepMs;
        if (ch === ' ' || t >= settleAt[i]) return { ch, state: 'set' };
        done = false;
        if (t < appearAt) return { ch, state: 'hidden' };
        if (now - lastFlick[i] >= GLITCH.flickerMs) {
          glyphs[i] = randomGlyph();
          lastFlick[i] = now;
        }
        return { ch: glyphs[i], state: 'scramble' };
      });
      if (!done && now - lastTick >= GLITCH.tickMs && next.some((c) => c.state === 'scramble')) {
        lastTick = now;
        onTickRef.current?.();
      }
      if (done) {
        setFrame(null);
        onDoneRef.current?.();
        return;
      }
      setFrame(next);
      raf = requestAnimationFrame(tick);
    };

    setFrame(chars.map((ch) => ({ ch, state: ch === ' ' ? 'set' : 'hidden' })));
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [text, delay, waiting, replayKey, stepMs, scrambleMinMs, scrambleMaxMs]);

  if (!frame) return text;
  return (
    <>
      <span className="visually-hidden">{text}</span>
      <span aria-hidden="true">
        {frame.map((c, i) =>
          c.state === 'set' ? (
            c.ch
          ) : (
            <span key={i} className={c.state === 'hidden' ? 'scramble-hidden' : 'scramble-char'}>
              {c.state === 'hidden' ? text[i] : c.ch}
            </span>
          )
        )}
      </span>
    </>
  );
}
