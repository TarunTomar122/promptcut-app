/**
 * The creator's brief for a reel, as text: given as words, or read from a file of the project: a slide deck (.pptx,
 * its slides' text in order, read with `unzip -p`), a PDF (`pdftotext`, when it is installed), a Word file (.docx), or
 * plain text and Markdown.
 */
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { promisify } from 'node:util';
import { HttpError, readable } from 'promptcut/plugin-server';
import { findTool } from './media.mjs';

const exec = promisify(execFile);
const MOST = 12_000;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** XML text: tags gone, entities read, a paragraph (`</a:p>`, `</w:p>`) a line. */
export function xmlText(xml) {
  return String(xml)
    .replace(/<\/(?:a|w):p>/g, '\n').replace(/<(?:a|w):br\/?>/g, '\n').replace(/<(?:a:tab|w:tab)\/?>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m))
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/** Text worth keeping: no runs of blank lines, lines said again (a deck's footer on every slide) once, at most MOST. */
export function tidyBrief(text) {
  const seen = new Set();
  const lines = [];
  for (const line of String(text).split('\n').map((l) => l.trim())) {
    if (!line) { if (lines.at(-1) !== '') lines.push(''); continue; }
    if (line.length < 120 && seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
  }
  return lines.join('\n').trim().slice(0, MOST);
}

async function unzipEntries(file, pattern) {
  const { stdout } = await exec('unzip', ['-Z1', file], { maxBuffer: 8 << 20 });
  const names = stdout.split('\n').filter((n) => pattern.test(n));
  return names.sort((a, b) => Number(a.match(/(\d+)\.xml$/)?.[1] ?? 0) - Number(b.match(/(\d+)\.xml$/)?.[1] ?? 0));
}

/** A file's text by its kind. */
export async function briefFromFile(file) {
  const ext = extname(file).toLowerCase();
  if (ext === '.pptx') {
    const out = [];
    for (const [i, name] of (await unzipEntries(file, /^ppt\/slides\/slide\d+\.xml$/)).entries()) {
      const { stdout } = await exec('unzip', ['-p', file, name], { maxBuffer: 32 << 20 });
      out.push(`[Slide ${i + 1}]\n${xmlText(stdout)}`);
    }
    return out.join('\n\n');
  }
  if (ext === '.docx') {
    const { stdout } = await exec('unzip', ['-p', file, 'word/document.xml'], { maxBuffer: 32 << 20 });
    return xmlText(stdout);
  }
  if (ext === '.pdf') {
    const tool = await findTool('pdftotext');
    if (!tool) throw new HttpError(424, 'Reading a PDF brief needs pdftotext (brew install poppler); or paste the brief as text.');
    const { stdout } = await exec(tool, ['-layout', '-enc', 'UTF-8', file, '-'], { maxBuffer: 32 << 20 });
    return stdout;
  }
  if (['.txt', '.md', '.markdown', '.text', ''].includes(ext)) return readFile(file, 'utf8');
  throw new HttpError(415, `A brief can be a .pptx, .pdf, .docx, .txt or .md file, not ${ext}.`);
}

/** The brief: the words given, and a project file's text after them, tidied. Empty when neither is given. */
export async function readBrief(root, { brief, briefFile } = {}) {
  const parts = [];
  if (typeof brief === 'string' && brief.trim()) parts.push(brief.trim());
  if (typeof briefFile === 'string' && briefFile.trim()) {
    let file;
    try { file = readable(root, briefFile.trim()); } catch (error) { throw new HttpError(400, `The brief ${briefFile} is not a file of the project (${error.message}).`); }
    if (!(await stat(file).then((s) => s.isFile(), () => false))) throw new HttpError(404, `There is no file ${briefFile} in the project.`);
    try { parts.push(await briefFromFile(file)); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(422, `Couldn't read the brief ${briefFile}: ${error.message}`); }
  }
  return tidyBrief(parts.join('\n\n'));
}
