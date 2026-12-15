import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { useApi } from '../hooks/useApi.js';
import { StageComparison } from '../components/workshop/StageComparison.jsx';
import { PromptColumns } from '../components/workshop/PromptColumns.jsx';
import { versionLabel } from '../components/workshop/promptVersion.js';

const STAGE_NAMES = { 1: 'Conspirator', 5: 'Tabloid Generator', 7: 'Counterarguer' };

/** Admin-only (see AdminRoute in App.jsx). */
export function WorkshopRunPage() {
  const { runId } = useParams();
  const [run, setRun] = useState(null);
  const [notFound, setNotFound] = useState(false);
  const intervalRef = useRef(null);

  useEffect(() => {
    function poll() {
      api
        .get(`/api/workshop/runs/${runId}`)
        .then((data) => {
          setRun(data.run);
          if (data.run.status !== 'running' && intervalRef.current) {
            clearInterval(intervalRef.current);
            intervalRef.current = null;
          }
        })
        .catch(() => setNotFound(true));
    }

    poll();
    intervalRef.current = setInterval(poll, 3000);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [runId]);

  const isDone = run?.status === 'done';
  const { data: outputs, error: outputsError } = useApi(isDone ? `/api/workshop/runs/${runId}/outputs` : null);

  if (notFound) return <p className="empty-state">Run not found.</p>;
  if (!run) return <p className="empty-state">Loading…</p>;

  const stages = Object.entries(run.stageConfig ?? {}).sort(([a], [b]) => Number(a) - Number(b));

  return (
    <div className="workshop-page">
      <Link to="/workshop" className="workshop-back">
        ← Workshop
      </Link>
      <h1>{run.claimText}</h1>
      <p className="workshop-run-summary">
        <span className={`workshop-status workshop-status-${run.status}`}>{run.status}</span>
        <span className="workshop-run-meta">
          From stage {run.startStage} ({STAGE_NAMES[run.startStage] ?? 'unknown'})
        </span>
      </p>

      {run.status === 'running' && <p className="empty-state">Running. This can take a minute or two…</p>}
      {run.status === 'error' && <p className="form-error">{run.errorMessage}</p>}

      {run.status === 'done' && (
        <>
          <h2>Config used</h2>
          <div className="workshop-config-list">
            {stages.map(([stage, cfg]) => (
              <div key={stage} className="workshop-config-card">
                <p className="workshop-config-card-title">
                  <span className="workshop-stage-number">Stage {stage}</span>
                  {STAGE_NAMES[stage] ?? `Stage ${stage}`}
                </p>
                <p className="workshop-config-model">
                  {cfg.provider} · <code>{cfg.model}</code>
                </p>
                {cfg.systemPrompt && (
                  <details>
                    <summary>System prompt</summary>
                    <pre className="workshop-stage-config-dump">{cfg.systemPrompt}</pre>
                  </details>
                )}
              </div>
            ))}
          </div>

          {outputs?.prompts?.original && (
            <>
              <h2>Prompts vs the original</h2>
              <RunPromptComparisons stages={stages.map(([stage]) => stage)} prompts={outputs.prompts} />
            </>
          )}

          <h2>Compare by stage</h2>
          {outputsError ? (
            <p className="form-error">Couldn't load the stage outputs.</p>
          ) : !outputs ? (
            <p className="empty-state">Loading outputs…</p>
          ) : (
            <StageComparison outputs={outputs} />
          )}

          <details className="workshop-debug-views">
            <summary>Full debug views</summary>
            <div className="workshop-run-compare">
              <div>
                <p className="workshop-compare-label">This run</p>
                <iframe src={`/api/workshop/runs/${run.id}/debug`} title="This run's debug view" />
              </div>
              {run.sourceArticleId && (
                <div>
                  <p className="workshop-compare-label">Original article</p>
                  <iframe src={`/api/articles/${run.sourceArticleId}/debug`} title="Original article's debug view" />
                </div>
              )}
            </div>
          </details>
        </>
      )}
    </div>
  );
}

/** For each stage this run re-ran: its prompt against the one the original article was made with. */
function RunPromptComparisons({ stages, prompts }) {
  return (
    <div className="workshop-prompt-comparisons">
      {stages.map((stage) => {
        const original = prompts.original?.[stage];
        const used = prompts.run?.[stage];
        if (!original || !used) return null;
        const originalVersion = prompts.originalVersions?.[stage];
        const runVersion = prompts.runVersions?.[stage];
        return (
          <section key={stage}>
            <p className="workshop-config-card-title">
              <span className="workshop-stage-number">Stage {stage}</span>
              {STAGE_NAMES[stage] ?? `Stage ${stage}`}
            </p>
            <PromptColumns
              left={{
                label: `Original article's prompt${originalVersion ? ` (${versionLabel(originalVersion)})` : ''}`,
                text: original,
              }}
              right={{ label: runVersion ? `This run's prompt (${versionLabel(runVersion)})` : "This run's edited prompt", text: used }}
              sameHint="Same prompt as the original article, so any difference in output comes from the model or from chance."
            />
          </section>
        );
      })}
    </div>
  );
}
