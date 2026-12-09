// @ts-check
/**
 * A Local model run in a process of its own (studio/server/providers/local.mjs), so its memory (a gigabyte or two) is
 * given back when it is done, and the Studio that asked goes on meanwhile. Prints what it made as one line of JSON, or
 * `{ error }`.
 *
 *   node src/local-run.mjs asr <model> <samples>          samples: 16 kHz mono 32-bit float, little-endian (ffmpeg f32le)
 *   node src/local-run.mjs cutout <model> <picture> <out.png>
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

async function runOne(verb, id, rest) {
  if (verb === 'asr') {
    const { transcribe } = await import('./local-asr.mjs');
    const bytes = readFileSync(rest[0]);
    const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.length & ~3)));
    return await transcribe(id, samples, rest[1]);
  }
  if (verb === 'cutout') {
    const { cutout } = await import('./local-cutout.mjs');
    return await cutout(id, rest[0], rest[1]);
  }
  throw new Error(`no such run: ${verb}`);
}

const [verb, id, ...rest] = process.argv.slice(2);
if (verb === '--worker') {
  /* Persistent worker mode: keeps ONNX runtime & Whisper/BiRefNet models loaded in memory across requests. */
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let req;
    try { req = JSON.parse(line); } catch { return; }
    try {
      const result = await runOne(req.verb, req.id, req.rest ?? []);
      process.stdout.write(`${JSON.stringify({ reqId: req.reqId, result })}\n`);
    } catch (e) {
      process.stdout.write(`${JSON.stringify({ reqId: req.reqId, error: e instanceof Error ? e.message : String(e) })}\n`);
    }
  });
} else {
  try {
    console.log(JSON.stringify(await runOne(verb, id, rest)));
  } catch (e) {
    console.log(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
    process.exitCode = 1;
  }
}
