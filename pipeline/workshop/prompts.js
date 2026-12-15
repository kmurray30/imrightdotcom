/**
 * The system prompts a run was made with, read back from its stored debug data
 * (pipeline_debug.debug_data for an article, workshop_runs.result_data for a
 * Workshop run). Every LLM stage keeps its full message list in its raw input,
 * so the prompt an article was made with is always recoverable, even after
 * the prompt files have changed.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const STAGES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'stages');

export const PROMPT_STAGES = [1, 5, 7];

const PROMPT_FILES = {
  1: path.join(STAGES_DIR, 'conspirator', 'system_prompt.txt'),
  5: path.join(STAGES_DIR, 'tabloid_generator', 'system_prompt.txt'),
  7: path.join(STAGES_DIR, 'counterarguer', 'system_prompt.txt'),
};

/** The prompts the live pipeline uses now (each stage reads the same file, trimmed, at load). */
export function currentSystemPrompts() {
  return Object.fromEntries(PROMPT_STAGES.map((stage) => [stage, fs.readFileSync(PROMPT_FILES[stage], 'utf8').trim()]));
}

/** A message's content if it is a system message, else null. */
export function systemPromptOf(message) {
  return message?.role === 'system' && typeof message.content === 'string' && message.content ? message.content : null;
}

function systemContent(messages) {
  return Array.isArray(messages) ? systemPromptOf(messages[0]) : null;
}

/** @returns {{ 1: string|null, 5: string|null, 7: string|null }} */
export function systemPromptsFromDebugData(debugData) {
  return {
    1: systemContent(debugData?.conspiratorRawInput?.anglesMessages),
    5: systemContent(debugData?.tabloidRawInput?.messages),
    7: systemContent(debugData?.counterarguerRawInput?.sections?.[0]?.messages),
  };
}

/** Same value as the migration's backfill: sha256 of the UTF-8 text, hex. */
export function hashPrompt(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}
