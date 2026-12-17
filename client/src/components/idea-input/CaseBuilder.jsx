import { useEffect, useMemo, useRef, useState } from 'react';
import { glitchTick, key, stamp, verdict } from '../../skins/crt/crtAudio.js';

/* The card shown while an article is made: the case for the reader's belief
 * being built, live. Kept small and calm, driven by the run's real progress
 * events (BeliefForm.jsx) but paced by the card itself, so every step gets
 * about the same time on screen (SLOT_MS) however long it really takes:
 *
 *  - the meter: a % and a bar, climbing to 100%, evenly across the steps.
 *    Now and then a fact gets in the way and it dips, briefly.
 *  - one line per step, added as each starts. While a step runs, its line is
 *    flavor text that changes every couple of seconds (now and then a real
 *    finding: a page it's reading, how many citations it found). When the
 *    step is done the line settles on the step's name and gets stamped with
 *    what it found ("23 pages"), and the next line starts.
 *
 * A step is stamped once its real result is in and its slot is up (step 5,
 * the write-up, needs no result, so it can be faked on time). When the
 * article is ready, any steps left are stamped quickly, the card gets
 * stamped "you were right", and onVerdict tells BeliefForm to open the
 * article VERDICT_MS later. */

/** How long the "you were right" stamp shows before the article opens. */
export const VERDICT_MS = 1100;

/** Step 7 (counterarguments) runs after the article is already shown. */
export const VISIBLE_STAGES = 6;

/** The run's stages, in order. `found(n)`: the stamp once it's done.
 * `needsResult`: its stamp shows what it found, so it waits for the real
 * result; the others can be stamped on schedule. */
const STAGES = [
  { label: 'Find the angle', needsResult: true, found: (n) => `${n} angles` },
  { label: 'Raid Wikipedia', needsResult: true, found: (n) => `${n} pages` },
  { label: 'Toss what doesn’t fit', needsResult: true, found: (n) => `kept ${n}` },
  { label: 'Pull quotes out of context', needsResult: true, found: (n) => `${n} quotes` },
  { label: 'Write it up', needsResult: false, found: () => 'drafted' },
  { label: 'Find a scary photo', needsResult: true, found: () => 'got one' },
];

/** Shown during each stage when there are no real findings to show. */
const FLAVOR = [
  [
    'Asking the questions nobody is asking',
    'Connecting the dots. Drawing more dots.',
    'Assuming the worst, in good faith',
    'Reading between lines that aren’t there',
    'Consulting a guy who knows a guy',
    'Rejecting the null hypothesis on vibes',
  ],
  [
    'Opening forty tabs',
    'Skipping straight to the “Controversy” section',
    'Checking the talk page for drama',
    'Following blue links down the rabbit hole',
  ],
  [
    'Throwing out anything that disagrees',
    'Keeping the parts that sound bad',
    'Picking only the ripest cherries',
    'Highlighting in red marker',
  ],
  [
    'Lifting quotes gently out of their context',
    'Real sources, creative conclusions',
    'Footnoting aggressively',
    'Every sentence gets a [citation]',
    'Underlining “allegedly”, then deleting it',
  ],
  [
    'Typing in all caps for credibility',
    'Adding the word BOMBSHELL',
    'Writing a headline your uncle will share',
    'Removing nuance',
    'Adding “some experts say”',
    'Sprinkling in “what they don’t want you to know”',
  ],
  ['Finding a grainy photo', 'Zooming. Enhancing.', 'Circling things in red', 'Adding a sinister arrow'],
];

/** A fact gets in the way: the meter dips, then carries on. */
const SETBACKS = [
  'Counterevidence detected. Ignoring.',
  'A fact-checker approached. Evaded.',
  'Contradiction found. Reframed as a cover-up.',
  'Expert consensus located. Dismissed as “mainstream”.',
];

/** Each step's time on screen, about (a real run takes 60-80s). Tests can
 * shorten it with window.__imrightCaseSlotMs. */
const SLOT_MS = 11_000;
/** A step that was waiting on its result still shows for at least this share of a slot. */
const MIN_STEP_SHARE = 0.32;
/** Once the article is ready, the steps left are stamped this far apart. */
const RUSH_MS = 320;
const slotMs = () => (typeof window !== 'undefined' && window.__imrightCaseSlotMs) || SLOT_MS;
/** Where each step starts on the meter (0..99; 100 is the verdict). */
const STAGE_START = STAGES.map((_, i) => (i / STAGES.length) * 99).concat(99);
const TICK_MS = 100;
const TYPE_MS = 14;

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** A few real findings from a finished stage, as lines for the next one. */
function findingsLines(step, detail) {
  const items = detail?.items ?? [];
  if (step === 1) return items.slice(0, 2).map((q) => ({ kind: 'finding', text: `Looking into “${q}”` }));
  if (step === 2) return items.slice(0, 2).map((t) => ({ kind: 'finding', text: `Reading up on ${t}` }));
  if (step === 4 && detail?.count) return [{ kind: 'finding', text: `${detail.count} citations. All technically real.` }];
  return [];
}

/** The meter's next value: ease toward the current step's start plus a creep
 * toward the next step's start that slows as it gets close and never gets
 * there (or 100, at the verdict). Never goes backwards. */
function nextMeter(meter, { current, doneCount, verdict }, secondsInStage) {
  if (verdict) return meter + (100 - meter) * 0.45;
  const start = STAGE_START[current - 1];
  const span = STAGE_START[current] - start;
  const creep = doneCount >= current ? span : span * 0.94 * (1 - Math.exp(-secondsInStage / (slotMs() / 1000)));
  const target = Math.min(99, Math.max(STAGE_START[Math.min(doneCount, VISIBLE_STAGES)], start + creep));
  return Math.max(meter, meter + (target - meter) * 0.16);
}

function stampFor(stage, detail) {
  if (detail) return stage.found(detail.count);
  return stage.needsResult && stage.found(0).startsWith('0') ? 'done' : stage.found(0);
}

/** One log line, typed out. */
function LogLine({ line, sound }) {
  const [shown, setShown] = useState(() => (reducedMotion() ? line.text.length : 0));
  useEffect(() => {
    if (shown >= line.text.length) return undefined;
    const id = setTimeout(() => {
      setShown((n) => n + 2);
      if (sound && shown % 6 === 0) key();
    }, TYPE_MS);
    return () => clearTimeout(id);
  }, [shown, line.text.length, sound]);
  const typing = shown < line.text.length;
  return (
    <span className={`case-now-line is-${line.kind}`}>
      {line.text.slice(0, shown)}
      {line.kind === 'flavor' && !typing && '…'}
      {typing && <span className="case-now-cursor" />}
    </span>
  );
}

/**
 * @param {object} props
 * @param {number} props.stage - The stage now running (1..6), 0 before the run starts.
 * @param {object} props.found - Finished stages: step -> its detail ({ count, items }) or null.
 * @param {boolean} props.ready - The article is ready: stamp what's left, then the verdict.
 * @param {function} [props.onVerdict] - Called once the verdict is stamped.
 */
export function CaseBuilder({ stage, found, ready, onVerdict }) {
  const [clock, setClock] = useState({ now: performance.now(), meter: 0 });
  const startRef = useRef(clock.now);
  // The card's own pace: how many steps it has stamped, and when the last was.
  const [shown, setShown] = useState({ done: 0, at: clock.now });
  const [verdictShown, setVerdictShown] = useState(false);
  const [line, setLine] = useState(() => ({ id: 0, step: 1, kind: 'flavor', text: 'Opening a case file' }));
  const queueRef = useRef([]);
  const usedRef = useRef(new Set());
  const seenFoundRef = useRef(new Set());
  const nextIdRef = useRef(1);
  const dipRef = useRef(0);
  const sound = true; // crtAudio only plays in the CRT skins, and not when muted.
  const rootRef = useRef(null);
  const onVerdictRef = useRef(onVerdict);
  useEffect(() => {
    onVerdictRef.current = onVerdict;
  }, [onVerdict]);

  // On a phone the card can open below the fold: bring it into view.
  useEffect(() => {
    rootRef.current?.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, []);

  const current = Math.min(shown.done + 1, VISIBLE_STAGES);
  const allStamped = shown.done >= VISIBLE_STAGES;

  // Stamp the next step when it's due: its result is in (if it needs one) and
  // its slot is up; or, once the article is ready, right away, one by one.
  useEffect(() => {
    if (allStamped) return undefined;
    const step = shown.done + 1;
    const spec = STAGES[step - 1];
    const hasResult = step in found;
    let due;
    if (ready) due = shown.at + (shown.done ? RUSH_MS : 0);
    else if (spec.needsResult && !hasResult) return undefined;
    else due = Math.max(startRef.current + step * slotMs(), shown.at + slotMs() * MIN_STEP_SHARE);
    if (reducedMotion() && (hasResult || ready)) due = 0;
    const id = setTimeout(() => {
      setShown({ done: step, at: performance.now() });
      stamp();
    }, Math.max(0, due - performance.now()));
    return () => clearTimeout(id);
  }, [shown, found, ready, allStamped]);

  // Everything stamped and the article ready: the verdict.
  useEffect(() => {
    if (!ready || !allStamped || verdictShown) return undefined;
    const id = setTimeout(() => {
      setVerdictShown(true);
      verdict();
      onVerdictRef.current?.();
    }, 250);
    return () => clearTimeout(id);
  }, [ready, allStamped, verdictShown]);

  // The meter, recomputed every tick from the card's pace.
  const runRef = useRef(null);
  runRef.current = { current, doneCount: shown.done, verdict: verdictShown };
  const stageStartRef = useRef({ stage: current, at: clock.now });
  useEffect(() => {
    const id = setInterval(() => {
      const t = performance.now();
      const run = runRef.current;
      if (stageStartRef.current.stage !== run.current) stageStartRef.current = { stage: run.current, at: t };
      setClock((prev) => ({ now: t, meter: nextMeter(prev.meter, run, (t - stageStartRef.current.at) / 1000) }));
      dipRef.current *= 0.88;
    }, TICK_MS);
    return () => clearInterval(id);
  }, []);

  // Queue the real findings of each stage as it finishes, for the lines after.
  useEffect(() => {
    for (const [stepKey, detail] of Object.entries(found)) {
      const step = Number(stepKey);
      if (seenFoundRef.current.has(step)) continue;
      seenFoundRef.current.add(step);
      queueRef.current.push(...findingsLines(step, detail));
    }
  }, [found]);

  // The running step's line: new flavor every couple of seconds.
  const flavorFor = (step) => {
    const pool = FLAVOR[step - 1];
    const fresh = pool.filter((text) => !usedRef.current.has(text));
    const text = pick(fresh.length ? fresh : pool);
    usedRef.current.add(text);
    return { kind: 'flavor', text };
  };
  useEffect(() => {
    if (allStamped) return undefined;
    let timer;
    let first = current > 1; // a new step's line starts with fresh flavor at once
    const next = () => {
      timer = setTimeout(
        () => {
          let nextLine = first ? null : queueRef.current.shift();
          if (!nextLine && !first && current >= 2 && Math.random() < 0.16) {
            nextLine = { kind: 'setback', text: pick(SETBACKS) };
            dipRef.current = 2 + Math.random() * 4;
            glitchTick();
          }
          if (!nextLine) nextLine = flavorFor(current);
          first = false;
          setLine({ ...nextLine, step: current, id: nextIdRef.current++ });
          next();
        },
        first ? 0 : queueRef.current.length ? 1500 + Math.random() * 600 : 2000 + Math.random() * 1200
      );
    };
    next();
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, allStamped]);

  const now = clock.now;
  const shownValue = verdictShown && clock.meter > 99.5 ? 100 : Math.max(0, clock.meter - (verdictShown ? 0 : dipRef.current));
  const elapsed = Math.floor((now - startRef.current) / 1000);
  const clockText = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
  const segments = 20;
  const lit = Math.round((shownValue / 100) * segments);
  const stageLabel = verdictShown ? 'Case closed' : STAGES[current - 1].label;

  const rows = useMemo(
    () =>
      STAGES.slice(0, allStamped ? VISIBLE_STAGES : shown.done + 1).map((s, i) => {
        const step = i + 1;
        const isDone = step <= shown.done;
        return { ...s, step, isDone, stampText: isDone ? stampFor(s, found[step]) : null };
      }),
    [found, shown.done, allStamped]
  );

  return (
    <div ref={rootRef} className={`case-builder${verdictShown ? ' is-ready' : ''}`}>
      <p className="visually-hidden" role="status">
        {verdictShown ? 'Done. Opening your article.' : `Building your case: ${stageLabel}.`}
      </p>
      <div className="case-head" aria-hidden="true">
        <span className="case-live-dot" />
        <span className="case-title">Building your case</span>
        <span className="case-clock">{clockText}</span>
      </div>

      <div className="case-meter" aria-hidden="true">
        <span className="case-meter-value">
          {Math.floor(shownValue)}
          <small>%</small>
        </span>
        <span className="case-meter-bar">
          {Array.from({ length: segments }, (_, i) => (
            <span key={i} style={{ '--i': i }} className={`case-meter-seg${i < lit ? ' is-lit' : ''}${i === lit - 1 && !verdictShown ? ' is-edge' : ''}`} />
          ))}
        </span>
      </div>

      <ol className="case-steps" aria-hidden="true">
        {rows.map((row) => (
          <li key={row.step} className={`case-step ${row.isDone ? 'is-done' : 'is-active case-now'}`}>
            <span className="case-step-text">
              {row.isDone ? row.label : line.step === row.step && <LogLine key={line.id} line={line} sound={sound} />}
            </span>
            {row.stampText && <span className="case-step-stamp">{row.stampText}</span>}
          </li>
        ))}
      </ol>

      {verdictShown && (
        <div className="case-verdict" aria-hidden="true">
          <span>You were right</span>
        </div>
      )}
    </div>
  );
}
