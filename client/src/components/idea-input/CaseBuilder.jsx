import { useEffect, useRef, useState } from 'react';
import { key, stamp, verdict } from '../../skins/crt/crtAudio.js';
import { ScrambleText } from '../ui/ScrambleText.jsx';

/* The card shown while an article is made: the case for the reader's belief
 * being built, live. Kept small and calm, driven by the run's real progress
 * events (BeliefForm.jsx) but paced by the card itself:
 *
 *  - the meter: a % and a bar, climbing to 100%. It moves quickest at the
 *    start, so the reader feels progress straight away.
 *  - one line per step, added as each starts: a line of flavor for the step
 *    (one, picked from a bank), typed out. When the step is done the line
 *    settles on the step's name and gets stamped with what it found
 *    ("23 pages"), and the next line starts.
 *
 * Pacing: the real stages take very different times (writing is slow,
 * Wikipedia is quick), so the card doesn't show them as they happen. It
 * estimates how long the whole run will take (from how far the real run has
 * got, and how long that took) and shares that out evenly between the steps,
 * the first a little quicker (SHOW_WEIGHT). A step is stamped once its time
 * is up and its real result is in (the write-up shows no result, so it can go
 * on time). When the article is ready, any steps left are stamped quickly,
 * the card gets stamped "you were right", and onVerdict tells BeliefForm to
 * open the article VERDICT_MS later. */

/** How long the "you were right" stamp shows before the article opens. */
export const VERDICT_MS = 1100;

/** Step 7 (counterarguments) runs after the article is already shown. */
export const VISIBLE_STAGES = 6;

/** The run's steps, in order: the six real stages, then "Finalizing", which
 * is done when the article is ready (and takes up any wait, rather than a
 * step that says what it's doing). `found(n)`: the stamp once it's done.
 * `needsResult`: its stamp shows what it found, so it waits for the real
 * result; the others are stamped on schedule. `real`: how long the real
 * stage takes, in seconds (the median of live runs, December 2026). */
const STAGES = [
  { label: 'Find the angle', needsResult: true, real: 4.5, found: (n) => (n ? `${n} angles` : 'locked in') },
  { label: 'Raid Wikipedia', needsResult: true, real: 3.5, found: (n) => `${n} pages` },
  { label: 'Toss what doesn’t fit', needsResult: true, real: 0.1, found: (n) => `kept ${n}` },
  { label: 'Pull quotes out of context', needsResult: true, real: 2.6, found: (n) => `${n} quotes` },
  // Stamped on schedule. Only the start of the writing: the article opens
  // with its headline, photo and intro, and the rest is written meanwhile.
  { label: 'Write it up', needsResult: false, real: 3.3, found: () => 'drafted' },
  { label: 'Find a scary photo', needsResult: false, real: 2.4, found: () => 'got one' },
  // Saving it and the trip here.
  { label: 'Finalize', whenReady: true, real: 0.8, found: () => 'ready' },
];
const STEPS = STAGES.length;

/** Each step's line, one picked per run: [while it runs, what it got once
 * it's done]. The done line sits beside the step's stamp, so it's short and
 * reads as the result the stamp counts. Running lines are under ~28
 * characters, for a phone. */
const FLAVOR = [
  // Find the angle (stamp: "3 angles")
  [
    ['Doing my own research', 'Truth uncovered'],
    ['Starting from the conclusion', 'Conclusion confirmed'],
    ['Connecting the dots', 'Pattern detected'],
    ['Trusting my gut', 'Gut says yes'],
    ['Just asking questions', 'Suspicions confirmed'],
    ['Picking a side first', 'Narrative chosen'],
  ],
  // Raid Wikipedia (stamp: "23 pages")
  [
    ['Opening forty tabs', 'Tabs hoarded'],
    ['Skipping to “Controversy”', 'Dirt located'],
    ['Reading the talk page drama', 'Drama archived'],
    ['Going down the rabbit hole', 'Rabbit hole mapped'],
    ['Ctrl+F-ing for “scandal”', 'Scandals indexed'],
  ],
  // Toss what doesn't fit (stamp: "kept 7")
  [
    ['Tossing the inconvenient bits', 'Evidence curated'],
    ['Picking the ripest cherries', 'Harvest complete'],
    ['Keeping what sounds bad', 'Only bad news left'],
    ['Deleting the nuance', 'Facts streamlined'],
    ['Ignoring the boring parts', 'All killer, no filler'],
  ],
  // Pull quotes out of context (stamp: "12 quotes")
  [
    ['Cropping the quotes', 'Context removed'],
    ['Quoting the scary half', 'Receipts secured'],
    ['Underlining “allegedly”', 'Words put in mouths'],
    ['Hunting for gotchas', 'Gotchas acquired'],
    ['Losing the context', 'Quotes weaponized'],
  ],
  // Write it up (stamp: "drafted")
  [
    ['Typing in ALL CAPS', 'Caps lock: stuck'],
    ['Adding the word BOMBSHELL', 'Bombshell armed'],
    ['Adding “experts say”', 'Experts invented'],
    ['Writing for your uncle', 'Uncle-approved'],
    ['Asking what THEY are hiding', 'Cover-up exposed'],
  ],
  // Find a scary photo (stamp: "got one")
  [
    ['Zooming. Enhancing.', 'Grain maximized'],
    ['Finding a grainy photo', 'Smoking gun found'],
    ['Circling things in red', 'Suspect circled'],
    ['Adding a sinister arrow', 'Arrow deployed'],
    ['Making it black and white', 'Now looks sinister'],
  ],
  // Finalize (stamp: "ready")
  [['Finalizing', 'Finalized']],
];

/** The share of the run each step gets on screen, and of the meter: even.
 * The last step's meter creeps slowly (LAST_CREEP) so it doesn't sit at 99%. */
const SHOW_WEIGHT = STAGES.map(() => 1);
const METER_WEIGHT = STAGES.map(() => 1);
const LAST_CREEP = 1.6;
/** Before the real run says otherwise, it's taken to last this long: live
 * runs open in about 17s, plus the trip here. A reroll takes longer: its
 * article is shown only once it's whole (`totalMs`).
 * Tests can shorten it with window.__imrightCaseTotalMs. */
const PRIOR_TOTAL_MS = 17_500;
export const REROLL_TOTAL_MS = 38_000;
/** A step shows for at least this share of the run, even if it was waiting. */
const MIN_STEP_SHARE = 0.04;
/** Once the article is ready, the steps left are stamped this far apart. */
const RUSH_MS = 320;
const TICK_MS = 100;
/** A step's stamp lands this long after its line starts turning into its name. */
const STAMP_DELAY_MS = 300;

const priorTotal = (totalMs) => (typeof window !== 'undefined' && window.__imrightCaseTotalMs) || totalMs;
const cumulative = (weights) => weights.reduce((acc, w) => [...acc, acc[acc.length - 1] + w], [0]);
const SHOW_AT = cumulative(SHOW_WEIGHT).map((w, _, all) => w / all[all.length - 1]);
const METER_AT = cumulative(METER_WEIGHT).map((w, _, all) => (w / all[all.length - 1]) * 99);
const REAL_AT = cumulative(STAGES.map((s) => s.real)).map((w, _, all) => w / all[all.length - 1]);

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const pick = (list) => list[Math.floor(Math.random() * list.length)];
/** The same "random" pick for the same seed, so a card shown again has the same lines. */
const pickSeeded = (list, seed, i) => list[Math.floor(Math.abs(Math.sin(seed * (i + 1.7)) * 10_000)) % list.length];

/** How many steps a card opening part-way through a run shows as already
 * stamped (no animation): those whose time had come by now. */
function restoredSteps({ start, doneAt, stage, found, ready, now, totalMs }) {
  const elapsed = now - start;
  if (elapsed < 1500) return 0;
  const total = estimateTotal(doneAt, stage, elapsed, totalMs);
  let done = 0;
  for (let step = 1; step <= STEPS; step += 1) {
    const spec = STAGES[step - 1];
    if (spec.whenReady || (spec.needsResult && !(step in found))) break;
    if (!ready && start + total * SHOW_AT[step] > now) break;
    done = step;
  }
  return done;
}

/** How long the whole run will take (ms), from the real stages done so far
 * (`doneAt`: step -> ms after the start it finished) and the one running. */
function estimateTotal(doneAt, runningStage, elapsed, totalMs) {
  let estimate = priorTotal(totalMs);
  const done = Object.keys(doneAt).map(Number).filter((step) => step <= VISIBLE_STAGES);
  if (done.length) {
    const last = Math.max(...done);
    const fromReal = doneAt[last] / REAL_AT[last];
    const trust = Math.min(1, REAL_AT[last] + 0.35);
    estimate = estimate * (1 - trust) + fromReal * trust;
  }
  // A stage running long means the whole run will too.
  const running = Math.min(Math.max(runningStage, 1), VISIBLE_STAGES);
  return Math.max(estimate, elapsed / REAL_AT[running]);
}

/** The meter's next value: ease toward the current step's start plus a creep
 * toward the next step's start that slows as it gets close and never gets
 * there (or 100, at the verdict). Never goes backwards. */
function nextMeter(meter, { current, doneCount, verdict, stepMs }, msInStep) {
  if (verdict) return meter + (100 - meter) * 0.45;
  const start = METER_AT[current - 1];
  const span = METER_AT[current] - start;
  const tau = stepMs * (current === STEPS ? LAST_CREEP : 0.55);
  const creep = doneCount >= current ? span : span * 0.94 * (1 - Math.exp(-msInStep / tau));
  const target = Math.min(99, Math.max(METER_AT[Math.min(doneCount, STEPS)], start + creep));
  return Math.max(meter, meter + (target - meter) * 0.18);
}

function stampFor(stage, detail) {
  if (detail?.count) return stage.found(detail.count);
  const blank = stage.found(0);
  return blank.startsWith('0') ? 'done' : blank;
}

/** A running step's line: types out with a glitchy tail, then its dots
 * tick over while it waits. */
function FlavorLine({ text, sound }) {
  const [typed, setTyped] = useState(false);
  return (
    <span className="case-now-line">
      <ScrambleText
        text={text}
        stepMs={22}
        scrambleMinMs={50}
        scrambleMaxMs={140}
        onTick={sound ? key : undefined}
        onDone={() => setTyped(true)}
      />
      {/* While it types, the glitching letters lead the way (no cursor:
          the letters still to come keep their space, so it would sit at the
          far end). */}
      {typed && (
        <span className="case-dots" aria-hidden="true">
          <span>.</span>
          <span>.</span>
          <span>.</span>
        </span>
      )}
    </span>
  );
}

/** A finished step's line: glitches over into the step's name. */
function DoneLine({ label, animate }) {
  if (!animate) return label;
  return <ScrambleText text={label} stepMs={10} scrambleMinMs={40} scrambleMaxMs={110} />;
}

/**
 * @param {object} props
 * @param {number} props.stage - The stage now running (1..6), 0 before the run starts.
 * @param {object} props.found - Finished stages: step -> its detail ({ count, items }) or null.
 * @param {boolean} props.ready - The article is ready: stamp what's left, then the verdict.
 * @param {function} [props.onVerdict] - Called once the verdict is stamped.
 * @param {string} [props.failed] - The run failed: why. The card stops and says so.
 * @param {function} [props.onRetry] - "Try again", once it failed.
 * @param {number} [props.startedAt] - When the run started (Date.now()), for a card shown part-way
 *   through it (back on the page that started it): it opens where the run is.
 * @param {object} [props.foundAt] - With startedAt: finished stages -> ms after the start.
 * @param {number} [props.seed] - Picks the lines, so the card shown again has the same ones.
 * @param {number} [props.totalMs] - How long the whole run usually takes.
 */
export function CaseBuilder({ stage, found, ready, onVerdict, failed = null, onRetry, startedAt = null, foundAt = null, seed = null, totalMs = PRIOR_TOTAL_MS }) {
  const [opened] = useState(() => {
    const now = performance.now();
    const start = startedAt ? now - Math.max(0, Date.now() - startedAt) : now;
    const doneAt = { ...(foundAt ?? {}) };
    const done = startedAt ? restoredSteps({ start, doneAt, stage, found, ready, now, totalMs }) : 0;
    return { now, start, doneAt, done };
  });
  const [clock, setClock] = useState({ now: opened.now, meter: opened.done ? METER_AT[opened.done] : 0 });
  const startRef = useRef(opened.start);
  // The card's own pace: how many steps it has stamped, and when the last was.
  // `stamps`: each stamped step's stamp text, fixed when it was stamped.
  const [shown, setShown] = useState(() => ({
    done: opened.done,
    at: opened.now,
    stamps: STAGES.slice(0, opened.done).map((spec, i) => stampFor(spec, found[i + 1])),
  }));
  const restored = opened.done; // stamped before the card opened: shown without animation
  const [verdictShown, setVerdictShown] = useState(false);
  const [flavors] = useState(() => FLAVOR.map((list, i) => (seed == null ? pick(list) : pickSeeded(list, seed, i))));
  const doneAtRef = useRef(opened.doneAt); // real step -> ms after the start it finished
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

  // When each real stage finished.
  useEffect(() => {
    const t = performance.now() - startRef.current;
    for (const step of Object.keys(found)) {
      if (!(step in doneAtRef.current)) doneAtRef.current[step] = t;
    }
  }, [found]);

  const current = Math.min(shown.done + 1, STEPS);
  const allStamped = shown.done >= STEPS;

  // Every tick: stamp the next step if it's due, and move the meter.
  const liveRef = useRef(null);
  liveRef.current = { stage, found, ready, shown, current, verdict: verdictShown, failed };
  const stepStartRef = useRef({ step: 1, at: clock.now });
  useEffect(() => {
    const id = setInterval(() => {
      const t = performance.now();
      const live = liveRef.current;
      if (live.failed) return;
      const elapsed = t - startRef.current;
      const total = estimateTotal(doneAtRef.current, live.stage, elapsed, totalMs);

      const step = live.shown.done + 1;
      if (step <= STEPS) {
        const spec = STAGES[step - 1];
        const hasResult = step in live.found;
        let due = Infinity;
        if (live.ready) due = live.shown.at + (live.shown.done ? RUSH_MS : 0);
        else if (!spec.whenReady && (hasResult || !spec.needsResult)) {
          due = Math.max(startRef.current + total * SHOW_AT[step], live.shown.at + total * MIN_STEP_SHARE);
          // But never much later than its real result came in (two steps'
          // time), or a slow stage after it (which stretches the estimate)
          // would hold it back.
          if (hasResult) {
            const share = (SHOW_AT[step] - SHOW_AT[step - 1]) * priorTotal(totalMs);
            due = Math.min(due, Math.max(startRef.current + doneAtRef.current[step] + share * 2, live.shown.at + share * 0.3));
          }
          if (reducedMotion()) due = 0;
        }
        if (t >= due) {
          const text = stampFor(spec, live.found[step]);
          setShown((prev) => ({ done: step, at: t, stamps: [...prev.stamps, text] }));
          // The stamp lands once the line has glitched over (see .case-step-stamp).
          setTimeout(() => stamp(), reducedMotion() ? 0 : STAMP_DELAY_MS);
        }
      }

      if (stepStartRef.current.step !== live.current) stepStartRef.current = { step: live.current, at: t };
      const stepMs = total * (SHOW_AT[live.current] - SHOW_AT[live.current - 1]);
      const run = { current: live.current, doneCount: live.shown.done, verdict: live.verdict, stepMs };
      setClock((prev) => ({ now: t, meter: nextMeter(prev.meter, run, t - stepStartRef.current.at) }));
    }, TICK_MS);
    return () => clearInterval(id);
  }, []);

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

  const shownValue = verdictShown && clock.meter > 99.5 ? 100 : clock.meter;
  const elapsed = Math.floor((clock.now - startRef.current) / 1000);
  const clockText = `${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
  const segments = 20;
  const lit = Math.round((shownValue / 100) * segments);
  const stageLabel = verdictShown ? 'Case closed' : STAGES[current - 1].label;
  const rows = STAGES.slice(0, allStamped ? STEPS : shown.done + 1);

  return (
    <div ref={rootRef} className={`case-builder${verdictShown ? ' is-ready' : ''}${failed ? ' is-failed' : ''}`}>
      <p className="visually-hidden" role="status">
        {failed ? `Failed: ${failed}` : verdictShown ? 'Done. Opening your article.' : `Building your case: ${stageLabel}.`}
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
        {rows.map((row, i) => {
          const step = i + 1;
          const isDone = step <= shown.done;
          return (
            <li key={step} className={`case-step ${isDone ? 'is-done' : 'is-active case-now'}${step <= restored ? ' is-restored' : ''}`}>
              <span className="case-step-text">
                {isDone ? (
                  <DoneLine label={flavors[i][1]} animate={step > restored && !reducedMotion()} />
                ) : (
                  <FlavorLine text={flavors[i][0]} sound={sound} />
                )}
              </span>
              {isDone && <span className="case-step-stamp">{shown.stamps[i]}</span>}
            </li>
          );
        })}
      </ol>

      {failed && (
        <div className="case-verdict case-failed" role="alert">
          <span className="case-failed-stamp" aria-hidden="true">
            Case dismissed
          </span>
          <p className="case-failed-reason">{failed}</p>
          {onRetry && (
            <button type="button" className="button-primary case-failed-retry" onClick={onRetry}>
              Try again
            </button>
          )}
        </div>
      )}

      {verdictShown && !failed && (
        <div className="case-verdict" aria-hidden="true">
          <span>You were right</span>
        </div>
      )}
    </div>
  );
}
