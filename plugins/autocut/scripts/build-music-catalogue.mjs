#!/usr/bin/env node
/**
 * Makes music-catalogue.json: every free track the like-video music picker offers, with its credit, licence and
 * profile (music-match.mjs). The app's bundled music (library/index.json, `local`) is always in it; tracks fetched
 * from the release server come from a sourced list:
 *
 *   node scripts/build-music-catalogue.mjs [sourced.json tracks-dir]
 *
 * sourced.json: `[{ id, title, artist, license, licenseUrl, source, credit, file, bytes, sha256, duration, genre, mood }]`
 * with each `file` in tracks-dir. Only CC0 and CC-BY tracks are taken. The files themselves are uploaded to the bucket
 * as music/<id>.m4a apart from this (they are never in the app).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPcm } from '../reel/media.mjs';
import { musicProfile, PROFILE_SR } from '../like-video/music-match.mjs';

const BASE = 'https://promptcut-releases.tarat211.workers.dev/music';
const LIBRARY = fileURLToPath(new URL('../../../packages/promptcut/library/', import.meta.url));
const LICENSES = new Set(['CC0-1.0', 'CC-BY-4.0', 'CC-BY-3.0']);
const [sourcedPath, dir] = process.argv.slice(2);

const tracks = [];
const profileOf = async (file) => {
  const profile = musicProfile(await readPcm(file, { sr: PROFILE_SR, most: 160 }));
  if (!profile) throw new Error(`${file}: too short or too quiet to profile`);
  return profile;
};

const index = JSON.parse(readFileSync(join(LIBRARY, 'index.json'), 'utf8'));
for (const item of index.items.filter((it) => it.cat === 'music')) {
  const id = item.id.replace(/^music\//, '').replace(/\.\w+$/, '');
  tracks.push({
    id, title: item.name?.en ?? id, artist: item.source?.name ?? '', license: item.license, credit: item.credit, source: item.source?.url ?? '',
    duration: Math.round((item.durationMs ?? 0) / 100) / 10, genre: item.tags?.find((t) => /hop|funk|rock|pop|electr|ambient|jazz|piano|orchestr|cinematic/i.test(t)) ?? '',
    mood: item.tags?.slice(0, 2).join(', ') ?? '', local: item.id,
    profile: await profileOf(join(LIBRARY, item.id)),
  });
  console.log('bundled', id);
}

if (sourcedPath) {
  const ids = new Set(tracks.map((t) => t.id));
  for (const t of JSON.parse(readFileSync(sourcedPath, 'utf8'))) {
    if (!LICENSES.has(t.license)) { console.log('skipped (licence)', t.id, t.license); continue; }
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(t.id) || ids.has(t.id)) { console.log('skipped (id)', t.id); continue; }
    const file = join(dir, t.file);
    const bytes = readFileSync(file);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (t.sha256 && t.sha256 !== sha256) throw new Error(`${t.id}: sha256 differs from the list`);
    ids.add(t.id);
    tracks.push({
      id: t.id, title: t.title, artist: t.artist, license: t.license, credit: t.credit, source: t.source ?? '',
      duration: Math.round(t.duration * 10) / 10, genre: t.genre ?? '', mood: Array.isArray(t.mood) ? t.mood.join(', ') : t.mood ?? '',
      bytes: bytes.length, sha256, profile: await profileOf(file),
    });
    console.log('fetched', t.id);
  }
}

const out = fileURLToPath(new URL('../like-video/music-catalogue.json', import.meta.url));
writeFileSync(out, `${JSON.stringify({ base: BASE, tracks }, null, 1)}\n`);
console.log(`${tracks.length} tracks → ${out}`);
