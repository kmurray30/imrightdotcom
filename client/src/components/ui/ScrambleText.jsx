import { useEffect, useRef, useState } from 'react';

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
 * onTick (called as letters flicker, at most every TICK_MS, e.g. for a
 * sound); replayKey (change it to play again). */

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!<>-_\\/[]{}=+*^?#$%&@~|;:';
const TYPE_STEP_MS = 32; // a new letter starts every this many ms
const SCRAMBLE_MIN_MS = 110; // how long each letter flickers before locking in
const SCRAMBLE_MAX_MS = 260;
const FLICKER_MS = 28; // a scrambling letter changes glyph this often
const TICK_MS = 45; // onTick fires at most this often

function randomGlyph() {
  return GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

export function ScrambleText({ text, delay = 0, waiting = false, onDone, onTick, replayKey = 0 }) {
  const [frame, setFrame] = useState(null); // null = show the plain text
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
      (_, i) => delay + i * TYPE_STEP_MS + SCRAMBLE_MIN_MS + Math.random() * (SCRAMBLE_MAX_MS - SCRAMBLE_MIN_MS)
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
        const appearAt = delay + i * TYPE_STEP_MS;
        if (ch === ' ' || t >= settleAt[i]) return { ch, state: 'set' };
        done = false;
        if (t < appearAt) return { ch, state: 'hidden' };
        if (now - lastFlick[i] >= FLICKER_MS) {
          glyphs[i] = randomGlyph();
          lastFlick[i] = now;
        }
        return { ch: glyphs[i], state: 'scramble' };
      });
      if (!done && now - lastTick >= TICK_MS && next.some((c) => c.state === 'scramble')) {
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
  }, [text, delay, waiting, replayKey]);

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
