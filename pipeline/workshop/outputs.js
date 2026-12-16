/**
 * What each pipeline stage produced, read from a run's stored debug data
 * (pipeline_debug.debug_data for a real article, workshop_runs.result_data
 * for a Workshop run — the same shape), for the Workshop's stage-by-stage
 * comparison. Plain data only: the page renders it.
 */

import { parseJsonFromLlmResponse } from '../../lib/parse-json.js';
import { asText } from '../../lib/as-text.js';

/** Paragraph text with the tabloid's citation links, "[phrase](12)", reduced to the phrase. */
function plainText(paragraph) {
  return asText(paragraph).replace(/\[([^\]]*)\]\(\d+\)/g, '$1').trim();
}

function asList(value) {
  return Array.isArray(value) ? value : [];
}

function paragraphs(value) {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value]).map(plainText).filter(Boolean);
}

function conspiratorOutput(conspiracy) {
  if (!conspiracy) return null;
  return {
    angles: asList(conspiracy.angles).map((angle) => ({
      argument: asText(angle?.argument),
      searchQueries: asList(angle?.search_queries).map(asText).filter(Boolean),
    })),
    searchQueries: asList(conspiracy.search_queries).map(asText).filter(Boolean),
  };
}

/** Stages 2–4: the citations found, grouped by the search query that found them. */
function citationsOutput(extracted) {
  if (!extracted) return null;
  const byQuery = [];
  let total = 0;
  for (const [query, items] of Object.entries(extracted)) {
    if (!Array.isArray(items)) continue;
    const citations = items.map((item) => ({ title: asText(item?.title), link: typeof item?.link === 'string' ? item.link : null }));
    total += citations.length;
    byQuery.push({ query, citations });
  }
  return { total, byQuery };
}

function tabloidOutput(rawOutput) {
  if (!rawOutput) return null;
  let parsed;
  try {
    parsed = parseJsonFromLlmResponse(rawOutput);
  } catch {
    return { unparsed: rawOutput };
  }
  const article = parsed?.article ?? parsed ?? {};
  const plan = parsed?.chain_of_thought ?? {};
  return {
    problem: asText(plan.problem),
    thesis: asText(plan.thesis),
    headline: asText(article.headline),
    intro: paragraphs(article.intro),
    sections: asList(article.sections).map((section) => ({
      heading: asText(section?.heading),
      paragraphs: paragraphs(section?.paragraphs),
    })),
    conclusion: paragraphs(article.conclusion),
  };
}

/** The counterarguer's raw output is one block per section: "--- Section 0: Heading ---\n{json}". */
function counterarguerOutput(rawOutput) {
  if (!rawOutput) return null;
  const blocks = rawOutput.split(/^--- Section (\d+): (.*) ---$/m);
  const sections = [];
  for (let i = 1; i + 2 < blocks.length; i += 3) {
    const heading = blocks[i + 1];
    const content = blocks[i + 2].trim();
    if (content.startsWith('ERROR:')) {
      sections.push({ heading, threat: '', type: '', severity: '', blurb: '', analysis: '', error: content.slice('ERROR:'.length).trim() });
      continue;
    }
    try {
      const parsed = parseJsonFromLlmResponse(content);
      sections.push({
        heading,
        threat: asText(parsed?.threat),
        type: asText(parsed?.type),
        severity: asText(parsed?.severity).toLowerCase(),
        blurb: asText(parsed?.blurb),
        analysis: asText(parsed?.analysis),
      });
    } catch {
      sections.push({ heading, threat: '', type: '', severity: '', blurb: '', analysis: content });
    }
  }
  return { sections };
}

/**
 * @param {object|null} debugData
 * @returns {null | { conspirator, citations, tabloid, counterarguer }} each null when that stage left nothing
 */
export function stageOutputs(debugData) {
  if (!debugData) return null;
  return {
    conspirator: conspiratorOutput(debugData.conspiracy),
    citations: citationsOutput(debugData.extracted),
    tabloid: tabloidOutput(debugData.tabloidRawOutput),
    counterarguer: counterarguerOutput(debugData.counterarguerRawOutput),
  };
}
