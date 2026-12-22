/**
 * The pipeline debug page: every stage's inputs, outputs, citations and timings for one run, as
 * one self-contained HTML page. Rendered from the debug data a run builds in memory (stored in
 * pipeline_debug for the admin debug route) or, for the CLI, from the files a run saved.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildContext, escapeHtml } from './context.js';
import {
  renderOverview,
  renderConspirator,
  renderArticlesFound,
  renderLinkValidation,
  renderReferences,
  renderStats,
  renderTabloid,
  renderHeroPhoto,
  renderCounterarguer,
} from './sections.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAGE_CSS = fs.readFileSync(path.join(__dirname, 'debug-page.css'), 'utf8')
  .trimEnd()
  .split('\n')
  .map((line) => (line ? `    ${line}` : line))
  .join('\n');

const SECTIONS = [
  renderOverview,
  renderConspirator,
  renderArticlesFound,
  renderLinkValidation,
  renderReferences,
  renderStats,
  renderTabloid,
  renderHeroPhoto,
  renderCounterarguer,
];

export function buildHtml(data) {
  const ctx = buildContext(data);
  const { topic, navItems } = ctx;

  let html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Pipeline debug: ${escapeHtml(topic)}</title>
  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9538248745145255"
     crossorigin="anonymous"></script>
  <style>
${PAGE_CSS}
  </style>
</head>
<body>
  <div class="container">
    <header class="header">
      <h1>Pipeline debug</h1>
      <p class="original-claim"><strong>Original claim:</strong> "${escapeHtml(topic)}"</p>
      <p class="subtitle">
        <a href="../../stages/tabloid_generator/output/${escapeHtml(data.slug)}.html">← Back to article</a>
      </p>
    </header>
    <div class="process-blurb">
      <p><strong>How the article got made.</strong> This page shows every stage of the imright.com pipeline for the claim above. The pipeline turns a one-line conspiracy into a fully-cited tabloid article by mining Wikipedia and letting Grok stitch the pieces together:</p>
      <ol>
        <li><strong>Conspirator</strong> brainstorms bad-faith argument angles for the claim, generates per-angle Wikipedia query ideas, then consolidates them into a final ranked set of search queries.</li>
        <li><strong>Wiki searcher</strong> runs the consolidated search queries against Wikipedia and collects candidate article titles.</li>
        <li><strong>Wiki filterer</strong> keeps only the pages that could plausibly back the narrative and drops the rest.</li>
        <li><strong>Ref extractor</strong> pulls sentences with citation links from the kept pages and validates that each outbound link actually resolves.</li>
        <li><strong>Tabloid generator</strong> asks Grok to write a tabloid-style article grounded in those verified citations.</li>
        <li><strong>Images</strong> are fetched for the hero (searched for and judged from the claim alone) and each section, then the HTML is assembled.</li>
        <li><strong>Counterarguer (RealityCheck)</strong> reads the finished article and writes a per-section rebuttal, shown as antivirus alerts, so you can see what's being left out.</li>
      </ol>
      <p>Each section below exposes the raw inputs and outputs at that stage.</p>
    </div>
    <nav class="nav">
      <ul>
        ${navItems.map((item) => `<li><a href="#${item.id}">${escapeHtml(item.label)}</a></li>`).join('\n        ')}
      </ul>
    </nav>
`;

  for (const renderSection of SECTIONS) html += renderSection(ctx);

  html += `
    <footer class="debug-footer">
      <p><a href="../../stages/tabloid_generator/output/${escapeHtml(data.slug)}.html">← Back to the article</a> &middot; <a href="/">Home</a></p>
      <p>imright.com pipeline debug &middot; all data here was generated locally for the run above.</p>
    </footer>
  </div>
  <script id="debug-data" type="application/json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
  <script>
    document.querySelectorAll('.section-toggle').forEach(function(toggle) {
      toggle.addEventListener('click', function() {
        const content = this.nextElementSibling;
        content.classList.toggle('collapsed');
        this.classList.toggle('collapsed');
      });
    });
    document.querySelectorAll('.term-toggle').forEach(function(toggle) {
      toggle.addEventListener('click', function() {
        const content = this.nextElementSibling;
        if (content) {
          content.classList.toggle('collapsed');
          this.classList.toggle('collapsed');
        }
      });
    });
    document.querySelectorAll('.ref-toggle').forEach(function(toggle) {
      toggle.addEventListener('click', function() {
        const content = this.nextElementSibling;
        if (content) {
          content.classList.toggle('collapsed');
          this.classList.toggle('collapsed');
        }
      });
    });
    document.querySelectorAll('tr.link-stat-toggle').forEach(function(toggle) {
      toggle.addEventListener('click', function() {
        const content = this.nextElementSibling;
        if (content && content.classList.contains('link-stat-details')) {
          content.classList.toggle('collapsed');
          this.classList.toggle('collapsed');
        }
      });
    });
  </script>
</body>
</html>
`;

  return html;
}
