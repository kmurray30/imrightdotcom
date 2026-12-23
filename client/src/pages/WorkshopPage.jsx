import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { useApi } from '../hooks/useApi.js';
import { versionLabel } from '../components/workshop/promptVersion.js';
import { stageOutputRows, WritingContext } from '../components/workshop/stageOutputRows.jsx';
import { ErrorBoundary } from '../components/ErrorBoundary.jsx';

/* The Workshop workbench: each pipeline stage run on its own, with the source article's original
 * prompt and output on the left and this workbench's on the right. A stage takes its input from
 * the stage before it: the workbench's output once that has run, the original's until then.
 * Same list as pipeline/workshop/stages.js. */
const STAGES = [
  { key: 'conspirator', number: 1, name: 'Conspirator', subtitle: 'Angles and search queries', llm: true, upstream: null, outputName: 'angles' },
  { key: 'citations', number: 2, name: 'Citations', subtitle: 'Stages 2–4: Wikipedia search, filter, extraction', llm: false, upstream: 'conspirator', outputName: 'citations' },
  { key: 'tabloid', number: 5, name: 'Tabloid Generator', subtitle: 'The article', llm: true, upstream: 'citations', outputName: 'article' },
  { key: 'counterarguer', number: 7, name: 'Counterarguer', subtitle: 'RealityCheck alerts', llm: true, upstream: 'tabloid', outputName: 'rebuttals' },
];
const stageByKey = Object.fromEntries(STAGES.map((stage) => [stage.key, stage]));
const OTHER_MODEL = '__other__';
const ARTICLE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLL_MS = 1000; // while a stage runs: its output streams in

const emptyConfig = () => ({ provider: '', model: '', customModel: '', systemPrompt: '' });

/** Admin-only (see AdminRoute in App.jsx). /workshop starts a workbench, /workshop/:runId is one. */
export function WorkshopPage() {
  const { runId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [sourceInput, setSourceInput] = useState(searchParams.get('sourceArticleId') ?? '');
  const [claimText, setClaimText] = useState('');
  const [run, setRun] = useState(null);
  const [runNotFound, setRunNotFound] = useState(false);
  const [runOutputs, setRunOutputs] = useState(null);
  // What the running stage has written so far ({ stage, output }), kept after it finishes until
  // its full output has loaded, so the column never blinks back to the old output.
  const [live, setLive] = useState(null);
  const [defaultsVersion, setDefaultsVersion] = useState(0);
  const [defaults, setDefaults] = useState(null);
  const [configs, setConfigs] = useState(() => Object.fromEntries(STAGES.filter((s) => s.llm).map((s) => [s.key, emptyConfig()])));
  const [starting, setStarting] = useState(null);
  const [stageErrors, setStageErrors] = useState({});
  const { data: runsData, error: runsError } = useApi(runId ? null : '/api/workshop/runs');

  // A workbench's source is fixed; before one exists it's whatever was typed (looked up only once
  // the field holds a whole article id, not on every keystroke).
  const sourceArticleId = runId ? run?.sourceArticleId ?? '' : ARTICLE_ID_PATTERN.test(sourceInput) ? sourceInput : '';

  // --- The workbench: polled while a stage runs ---
  const runRef = useRef(null);
  const seededFromRun = useRef(null);
  const loadRun = useCallback((id) => {
    return api.get(`/api/workshop/runs/${id}`).then(
      (data) => {
        runRef.current = data.run;
        setRun(data.run);
        if (data.live) setLive(data.live);
        else if (data.run.status !== 'running') {
          // A failed stage has no full output coming.
          setLive((prev) => (prev && data.run.stageState?.stages?.[prev.stage]?.status === 'error' ? null : prev));
        }
      },
      () => setRunNotFound(true)
    );
  }, []);

  // Leaving a workbench (for another, or for a new one) starts over; becoming one — its first Run
  // created it — keeps everything.
  const previousRunId = useRef(runId);
  useEffect(() => {
    if (previousRunId.current && previousRunId.current !== runId) {
      runRef.current = null;
      setRun(null);
      setLive(null);
      setStageErrors({});
      seededFromRun.current = null;
      setConfigs(Object.fromEntries(STAGES.filter((s) => s.llm).map((s) => [s.key, emptyConfig()])));
    }
    previousRunId.current = runId;
  }, [runId]);

  useEffect(() => {
    if (!runId) return undefined;
    setRunNotFound(false);
    loadRun(runId);
    const interval = setInterval(() => {
      if (runRef.current?.status === 'running') loadRun(runId);
    }, POLL_MS);
    return () => clearInterval(interval);
  }, [runId, loadRun]);

  // Refetch the workbench's outputs whenever a stage produces a new one (keeping the old ones on
  // screen meanwhile).
  const currentRun = runId && run?.id === runId ? run : null;
  const stageState = currentRun?.stageState ?? { stages: {} };
  const outputsVersion = STAGES.map((s) => stageState.stages?.[s.key]?.output?.seq ?? '-').join(',');
  useEffect(() => {
    if (!runId) {
      setRunOutputs(null);
      return undefined;
    }
    let cancelled = false;
    api.get(`/api/workshop/runs/${runId}/outputs`).then(
      (data) => {
        if (cancelled) return;
        setRunOutputs(data.run);
        if (runRef.current?.status !== 'running') setLive(null);
      },
      () => {}
    );
    return () => {
      cancelled = true;
    };
  }, [runId, outputsVersion]);

  // --- Defaults: models, latest prompts, and the source article's original prompts and outputs ---
  const sourceKnown = !runId || Boolean(run);
  useEffect(() => {
    if (!sourceKnown) return undefined; // wait to learn the workbench's source
    let cancelled = false;
    const query = sourceArticleId ? `?sourceArticleId=${encodeURIComponent(sourceArticleId)}` : '';
    api
      .get(`/api/workshop/defaults${query}`)
      .then((data) => !cancelled && setDefaults(data))
      .catch(() => !cancelled && setDefaults(null));
    return () => {
      cancelled = true;
    };
  }, [sourceArticleId, sourceKnown, defaultsVersion]);

  // Editors start as the latest prompt and the first known model, unless this workbench already
  // ran the stage: then as what it ran with. Edits are never overwritten.
  useEffect(() => {
    if (!defaults) return;
    setConfigs((prev) => {
      const next = { ...prev };
      for (const stage of STAGES.filter((s) => s.llm)) {
        const cfg = next[stage.key];
        next[stage.key] = {
          ...cfg,
          provider: cfg.provider || defaults.defaultProvider,
          model: cfg.model || defaults.knownModels?.[cfg.provider || defaults.defaultProvider]?.[0] || '',
          systemPrompt: cfg.systemPrompt || defaults.systemPrompts?.[stage.number] || '',
        };
      }
      return next;
    });
  }, [defaults]);
  useEffect(() => {
    if (!run || run.id !== runId || seededFromRun.current === runId) return;
    seededFromRun.current = runId;
    setConfigs((prev) => {
      const next = { ...prev };
      for (const stage of STAGES.filter((s) => s.llm)) {
        const output = run.stageState?.stages?.[stage.key]?.output;
        if (!output) continue;
        next[stage.key] = {
          ...next[stage.key],
          ...(output.provider ? { provider: output.provider } : {}),
          ...(output.model ? { model: output.model } : {}),
          ...(output.systemPrompt ? { systemPrompt: output.systemPrompt } : {}),
        };
      }
      return next;
    });
  }, [run, runId]);

  const original = sourceArticleId && defaults?.hasDebugData ? defaults.original : null;
  const anyRunning = currentRun?.status === 'running';
  const claim = runId ? run?.claimText : defaults?.sourceArticle?.claimText ?? claimText.trim();

  function updateConfig(key, patch) {
    setConfigs((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));
  }

  async function runStage(stage) {
    setStageErrors((prev) => ({ ...prev, [stage.key]: null }));
    setStarting(stage.key);
    try {
      let id = runId;
      if (!id) {
        const created = await api.post('/api/workshop/runs', {
          sourceArticleId: sourceArticleId || undefined,
          claimText: sourceArticleId ? undefined : claimText.trim(),
        });
        id = created.run.id;
        // The page already has the new workbench: show it as is, with no loading step in between.
        runRef.current = created.run;
        setRun(created.run);
        navigate(`/workshop/${id}`);
      }
      let body = {};
      if (stage.llm) {
        const cfg = configs[stage.key];
        body = {
          provider: cfg.provider,
          model: cfg.model === OTHER_MODEL ? cfg.customModel.trim() : cfg.model,
          systemPrompt: cfg.systemPrompt,
        };
      }
      await api.post(`/api/workshop/runs/${id}/stages/${stage.key}`, body);
      await loadRun(id);
    } catch (err) {
      setStageErrors((prev) => ({ ...prev, [stage.key]: err.code ?? 'Could not start it.' }));
    } finally {
      setStarting(null);
    }
  }

  if (runId && runNotFound) return <p className="empty-state">Run not found.</p>;
  if (runId && !run) return <p className="empty-state">Loading…</p>;

  const canRun = Boolean(claim) && !(runId === undefined && sourceInput && !sourceArticleId);

  return (
    <div className="workshop-page">
      <div className="workshop-title-row">
        <h1>Workshop</h1>
        {runId && (
          <Link to="/workshop" className="workshop-back">
            ← All workbenches
          </Link>
        )}
      </div>
      <p className="page-subtitle">
        Run each stage on its own with a different model or prompt. Each stage feeds the next: it uses this
        workbench&apos;s output from the stage before once that has run, and the original article&apos;s until then.
      </p>

      {/* The same fields before and after the workbench is saved (read-only after), so its first Run
          doesn't shift the page. */}
      <div className="workshop-form">
        <label>
          <span className="workshop-field-label">
            Source article{' '}
            <span className="workshop-field-hint">
              {!runId ? (
                'optional: leave blank to start from a new claim'
              ) : run.sourceArticleId ? (
                <Link to={`/a/${run.sourceArticleId}`}>open the article</Link>
              ) : (
                'none: this workbench started from a new claim'
              )}
            </span>
          </span>
          <input
            type="text"
            value={runId ? run.sourceArticleId ?? '' : sourceInput}
            readOnly={Boolean(runId)}
            onChange={(e) => setSourceInput(e.target.value.trim())}
            placeholder="Article id"
          />
        </label>
        {(runId ? run.sourceArticleId : defaults?.sourceArticle) && claim && <p className="workshop-source-claim">“{claim}”</p>}
        {!(runId ? run.sourceArticleId : sourceInput) && (
          <label>
            <span className="workshop-field-label">Claim</span>
            <textarea
              rows={2}
              value={runId ? run.claimText : claimText}
              readOnly={Boolean(runId)}
              onChange={(e) => setClaimText(e.target.value)}
              placeholder="e.g. birds aren't real"
            />
          </label>
        )}
      </div>

      {sourceArticleId && defaults && !defaults.hasDebugData && (
        <p className="form-error">This article has no saved pipeline data, so there is no original to compare with: start at the Conspirator.</p>
      )}

      {STAGES.map((stage) => (
        // One stage's output that can't be shown never blanks the page.
        <ErrorBoundary
          key={stage.key}
          resetKey={`${outputsVersion}|${currentRun?.status}`}
          fallback={(error) => <StageError stage={stage} error={error} />}
        >
          <StageSection
            stage={stage}
            defaults={defaults}
            original={original}
            runOutput={runOutputs?.[stage.key] ?? null}
            live={currentRun && live?.stage === stage.key ? live : null}
            stageState={stageState}
            config={configs[stage.key]}
            onConfigChange={(patch) => updateConfig(stage.key, patch)}
            onRun={() => runStage(stage)}
            canRun={canRun}
            anyRunning={anyRunning}
            isStarting={starting === stage.key}
            startError={stageErrors[stage.key]}
          />
        </ErrorBoundary>
      ))}

      {currentRun?.publish && (
        <PublishSection
          run={currentRun}
          disabled={anyRunning || Boolean(starting)}
          onPublished={() => {
            loadRun(currentRun.id);
            setDefaultsVersion((v) => v + 1); // the original is now what was published
          }}
        />
      )}

      {runId ? (
        <details className="workshop-debug-views">
          <summary>Full debug views</summary>
          <div className="workshop-run-compare">
            <div>
              <p className="workshop-compare-label">This workbench</p>
              {run.hasResult ? (
                <iframe src={`/api/workshop/runs/${run.id}/debug`} title="This workbench's debug view" />
              ) : (
                <p className="empty-state">Nothing has run yet.</p>
              )}
            </div>
            {run.sourceArticleId && (
              <div>
                <p className="workshop-compare-label">Original article</p>
                <iframe src={`/api/articles/${run.sourceArticleId}/debug`} title="Original article's debug view" />
              </div>
            )}
          </div>
        </details>
      ) : (
        <PastRuns runs={runsData?.runs ?? (runsError ? [] : null)} />
      )}
    </div>
  );
}

/** Where a stage would take its input from now (pipeline/workshop/stages.js's stageInputSource). */
function inputSource(stage, stageState, original) {
  if (!stage.upstream) return 'claim';
  if (stageState.stages?.[stage.upstream]?.output) return 'run';
  if (original?.[stage.upstream]) return 'original';
  return null;
}

/** Whether the stage's output was made from an upstream output that has since changed. */
function isStale(stage, stageState) {
  const output = stageState.stages?.[stage.key]?.output;
  if (!stage.upstream || !output) return false;
  const upstreamOutput = stageState.stages?.[stage.upstream]?.output;
  if (output.inputFrom === 'run') return output.inputSeq !== upstreamOutput?.seq;
  return Boolean(upstreamOutput);
}

function StageSection({ stage, defaults, original, runOutput, live, stageState, config, onConfigChange, onRun, canRun, anyRunning, isStarting, startError }) {
  const state = stageState.stages?.[stage.key] ?? null;
  const output = state?.output ?? null;
  const hasOriginal = Boolean(original);
  const source = inputSource(stage, stageState, original);
  const upstream = stage.upstream ? stageByKey[stage.upstream] : null;
  // While it runs (and until its full output loads), what it has written so far.
  const shownRunOutput = live ? live.output : output ? runOutput : null;
  const rows = stageOutputRows(stage.key, original?.[stage.key] ?? null, shownRunOutput);
  const isRunning = state?.status === 'running';

  const inputNote = !upstream
    ? null
    : source === 'run'
      ? `Runs on this workbench's ${upstream.outputName}.`
      : source === 'original'
        ? `Runs on the original article's ${upstream.outputName}.`
        : `Run ${upstream.name} first.`;
  const disabled = !canRun || anyRunning || isStarting || !source || (stage.llm && !(config.model === OTHER_MODEL ? config.customModel.trim() : config.model));

  return (
    <section className="bench-stage" data-stage={stage.key}>
      <header className="bench-stage-header">
        <span className="workshop-stage-number">Stage {stage.number}</span>
        <h2>{stage.name}</h2>
        <span className="workshop-run-meta">{stage.subtitle}</span>
      </header>
      <div className={`bench-grid${hasOriginal ? '' : ' is-single'}`}>
        {hasOriginal && <p className="bench-col-title">Original article</p>}
        <p className="bench-col-title">This workbench</p>

        {stage.llm && (
          <StagePrompts stage={stage} defaults={defaults} hasOriginal={hasOriginal} config={config} onConfigChange={onConfigChange} />
        )}

        {hasOriginal && <div className="bench-cell" />}
        <div className="bench-cell bench-controls">
          {stage.llm && <ModelPicker defaults={defaults} config={config} onConfigChange={onConfigChange} />}
          <div className="bench-run-row">
            <button type="button" className="button-primary" disabled={disabled} onClick={onRun}>
              {isRunning || isStarting ? 'Running…' : output ? `Run ${stage.name} again` : `Run ${stage.name}`}
            </button>
            {inputNote && <span className="workshop-run-meta bench-input-note">{inputNote}</span>}
          </div>
          {startError && <p className="form-error">{startError}</p>}
          <StageStatus stage={stage} state={state} stale={isStale(stage, stageState)} hasOriginal={hasOriginal} defaults={defaults} />
        </div>

        {rows.map((row) => (
          <OutputRow
            key={row.label}
            label={row.label}
            hasOriginal={hasOriginal}
            original={row.original}
            current={live || output ? row.current : null}
            writing={Boolean(live) && state?.status === 'running'}
          />
        ))}
      </div>
    </section>
  );
}

function StageError({ stage, error }) {
  return (
    <section className="bench-stage" data-stage={stage.key}>
      <header className="bench-stage-header">
        <span className="workshop-stage-number">Stage {stage.number}</span>
        <h2>{stage.name}</h2>
      </header>
      <p className="form-error">This stage couldn&apos;t be shown: {String(error?.message ?? error)}</p>
    </section>
  );
}

function OutputRow({ label, hasOriginal, original, current, writing }) {
  return (
    <>
      <p className="bench-row-label">{label}</p>
      {hasOriginal && <div className="bench-cell workshop-compare-cell">{original}</div>}
      <div className="bench-cell workshop-compare-cell is-current">
        {/* While the stage writes, what it hasn't reached yet reads "Writing…", not "Nothing". */}
        <WritingContext.Provider value={writing}>{current ?? <p className="workshop-compare-empty">Not run yet</p>}</WritingContext.Provider>
      </div>
    </>
  );
}

function StagePrompts({ stage, defaults, hasOriginal, config, onConfigChange }) {
  const latest = defaults?.systemPrompts?.[stage.number] ?? '';
  const originalPrompt = defaults?.sourcePrompts?.[stage.number] ?? null;
  const isLatest = config.systemPrompt.trim() === latest.trim();
  const latestVersion = defaults?.systemPromptVersions?.[stage.number];
  const originalVersion = defaults?.sourcePromptVersions?.[stage.number];
  const same = originalPrompt !== null && originalPrompt.trim() === config.systemPrompt.trim();

  return (
    <>
      {hasOriginal && (
        <div className="bench-cell">
          <p className="bench-prompt-label">Prompt{originalVersion ? ` (${versionLabel(originalVersion)})` : ''}</p>
          {originalPrompt ? (
            <textarea className="bench-prompt" value={originalPrompt} readOnly aria-label={`${stage.name} original prompt`} />
          ) : (
            <p className="workshop-compare-empty">This article&apos;s prompt for this stage wasn&apos;t saved.</p>
          )}
        </div>
      )}
      <div className="bench-cell">
        <p className="bench-prompt-label">
          {isLatest ? `Latest prompt${latestVersion ? ` (${versionLabel(latestVersion)})` : ''}` : 'Your edit'}
          {originalPrompt !== null && (
            <span className={`bench-badge${same ? '' : ' is-changed'}`}>{same ? 'No change' : 'Changed'}</span>
          )}
        </p>
        <textarea
          className="bench-prompt"
          value={config.systemPrompt}
          onChange={(e) => onConfigChange({ systemPrompt: e.target.value })}
          aria-label={`${stage.name} prompt`}
        />
        {!isLatest && latest && (
          <button type="button" className="link-button workshop-prompt-reset" onClick={() => onConfigChange({ systemPrompt: latest })}>
            Reset to the latest prompt
          </button>
        )}
      </div>
    </>
  );
}

function ModelPicker({ defaults, config, onConfigChange }) {
  const known = defaults?.knownModels?.[config.provider] ?? [];
  const models = config.model && config.model !== OTHER_MODEL && !known.includes(config.model) ? [config.model, ...known] : known;
  return (
    <>
      <div className="workshop-field-row">
        <label>
          <span className="workshop-field-label">Provider</span>
          <select value={config.provider} onChange={(e) => onConfigChange({ provider: e.target.value, model: defaults?.knownModels?.[e.target.value]?.[0] ?? OTHER_MODEL })}>
            {(defaults?.providers ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="workshop-field-label">Model</span>
          <select value={config.model} onChange={(e) => onConfigChange({ model: e.target.value })}>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
            <option value={OTHER_MODEL}>Other…</option>
          </select>
        </label>
      </div>
      {config.model === OTHER_MODEL && (
        <label>
          <span className="workshop-field-label">Custom model name</span>
          <input
            type="text"
            value={config.customModel}
            onChange={(e) => onConfigChange({ customModel: e.target.value })}
            placeholder="e.g. grok-4-1-fast-reasoning"
          />
        </label>
      )}
    </>
  );
}

function StageStatus({ stage, state, stale, hasOriginal, defaults }) {
  if (state?.status === 'running') return <p className="workshop-run-meta">Running. This can take a minute or two…</p>;
  const output = state?.output;
  return (
    <>
      {state?.status === 'error' && <p className="form-error">Failed: {state.error}</p>}
      {output ? (
        <p className="workshop-run-meta bench-output-meta">
          Last run: {[output.model, promptName(stage, output, defaults), formatCost(output.cost), formatTime(output.timeMs)].filter(Boolean).join(' · ')}
        </p>
      ) : (
        <p className="workshop-run-meta">
          Not run yet.{hasOriginal && stage.key !== 'counterarguer' ? " Until it runs, the next stage uses the original's output." : ''}
        </p>
      )}
      {stale && (
        <p className="bench-stale">
          Made from an earlier {stageByKey[stage.upstream].outputName} output. Run it again to use the current one.
        </p>
      )}
    </>
  );
}

function promptName(stage, output, defaults) {
  if (!stage.llm || !output.systemPrompt) return null;
  const prompt = output.systemPrompt.trim();
  if (prompt === defaults?.systemPrompts?.[stage.number]?.trim()) return 'latest prompt';
  if (prompt === defaults?.sourcePrompts?.[stage.number]?.trim()) return "the original's prompt";
  return 'edited prompt';
}

function formatCost(cost) {
  return typeof cost === 'number' && cost > 0 ? `$${cost.toFixed(4)}` : null;
}

function formatTime(ms) {
  return typeof ms === 'number' && ms > 0 ? `${(ms / 1000).toFixed(1)}s` : null;
}

/** Replaces the source article's live content with this workbench's (pipeline/workshop/publish.js). */
function PublishSection({ run, disabled, onPublished }) {
  const plan = run.publish;
  const [confirming, setConfirming] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState(null);
  const [justPublished, setJustPublished] = useState(false);

  async function publish() {
    setPublishing(true);
    setError(null);
    try {
      await api.post(`/api/workshop/runs/${run.id}/publish`, {});
      setJustPublished(true);
      setConfirming(false);
      onPublished();
    } catch (err) {
      setError(err.code ?? 'Could not publish it.');
    } finally {
      setPublishing(false);
    }
  }

  const what = !plan.ok
    ? null
    : plan.replacesArticle
      ? plan.includesRebuttals
        ? 'its article and rebuttals'
        : 'its article'
      : 'its rebuttals';
  const articleLink = <Link to={`/a/${run.sourceArticleId}`}>the live article</Link>;

  return (
    <section className="bench-publish">
      <h2>Replace the live article</h2>
      {plan.ok ? (
        <p>
          Puts this workbench&apos;s output ({what}) on {articleLink}, in place of what is there now. Everyone sees it
          straight away, and this page&apos;s left column becomes the new version.
        </p>
      ) : (
        <p className="workshop-run-meta">{plan.reason}</p>
      )}
      {plan.ok && plan.note && <p className="workshop-run-meta">{plan.note}</p>}
      {plan.ok && plan.published ? (
        <p className="bench-published">
          {justPublished ? 'Done: ' : ''}this is what {articleLink} shows
          {run.stageState?.published?.at ? ` (published ${formatDate(run.stageState.published.at)})` : ''}.
        </p>
      ) : confirming ? (
        <div className="bench-run-row">
          <span>Replace it for everyone?</span>
          <button type="button" className="button-primary" disabled={publishing || disabled} onClick={publish}>
            {publishing ? 'Replacing…' : 'Yes, replace it'}
          </button>
          <button type="button" className="link-button" disabled={publishing} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" className="button-primary" disabled={!plan.ok || disabled} onClick={() => setConfirming(true)}>
          Replace the live article
        </button>
      )}
      {error && <p className="form-error">{error}</p>}
    </section>
  );
}

function PastRuns({ runs }) {
  return (
    <>
      <h2 className="workshop-runs-title">Past workbenches</h2>
      {runs === null ? (
        <p className="empty-state">Loading…</p>
      ) : runs.length === 0 ? (
        <p className="empty-state">No workbenches yet.</p>
      ) : (
        <ul className="workshop-run-list">
          {runs.map((run) => (
            <li key={run.id}>
              <Link className="workshop-run-claim" to={`/workshop/${run.id}`} title={run.claimText}>
                {run.claimText}
              </Link>
              <span className={`workshop-status workshop-status-${run.status}`}>{run.status}</span>
              <span className="workshop-run-meta">
                {run.sourceArticleId ? 'From an article' : 'New claim'} · {formatDate(run.createdAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function formatDate(value) {
  return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
