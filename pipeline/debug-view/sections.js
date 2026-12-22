/**
 * The sections of the pipeline debug page, in page order. Each takes the context from
 * context.js and returns its HTML.
 */

import { wikiUrl, escapeHtml, formatTime, formatMessageContent, formatTabloidUserContent } from './context.js';

/** Overview: the research steps beside the finished article's citations. */
export function renderOverview(ctx) {
  const { angles, consolidatedSearchQueries, tabloidArticle, usedRefIdsSet, refsPerTerm, urlToRefNum, refNumToCitation } = ctx;
  let html = '';
  const overviewArgs = angles.map((a) => ({
    argument: a.argument ?? '',
    search_queries: a.search_queries ?? [],
    keep: true,
  }));
  const overviewSectionId = 'overview';
  html += `
    <section id="${overviewSectionId}">
      <h2 class="section-toggle">Overview</h2>
      <div class="section-content">
        <p class="section-blurb">Side-by-side waterfall. Left: the two-step research pipeline — argument ideas brainstormed by the Conspirator (with their per-angle query hints), then the consolidated search queries that were actually run, with the references they returned. Right: the final tabloid article sections with the references each ended up citing. Hover a reference to see its excerpt.</p>
        <div class="overview-panes" id="overview-panes">
          <div class="overview-pane" id="overview-left">
            <h3>Step 1 — Argument ideas</h3>
`;
  for (let argIdx = 0; argIdx < overviewArgs.length; argIdx++) {
    const overviewArg = overviewArgs[argIdx];
    html += `            <div class="overview-arg">
              <div class="overview-arg-title">${escapeHtml(overviewArg.argument)}</div>
`;
    for (const queryIdea of (overviewArg.search_queries ?? [])) {
      html += `              <div class="overview-term">
                <div class="overview-term-title" style="color:#888;font-style:italic;">${escapeHtml(queryIdea)}</div>
              </div>
`;
    }
    html += `            </div>
`;
  }
  html += `            <h3 style="margin-top:1.5rem;">Step 2 — Consolidated search queries</h3>
`;
  const searchQueriesForOverview = consolidatedSearchQueries.length > 0
    ? consolidatedSearchQueries
    : [...new Set(angles.flatMap((a) => a.search_queries ?? []))];
  for (const searchTerm of searchQueriesForOverview) {
    const refs = refsPerTerm[searchTerm] ?? [];
    const validCount = refs.filter((r) => !r.dead).length;
    const usedCount = refs.filter(
      (r) => !r.dead && usedRefIdsSet.has(urlToRefNum.get(r.link))
    ).length;
    const countsLabel = refs.length > 0
      ? `(${refs.length} refs, ${validCount} valid, ${usedCount} used)`
      : '(no refs)';
    html += `            <div class="overview-arg">
              <div class="overview-term">
                <div class="overview-term-title">${escapeHtml(searchTerm)} ${countsLabel}</div>
`;
    for (const ref of refs) {
      const refNum = ref.dead ? null : urlToRefNum.get(ref.link);
      const titleDisplay = ref.dead ? escapeHtml(ref.link) : escapeHtml(ref.title || ref.link);
      const deadBadge = ref.dead ? ` <span class="ref-dead">DEAD</span>` : '';
      const usedBadge = refNum != null && usedRefIdsSet.has(refNum)
        ? ' <span class="ref-used">USED</span>'
        : '';
      const tooltipContent = escapeHtml(ref.content || 'No excerpt.');
      html += `                <div class="overview-ref">${refNum != null ? `[${refNum}] ` : ''}<a href="${escapeHtml(ref.link ?? '#')}" target="_blank" rel="noopener">${titleDisplay}</a>${deadBadge}${usedBadge}<span class="overview-ref-tooltip">${tooltipContent}</span></div>
`;
    }
    html += `              </div>
            </div>
`;
  }
  html += `          </div>
          <div class="overview-pane" id="overview-right">
            <h3>Final arguments</h3>
`;
  if (tabloidArticle?.introUsedRefIds?.length > 0) {
    const introRefIds = [...new Set(tabloidArticle.introUsedRefIds)];
    html += `            <div class="overview-arg">
              <div class="overview-arg-title">Intro</div>
`;
    for (const refNum of introRefIds) {
      const citation = refNumToCitation.get(refNum);
      const titleDisplay = citation
        ? escapeHtml(citation.title || citation.link)
        : `Ref ${refNum}`;
      const tooltipContent = citation?.content ? escapeHtml(citation.content) : 'No excerpt.';
      html += `              <div class="overview-ref">[${refNum}] <a href="${citation ? escapeHtml(citation.link) : '#'}" target="_blank" rel="noopener">${titleDisplay}</a><span class="overview-ref-tooltip">${tooltipContent}</span></div>
`;
    }
    html += `            </div>
`;
  }
  for (const section of tabloidArticle?.sections ?? []) {
    const usedRefIds = [...new Set(section.usedRefIds ?? [])];
    if (usedRefIds.length === 0) continue;
    html += `            <div class="overview-arg">
              <div class="overview-arg-title">${escapeHtml(section.heading)}</div>
`;
    for (const refNum of usedRefIds) {
      const citation = refNumToCitation.get(refNum);
      const titleDisplay = citation
        ? escapeHtml(citation.title || citation.link)
        : `Ref ${refNum}`;
      const tooltipContent = citation?.content ? escapeHtml(citation.content) : 'No excerpt.';
      html += `              <div class="overview-ref">[${refNum}] <a href="${citation ? escapeHtml(citation.link) : '#'}" target="_blank" rel="noopener">${titleDisplay}</a><span class="overview-ref-tooltip">${tooltipContent}</span></div>
`;
    }
    html += `            </div>
`;
  }
  if (tabloidArticle?.conclusionUsedRefIds?.length > 0) {
    const conclusionRefIds = [...new Set(tabloidArticle.conclusionUsedRefIds)];
    html += `            <div class="overview-arg">
              <div class="overview-arg-title">Conclusion</div>
`;
    for (const refNum of conclusionRefIds) {
      const citation = refNumToCitation.get(refNum);
      const titleDisplay = citation
        ? escapeHtml(citation.title || citation.link)
        : `Ref ${refNum}`;
      const tooltipContent = citation?.content ? escapeHtml(citation.content) : 'No excerpt.';
      html += `              <div class="overview-ref">[${refNum}] <a href="${citation ? escapeHtml(citation.link) : '#'}" target="_blank" rel="noopener">${titleDisplay}</a><span class="overview-ref-tooltip">${tooltipContent}</span></div>
`;
    }
    html += `            </div>
`;
  }
  html += `          </div>
        </div>
      </div>
    </section>
`;
  return html;
}

/** Stage 1: the Conspirator's raw input and output, angles and search queries. */
export function renderConspirator(ctx) {
  const { angles, consolidatedSearchQueries, conspiratorArgCount, conspiratorSearchTermCount, conspiratorRawInput, conspiratorRawOutput, conspiratorStage } = ctx;
  let html = '';
  const conspiratorInputTokens = conspiratorStage?.inputTokens ?? 0;
  const conspiratorOutputTokens = conspiratorStage?.outputTokens ?? 0;
  html += `
    <section id="conspirator">
      <h2 class="section-toggle">Conspirator (${conspiratorArgCount} argument ideas → ${conspiratorSearchTermCount} search queries)</h2>
      <div class="section-content">
        <p class="section-blurb">Stage 1. Two Grok turns in one call. Turn 1: brainstorm bad-faith argument angles and per-angle query ideas. Turn 2 (same conversation): look at all the query ideas and consolidate them into the final ${conspiratorSearchTermCount} highest-value, deduplicated search queries that the Wiki searcher will actually run.</p>
        <div class="ref-item">
          <div class="term-toggle collapsed">Input (${conspiratorInputTokens} tokens)</div>
          <div class="term-content collapsed">
`;
  if (conspiratorRawInput) {
    for (const [groupKey, groupLabel] of [['anglesMessages', 'Turn 1 — argument ideas'], ['consolidationMessages', 'Turn 2 — consolidation']]) {
      const messages = conspiratorRawInput[groupKey] ?? (groupKey === 'anglesMessages' ? conspiratorRawInput.angles ?? [] : []);
      if (messages.length === 0) continue;
      html += `            <div class="ref-item">
              <div class="term-toggle collapsed">${escapeHtml(groupLabel)}</div>
              <div class="term-content collapsed">
`;
      for (let idx = 0; idx < messages.length; idx++) {
        const msg = messages[idx];
        const role = msg?.role ?? 'unknown';
        const content = msg?.content ?? '';
        html += `                <div class="ref-item">
                  <div class="term-toggle collapsed">${escapeHtml(role)}</div>
                  <div class="term-content collapsed">
                    <pre class="grok-pre">${formatMessageContent(content)}</pre>
                  </div>
                </div>
`;
      }
      html += `              </div>
            </div>
`;
    }
  } else {
    html += `            <p class="no-data">No raw input (re-run pipeline to capture).</p>\n`;
  }
  html += `          </div>
        </div>
        <div class="ref-item">
          <div class="term-toggle collapsed">Output (${conspiratorOutputTokens} tokens)</div>
          <div class="term-content collapsed">
`;
  if (conspiratorRawOutput) {
    let outputFormatted = conspiratorRawOutput;
    try {
      let content = conspiratorRawOutput.trim();
      const codeBlockMatch = content.match(/^```(?:json)?\s*([\s\S]*?)```\s*$/);
      if (codeBlockMatch) content = codeBlockMatch[1].trim();
      const parsed = JSON.parse(content);
      outputFormatted = JSON.stringify(parsed, null, 2);
    } catch {
      // Keep as-is (plain text)
    }
    html += `            <pre class="grok-pre">${escapeHtml(outputFormatted)}</pre>\n`;
  } else {
    html += `            <p class="no-data">No raw output (re-run pipeline to capture).</p>\n`;
  }
  html += `          </div>
        </div>
        <div class="ref-item">
          <div class="term-toggle">Argument ideas (Turn 1)</div>
          <div class="term-content">
`;
  if (angles.length > 0) {
    for (const angle of angles) {
      html += `            <p><strong>${escapeHtml(angle.argument ?? '')}</strong></p>\n`;
      const queries = angle.search_queries ?? [];
      if (queries.length > 0) {
        html += `            <ul style="color:#888;font-style:italic;">\n`;
        for (const query of queries) {
          html += `              <li>${escapeHtml(query)}</li>\n`;
        }
        html += `            </ul>\n`;
      }
    }
  } else {
    html += `            <p class="no-data">No conspiracy data available.</p>\n`;
  }
  html += `          </div>
        </div>
        <div class="ref-item">
          <div class="term-toggle">Consolidated search queries (Turn 2)</div>
          <div class="term-content">
`;
  if (consolidatedSearchQueries.length > 0) {
    html += `            <ol>\n`;
    for (const query of consolidatedSearchQueries) {
      html += `              <li>${escapeHtml(query)}</li>\n`;
    }
    html += `            </ol>\n`;
  } else {
    html += `            <p class="no-data">No consolidated queries (re-run pipeline to capture).</p>\n`;
  }
  html += `          </div>
        </div>
      </div>
    </section>
`;
  return html;
}

/** Stages 2 and 3: the Wikipedia articles found, and which were kept. */
export function renderArticlesFound(ctx) {
  const { searchQueryArticleTitles, dedupedTitles, filteredTitlesSet } = ctx;
  let html = '';
  const titleToQueries = new Map();
  for (const [query, titles] of Object.entries(searchQueryArticleTitles)) {
    for (const title of titles ?? []) {
      if (!titleToQueries.has(title)) titleToQueries.set(title, []);
      titleToQueries.get(title).push(query);
    }
  }
  html += `
    <section id="articles-found">
      <h2 class="section-toggle collapsed">Articles found (${dedupedTitles.length} unique, ${filteredTitlesSet.size} kept)</h2>
      <div class="section-content collapsed">
        <p class="section-blurb">Stages 2 and 3. Every Wikipedia article that came back from the Conspirator's search queries, grouped by which query surfaced it. Pages the Wiki filterer judged irrelevant are marked "filtered out"; the rest move on to citation extraction.</p>
        <div class="ref-item">
          <div class="term-toggle">Listed per search term</div>
          <div class="term-content">
`;
  const queryEntries = Object.entries(searchQueryArticleTitles);
  if (queryEntries.length > 0) {
    for (const [query, titles] of queryEntries) {
      html += `            <p><strong>${escapeHtml(query)}</strong> (${(titles ?? []).length})</p>\n            <ul>\n`;
      for (const title of titles ?? []) {
        html += `              <li><a href="${escapeHtml(wikiUrl(title))}" target="_blank" rel="noopener">${escapeHtml(title)}</a></li>\n`;
      }
      html += `            </ul>\n`;
    }
  } else {
    html += `            <p class="no-data">No search query data available.</p>\n`;
  }
  html += `          </div>
        </div>
        <div class="ref-item">
          <div class="term-toggle collapsed">Full list</div>
          <div class="term-content collapsed">
            <p class="count">${dedupedTitles.length} unique articles, ${filteredTitlesSet.size} kept</p>
            <ul class="deduped-list">
`;
  for (const title of dedupedTitles) {
    const queries = titleToQueries.get(title) ?? [];
    const termsLabel = queries.length > 0 ? ` [${queries.map((q) => escapeHtml(q)).join(', ')}]` : '';
    const filteredOut = !filteredTitlesSet.has(title);
    const statusLabel = filteredOut ? ' <span class="ref-dead">filtered out</span>' : ' <span class="article-kept">kept</span>';
    html += `              <li><a href="${escapeHtml(wikiUrl(title))}" target="_blank" rel="noopener">${escapeHtml(title)}</a>${termsLabel}${statusLabel}</li>\n`;
  }
  html += `            </ul>
          </div>
        </div>
      </div>
    </section>
`;
  return html;
}

/** Stage 4: link-check results and timings. */
export function renderLinkValidation(ctx) {
  const { refStats, linkStats, validCount, whitelistedCount, validationChecks, validLinksCount, rawExtractedCount } = ctx;
  let html = '';
  const invalidCount = (linkStats?.results ?? []).filter((r) => r.linkStatus === 'invalid').length;
  const forbiddenCount = (linkStats?.results ?? []).filter(
    (r) => r.linkStatus === 'forbidden' || r.linkStatus === 'unknown'
  ).length;
  const timeoutCount = (linkStats?.results ?? []).filter((r) => r.linkStatus === 'timeout').length;
  const effectiveTimeMs = linkStats?.effectiveTimeMs ?? null;
  const retries = refStats?.retries ?? 0;

  html += `
    <section id="link-validation">
      <h2 class="section-toggle">Link validation (${rawExtractedCount ?? '—'} total, ${validationChecks} checked, ${validLinksCount} valid)</h2>
      <div class="section-content">
        <p class="section-blurb">Part of stage 4. Every outbound citation link the Ref extractor pulled off a Wikipedia page is HEAD-checked (with a whitelist for known-good domains). Dead, forbidden, or timed-out links are dropped before Grok ever sees them, so the tabloid won't cite anything that 404s.</p>
`;
  if (linkStats?.results?.length > 0 || refStats) {
    const rawDisplay = rawExtractedCount != null ? rawExtractedCount : '—';
    const totalTimeDisplay = effectiveTimeMs != null ? formatTime(effectiveTimeMs) : (linkStats?.totalTimeMs != null ? formatTime(linkStats.totalTimeMs) : '—');

    html += `        <table class="link-stats-table">
          <tr><th>Raw extracted</th><td>${rawDisplay}</td></tr>
          <tr><th>Links to validate</th><td>${validationChecks}</td></tr>
          <tr class="link-stat-toggle collapsed">
            <th>Valid links</th>
            <td>${validLinksCount}</td>
          </tr>
          <tr class="link-stat-details collapsed">
            <td colspan="2" style="padding-left: 1.5em;">
              <table style="margin: 0; border: none; font-size: 0.9rem;">
                <tr><th style="text-align: left;">Valid</th><td style="text-align: right;">${validCount}</td></tr>
                <tr><th style="text-align: left;">Invalid</th><td style="text-align: right;">${invalidCount}</td></tr>
                <tr><th style="text-align: left;">Forbidden</th><td style="text-align: right;">${forbiddenCount}</td></tr>
                <tr><th style="text-align: left;">Whitelisted</th><td style="text-align: right;">${whitelistedCount}</td></tr>
                <tr><th style="text-align: left;">Timeout</th><td style="text-align: right;">${timeoutCount}</td></tr>
              </table>
            </td>
          </tr>
          <tr class="link-stat-toggle collapsed">
            <th>Total time</th>
            <td>${totalTimeDisplay}</td>
          </tr>
          <tr class="link-stat-details collapsed">
            <td colspan="2" style="padding-left: 1.5em;">
`;
    if (linkStats?.results?.length > 0) {
      const avgMs = linkStats.averageTimeMs ?? 0;
      const medMs = linkStats.medianTimeMs ?? 0;
      const allTimes = (linkStats.results ?? []).map((r) => r.timeMs ?? 0).filter((t) => t > 0);
      const maxMs = allTimes.length ? Math.max(...allTimes) : 0;
      const validTimes = (linkStats.results ?? []).filter((r) => r.linkStatus === 'probably_valid').map((r) => r.timeMs ?? 0).filter((t) => t > 0);
      const maxValidMs = validTimes.length ? Math.max(...validTimes) : 0;
      html += `        <table style="margin: 0; border: none; font-size: 0.9rem;">
          <tr><th style="text-align: left;">Retries</th><td style="text-align: right;">${retries}</td></tr>
          <tr><th style="text-align: left;">Average per link</th><td style="text-align: right;">${formatTime(avgMs)}</td></tr>
          <tr><th style="text-align: left;">Median</th><td style="text-align: right;">${formatTime(medMs)}</td></tr>
          <tr><th style="text-align: left;">Max</th><td style="text-align: right;">${formatTime(maxMs)}</td></tr>
          <tr><th style="text-align: left;">Max valid time</th><td style="text-align: right;">${formatTime(maxValidMs)}</td></tr>
        </table>
`;
    }
    html += `            </td>
          </tr>
        </table>
`;
    if (linkStats?.results?.length > 0) {
      html += `        <div class="ref-item" style="margin-top: 1rem;">
          <div class="term-toggle collapsed">Full results</div>
          <div class="term-content collapsed">
            <div class="link-results-list">
`;
      linkStats.results.forEach((result, index) => {
        const statusClass =
          result.linkStatus === 'invalid'
            ? 'ref-dead'
            : result.linkStatus === 'probably_valid'
              ? ''
              : result.linkStatus === 'whitelisted'
                ? 'ref-whitelisted'
                : result.linkStatus === 'timeout'
                  ? 'ref-timeout'
                  : 'ref-forbidden';
        const statusLabel =
          result.linkStatus === 'invalid'
            ? 'INVALID'
            : result.linkStatus === 'probably_valid'
              ? 'OK'
              : result.linkStatus === 'whitelisted'
                ? 'WHITELISTED'
                : result.linkStatus === 'timeout'
                  ? 'TIMEOUT'
                  : 'FORBIDDEN';
        html += `
          <div class="ref-item">
            <div class="ref-toggle collapsed">
              <strong>${index + 1}.</strong> <a href="${escapeHtml(result.url)}" target="_blank" rel="noopener">${escapeHtml(result.url)}</a>
              <span class="${statusClass}">${statusLabel}</span>
              ${result.detail ? ` — ${escapeHtml(result.detail)}` : ''}
              — ${result.cached ? 'cached' : formatTime(result.timeMs ?? 0)}
            </div>
            <div class="ref-details collapsed">
              <p><strong>URL:</strong> <a href="${escapeHtml(result.url)}" target="_blank" rel="noopener">${escapeHtml(result.url)}</a></p>
              <p><strong>Status:</strong> ${escapeHtml(result.linkStatus ?? '')}</p>
              ${result.issueType ? `<p><strong>Issue type:</strong> ${escapeHtml(result.issueType)}</p>` : ''}
              ${result.detail ? `<p><strong>Detail:</strong> ${escapeHtml(result.detail)}</p>` : ''}
              <p><strong>Time:</strong> ${result.cached ? 'not checked: result from the link cache' : formatTime(result.timeMs ?? 0)}</p>
              ${result.round ? `<p><strong>Round:</strong> ${result.round}</p>` : ''}
            </div>
          </div>
`;
      });
      html += `            </div>
          </div>
        </div>
`;
    }
  } else {
    html += `        <p class="no-data">No link validation data (run pipeline with link check enabled).</p>\n`;
  }
  html += `      </div>\n    </section>\n`;
  return html;
}

/** Stage 4: the surviving citations by search term. */
export function renderReferences(ctx) {
  const { angles, usedRefIdsSet, refsPerTerm, urlToRefNum, validLinksCount } = ctx;
  let html = '';
  html += `
    <section id="references">
      <h2 class="section-toggle">References (${validLinksCount})</h2>
      <div class="section-content">
        <p class="section-blurb">Rest of stage 4. The surviving citations, grouped by argument and then by search term. Each entry shows the sentence excerpt the Ref extractor pulled from Wikipedia; items tagged "USED" are ones the tabloid article actually linked to.</p>
`;
  const searchTermsShown = new Set();

  function renderRefsList(refs, termIndex, termKey) {
    let refsHtml = '';
    for (let index = 0; index < refs.length; index++) {
      const ref = refs[index];
      const refNum = ref.dead ? null : urlToRefNum.get(ref.link);
      const refId = refNum ? `ref-${refNum}` : `ref-${termKey}-${termIndex}-${index}`;
      const titleDisplay = ref.dead ? escapeHtml(ref.link) : escapeHtml(ref.title || ref.link);
      const deadBadge = ref.dead ? ` <span class="ref-dead">DEAD: ${escapeHtml(ref.deadReason ?? '')}</span>` : '';
      const usedBadge =
        refNum != null && usedRefIdsSet.has(refNum)
          ? ' <span class="ref-used">USED</span>'
          : '';
      const detailsContent = ref.content ? `<p class="top-ref__sentence">${escapeHtml(ref.content)}</p>` : '<p class="no-data">No excerpt.</p>';
      refsHtml += `
            <div class="ref-item">
              <div class="ref-toggle collapsed">
                <strong>${ref.rank}.</strong> ${refNum ? `[${refNum}] ` : ''}<a href="${escapeHtml(ref.link)}" target="_blank" rel="noopener" ${refNum ? `id="${refId}"` : ''}>${titleDisplay}</a>${deadBadge}${usedBadge}
              </div>
              <div class="ref-details collapsed">
                ${detailsContent}
              </div>
            </div>
`;
    }
    return refsHtml;
  }

  if (angles.length > 0 || Object.keys(refsPerTerm).length > 0) {
    for (const angle of angles) {
      const argument = angle.argument ?? '';
      const searchQueries = angle.search_queries ?? [];
      let argTotalRefs = 0;
      let argValidRefs = 0;
      let argUsedRefs = 0;
      for (const query of searchQueries) {
        const refs = refsPerTerm[query] ?? [];
        argTotalRefs += refs.length;
        argValidRefs += refs.filter((r) => !r.dead).length;
        argUsedRefs += refs.filter(
          (r) => !r.dead && usedRefIdsSet.has(urlToRefNum.get(r.link))
        ).length;
        searchTermsShown.add(query);
      }
      if (argTotalRefs === 0) continue;
      const argRefsLabel = argTotalRefs === 1 ? 'ref' : 'refs';
      html += `
        <div class="ref-item">
          <div class="term-toggle collapsed">${escapeHtml(argument)} (${argTotalRefs} ${argRefsLabel}, ${argValidRefs} valid, ${argUsedRefs} used)</div>
          <div class="term-content collapsed">
`;
      for (const searchTerm of searchQueries) {
        const refs = refsPerTerm[searchTerm] ?? [];
        if (refs.length === 0) continue;
        const validRefCount = refs.filter((r) => !r.dead).length;
        const usedRefCount = refs.filter(
          (r) => !r.dead && usedRefIdsSet.has(urlToRefNum.get(r.link))
        ).length;
        const refsLabel = refs.length === 1 ? 'ref' : 'refs';
        html += `
          <div class="ref-item">
            <div class="term-toggle collapsed">${escapeHtml(searchTerm)} (${refs.length} ${refsLabel}, ${validRefCount} valid, ${usedRefCount} used)</div>
            <div class="term-content collapsed">
${renderRefsList(refs, searchQueries.indexOf(searchTerm), searchTerm)}
          </div>
        </div>
`;
      }
      html += `        </div>\n      </div>\n`;
    }

    // Orphan terms not in any angle (e.g. Dead links (term unknown))
    const orphanTerms = Object.keys(refsPerTerm).filter((key) => !searchTermsShown.has(key));
    for (const searchTerm of orphanTerms) {
      const refs = refsPerTerm[searchTerm];
      const validRefCount = refs.filter((r) => !r.dead).length;
      const usedRefCount = refs.filter(
        (r) => !r.dead && usedRefIdsSet.has(urlToRefNum.get(r.link))
      ).length;
      const refsLabel = refs.length === 1 ? 'ref' : 'refs';
      html += `
        <div class="ref-item">
          <div class="term-toggle collapsed">${escapeHtml(searchTerm)} (${refs.length} ${refsLabel}, ${validRefCount} valid, ${usedRefCount} used)</div>
          <div class="term-content collapsed">
${renderRefsList(refs, 0, searchTerm)}
          </div>
        </div>
`;
    }
  } else {
    html += `        <p class="no-data">No extracted references.</p>\n`;
  }
  html += `      </div>\n    </section>\n`;
  return html;
}

/** Tokens, cost and time per stage. */
export function renderStats(ctx) {
  const { stages } = ctx;
  let html = '';
  html += `
    <section id="stats">
      <h2 class="section-toggle">Stats</h2>
      <div class="section-content">
        <p class="section-blurb">Per-stage token consumption, Grok API cost, and wall-clock time. Useful for spotting which stage is dragging or which one burned the most tokens on a given run.</p>
`;
  if (stages.length > 0) {
    let totalInput = 0;
    let totalOutput = 0;
    let totalCost = 0;
    let totalTime = 0;
    html += `        <table>
          <thead><tr><th>Stage</th><th>Name</th><th>Input tokens</th><th>Output tokens</th><th>Cost</th><th>Time</th></tr></thead>
          <tbody>
`;
    for (const row of stages) {
      totalInput += row.inputTokens ?? 0;
      totalOutput += row.outputTokens ?? 0;
      totalCost += row.cost ?? 0;
      totalTime += row.timeMs ?? 0;
      html += `            <tr>
              <td>${row.stage}/${stages.length > 0 ? Math.max(...stages.map((s) => s.stage)) : 6}</td>
              <td>${escapeHtml((row.name ?? '').replace(/\.\.\.$/, ''))}</td>
              <td>${(row.inputTokens ?? 0).toLocaleString()}</td>
              <td>${(row.outputTokens ?? 0).toLocaleString()}</td>
              <td>${((row.cost ?? 0) * 100).toFixed(2)}¢</td>
              <td>${formatTime(row.timeMs ?? 0)}</td>
            </tr>
`;
    }
    html += `            <tr style="font-weight: 600;">
              <td>Total</td>
              <td></td>
              <td>${totalInput.toLocaleString()}</td>
              <td>${totalOutput.toLocaleString()}</td>
              <td>${(totalCost * 100).toFixed(2)}¢</td>
              <td>${formatTime(totalTime)}</td>
            </tr>
          </tbody>
        </table>
`;
  } else {
    html += `        <p class="no-data">Not available (run pipeline to capture).</p>\n`;
  }
  html += `      </div>\n    </section>\n`;
  return html;
}

/** Stage 5: the article prompt, raw output and the citations each section used. */
export function renderTabloid(ctx) {
  const { tabloidArticle, tabloidSectionCount, tabloidLinkCount, refNumToCitation, tabloidRawInput, tabloidRawOutput, tabloidStage } = ctx;
  let html = '';
  const tabloidInputTokens = tabloidStage?.inputTokens ?? 0;
  const tabloidOutputTokens = tabloidStage?.outputTokens ?? 0;
  html += `
    <section id="tabloid">
      <h2 class="section-toggle">Tabloid (${tabloidSectionCount} sections, ${tabloidLinkCount} links)</h2>
      <div class="section-content">
        <p class="section-blurb">Stage 5. Grok is handed every validated citation (with id, title, and excerpt) and asked to write an intro, body sections, and a conclusion, linking to the supplied sources by id. This section shows the exact prompt sent, the raw JSON article back, and a per-section breakdown of which references ended up in the final piece.</p>
        <div class="ref-item">
          <div class="term-toggle collapsed">Input (${tabloidInputTokens} tokens)</div>
          <div class="term-content collapsed">
`;
  if (tabloidRawInput) {
    const tabloidMessages = tabloidRawInput.messages ?? [];
    for (let idx = 0; idx < tabloidMessages.length; idx++) {
      const msg = tabloidMessages[idx];
      const role = msg?.role ?? 'unknown';
      const content = msg?.content ?? '';
      const formatted =
        role === 'user' ? formatTabloidUserContent(content) : formatMessageContent(content);
      html += `            <div class="ref-item">
              <div class="term-toggle collapsed">${escapeHtml(role)}</div>
              <div class="term-content collapsed">
                <pre class="grok-pre">${formatted}</pre>
              </div>
            </div>
`;
    }
  } else {
    html += `            <p class="no-data">No raw input (re-run pipeline to capture).</p>\n`;
  }
  html += `          </div>
        </div>
        <div class="ref-item">
          <div class="term-toggle collapsed">Output (${tabloidOutputTokens} tokens)</div>
          <div class="term-content collapsed">
`;
  if (tabloidRawOutput) {
    let outputFormatted = tabloidRawOutput;
    try {
      let content = tabloidRawOutput.trim();
      const codeBlockMatch = content.match(/^```(?:json)?\s*([\s\S]*?)```\s*$/);
      if (codeBlockMatch) content = codeBlockMatch[1].trim();
      const parsed = JSON.parse(content);
      outputFormatted = JSON.stringify(parsed, null, 2);
    } catch {
      // Keep as-is (plain text)
    }
    html += `            <pre class="grok-pre">${escapeHtml(outputFormatted)}</pre>\n`;
  } else {
    html += `            <p class="no-data">No raw output (re-run pipeline to capture).</p>\n`;
  }
  html += `          </div>
        </div>
`;

  // Tabloid Overview: each section + refs used
  html += `        <div class="ref-item">
          <div class="term-toggle collapsed">Overview</div>
          <div class="term-content collapsed">
`;
  const hasOverview =
    (tabloidArticle?.introUsedRefIds?.length > 0) ||
    (tabloidArticle?.sections?.length > 0) ||
    (tabloidArticle?.conclusionUsedRefIds?.length > 0);
  if (hasOverview) {
    if (tabloidArticle?.introUsedRefIds?.length > 0) {
      const introRefIds = [...new Set(tabloidArticle.introUsedRefIds)];
      const introRefsLabel = introRefIds.length === 1 ? 'ref' : 'refs';
      html += `            <div class="ref-item">
              <div class="term-toggle collapsed">Intro (${introRefIds.length} ${introRefsLabel})</div>
              <div class="term-content collapsed">
`;
      for (const refNum of introRefIds) {
        const citation = refNumToCitation.get(refNum);
        const titleDisplay = citation
          ? escapeHtml(citation.title || citation.link)
          : `Ref ${refNum}`;
        const detailsContent = citation?.content
          ? `<p class="top-ref__sentence">${escapeHtml(citation.content)}</p>`
          : '<p class="no-data">No excerpt.</p>';
        html += `                <div class="ref-item">
                  <div class="ref-toggle collapsed">
                    <strong>[${refNum}]</strong> <a href="${citation ? escapeHtml(citation.link) : '#'}" target="_blank" rel="noopener">${titleDisplay}</a>
                  </div>
                  <div class="ref-details collapsed">
                    ${detailsContent}
                  </div>
                </div>
`;
      }
      html += `              </div>
            </div>
`;
    }
    for (const section of tabloidArticle?.sections ?? []) {
      const usedRefIds = [...new Set(section.usedRefIds ?? [])];
      const refsLabel = usedRefIds.length === 1 ? 'ref' : 'refs';
      html += `            <div class="ref-item">
              <div class="term-toggle collapsed">${escapeHtml(section.heading)} (${usedRefIds.length} ${refsLabel})</div>
              <div class="term-content collapsed">
`;
      for (const refNum of usedRefIds) {
        const citation = refNumToCitation.get(refNum);
        const titleDisplay = citation
          ? escapeHtml(citation.title || citation.link)
          : `Ref ${refNum}`;
        const detailsContent = citation?.content
          ? `<p class="top-ref__sentence">${escapeHtml(citation.content)}</p>`
          : '<p class="no-data">No excerpt.</p>';
        const refId = `ref-${refNum}`;
        html += `                <div class="ref-item">
                  <div class="ref-toggle collapsed">
                    <strong>[${refNum}]</strong> <a href="${citation ? escapeHtml(citation.link) : '#'}" target="_blank" rel="noopener" id="${refId}">${titleDisplay}</a>
                  </div>
                  <div class="ref-details collapsed">
                    ${detailsContent}
                  </div>
                </div>
`;
      }
      html += `              </div>
            </div>
`;
    }
    if (tabloidArticle?.conclusionUsedRefIds?.length > 0) {
      const conclusionRefIds = [...new Set(tabloidArticle.conclusionUsedRefIds)];
      const conclusionRefsLabel = conclusionRefIds.length === 1 ? 'ref' : 'refs';
      html += `            <div class="ref-item">
              <div class="term-header">
                <div class="term-toggle collapsed">Conclusion (${conclusionRefIds.length} ${conclusionRefsLabel})</div>
                <span class="term-collapse-btn"><button type="button" class="collapse-expand-all-btn" data-scope="term">Collapse all</button></span>
              </div>
              <div class="term-content collapsed">
`;
      for (const refNum of conclusionRefIds) {
        const citation = refNumToCitation.get(refNum);
        const titleDisplay = citation
          ? escapeHtml(citation.title || citation.link)
          : `Ref ${refNum}`;
        const detailsContent = citation?.content
          ? `<p class="top-ref__sentence">${escapeHtml(citation.content)}</p>`
          : '<p class="no-data">No excerpt.</p>';
        html += `                <div class="ref-item">
                  <div class="ref-toggle collapsed">
                    <strong>[${refNum}]</strong> <a href="${citation ? escapeHtml(citation.link) : '#'}" target="_blank" rel="noopener">${titleDisplay}</a>
                  </div>
                  <div class="ref-details collapsed">
                    ${detailsContent}
                  </div>
                </div>
`;
      }
      html += `              </div>
            </div>
`;
    }
  }
  if (!hasOverview) {
    html += `            <p class="no-data">No article structure (parse output_raw to see sections).</p>\n`;
  }
  html += `          </div>
        </div>
      </div>
    </section>
`;
  return html;
}

/** The lead photo: what was searched, every photo found and what the judge made of it. */
export function renderHeroPhoto({ heroPhoto }) {
  if (!heroPhoto) return '';
  const { search = {}, photos = [], picked, ms = {}, judgeFailed, error } = heroPhoto;
  const link = (url, text) => (/^https?:\/\//.test(url ?? '') ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${text}</a>` : text);
  const rows = photos
    .map((photo) => {
      const thumb = /^https?:\/\//.test(photo.thumb ?? '') ? `<img src="${escapeHtml(photo.thumb)}" alt="" height="90" loading="lazy">` : '';
      const score = photo.sees
        ? `${escapeHtml(photo.sees)}<br>fit ${Number(photo.fit)}, hero ${Number(photo.hero)}, ${escapeHtml(String(photo.type ?? ''))}${photo.clash ? ', misleading words' : ''}`
        : 'not a finalist';
      return `<tr><td>${thumb}</td><td>${photo.id === picked ? '<strong>Winner.</strong> ' : ''}${score}</td><td>${link(photo.page, escapeHtml(photo.from ?? ''))}</td></tr>`;
    })
    .join('\n');
  return `
    <section id="hero-photo">
      <h2 class="section-toggle">Lead photo (${photos.length} found)</h2>
      <div class="section-content">
        <p class="section-blurb">Chosen from the claim alone while the article was being written. Search: <strong>${escapeHtml(search.stretch ?? '')}</strong> (subject: ${escapeHtml(search.subject ?? '')}; the point: ${escapeHtml(search.point ?? '')}). Writing the search took ${Number(ms.plan ?? 0)} ms, searching ${Number(ms.search ?? 0)} ms, judging ${Number(ms.judge ?? 0)} ms.${judgeFailed ? ` The judge failed: ${escapeHtml(judgeFailed)}.` : ''}${error ? ` It failed: ${escapeHtml(error)}.` : ''}</p>
        <table>
${rows}
        </table>
      </div>
    </section>
`;
}

/** Stage 7: the counterarguer's (RealityCheck's) input and output. */
export function renderCounterarguer(ctx) {
  const { stages, counterarguerRawInput, counterarguerRawOutput } = ctx;
  let html = '';
  const counterarguerStage = stages.find((s) => s.stage === 7);
  const counterarguerInputTokens = counterarguerStage?.inputTokens ?? 0;
  const counterarguerOutputTokens = counterarguerStage?.outputTokens ?? 0;
  const counterarguerSectionCount = counterarguerRawInput?.sections?.length ?? 0;
  html += `
    <section id="counterarguer">
      <h2 class="section-toggle collapsed">Counterarguer (RealityCheck) (${counterarguerSectionCount} sections)</h2>
      <div class="section-content collapsed">
        <p class="section-blurb">Stage 7. After the tabloid is written, the counterarguer reads each section and writes a threat name, a severity, a blunt one-line correction and a longer explanation. On the article page they pop up as RealityCheck antivirus alerts as the reader reaches each section. This section shows the raw input and output.</p>
        <div class="ref-item">
          <div class="term-toggle collapsed">Input (${counterarguerInputTokens} tokens)</div>
          <div class="term-content collapsed">
`;
  if (counterarguerRawInput) {
    html += `            <pre class="grok-pre">${escapeHtml(JSON.stringify(counterarguerRawInput, null, 2))}</pre>\n`;
  } else {
    html += `            <p class="no-data">No raw input (re-run pipeline to capture).</p>\n`;
  }
  html += `          </div>
        </div>
        <div class="ref-item">
          <div class="term-toggle collapsed">Output (${counterarguerOutputTokens} tokens)</div>
          <div class="term-content collapsed">
`;
  if (counterarguerRawOutput) {
    html += `            <pre class="grok-pre">${escapeHtml(counterarguerRawOutput)}</pre>\n`;
  } else {
    html += `            <p class="no-data">No raw output (re-run pipeline to capture).</p>\n`;
  }
  html += `          </div>
        </div>
      </div>
    </section>
`;
  return html;
}
