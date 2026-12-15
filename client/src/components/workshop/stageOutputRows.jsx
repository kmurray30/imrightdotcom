/* One stage's output as labelled rows (Angles, Headline, Section 1, ...), each with the original
 * article's version and the workbench's, so the two line up row by row on the Workshop page.
 * Data: stageOutputs() in pipeline/workshop/outputs.js. */

import { createContext, useContext } from 'react';

/** True inside a cell whose stage is still writing: a missing piece is still to come. */
export const WritingContext = createContext(false);

export function Empty() {
  const writing = useContext(WritingContext);
  return writing ? <p className="workshop-compare-empty is-writing">Writing…</p> : <p className="workshop-compare-empty">Nothing</p>;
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
  const plan = (output, field) => (output?.[field] ? <p>{output[field]}</p> : <Empty />);
  const hasPlan = [original, current].some((output) => output?.problem || output?.thesis);
  return [
    ...(hasPlan
      ? [
          { label: 'Problem', original: plan(original, 'problem'), current: plan(current, 'problem') },
          { label: 'Thesis', original: plan(original, 'thesis'), current: plan(current, 'thesis') },
        ]
      : []),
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
            <Paragraphs items={String(s.analysis ?? '').split(/\n\s*\n/).filter(Boolean)} />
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

/** @returns {Array<{ label: string, original: React.ReactNode, current: React.ReactNode }>} */
export function stageOutputRows(key, original, current) {
  return ROWS[key](original, current);
}
