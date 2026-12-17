import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CaseBuilder, VERDICT_MS, VISIBLE_STAGES } from './CaseBuilder.jsx';
import { useAnimatedPlaceholder } from './useAnimatedPlaceholder.js';
import { backspaceDown, backspaceUp, key as keystrokeSound } from '../../skins/crt/crtAudio.js';

/** A dropped connection, in words (browsers say "Load failed", "Failed to fetch"...). */
const CONNECTION_LOST = 'Lost the connection. Check your signal and try again.';
const START_RETRIES = 2;
const STREAM_RETRIES = 3;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** POST /api/run, tried again (after 1s, then 2s) if the request never got
 * an answer at all: a network blip, or the server switching over in a
 * deploy. An answer that's an error is not retried. Every try carries the
 * same requestId, so a try that did get through but lost its answer isn't
 * started twice: the server hands back the run it already started. */
async function startRun(claim) {
  const requestId = crypto.randomUUID();
  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetch('/api/run', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ claim, requestId }),
      });
    } catch {
      if (attempt >= START_RETRIES) throw new Error(CONNECTION_LOST);
      await wait(1000 * (attempt + 1));
      continue;
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body?.error || `Request failed (${response.status})`);
    }
    return (await response.json()).runId;
  }
}

/** Port of index.html's belief-form submit flow: POST /api/run, then an SSE
 * stream of progress until `ready`. The one deliberate behavior change from
 * before this feature: on `ready`, this navigates client-side (React
 * Router's navigate) instead of a hard `window.location.href` redirect —
 * an SPA-appropriate improvement, not a regression (see the plan). */
export function BeliefForm({ holdExamples = false }) {
  const [claim, setClaim] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  // The run as the progress screen (CaseBuilder) shows it: the stage running,
  // what each finished stage found, and whether the article is ready.
  const [run, setRun] = useState(null);
  const [error, setError] = useState(null);
  const eventSourceRef = useRef(null);
  const formRef = useRef(null);
  const placeholderOverlayRef = useRef(null);
  const navigate = useNavigate();

  // The box is idle (showing the example beliefs, and a cursor between them)
  // until it's focused, typed in or submitted.
  const idle = !(isFocused || claim !== '' || isSubmitting);
  const backspaceHeldRef = useRef(false);

  // The same key sounds the example beliefs make, for what the reader types,
  // in skins with the CRT sound (no-ops elsewhere). A real Backspace key plays
  // its own down/up from the key events; deleting without one (a phone's
  // keyboard, cut) plays both here.
  function typingSound(before, after) {
    if (after.length > before.length) {
      if (after.slice(-1) !== ' ') keystrokeSound();
    } else if (after.length < before.length && !backspaceHeldRef.current) {
      backspaceDown();
      setTimeout(backspaceUp, 70);
    }
  }

  useAnimatedPlaceholder(placeholderOverlayRef, isFocused || claim !== '' || isSubmitting, holdExamples);

  const articleUrlRef = useRef(null);
  const fallbackTimerRef = useRef(null);
  useEffect(() => () => clearTimeout(fallbackTimerRef.current), []);
  // justGenerated tells the article page to wait for the counterarguments (RealityCheck's alerts).
  function openArticle(delay) {
    const url = articleUrlRef.current;
    if (!url) return;
    articleUrlRef.current = null;
    clearTimeout(fallbackTimerRef.current);
    setTimeout(() => navigate(url, { state: { justGenerated: true } }), delay);
  }

  function handleStreamEvent(event) {
    if (event.type === 'progress') {
      if (event.step > VISIBLE_STAGES) return;
      setRun((prev) => prev && { ...prev, stage: event.step });
    } else if (event.type === 'stepComplete') {
      if (event.step > VISIBLE_STAGES) return;
      setRun((prev) => prev && { ...prev, found: { ...prev.found, [event.step]: event.detail ?? null } });
    } else if (event.type === 'ready') {
      setRun((prev) => prev && { ...prev, ready: true });
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
      // The case card stamps what's left and then "you were right"
      // (openArticle, via its onVerdict), then the article opens. In case
      // that never comes, it opens anyway after a while.
      articleUrlRef.current = event.url;
      fallbackTimerRef.current = setTimeout(() => openArticle(0), 8000);
    } else if (event.type === 'error') {
      // Close deliberately, same as the 'ready' branch: the server ends this
      // SSE response shortly after any terminal event (see serve-site.js's
      // startPipelineRun), and leaving eventSourceRef set lets that routine
      // close reach the onerror handler below, which would silently
      // overwrite this specific, useful failure reason with a generic
      // "lost connection" message.
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
      setError(event.message || 'Pipeline failed.');
      setIsSubmitting(false);
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const trimmed = claim.trim();
    if (!trimmed) return;

    setError(null);
    setIsSubmitting(true);
    setRun({ id: Date.now(), stage: 0, found: {}, ready: false });

    let runId;
    try {
      runId = await startRun(trimmed);
    } catch (startError) {
      setError(startError.message || 'Could not start the pipeline.');
      setIsSubmitting(false);
      return;
    }
    listen(runId, 0);
  }

  /** Follows the run's progress. A dropped stream is reopened a few times
   * (the server picks the run back up, or replays its end if it finished in
   * the meantime) before giving up. */
  function listen(runId, startRetries) {
    let retries = startRetries;
    eventSourceRef.current?.close();
    const eventSource = new EventSource(`/api/stream/${runId}`);
    // Any message means the connection is good again: retries start over.
    let healthy = false;
    eventSourceRef.current = eventSource;
    eventSource.onmessage = (messageEvent) => {
      if (!healthy) {
        healthy = true;
        retries = 0;
      }
      try {
        handleStreamEvent(JSON.parse(messageEvent.data));
      } catch (parseError) {
        console.error('Bad SSE payload', parseError);
      }
    };
    // EventSource auto-reconnects on its own after any drop — including a
    // server restart mid-run, which orphans this runId (server-side run
    // state is in-process memory, gone after a restart/deploy). Left alone,
    // that means silently retrying against a 404 forever with the UI frozen
    // on whatever step it last showed, which looks exactly like a hang. Stop
    // it here and tell the user, instead of retrying blind: there's nothing
    // for a reconnect to recover into once the run is gone server-side.
    eventSource.onerror = () => {
      if (eventSourceRef.current !== eventSource) return; // already closed intentionally (ready/done)
      eventSource.close();
      eventSourceRef.current = null;
      if (retries < STREAM_RETRIES) {
        setTimeout(() => {
          if (!eventSourceRef.current) listen(runId, retries + 1);
        }, 1500 * (retries + 1));
        return;
      }
      setError(CONNECTION_LOST);
      setIsSubmitting(false);
    };
  }

  return (
    <div className="belief-form-wrapper">
      <form className="belief-form" ref={formRef} onSubmit={handleSubmit}>
        <div className="belief-input-wrap">
          <input
            className="belief-input"
            value={claim}
            onChange={(e) => {
              typingSound(claim, e.target.value);
              setClaim(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Backspace' && e.key !== 'Delete') return;
              if (!e.repeat) backspaceDown();
              backspaceHeldRef.current = true;
            }}
            onKeyUp={(e) => {
              if (e.key !== 'Backspace' && e.key !== 'Delete') return;
              backspaceHeldRef.current = false;
              backspaceUp();
            }}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
            disabled={isSubmitting}
            required
          />
          <div
            className={`belief-input-placeholder-overlay${idle ? ' is-idle' : ''}`}
            aria-hidden="true"
          >
            {/* The text scrolls inside this, so it's clipped at the overlay's
                padding like typed text in the input, not at its border. */}
            <span className="belief-input-placeholder-text" ref={placeholderOverlayRef} />
          </div>
        </div>
        <button type="submit" className="button-primary" disabled={isSubmitting}>
          {isSubmitting ? 'Working…' : 'Go'}
        </button>
      </form>
      {/* Once a run has started, a failure shows on its card instead. */}
      {error && !run && <p className="form-error">{error}</p>}
      {run && (isSubmitting || error) && (
        <CaseBuilder
          key={run.id}
          stage={run.stage}
          found={run.found}
          ready={run.ready}
          failed={error}
          onRetry={() => formRef.current?.requestSubmit()}
          onVerdict={() => {
            const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
            openArticle(reduce ? 300 : VERDICT_MS);
          }}
        />
      )}
    </div>
  );
}
