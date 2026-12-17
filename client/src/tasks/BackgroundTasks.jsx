import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { alertChime } from '../skins/crt/crtAudio.js';
import { dismissTask, isWatched, setOnUnseenFinish, SHOWN_STAGES, startNewArticle, useTasks } from './taskStore.js';

const STEPS = SHOWN_STAGES + 1; // the progress card's steps, "Finalizing" included

function describe(task) {
  const name = task.kind === 'new' ? task.claim : task.headline || task.claim;
  if (task.error) {
    const what = task.kind === 'new' ? 'Couldn’t build your case' : task.kind === 'retitle' ? 'No new title' : 'Reroll failed';
    return { title: what, detail: name, action: task.kind === 'new' ? 'Retry' : 'View' };
  }
  if (task.ready) {
    const what = task.kind === 'new' ? 'You were right' : task.kind === 'retitle' ? 'New title ready' : 'Reroll done';
    return { title: what, detail: name, action: 'Open' };
  }
  const what = task.kind === 'new' ? 'Building your case' : task.kind === 'retitle' ? 'Writing a new title' : 'Rerolling';
  return { title: what, detail: name, action: null };
}

/** Tapping a task: its result (done), the page showing its progress (running), or for a failed
 * new article, start it again (a failed reroll's page says why, with "Try again"). */
function openTask(task, navigate) {
  if (task.ready && task.url) {
    dismissTask(task.key);
    navigate(task.url, task.kind === 'new' ? { state: { justGenerated: true } } : undefined);
  } else if (task.kind === 'new') {
    if (task.error) {
      dismissTask(task.key);
      startNewArticle(task.claim);
    }
    navigate('/');
  } else {
    navigate(`/a/${task.articleId}`);
  }
}

/** In a corner: the background tasks no page is showing (an article being made after its reader
 * left the home page, a reroll after they left the article). Tapping one goes to it; done, it
 * says so, with a chime. */
export function BackgroundTasks() {
  const tasks = useTasks();
  const navigate = useNavigate();

  useEffect(() => {
    setOnUnseenFinish(() => alertChime());
    return () => setOnUnseenFinish(null);
  }, []);

  const shown = tasks.filter((task) => !isWatched(task.key));
  if (shown.length === 0) return null;

  return (
    <div className="bg-tasks" role="region" aria-label="Background tasks">
      {shown.map((task) => {
        const { title, detail, action } = describe(task);
        const running = !task.ready && !task.error;
        const progress = Math.min(STEPS - 1, Object.keys(task.found).length) / STEPS;
        const open = () => openTask(task, navigate);
        return (
          <div key={task.key} className={`bg-task${running ? ' is-running' : ''}${task.ready ? ' is-ready' : ''}${task.error ? ' is-failed' : ''}`}>
            <button type="button" className="bg-task-main" onClick={open}>
              <span className="bg-task-title">
                {running && <span className="bg-task-dot" aria-hidden="true" />}
                {title}
                {running && task.kind !== 'retitle' && <span className="bg-task-step"> {Math.round(progress * 100)}%</span>}
              </span>
              <span className="bg-task-detail">{detail}</span>
              {running && task.kind !== 'retitle' && (
                <span className="bg-task-bar" aria-hidden="true">
                  <span style={{ width: `${Math.max(4, progress * 100)}%` }} />
                </span>
              )}
            </button>
            {action && (
              <button type="button" className="bg-task-action" onClick={open}>
                {action}
              </button>
            )}
            {!running && (
              <button type="button" className="bg-task-close" aria-label="Dismiss" onClick={() => dismissTask(task.key)}>
                ×
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
