#!/usr/bin/env node
/**
 * Writes the pipeline debug page for a CLI run from the files that run saved.
 *
 * Usage: node cli/generate-debug.js <slug>
 * Example: node cli/generate-debug.js wireless-headphones-can-give-you-brain-cancer
 *
 * Output: pipeline/debug-view/output/<slug>.html
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import yaml from 'yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
import { buildHtml } from '../pipeline/debug-view/index.js';

function loadConspiracy(slug) {
  const yamlPath = path.join(PROJECT_ROOT, 'pipeline', 'stages', 'conspirator', 'conspiracies', `${slug}.yaml`);
  const jsonPath = path.join(PROJECT_ROOT, 'pipeline', 'stages', 'conspirator', 'conspiracies', `${slug}.json`);
  if (fs.existsSync(yamlPath)) {
    return yaml.parse(fs.readFileSync(yamlPath, 'utf8'));
  }
  if (fs.existsSync(jsonPath)) {
    return JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  }
  return null;
}

function loadYaml(relativePath) {
  const fullPath = path.join(PROJECT_ROOT, relativePath);
  if (!fs.existsSync(fullPath)) return null;
  return yaml.parse(fs.readFileSync(fullPath, 'utf8'));
}

function loadJson(relativePath) {
  const fullPath = path.join(PROJECT_ROOT, relativePath);
  if (!fs.existsSync(fullPath)) return null;
  return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
}

function loadRawText(relativePath) {
  const fullPath = path.join(PROJECT_ROOT, relativePath);
  if (!fs.existsSync(fullPath)) return null;
  return fs.readFileSync(fullPath, 'utf8');
}


/**
 * Reads every per-stage disk cache for a run and assembles the exact `data`
 * shape buildHtml() renders. Pulled out of main() so the pipeline itself
 * (pipeline/index.js) can call this in-process right after a run finishes —
 * at that point the files were *just* written by this same process, so
 * reading them back is reliable — and persist the result durably (Postgres),
 * rather than leaving debug visibility dependent on Railway's ephemeral disk
 * surviving until someone happens to look.
 */
export function collectDebugData(slug) {
  const conspiracy = loadConspiracy(slug);
  const wikisFetched = loadYaml(`pipeline/stages/wiki_searcher/wikis-fetched/${slug}.yaml`);
  const wikisFiltered = loadYaml(`pipeline/stages/wiki_filterer/wikis-filtered/${slug}.yaml`);
  const extracted = loadYaml(`pipeline/stages/ref_extractor/extracted/${slug}.yaml`);
  const runStats = loadJson(`run-stats/${slug}.json`);
  const linkStats = loadJson(`pipeline/stages/ref_extractor/link_stats/${slug}.json`);
  const conspiratorRawInput = loadJson(`pipeline/stages/conspirator/raw_input/${slug}.json`);
  const conspiratorRawOutput = loadRawText(`pipeline/stages/conspirator/raw_output/${slug}.txt`);
  const tabloidRawInput = loadJson(`pipeline/stages/tabloid_generator/raw_input/${slug}.json`);
  const tabloidRawOutput = loadRawText(`pipeline/stages/tabloid_generator/output_raw/${slug}.txt`);
  const counterarguerRawInput = loadJson(`pipeline/stages/counterarguer/input/${slug}.json`);
  const counterarguerRawOutput = loadRawText(`pipeline/stages/counterarguer/output/${slug}.txt`);

  return {
    slug,
    conspiracy,
    wikisFetched,
    wikisFiltered,
    extracted,
    runStats,
    linkStats,
    conspiratorRawInput,
    conspiratorRawOutput,
    tabloidRawInput,
    tabloidRawOutput,
    counterarguerRawInput,
    counterarguerRawOutput,
  };
}

async function main() {
  const slug = process.argv[2]?.trim();
  if (!slug) {
    console.error('Usage: node cli/generate-debug.js <slug>');
    console.error('Example: node cli/generate-debug.js wireless-headphones-can-give-you-brain-cancer');
    process.exit(1);
  }

  const data = collectDebugData(slug);
  const html = buildHtml(data);

  const outputPath = path.join(PROJECT_ROOT, 'pipeline', 'debug-view', 'output', `${slug}.html`);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, html, 'utf8');

  // Pipeline passes IMRIGHT_SILENT_DEBUG=1 and prints paths at end; standalone prints here
  if (!process.env.IMRIGHT_SILENT_DEBUG) {
    console.log(`Wrote ${outputPath}`);
  }
}

// Only run the CLI when this file is executed directly (`node generate-debug.js ...`
// or the pipeline's execSync call) — not when imported as a module (buildHtml/
// collectDebugData reused by the admin debug route).
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error('Error:', error.message);
    if (error.stack) console.error(error.stack);
    process.exit(1);
  });
}
