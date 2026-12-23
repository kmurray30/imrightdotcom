/**
 * Background tasks: making a new article, rerolling one, or writing it a new title. A task belongs
 * to the site, not to the page that started it, so leaving the page doesn't stop it: the run goes
 * on on the server, this keeps following it, and BackgroundTasks.jsx shows it in a corner until
 * it's done. Going back to the page that started it shows its progress card again, where it is.
 *
 * Tasks with a run on the server are kept in sessionStorage too, so a reload (or the phone
 * reloading the tab after a while in the background) picks them back up.
 */

import { useSyncExternalStore } from 'react';
import { api } from '../api/client.js';

/** A dropped connection, in words (browsers say "Load failed", "Failed to fetch"...). */
export const CONNECTION_LOST = 'Lost the connection. Check your signal and try again.';
const START_RETRIES = 2;
const STREAM_RETRIES = 3;
const POLL_MS = 4000;
const STORAGE_KEY = 'imright-tasks';
/** The real stages a progress card shows (step 7, the rebuttal, comes after the article). */
export const SHOWN_STAGES = 6;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @typedef {object} Task
 * @property {string} key
 * @property {'new'|'reroll'|'retitle'} kind
 * @property {string} claim
 * @property {string} [articleId]  The article (a reroll or retitle's; a new one's once it's made).
 * @property {string} [headline]   The article's headline, to name it while it's rerolled.
 * @property {string} [runId]      The run on the server, followed on GET /api/stream/:runId.
 * @property {number} startedAt    Date.now() when it started.
 * @property {number} stage        The stage running (1..6), 0 before the first.
 * @property {object} found        Finished stages: step -> detail.
 * @property {object} foundAt      Finished stages: step -> ms after the start.
 * @property {boolean} ready       Done: the article (or its new version) is there.
 * @property {string|null} error   Why it failed.
 * @property {string} [url]        Where the result is.
 * @property {object} [article]    A retitle's updated article.
 * @property {boolean} doneUnseen  It finished while no page showed it.
 */

let tasks = [];
const watchers = new Map(); // key -> how many pages show it
const listeners = new Set();
const streams = new Map(); // key -> EventSource
const polls = new Map(); // key -> interval id

function emit() {
  persist();
  listeners.forEach((fn) => fn());
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function getTasks() {
  return tasks;
}

export function useTasks() {
  return useSyncExternalStore(subscribe, getTasks);
}

export function getTask(key) {
  return tasks.find((task) => task.key === key) ?? null;
}

function update(key, patch) {
  let changed = false;
  tasks = tasks.map((task) => {
    if (task.key !== key) return task;
    changed = true;
    const next = typeof patch === 'function' ? patch(task) : patch;
    return { ...task, ...next };
  });
  if (changed) emit();
}

/** The task finished: note whether anyone saw it, and ring if not. */
function finish(key, patch) {
  const unseen = !(watchers.get(key) > 0);
  update(key, { ...patch, doneUnseen: unseen });
  stopFollowing(key);
  if (unseen) onUnseenFinish?.(getTask(key));
}

let onUnseenFinish = null;
/** Called when a task finishes while no page shows it (BackgroundTasks.jsx rings). */
export function setOnUnseenFinish(fn) {
  onUnseenFinish = fn;
}

/** A page shows the task (its progress card): while one does, it isn't in the corner. */
export function watchTask(key) {
  watchers.set(key, (watchers.get(key) ?? 0) + 1);
  tasks = [...tasks]; // a new snapshot, so the corner (BackgroundTasks.jsx) looks again
  emit();
  return () => {
    watchers.set(key, Math.max(0, (watchers.get(key) ?? 1) - 1));
    tasks = [...tasks];
    emit();
  };
}

export function isWatched(key) {
  return (watchers.get(key) ?? 0) > 0;
}

export function dismissTask(key) {
  stopFollowing(key);
  tasks = tasks.filter((task) => task.key !== key);
  emit();
}

function stopFollowing(key) {
  streams.get(key)?.close();
  streams.delete(key);
  clearInterval(polls.get(key));
  polls.delete(key);
}

function addTask(task) {
  tasks = [...tasks, { stage: 0, found: {}, foundAt: {}, ready: false, error: null, doneUnseen: false, ...task }];
  emit();
}

/* ---------- new articles ---------- */

/** POST /api/run, tried again (after 1s, then 2s) if the request never got an answer at all: a
 * network blip, or the server switching over in a deploy. An answer that's an error is not
 * retried. Every try carries the same requestId, so a try that did get through but lost its answer
 * isn't started twice: the server hands back the run it already started. */
async function postRun(claim, { testimony, personal } = {}) {
  const requestId = crypto.randomUUID();
  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetch('/api/run', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ claim, requestId, ...(testimony?.length && { testimony }), ...(personal && { personal: true }) }),
      });
    } catch {
      if (attempt >= START_RETRIES) throw new Error(CONNECTION_LOST);
      await wait(1000 * (attempt + 1));
      continue;
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body?.message || body?.error || `Request failed (${response.status})`);
    }
    return (await response.json()).runId;
  }
}

/** Starts making an article from the claim. Returns the task's key. */
/** options: { testimony, personal } from the triage card (TriageCard.jsx), for personal claims. */
export function startNewArticle(claim, options = {}) {
  const key = `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  addTask({ key, kind: 'new', claim, options, startedAt: Date.now() });
  postRun(claim, options)
    .then((runId) => {
      update(key, { runId });
      follow(key, runId, 0);
    })
    .catch((error) => finish(key, { error: error.message || 'Could not start the pipeline.' }));
  return key;
}

/* ---------- rerolls ---------- */

/** Makes the whole article again (its owner, or an admin). Returns the task's key. */
export function startReroll(article) {
  const key = `reroll-${article.id}`;
  if (getTask(key) && !getTask(key).ready && !getTask(key).error) return key;
  dismissTask(key);
  addTask({ key, kind: 'reroll', claim: article.claimText, articleId: article.id, headline: article.articleData?.headline, startedAt: Date.now() });
  api
    .post(`/api/articles/${article.id}/regenerate`)
    .then(({ runId }) => {
      update(key, { runId: runId ?? null });
      if (runId) follow(key, runId, 0);
      else pollReroll(key, article);
    })
    .catch((error) => {
      const code = error.code ?? error.message;
      finish(key, {
        error:
          code === 'too_many_runs' || code === 'site_busy'
            ? 'You are right faster than our presses can print it. Give the newsroom some time, then try again.'
            : `Could not start the reroll: ${code}`,
      });
    });
  return key;
}

/** A reroll that's already running on the server (started on another visit, say): follows it. */
export function attachReroll(article) {
  const key = `reroll-${article.id}`;
  if (getTask(key)) return key;
  const regeneration = article.regeneration;
  addTask({
    key,
    kind: 'reroll',
    claim: article.claimText,
    articleId: article.id,
    headline: article.articleData?.headline,
    runId: regeneration?.runId ?? null,
    startedAt: regeneration?.startedAt ? new Date(regeneration.startedAt).getTime() : Date.now(),
  });
  if (regeneration?.runId) follow(key, regeneration.runId, 0);
  else pollReroll(key, article);
  return key;
}

/** Without a stream to follow (it was started before a restart): asks after the article now and
 * then, until the new version is in or the reroll failed. */
function pollReroll(key, article) {
  clearInterval(polls.get(key));
  const before = article.updatedAt;
  polls.set(
    key,
    setInterval(async () => {
      try {
        const { article: latest } = await api.get(`/api/articles/${article.id}`);
        if (latest.regeneration?.status === 'failed') {
          finish(key, { error: `Reroll failed: ${latest.regeneration.error || 'unknown error'}` });
        } else if (!latest.regeneration && latest.updatedAt !== before) {
          finish(key, { ready: true, url: `/a/${article.id}`, article: latest });
        }
      } catch {
        // Try again at the next tick.
      }
    }, POLL_MS)
  );
}

/** A new title for the article (its owner, or an admin): about 15 seconds. */
export function startRetitle(article) {
  const key = `retitle-${article.id}`;
  if (getTask(key) && !getTask(key).ready && !getTask(key).error) return key;
  dismissTask(key);
  addTask({ key, kind: 'retitle', claim: article.claimText, articleId: article.id, headline: article.articleData?.headline, startedAt: Date.now() });
  api
    .post(`/api/articles/${article.id}/regenerate-headline`)
    .then(({ article: latest }) => finish(key, { ready: true, url: `/a/${article.id}`, article: latest }))
    .catch((error) => {
      const code = error.code ?? error.message;
      finish(key, {
        error: code === 'no_headline' ? 'Our headline desk came back empty-handed this time. The old title stays; try again.' : `Could not write a new title: ${code}`,
      });
    });
  return key;
}

/* ---------- following a run ---------- */

function onStreamEvent(key, event) {
  const task = getTask(key);
  if (!task) return;
  if (event.type === 'progress') {
    if (event.step <= SHOWN_STAGES) update(key, { stage: event.step });
  } else if (event.type === 'stepComplete') {
    if (event.step <= SHOWN_STAGES && !(event.step in task.found)) {
      update(key, (t) => ({
        found: { ...t.found, [event.step]: event.detail ?? null },
        foundAt: { ...t.foundAt, [event.step]: Date.now() - t.startedAt },
      }));
    }
  } else if (event.type === 'ready') {
    finish(key, { ready: true, url: event.url, articleId: event.articleId ?? task.articleId });
  } else if (event.type === 'error') {
    finish(key, { error: event.message || 'Pipeline failed.' });
  }
}

/** Follows the run's progress. A dropped stream is reopened a few times (the server picks the run
 * back up, or replays its end if it finished in the meantime) before giving up; a reroll then
 * falls back to asking after its article. */
function follow(key, runId, startRetries) {
  let retries = startRetries;
  streams.get(key)?.close();
  const eventSource = new EventSource(`/api/stream/${runId}`);
  let healthy = false;
  streams.set(key, eventSource);
  eventSource.onmessage = (messageEvent) => {
    if (!healthy) {
      healthy = true;
      retries = 0;
    }
    try {
      onStreamEvent(key, JSON.parse(messageEvent.data));
    } catch (parseError) {
      console.error('Bad SSE payload', parseError);
    }
  };
  // EventSource reconnects by itself after any drop, forever: stop it, and try again a few times
  // ourselves instead (see above).
  eventSource.onerror = () => {
    if (streams.get(key) !== eventSource) return; // closed on purpose (ready, error, dismissed)
    eventSource.close();
    streams.delete(key);
    if (retries < STREAM_RETRIES) {
      setTimeout(() => {
        const task = getTask(key);
        if (task && !task.ready && !task.error && !streams.has(key)) follow(key, runId, retries + 1);
      }, 1500 * (retries + 1));
      return;
    }
    const task = getTask(key);
    if (task?.kind === 'reroll') api.get(`/api/articles/${task.articleId}`).then(({ article }) => pollReroll(key, article)).catch(() => finish(key, { error: CONNECTION_LOST }));
    else finish(key, { error: CONNECTION_LOST });
  };
}

/* ---------- surviving a reload ---------- */

function persist() {
  try {
    const keep = tasks
      .filter((task) => task.runId && !task.ready && !task.error)
      .map(({ key, kind, claim, articleId, headline, runId, startedAt }) => ({ key, kind, claim, articleId, headline, runId, startedAt }));
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(keep));
  } catch {
    // Storage off: a reload just forgets them (the runs still finish on the server).
  }
}

function restore() {
  let saved = [];
  try {
    saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '[]');
  } catch {
    saved = [];
  }
  for (const task of saved) {
    if (!task?.key || !task.runId) continue;
    addTask(task);
    follow(task.key, task.runId, 0);
  }
}

if (typeof window !== 'undefined') restore();

/** For tests. */
export function resetTasksForTest() {
  for (const key of [...streams.keys(), ...polls.keys()]) stopFollowing(key);
  tasks = [];
  watchers.clear();
  emit();
}
