import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CaseBuilder, VERDICT_MS } from './CaseBuilder.jsx';
import { dismissTask, startNewArticle, useTasks, watchTask } from '../../tasks/taskStore.js';
import { useAnimatedPlaceholder } from './useAnimatedPlaceholder.js';
import { backspaceDown, backspaceUp, key as keystrokeSound } from '../../skins/crt/crtAudio.js';

/** The belief box. Submitting starts a background task (tasks/taskStore.js):
 * the run goes on if the reader leaves the page (the corner shows it, see
 * BackgroundTasks.jsx), and coming back here shows its progress card again.
 * Once it's ready, the card stamps its verdict and the article opens. */
export function BeliefForm({ holdExamples = false }) {
  const tasks = useTasks();
  // The run this box shows: one started here, or one still going from before
  // the reader left the page.
  const [taskKey, setTaskKey] = useState(
    () => [...tasks].reverse().find((t) => t.kind === 'new' && !t.ready && !t.error)?.key ?? null
  );
  const task = tasks.find((t) => t.key === taskKey) ?? null;
  const [claim, setClaim] = useState(() => task?.claim ?? '');
  const [isFocused, setIsFocused] = useState(false);
  const isSubmitting = Boolean(task) && !task.error;
  const error = task?.error ?? null;
  const formRef = useRef(null);
  const placeholderOverlayRef = useRef(null);
  const navigate = useNavigate();

  // While this box shows the run, it isn't in the corner.
  useEffect(() => (taskKey ? watchTask(taskKey) : undefined), [taskKey]);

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

  const openedRef = useRef(false);
  // justGenerated tells the article page to wait for the counterarguments (RealityCheck's alerts).
  function openArticle(delay) {
    if (!task?.url || openedRef.current) return;
    openedRef.current = true;
    const { url, key } = task;
    setTimeout(() => {
      dismissTask(key);
      navigate(url, { state: { justGenerated: true } });
    }, delay);
  }
  // The card stamps what's left and then "you were right" (openArticle, via
  // its onVerdict), then the article opens. In case that never comes, it
  // opens anyway after a while.
  useEffect(() => {
    if (!task?.ready) return undefined;
    const timer = setTimeout(() => openArticle(0), 8000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.ready]);

  function handleSubmit(event) {
    event.preventDefault();
    const trimmed = claim.trim();
    if (!trimmed) return;
    if (taskKey) dismissTask(taskKey);
    openedRef.current = false;
    setTaskKey(startNewArticle(trimmed));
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
      {/* A failure shows on the card, with "Try again". */}
      {task && (
        <CaseBuilder
          key={task.key}
          stage={task.stage}
          found={task.found}
          ready={task.ready}
          startedAt={task.startedAt}
          foundAt={task.foundAt}
          seed={task.startedAt}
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
