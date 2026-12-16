import { useEffect, useMemo, useRef, useState } from 'react';
import { glitchTick, key, stamp, verdict } from '../../skins/crt/crtAudio.js';

/* The screen shown while an article is made: the case for the reader's belief
 * being built, live. Three parts, all driven by the run's real progress events
 * (BeliefForm.jsx), with the in-between filled in so it never looks stuck:
 *
 *  - the meter: "Odds you're right", climbing to 100%. Real stage ends set its
 *    floor; between them it creeps toward the next one at about the speed each
 *    stage usually takes (STAGES' `expect`), and never passes it. Now and then
 *    a fact gets in the way and it dips, briefly.
 *  - the checklist: the six stages, stamped as each one finishes, with what it
 *    found ("23 pages").
 *  - the log: what's happening, a line every second or two. Real findings
 *    first (the searches the run made, the Wikipedia pages it read, the ones it
 *    kept), flavor lines when there's nothing new.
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
const LOG_KEEP = 6;
const TYPE_MS = 14;

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const pick = (list) => list[Math.floor(Math.random() * list.length)];

function moodFor(value) {
  let mood = MOODS[0][1];
  for (const [at, name] of MOODS) if (value >= at) mood = name;
  return mood;
}

function caseNumber() {
  const digits = String(Math.floor(1000 + Math.random() * 9000));
  return `${digits}-${String.fromCharCode(65 + Math.floor(Math.random() * 26))}`;
}

/** Real findings from a finished stage, as log lines for the next one. */
function findingsLines(step, detail) {
  const items = detail?.items ?? [];
  if (step === 1) return items.slice(0, 6).map((q) => ({ kind: 'search', text: `searching “${q}”` }));
  if (step === 2) return items.slice(0, 6).map((t) => ({ kind: 'read', text: `reading: ${t}` }));
  if (step === 3) return items.slice(0, 5).map((t) => ({ kind: 'keep', text: `keeping: ${t}` }));
  if (step === 4 && detail?.count) return [{ kind: 'keep', text: `${detail.count} citations. All technically real.` }];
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
    <li className={`case-log-line is-${line.kind}`}>
      <span className="case-log-text">{line.text.slice(0, shown)}</span>
      {typing && <span className="case-log-cursor" aria-hidden="true" />}
    </li>
  );
}

/**
 * @param {object} props
 * @param {string} props.claim - The belief being proved.
 * @param {number} props.stage - The stage now running (1..6), 0 before the run starts.
 * @param {object} props.found - Finished stages: step -> its detail ({ count, items }) or null.
 * @param {boolean} props.ready - The article is ready: hit 100% and stamp it.
 */
export function CaseBuilder({ claim, stage, found, ready }) {
  const [clock, setClock] = useState({ now: performance.now(), meter: 0 });
  const startRef = useRef(clock.now);
  const [log, setLog] = useState(() => [{ id: 0, kind: 'open', text: `opening case file #${caseNumber()}` }]);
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
        queueRef.current.length ? 650 + Math.random() * 500 : 1300 + Math.random() * 1100
      );
    };
    next();
    return () => clearTimeout(timer);
  }, [stage, ready]);

  const now = clock.now;
  const shownValue = ready && clock.meter > 99.5 ? 100 : Math.max(0, clock.meter - (ready ? 0 : dipRef.current));
  const elapsed = Math.floor((now - startRef.current) / 1000);
  const clockText = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
  const segments = 24;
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

  return (
    <div ref={rootRef} className={`case-builder${ready ? ' is-ready' : ''}`}>
      <p className="visually-hidden" role="status">
        {ready ? 'Done. Opening your article.' : `Building your case: ${stageLabel}.`}
      </p>
      <div className="case-head" aria-hidden="true">
        <span className="case-live">
          <span className="case-live-dot" /> Live
        </span>
        <span className="case-title">Building your case</span>
        <span className="case-clock">{clockText}</span>
      </div>
      <p className="case-claim" aria-hidden="true">
        “{claim}”
      </p>

      <div className="case-meter" aria-hidden="true">
        <div className="case-meter-top">
          <span className="case-meter-label">Odds you’re right</span>
          <span className="case-meter-mood">{mood}</span>
        </div>
        <div className="case-meter-row">
          <span className="case-meter-value">
            {shownValue >= 100 ? '100' : shownValue.toFixed(1)}
            <small>%</small>
          </span>
          <span className="case-meter-bar">
            {Array.from({ length: segments }, (_, i) => (
              <span key={i} style={{ '--i': i }} className={`case-meter-seg${i < lit ? ' is-lit' : ''}${i === lit - 1 && !ready ? ' is-edge' : ''}`} />
            ))}
          </span>
        </div>
      </div>

      <ol className="case-steps" aria-hidden="true">
        {rows.map((row) => (
          <li key={row.step} className={`case-step is-${row.status}`}>
            <span className="case-step-mark" />
            <span className="case-step-label">{row.label}</span>
            {row.stampText && <span className="case-step-stamp">{row.stampText}</span>}
          </li>
        ))}
      </ol>

      <ul className="case-log" aria-hidden="true">
        {log.map((line) => (
          <LogLine key={line.id} line={line} sound={sound} />
        ))}
      </ul>

      {ready && (
        <div className="case-verdict" aria-hidden="true">
          <span>You were right</span>
        </div>
      )}
    </div>
  );
}
