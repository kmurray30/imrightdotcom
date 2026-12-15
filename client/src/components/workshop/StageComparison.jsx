/* Stage-by-stage comparison of a Workshop run with the original article's run:
 * each stage it re-ran, with the original's output beside this run's. Data
 * from GET /api/workshop/runs/:id/outputs (imright/scripts/workshop-outputs.js). */

const STAGES = [
  { key: 'conspirator', firstStage: 1, title: 'Conspirator', subtitle: 'Stage 1: angles and search queries' },
  { key: 'citations', firstStage: 1, title: 'Citations', subtitle: 'Stages 2–4: Wikipedia search, filter, extraction' },
  { key: 'tabloid', firstStage: 5, title: 'Tabloid Generator', subtitle: 'Stage 5: the article' },
  { key: 'counterarguer', firstStage: 7, title: 'Counterarguer', subtitle: "Stage 7: Bunky's rebuttals" },
];

function Empty() {
  return <p className="workshop-compare-empty">Nothing</p>;
}

function Paragraphs({ items }) {
  if (!items?.length) return <Empty />;
  return items.map((text, i) => <p key={i}>{text}</p>);
}

function conspiratorRows(original, current) {
  const angles = (output) =>
    output?.angles?.length ? (
      <ol className="workshop-compare-angles">
        {output.angles.map((angle, i) => (
          <li key={i}>
            {angle.argument}
            {angle.searchQueries.length > 0 && <span className="workshop-compare-queries">{angle.searchQueries.join(' · ')}</span>}
          </li>
        ))}
      </ol>
    ) : (
      <Empty />
    );
  const queries = (output) =>
    output?.searchQueries?.length ? (
      <ul className="workshop-compare-chips">
        {output.searchQueries.map((query) => (
          <li key={query}>{query}</li>
        ))}
      </ul>
    ) : (
      <Empty />
    );
  return [
    { label: 'Angles', original: angles(original), current: angles(current) },
    { label: 'Search queries', original: queries(original), current: queries(current) },
  ];
}

function citationRows(original, current) {
  const list = (output) =>
    output ? (
      <details className="workshop-compare-details">
        <summary>
          {output.total} citation{output.total === 1 ? '' : 's'} from {output.byQuery.length} quer
          {output.byQuery.length === 1 ? 'y' : 'ies'}
        </summary>
        {output.byQuery.map(({ query, citations }) => (
          <div key={query} className="workshop-compare-citation-group">
            <p className="workshop-compare-query">{query}</p>
            {citations.length === 0 ? (
              <Empty />
            ) : (
              <ul>
                {citations.map((citation, i) => (
                  <li key={i}>
                    {citation.link ? (
                      <a href={citation.link} target="_blank" rel="noreferrer">
                        {citation.title || citation.link}
                      </a>
                    ) : (
                      citation.title
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </details>
    ) : (
      <Empty />
    );
  return [{ label: 'Found', original: list(original), current: list(current) }];
}

function tabloidRows(original, current) {
  if (original?.unparsed || current?.unparsed) {
    const raw = (output) => (output?.unparsed ? <pre className="workshop-stage-config-dump">{output.unparsed}</pre> : null);
    return [{ label: 'Raw output', original: raw(original), current: raw(current) }];
  }
  const sectionCount = Math.max(original?.sections?.length ?? 0, current?.sections?.length ?? 0);
  const section = (output, i) => {
    const s = output?.sections?.[i];
    if (!s) return <Empty />;
    return (
      <>
        <p className="workshop-compare-heading">{s.heading}</p>
        <Paragraphs items={s.paragraphs} />
      </>
    );
  };
  return [
    {
      label: 'Headline',
      original: original?.headline ? <p className="workshop-compare-headline">{original.headline}</p> : <Empty />,
      current: current?.headline ? <p className="workshop-compare-headline">{current.headline}</p> : <Empty />,
    },
    { label: 'Intro', original: <Paragraphs items={original?.intro} />, current: <Paragraphs items={current?.intro} /> },
    ...Array.from({ length: sectionCount }, (_, i) => ({
      label: `Section ${i + 1}`,
      original: section(original, i),
      current: section(current, i),
    })),
    {
      label: 'Conclusion',
      original: <Paragraphs items={original?.conclusion} />,
      current: <Paragraphs items={current?.conclusion} />,
    },
  ];
}

function counterarguerRows(original, current) {
  const sectionCount = Math.max(original?.sections?.length ?? 0, current?.sections?.length ?? 0);
  const rebuttal = (output, i) => {
    const s = output?.sections?.[i];
    if (!s) return <Empty />;
    return (
      <>
        <p className="workshop-compare-heading">{s.heading}</p>
        {s.error ? (
          <p className="form-error">Failed: {s.error}</p>
        ) : (
          <>
            {s.blurb && <p className="workshop-compare-blurb">“{s.blurb}”</p>}
            <Paragraphs items={s.analysis.split(/\n\s*\n/).filter(Boolean)} />
          </>
        )}
      </>
    );
  };
  return Array.from({ length: sectionCount }, (_, i) => ({
    label: `Section ${i + 1}`,
    original: rebuttal(original, i),
    current: rebuttal(current, i),
  }));
}

const ROWS = { conspirator: conspiratorRows, citations: citationRows, tabloid: tabloidRows, counterarguer: counterarguerRows };

export function StageComparison({ outputs }) {
  const { startStage, run, original } = outputs;
  const hasOriginal = Boolean(original);
  const reran = STAGES.filter((stage) => stage.firstStage >= startStage);
  const reused = STAGES.filter((stage) => !reran.includes(stage));

  return (
    <div className={`workshop-compare${hasOriginal ? '' : ' is-single'}`}>
      {reused.length > 0 && (
        <p className="workshop-compare-note">
          {reused.map((stage) => stage.title).join(', ')}: reused from the original article unchanged.
        </p>
      )}
      {!hasOriginal && <p className="workshop-compare-note">This run didn't start from an article, so there is no original to compare with.</p>}
      {reran.map((stage) => {
        const rows = ROWS[stage.key](original?.[stage.key], run?.[stage.key]);
        return (
          <section key={stage.key} className="workshop-compare-stage">
            <header className="workshop-compare-stage-header">
              <h3>{stage.title}</h3>
              <span className="workshop-run-meta">{stage.subtitle}</span>
            </header>
            <div className="workshop-compare-grid" role="table">
              <div className="workshop-compare-row workshop-compare-columns" role="row">
                <span role="columnheader" />
                {hasOriginal && <span role="columnheader">Original</span>}
                <span role="columnheader">This run</span>
              </div>
              {rows.length === 0 ? (
                <div className="workshop-compare-row" role="row">
                  <span className="workshop-compare-rowlabel" role="rowheader" />
                  {hasOriginal && <div role="cell"><Empty /></div>}
                  <div role="cell"><Empty /></div>
                </div>
              ) : (
                rows.map((row) => (
                  <div key={row.label} className="workshop-compare-row" role="row">
                    <span className="workshop-compare-rowlabel" role="rowheader">
                      {row.label}
                    </span>
                    {hasOriginal && (
                      <div className="workshop-compare-cell" role="cell" data-column="Original">
                        {row.original ?? <Empty />}
                      </div>
                    )}
                    <div className="workshop-compare-cell is-current" role="cell" data-column="This run">
                      {row.current ?? <Empty />}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
