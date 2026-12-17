/**
 * Live runs' progress, for GET /api/stream/:runId (server/routes/runs.js): a new article's run, or
 * a reroll of one (server/data/rerun.js). Each run keeps every event it sent, so a page that
 * connects late, or reconnects, still sees the run from the start.
 */

/** runId -> { events, finished, subscribers } */
export const activeRuns = new Map();

export function createRunState(runId) {
  const runState = { events: [], finished: false, subscribers: new Set() };
  if (runId) activeRuns.set(runId, runState);
  return runState;
}

export function broadcastEvent(runState, event) {
  runState.events.push(event);
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const response of runState.subscribers) {
    try {
      response.write(payload);
    } catch {
      // If a single subscriber errors, drop it; others proceed.
    }
  }
}

/** The run is over: its streams end shortly, and it's forgotten a minute later. */
export function finishRun(runId, runState) {
  runState.finished = true;
  setTimeout(() => {
    for (const subscriberResponse of runState.subscribers) {
      try {
        subscriberResponse.end();
      } catch {
        // ignore
      }
    }
    runState.subscribers.clear();
    setTimeout(() => {
      if (activeRuns.get(runId) === runState) activeRuns.delete(runId);
    }, 60_000).unref?.();
  }, 250).unref?.();
}

/** The pipeline's progress callbacks, sending to the run's stream. */
export function progressCallbacks(runState, { onStep } = {}) {
  return {
    onProgress: (stepIndex, totalSteps, message) => {
      broadcastEvent(runState, { type: 'progress', step: stepIndex, total: totalSteps, name: message });
    },
    onStepComplete: (stepIndex, totalSteps, message, delta, detail) => {
      onStep?.(stepIndex, totalSteps, message, delta);
      // detail: a few of the stage's findings (queries, page titles, a count), for the progress screen.
      broadcastEvent(runState, { type: 'stepComplete', step: stepIndex, total: totalSteps, name: message, ...(detail ? { detail } : {}) });
    },
  };
}
