import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { alertChime } from "../../skins/crt/crtAudio.js";
import "./realityCheck.css";

/* RealityCheck: the counterarguments, shown as alerts from a fake antivirus.
 * It deliberately looks like a different program from the site (light
 * system-window chrome, its own fonts) because it is the reader's safety
 * net, not part of the "research".
 *
 * Each section gets its own alert, snapped to the end of that section:
 *   - Nothing for FIRST_DELAY_MS after the article is ready and the
 *     counterarguments have arrived.
 *   - A section's alert pops up once the end of the section (its slot) has
 *     been on screen, above SLOT_LINE, for DWELL_MS. Slots the reader has
 *     already scrolled past count too, so scrolling back finds them there.
 *   - Alerts that come due together pop up in order, GAP_MS apart.
 *   - An alert stays where it is. Its minimise button folds it down to its
 *     title bar; clicking the alert opens the full threat report.
 *
 * Use: const rc = useRealityCheck(...); a <SectionThreat> at the end of
 * every section, and one <ThreatReport> for the article. */

const PRODUCT_NAME = "RealityCheck";

const FIRST_DELAY_MS = 4000;
const DWELL_MS = 2000;
const SLOT_LINE = 0.85;
const GAP_MS = 1200;
const TICK_MS = 250;

const SEVERITIES = ["low", "medium", "high", "critical"];
const FALLBACK_THREAT = "Suspicious claim";

function severityOf(item) {
  const value = String(item?.severity ?? "")
    .toLowerCase()
    .trim();
  return SEVERITIES.includes(value) ? value : "high";
}

function threatOf(item) {
  const value = String(item?.threat ?? "").trim();
  return value || FALLBACK_THREAT;
}

function ShieldIcon({ size = 16 }) {
  return (
    <svg
      className="rc-shield"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <path
        d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3z"
        fill="currentColor"
      />
      <path
        d="m8.5 12 2.4 2.4 4.6-4.8"
        fill="none"
        stroke="#fff"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function WarningIcon({ size = 34 }) {
  return (
    <svg
      className="rc-warning"
      viewBox="0 0 48 48"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <path
        d="M24 4 2 43h44L24 4z"
        fill="#ffcc00"
        stroke="#8a6d00"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <rect x="21.6" y="16" width="4.8" height="15" rx="2" fill="#1a1a1a" />
      <circle cx="24" cy="36.5" r="2.8" fill="#1a1a1a" />
    </svg>
  );
}

/** Which sections' alerts are showing, in the order they popped up, and
 * which one's report is open. `counterarguments[i]` belongs to the i-th
 * <SectionThreat> slot inside `articleRef`. `ready` holds everything back
 * until the article has finished building itself on screen. */
export function useRealityCheck({
  articleRef,
  counterarguments,
  ready = true,
}) {
  const [shown, setShown] = useState([]);
  const [reportIndex, setReportIndex] = useState(null);
  const hasThreats =
    Array.isArray(counterarguments) && counterarguments.some((c) => c?.blurb);
  const active = ready && hasThreats;

  useEffect(() => {
    if (!active) return undefined;
    const startedAt = Date.now();
    const dueSince = new Map();
    const done = new Set();
    let nextAllowed = 0;

    const tick = () => {
      const now = Date.now();
      if (
        now - startedAt < FIRST_DELAY_MS ||
        document.hidden ||
        now < nextAllowed
      )
        return;
      const line = window.innerHeight * SLOT_LINE;
      const slots = articleRef.current?.querySelectorAll(".rc-slot") ?? [];
      for (const slot of slots) {
        const index = Number(slot.dataset.index);
        if (done.has(index) || !counterarguments[index]?.blurb) continue;
        const rect = slot.getBoundingClientRect();
        if (rect.top >= line) {
          dueSince.delete(index);
          continue;
        }
        if (!dueSince.has(index)) dueSince.set(index, now);
        if (now - dueSince.get(index) < DWELL_MS) continue;
        // Its turn: pop it up, then wait GAP_MS before the next one.
        done.add(index);
        nextAllowed = now + GAP_MS;
        setShown((list) => [...list, index]);
        if (rect.bottom > 0 && rect.top < window.innerHeight) alertChime();
        break;
      }
    };

    const interval = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(interval);
  }, [active, articleRef, counterarguments]);

  return {
    shown,
    reportIndex,
    openReport: setReportIndex,
    closeReport: useCallback(() => setReportIndex(null), []),
  };
}

/** The alert for one section; goes at the end of the section. Renders an
 * empty slot (which the hook watches) until its turn comes. */
export function SectionThreat({ index, item, rc }) {
  const [minimised, setMinimised] = useState(false);
  const visible = Boolean(item?.blurb) && rc.shown.includes(index);

  return (
    <div className="rc-slot" data-index={index}>
      {visible && (
        <div className="rc-scope">
          <aside
            className={`rc-window rc-alert${minimised ? " is-minimised" : ""}`}
            aria-label={`${PRODUCT_NAME} alert`}
          >
            <div className="rc-titlebar">
              <ShieldIcon />
              <span className="rc-title">
                {PRODUCT_NAME} Antivirus{minimised ? `: ${threatOf(item)}` : ""}
              </span>
              <button
                type="button"
                className="rc-close"
                aria-label={minimised ? "Expand alert" : "Minimise alert"}
                aria-expanded={!minimised}
                onClick={() => setMinimised((m) => !m)}
              >
                {minimised ? "+" : "–"}
              </button>
            </div>
            {!minimised && (
              <button
                type="button"
                className="rc-alert-body"
                onClick={() => rc.openReport(index)}
              >
                <WarningIcon size={30} />
                <span className="rc-alert-text">
                  <span className="rc-alert-kicker">
                    Threat detected: <strong>{threatOf(item)}</strong>
                  </span>
                  <span className="rc-alert-blurb">{item.blurb}</span>
                  <span className="rc-alert-cta">
                    Click for the full report ›
                  </span>
                </span>
              </button>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

/** The full threat report for whichever alert was clicked, with Prev/Next
 * through every alert that has popped up so far (in article order). */
export function ThreatReport({ rc, counterarguments, headings = [] }) {
  const closeRef = useRef(null);
  const open = rc.reportIndex !== null;
  const order = [...rc.shown].sort((a, b) => a - b);
  const position = order.indexOf(rc.reportIndex);
  const { closeReport, openReport } = rc;

  const step = (delta) => {
    const next = order[position + delta];
    if (next !== undefined) openReport(next);
  };
  const stepRef = useRef(step);
  useEffect(() => {
    stepRef.current = step;
  });

  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key === "Escape") closeReport();
      if (event.key === "ArrowLeft") stepRef.current(-1);
      if (event.key === "ArrowRight") stepRef.current(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeReport]);

  const item = open ? counterarguments?.[rc.reportIndex] : null;
  if (!item || typeof document === "undefined") return null;

  const severity = severityOf(item);
  const heading = headings[rc.reportIndex];
  const paragraphs = String(item.analysis ?? "")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  return createPortal(
    <div id="realitycheck" className="rc-scope">
      <div
        className="rc-backdrop"
        onMouseDown={(event) =>
          event.target === event.currentTarget && closeReport()
        }
      >
        <div
          className="rc-window rc-report"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rc-report-blurb"
        >
          <div className="rc-titlebar">
            <ShieldIcon />
            <span className="rc-title">
              {PRODUCT_NAME} Antivirus: threat report
            </span>
            <button
              type="button"
              className="rc-close"
              aria-label="Close report"
              onClick={closeReport}
            >
              ×
            </button>
          </div>
          <div className="rc-report-body">
            <div className="rc-report-head">
              <WarningIcon size={44} />
              <dl className="rc-report-facts">
                <dt>Threat</dt>
                <dd>{threatOf(item)}</dd>
                <dt>Severity</dt>
                <dd>
                  <span className={`rc-severity rc-severity-${severity}`}>
                    {severity}
                  </span>
                </dd>
                {heading && (
                  <>
                    <dt>Found in</dt>
                    <dd className="rc-found-in">“{heading}”</dd>
                  </>
                )}
              </dl>
            </div>
            <p className="rc-report-blurb" id="rc-report-blurb">
              {item.blurb}
            </p>
            {paragraphs.map((text, i) => (
              <p key={i} className="rc-report-analysis">
                {text}
              </p>
            ))}
          </div>
          <div className="rc-report-footer">
            {order.length > 1 ? (
              <div className="rc-pager">
                <button
                  type="button"
                  className="rc-btn"
                  disabled={position <= 0}
                  onClick={() => step(-1)}
                >
                  ‹ Prev
                </button>
                <span className="rc-pager-count">
                  {position + 1} of {order.length}
                </span>
                <button
                  type="button"
                  className="rc-btn"
                  disabled={position >= order.length - 1}
                  onClick={() => step(1)}
                >
                  Next ›
                </button>
              </div>
            ) : (
              <span />
            )}
            <button
              type="button"
              className="rc-btn rc-btn-primary"
              ref={closeRef}
              onClick={closeReport}
            >
              OK, fair
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
