import { useEffect, useMemo, useRef, useState } from 'react';
import { glitchTick, key, stamp, verdict } from '../../skins/crt/crtAudio.js';

/* The card shown while an article is made: the case for the reader's belief
 * being built, live. Kept small and calm, all driven by the run's real
 * progress events (BeliefForm.jsx), with the in-between filled in so it never
 * looks stuck:
 *
 *  - the meter: "Odds you're right", climbing to 100%. Real stage ends set its
 *    floor; between them it creeps toward the next one at about the speed each
 *    stage usually takes (STAGES' `expect`), and never passes it. Now and then
 *    a fact gets in the way and it dips, briefly.
 *  - one line saying what's happening, a new one every couple of seconds:
 *    flavor for the current stage, now and then a real finding (a page it's
 *    reading, how many citations it found).
 *  - a row of six stamp slots, one per stage, stamped as each finishes with
 *    what it found ("23 pages").
 *
 * When the article is ready the meter hits 100%, the card gets stamped, and
 * BeliefForm opens the article VERDICT_MS later. */

/** How long the "you were right" stamp shows before the article opens. */
export const VERDICT_MS = 1100;

/** Step 7 (counterarguments) runs after the article is already shown. */
export const VISIBLE_STAGES = 6;

/** The run's stages, in order. `expect`: about how long it takes, in seconds
 * (sets how fast the meter creeps). `found(n)`: the stamp once it's done. */
const STAGES = [
  { label: 'Find the angle', expect: 9, found: (n) => `${n} angles` },
  { label: 'Raid Wikipedia', expect: 5, found: (n) => `${n} pages` },
  { label: 'Toss what doesn’t fit', expect: 7, found: (n) => `kept ${n}` },
  { label: 'Pull quotes out of context', expect: 20, found: (n) => `${n} quotes` },
  { label: 'Write it up', expect: 28, found: () => 'drafted' },
  { label: 'Find a scary photo', expect: 9, found: () => 'got one' },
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

/** The meter's mood at each level. */
const MOODS = [
  [0, 'doubtful'],
  [15, 'plausible'],
  [35, 'probable'],
  [55, 'likely'],
  [75, 'undeniable'],
  [92, 'obvious'],
  [100, 'fact'],
];

const TOTAL_EXPECT = STAGES.reduce((sum, stage) => sum + stage.expect, 0);
/** Where each stage starts on the meter (0..99; 100 is the verdict). */
const STAGE_START = STAGES.reduce((acc, stage, i) => [...acc, acc[i] + (stage.expect / TOTAL_EXPECT) * 99], [0]);
const TICK_MS = 100;
const LOG_KEEP = 1;
const TYPE_MS = 14;

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const pick = (list) => list[Math.floor(Math.random() * list.length)];

function moodFor(value) {
  let mood = MOODS[0][1];
  for (const [at, name] of MOODS) if (value >= at) mood = name;
  return mood;
}

/** A few real findings from a finished stage, as lines for the next one. */
function findingsLines(step, detail) {
  const items = detail?.items ?? [];
  if (step === 1) return items.slice(0, 2).map((q) => ({ kind: 'finding', text: `Looking into “${q}”` }));
  if (step === 2) return items.slice(0, 2).map((t) => ({ kind: 'finding', text: `Reading up on ${t}` }));
  if (step === 4 && detail?.count) return [{ kind: 'finding', text: `${detail.count} citations. All technically real.` }];
  return [];
}

/** The meter's next value: ease toward the current stage's start plus a creep
 * toward the next stage's start that slows as it gets close and never gets
 * there (or 100, once ready). Never goes backwards. */
function nextMeter(meter, { current, doneCount, ready }, secondsInStage) {
  if (ready) return meter + (100 - meter) * 0.45;
  const start = STAGE_START[current - 1];
  const span = STAGE_START[current] - start;
  const creep = doneCount >= current ? span : span * 0.94 * (1 - Math.exp(-secondsInStage / STAGES[current - 1].expect));
  const target = Math.min(99, Math.max(STAGE_START[Math.min(doneCount, VISIBLE_STAGES)], start + creep));
  return Math.max(meter, meter + (target - meter) * 0.16);
}

function stampFor(stage, step, detail) {
  if (detail) return stage.found(detail.count);
  return step >= 5 ? stage.found(0) : 'done';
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
 * @param {boolean} props.ready - The article is ready: hit 100% and stamp it.
 */
export function CaseBuilder({ stage, found, ready }) {
  const [clock, setClock] = useState({ now: performance.now(), meter: 0 });
  const startRef = useRef(clock.now);
  const [log, setLog] = useState(() => [{ id: 0, kind: 'flavor', text: 'Opening a case file' }]);
  const queueRef = useRef([]);
  const usedRef = useRef(new Set());
  const seenFoundRef = useRef(new Set());
  const nextIdRef = useRef(1);
  const dipRef = useRef(0);
  const sound = true; // crtAudio only plays in the CRT skins, and not when muted.
  const rootRef = useRef(null);

  // On a phone the card can open below the fold: bring it into view.
  useEffect(() => {
    rootRef.current?.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, []);

  const current = Math.max(1, Math.min(stage, VISIBLE_STAGES));
  const doneCount = Object.keys(found).filter((step) => Number(step) <= VISIBLE_STAGES).length;

  // The meter, recomputed every tick from the latest props.
  const runRef = useRef(null);
  runRef.current = { current, doneCount, ready };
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

  // Queue the real findings of each stage as it finishes, and stamp it.
  useEffect(() => {
    for (const [stepKey, detail] of Object.entries(found)) {
      const step = Number(stepKey);
      if (seenFoundRef.current.has(step)) continue;
      seenFoundRef.current.add(step);
      queueRef.current.push(...findingsLines(step, detail));
      stamp();
    }
  }, [found]);

  useEffect(() => {
    if (ready) verdict();
  }, [ready]);

  // A new log line every second or two.
  useEffect(() => {
    if (ready) return undefined;
    let timer;
    const next = () => {
      timer = setTimeout(
        () => {
          let line = queueRef.current.shift();
          if (!line && stage >= 2 && Math.random() < 0.16) {
            line = { kind: 'setback', text: pick(SETBACKS) };
            dipRef.current = 2 + Math.random() * 4;
            glitchTick();
          }
          if (!line) {
            const pool = FLAVOR[Math.max(0, Math.min(stage, VISIBLE_STAGES) - 1)];
            const fresh = pool.filter((text) => !usedRef.current.has(text));
            const text = pick(fresh.length ? fresh : pool);
            usedRef.current.add(text);
            line = { kind: 'flavor', text };
          }
          const id = nextIdRef.current++;
          setLog((lines) => [...lines, { ...line, id }].slice(-LOG_KEEP));
          next();
        },
        queueRef.current.length ? 1500 + Math.random() * 600 : 2000 + Math.random() * 1200
      );
    };
    next();
    return () => clearTimeout(timer);
  }, [stage, ready]);

  const now = clock.now;
  const shownValue = ready && clock.meter > 99.5 ? 100 : Math.max(0, clock.meter - (ready ? 0 : dipRef.current));
  const elapsed = Math.floor((now - startRef.current) / 1000);
  const clockText = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
  const segments = 20;
  const lit = Math.round((shownValue / 100) * segments);
  const mood = moodFor(shownValue);
  const stageLabel = ready ? 'Case closed' : STAGES[current - 1].label;

  const rows = useMemo(
    () =>
      STAGES.map((s, i) => {
        const step = i + 1;
        const isDone = step in found;
        const detail = found[step];
        const status = isDone ? 'done' : step === current && !ready ? 'active' : 'pending';
        return { ...s, step, status, stampText: isDone ? stampFor(s, step, detail) : null };
      }),
    [found, current, ready]
  );

  const line = log[log.length - 1];
  return (
    <div ref={rootRef} className={`case-builder${ready ? ' is-ready' : ''}`}>
      <p className="visually-hidden" role="status">
        {ready ? 'Done. Opening your article.' : `Building your case: ${stageLabel}.`}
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
        <span className="case-meter-text">
          <span className="case-meter-label">
            Odds you’re right: <strong className="case-meter-mood">{mood}</strong>
          </span>
          <span className="case-meter-bar">
            {Array.from({ length: segments }, (_, i) => (
              <span key={i} style={{ '--i': i }} className={`case-meter-seg${i < lit ? ' is-lit' : ''}${i === lit - 1 && !ready ? ' is-edge' : ''}`} />
            ))}
          </span>
        </span>
      </div>

      <p className="case-now" aria-hidden="true">
        {line && <LogLine key={line.id} line={line} sound={sound} />}
      </p>

      <ol className="case-stamps" aria-hidden="true">
        {rows.map((row) => (
          <li key={row.step} className={`case-stamp-slot is-${row.status}`} title={row.label}>
            {row.stampText && <span className="case-step-stamp">{row.stampText}</span>}
          </li>
        ))}
      </ol>

      {ready && (
        <div className="case-verdict" aria-hidden="true">
          <span>You were right</span>
        </div>
      )}
    </div>
  );
}
