// @ts-check
/** Offline tooling for building the library vector index. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { builtInRoot, libraryFile } from '../studio/server/library.mjs';
import { loadEmbedder } from './sentence-model.mjs';

/** @typedef {{ path: string, bytes: number, sha256: string }} ModelFile */
/** @typedef {{ version: number, model: string, dims: number, onnx: string, tokenizer: string, runtime: string, files: ModelFile[] }} Manifest */

/** The model and its runtime, as library/models.json lists them; null without one. @returns {Manifest | null} */
export function manifest() {
  try { return JSON.parse(readFileSync(join(builtInRoot(), 'models.json'), 'utf8')); } catch { return null; }
}

/** @type {Promise<(text: string) => Promise<Float32Array>> | null} */
let loading = null;

/** The model run here, from the library's files on this computer (scripts/library-vectors.mjs makes the vectors with it). */
export function embedder(m = /** @type {Manifest} */ (manifest())) {
  const at = (/** @type {string} */ rel) => /** @type {string} */ (libraryFile(rel));
  loading ??= loadEmbedder({ runtime: at(m.runtime), onnx: at(m.onnx), tokenizer: at(m.tokenizer) });
  return loading;
}

/* ── the things' vectors ─────────────────────────────────────────────────────────────────────────────────────── */

/**
 * What a thing is, in the words its vector is made from: its category, names (English and Chinese), what it is about,
 * its group, its tags (English and Chinese), how lively it is and its tempo.
 * @param {{ cat: string, group: string, name: Record<string, string>, about?: string, tags?: string[], energy?: number, bpm?: number }} item
 * @param {{ byId: Map<string, { name: Record<string, string> }> }} vocab the tags (library-words.mjs vocabulary)
 * @param {{ name: Record<string, string> } | undefined} group
 */
export function passageOf(item, vocab, group) {
  const tags = (item.tags ?? []).map((t) => vocab.byId.get(t)?.name).filter(Boolean);
  const lively = ['', 'very calm', 'calm', 'moderate', 'lively', 'very energetic'][item.energy ?? 0] ?? '';
  return [`passage: ${item.cat}: ${item.name.en} (${item.name['zh-CN']}).`, item.about ?? '', group ? `${group.name.en}.` : '',
    tags.length ? `${tags.map((n) => n?.en).join(', ')}. ${tags.map((n) => n?.['zh-CN']).join('，')}.` : '',
    [lively, item.bpm ? `${item.bpm} bpm` : ''].filter(Boolean).join(', ')].filter(Boolean).join(' ');
}
