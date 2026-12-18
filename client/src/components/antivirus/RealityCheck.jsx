import { useEffect, useState } from 'react';
import { alertChime, cleanChime } from '../../skins/crt/crtAudio.js';
import './realityCheck.css';

/* RealityCheck: the counterarguments, shown as alerts from a fake antivirus.
 * It deliberately looks like a different program from the site (light
 * system-window chrome, its own fonts) because it is the reader's safety
 * net, not part of the "research".
 *
 * Each section gets its own alert, at the end of that section:
 *   - It waits until the reader has had the section on screen (most of it:
 *     READING_SHARE) for about as long as it takes to skim it (SKIM_WORDS_PER_SEC, clamped to
 *     SKIM_MIN_MS..SKIM_MAX_MS).
 *   - Then it pops up only while its spot at the end of the section is on
 *     screen, so the reader sees it arrive. Alerts that come due together
 *     pop up in order, GAP_MS apart.
 *   - It arrives as a slim strip: "BS detected: <kind of error>". Clicking
 *     it opens the rest right there, under the section, so the criticism and
 *     the text it criticises can be read together: the blunt correction by a
 *     warning sign, then the explanation. Clicking again folds it back.
 *   - A section that actually checks out (verdict 'clean': people do try
 *     true claims) gets a green strip instead: "No BS detected: Checks out",
 *     opening to what holds up and why.
 *
 * Use: const rc = useRealityCheck(...), then a <SectionThreat> at the end of
 * every section. */

const PRODUCT_NAME = 'RealityCheck';

const SKIM_WORDS_PER_SEC = 6.25;
const SKIM_MIN_MS = 5000;
const SKIM_MAX_MS = 10000;
// A section only counts as being read while this share of it is on screen
// (or, for one taller than the screen, while it fills this share of the screen).
const READING_SHARE = 2 / 3;
const GAP_MS = 1200;
const TICK_MS = 250;
// The alert's spot must be this far inside the screen (px) to count as seen.
const SLOT_MARGIN = 40;

const FALLBACK_KIND = 'Suspicious Claim';
const CLEAN_KIND = 'Checks out';

function isClean(item) {
  return item?.verdict === 'clean';
}

/** The kind of error ("Cherry-Picking"). Older alerts have a longer threat
 * name instead. */
function kindOf(item) {
  return String(item?.type || item?.threat || '').trim() || FALLBACK_KIND;
}

function skimMs(section) {
  const words = (section?.textContent ?? '').split(/\s+/).filter(Boolean).length;
  return Math.min(SKIM_MAX_MS, Math.max(SKIM_MIN_MS, (words / SKIM_WORDS_PER_SEC) * 1000));
}

function CheckIcon({ size = 34 }) {
  return (
    <svg className="rc-check" viewBox="0 0 48 48" width={size} height={size} aria-hidden="true">
      <circle cx="24" cy="24" r="21" fill="#2e9e4f" stroke="#1d6b34" strokeWidth="2" />
      <path d="m14.5 24.5 6.5 6.5 12.5-13" fill="none" stroke="#fff" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ShieldIcon({ size = 16 }) {
  return (
    <svg className="rc-shield" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3z" fill="currentColor" />
      <path d="m8.5 12 2.4 2.4 4.6-4.8" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function WarningIcon({ size = 34 }) {
  return (
    <svg className="rc-warning" viewBox="0 0 48 48" width={size} height={size} aria-hidden="true">
      <path d="M24 4 2 43h44L24 4z" fill="#ffcc00" stroke="#8a6d00" strokeWidth="2" strokeLinejoin="round" />
      <rect x="21.6" y="16" width="4.8" height="15" rx="2" fill="#1a1a1a" />
      <circle cx="24" cy="36.5" r="2.8" fill="#1a1a1a" />
    </svg>
  );
}

/** Which sections' alerts have popped up. `counterarguments[i]` belongs to
 * the i-th <SectionThreat> slot inside `articleRef`. `ready` holds
 * everything back until the article has finished building itself. */
export function useRealityCheck({ articleRef, counterarguments, ready = true }) {
  const [shown, setShown] = useState([]);
  const hasThreats = Array.isArray(counterarguments) && counterarguments.some((c) => c?.blurb);
  const active = ready && hasThreats;

  useEffect(() => {
    if (!active) return undefined;
    const seenMs = new Map(); // section index -> ms its section has been on screen
    const done = new Set();
    let last = Date.now();
    let nextAllowed = 0;

    const tick = () => {
      const now = Date.now();
      const elapsed = Math.min(now - last, TICK_MS * 4);
      last = now;
      if (document.hidden) return;
      const height = window.innerHeight;
      const slots = articleRef.current?.querySelectorAll('.rc-slot') ?? [];
      let popped = false;
      for (const slot of slots) {
        const index = Number(slot.dataset.index);
        if (done.has(index) || !counterarguments[index]?.blurb) continue;
        const section = slot.closest('.article-section');
        const sectionRect = (section ?? slot).getBoundingClientRect();
        const onScreen = Math.min(sectionRect.bottom, height) - Math.max(sectionRect.top, 0);
        if (onScreen >= Math.min(sectionRect.height, height) * READING_SHARE) {
          seenMs.set(index, (seenMs.get(index) ?? 0) + elapsed);
        }
        if (popped || now < nextAllowed || (seenMs.get(index) ?? 0) < skimMs(section)) continue;
        // Skimmed: pop up, but only where the reader can watch it happen.
        const top = slot.getBoundingClientRect().top;
        if (top < SLOT_MARGIN || top > height - SLOT_MARGIN) continue;
        done.add(index);
        popped = true;
        nextAllowed = now + GAP_MS;
        setShown((list) => [...list, index]);
        if (isClean(counterarguments[index])) cleanChime();
        else alertChime();
      }
    };

    const interval = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(interval);
  }, [active, articleRef, counterarguments]);

  return { shown };
}

/** The alert for one section; goes at the end of the section. Renders an
 * empty slot (which the hook watches) until its turn comes. */
export function SectionThreat({ index, item, rc }) {
  const [open, setOpen] = useState(false);
  const visible = Boolean(item?.blurb) && rc.shown.includes(index);
  const reportId = `rc-report-${index}`;
  const clean = isClean(item);

  if (!visible) return <div className="rc-slot" data-index={index} />;

  const paragraphs = String(item.analysis ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <div className="rc-slot" data-index={index}>
      <div className="rc-scope">
        <aside
          className={`rc-alert${clean ? ' is-clean' : ''}${open ? ' is-open' : ''}`}
          aria-label={`${PRODUCT_NAME} ${clean ? 'all clear' : 'alert'}`}
        >
          <button type="button" className="rc-strip" aria-expanded={open} aria-controls={reportId} onClick={() => setOpen((o) => !o)}>
            <span className="rc-strip-badge">
              <ShieldIcon size={13} />
            </span>
            <span className="rc-strip-text">
              {clean ? (
                <>
                  No BS detected: <strong className="rc-strip-kind">{CLEAN_KIND}</strong>
                </>
              ) : (
                <>
                  BS detected: <strong className="rc-strip-kind">{kindOf(item)}</strong>
                </>
              )}
            </span>
            <span className="rc-strip-action">{open ? 'Hide' : 'Why?'}</span>
          </button>
          {open && (
            <div className="rc-report" id={reportId}>
              <div className="rc-report-head">
                {clean ? <CheckIcon size={28} /> : <WarningIcon size={28} />}
                <p className="rc-report-blurb">{item.blurb}</p>
              </div>
              {paragraphs.map((text, i) => (
                <p key={i} className="rc-report-analysis">
                  {text}
                </p>
              ))}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
