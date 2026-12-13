/**
 * The Launch film template: a creator's talking-head video (and, if they have them, screen recordings of their app)
 * made into a film in the style of current AI-lab launch films. Their voice, cut and cleaned, runs throughout; archive
 * footage carries the picture as match-cut montages (a horizon held at one height, or the product's name held in the
 * middle, while the shots under it change three or four times a second), the key lines set a word or phrase at a time
 * in a quiet serif; their screen recordings where a line is about the product; their face on the two or three most
 * important sentences; and it ends on the product's name.
 *
 *   1. cut      Auto Cut on the talking head (cuts on, captions off) and Clean Voice, unless the film is cut already.
 *   2. plan     the agent's plan for every sentence (plan.mjs).
 *   3. archive  archive films searched, looked through and matched to each anchor (match.mjs, archive.mjs).
 *   4. screens  the parts of the screen recordings the plan uses, cut into the project.
 *   5. build    film.html and its files (build.mjs).
 *
 * The plan and the shots are kept (`.autocut/launch.json`): made again on the same cut, the agent is not asked again
 * and the archive not searched again unless `fresh`.
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { bringIn, HttpError, library, savedLibrary } from 'promptcut/plugin-server';
import { listAssetSources } from 'promptcut/kernel/server/asset-sources';
import { askAgent } from '../agent.mjs';
import { applyModules, getModules, placeSource } from '../edit.mjs';
import { sentencesOf } from '../sentences.mjs';
import { withScratch } from '../speech.mjs';
import { pictureSpans, wordsForRange } from '../broll-words.mjs';
import { END_LENGTH, LAUNCH, layout, launchVtts, montageCuts, placeShots, withLaunch, wordCues, writeLaunchFiles } from './build.mjs';
import { matchAnchor } from './match.mjs';
import { fallbackPlan, parsePlan, planPrompt } from './plan.mjs';
import { ffmpeg, grab, probe, sheet, writeJpeg } from './sheet.mjs';
import { launchMusicClips, libraryTracks, pickLaunchTrack } from './music.mjs';
import { mixSound, soundSetting } from '../sound.mjs';

const SAVED = '.autocut/launch.json';
const MOST_SHOTS = 40;
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

async function step(progress, name, run) {
  progress({ step: name, status: 'running' });
  try {
    const value = await run();
    progress({ step: name, status: 'done' });
    return value;
  } catch (error) {
    progress({ step: name, status: 'error', message: error.message });
    throw error;
  }
}

/** A file the person named: inside the project as it is, else copied into its assets/`dir`. Its project path. */
async function intoProject(root, file, dir) {
  const full = isAbsolute(file) ? file : resolve(root, file);
  const rel = relative(root, full);
  if (!rel.startsWith('..') && !isAbsolute(rel)) return rel.split('\\').join('/');
  const name = `${basename(full, extname(full)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'file'}${extname(full).toLowerCase()}`;
  const to = `assets/${dir}/${name}`;
  if (!(await stat(join(root, to)).catch(() => null))) {
    await mkdir(join(root, 'assets', dir), { recursive: true });
    await copyFile(full, join(root, to));
  }
  return to;
}

/**
 * The cut's words over its whole length, in film seconds, and its length: the film read without the Launch film's own
 * tracks (made before), which say nothing and would make it longer by the end card.
 */
async function cutWords(root, current, signal) {
  const film = await library('film');
  const value = { ...(current.doc ?? current.value), tracks: (current.doc ?? current.value).tracks.filter((t) => !t.attrs?.[LAUNCH]) };
  const spans = await pictureSpans(root, film, value);
  const duration = Math.max(0, ...spans.map((span) => span.end));
  if (!duration) throw new HttpError(404, 'There is no footage on the timeline to read.');
  const words = [];
  for (let from = 0; from < duration; from += 290) {
    signal?.throwIfAborted();
    const part = await wordsForRange(root, { from, to: Math.min(duration, from + 290), transcribe: false }, { ...current, doc: undefined, value }, signal);
    for (const word of part.words) if (!words.length || word.start >= words.at(-1).end - 0.001) words.push(word);
  }
  return { words, duration };
}

/** The talking head cut (and its voice cleaned) when it is not yet. */
async function ensureCut(root, { source, recordings, progress, signal }) {
  const film = await library('film');
  const applied = await getModules(root, {}).then((m) => m.applied, () => false);
  if (applied) {
    progress({ step: 'cut', status: 'skipped', reason: 'cut already' });
    return;
  }
  await step(progress, 'cut', async () => {
    const current = await film.readProjectFilm(root);
    if (!current.value?.tracks.some((t) => t.clips.length)) {
      let src = source ? await intoProject(root, source, 'video') : null;
      if (!src) {
        /* the project's one video that is not a screen recording: the largest */
        const videos = (await listAssetSources(root)).filter((a) => a.kind === 'video' && !a.source && !recordings.includes(a.path)
          && !/^assets\/(?:archive|screens|audio|broll)\//.test(a.path));
        src = videos.sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0]?.path ?? null;
      }
      if (!src) throw new HttpError(404, 'Put the talking-head video in the project first.');
      if (!await placeSource(root, src, { signal })) throw new HttpError(409, 'The timeline changed before the launch edit.');
    }
    await applyModules(root, { modules: { cuts: { on: true }, captions: { on: false }, broll: { on: false }, arrange: { on: false } } },
      { signal, progress: (e) => progress({ step: 'cut', status: 'running', part: e.step, partStatus: e.status }) });
  });
  const { value } = await film.readProjectFilm(root);
  if (!value?.tracks.some((t) => t.clips.some((c) => c.attrs?.['data-voice-edits']))) {
    progress({ step: 'voice', status: 'running' });
    await film.cleanVoice(root, {}, signal, () => {}).then(
      () => progress({ step: 'voice', status: 'done' }),
      (error) => { if (signal?.aborted) throw error; progress({ step: 'voice', status: 'error', message: error.message }); });
  }
}

/** Each screen recording as the agent sees it: a strip of six frames, its times said. */
async function screenStrips(root, recordings, dir, signal) {
  const out = [];
  for (const [i, path] of recordings.entries()) {
    const file = join(root, path);
    const info = await probe(file, { signal }).catch(() => null);
    if (!info?.duration) continue;
    const id = `S${i + 1}`;
    const h = 200, w = Math.round((h * info.aspect) / 2) * 2;
    const times = [0.04, 0.2, 0.36, 0.52, 0.68, 0.86].map((f) => Math.round(info.duration * f * 10) / 10);
    const tiles = [];
    for (const t of times) tiles.push(await grab(file, t, w, h, { signal }));
    const name = `s${i + 1}.jpg`;
    await writeJpeg(sheet(tiles, 3, { names: [id], marks: false }), join(dir, name), { signal });
    out.push({ id, path, duration: info.duration, image: join(dir, name),
      line: `- ${name} — ${id}: a screen recording, ${info.duration.toFixed(1)} s; its frames left to right, top to bottom, at ${times.map((t) => `${t} s`).join(', ')}` });
  }
  return out;
}

/** A part of a screen recording cut into the project (no sound, at most 1920 wide): its path. */
async function cutScreen(root, path, from, length, signal) {
  const name = `${basename(path, extname(path)).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}-${Math.round(from * 100)}-${Math.round(length * 100)}.mp4`;
  const rel = `assets/screens/${name}`;
  if ((await stat(join(root, rel)).catch(() => null))?.size) return rel;
  await mkdir(join(root, 'assets/screens'), { recursive: true });
  await ffmpeg(['-y', '-ss', from.toFixed(3), '-i', join(root, path), '-t', length.toFixed(3), '-an', '-vf', "scale='min(1920,iw)':-2,fps=30",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(root, rel)], { signal });
  return rel;
}

/**
 * Make the Launch film in the project at `root`. `screenRecordings`: paths (absolute, or in the project) of screen
 * recordings of the product; `name`: what the film ends on (else the agent finds it in what is said); `logo`: a
 * picture of the product's logo, held in the middle of the logo montages and on the end card; `source`: the
 * talking-head video when the film is empty and the project has several. `progress` is told of each step
 * (`{ step: 'cut'|'voice'|'plan'|'archive'|'screens'|'build', status }`). `fresh`: the agent asked and the archive searched
 * again even when the cut has not changed. `workDir`: where the sheets the agent looks at are kept (else a scratch
 * folder, removed after). `ask` and `fetch` are for tests.
 */
export async function makeLaunchFilm(root, { signal, progress = () => {}, screenRecordings = [], name, logo, source, fresh = false, ask = askAgent, fetch, workDir } = {}) {
  const film = await library('film');
  const recordings = [];
  for (const file of screenRecordings) recordings.push(await intoProject(root, file, 'screens'));
  await ensureCut(root, { source, recordings, progress, signal });
  const current = await film.readProjectFilm(root);
  if (!current.value) throw new HttpError(409, current.problems?.join('\n') || 'The film cannot be read.');
  const stage = current.value.stage ?? { w: 1920, h: 1080 };
  const { words, duration } = await cutWords(root, current, signal);
  const sentences = sentencesOf(words);
  if (!sentences.length) throw new HttpError(422, 'Nothing is said in this film: the Launch film is made of what you say.');
  const saved = await readFile(join(root, SAVED), 'utf8').then(JSON.parse, () => null);

  const scratch = workDir ? (run) => run(workDir) : withScratch;
  return scratch(async (dir) => {
    await mkdir(dir, { recursive: true });
    /* 2. the plan */
    const planKey = hash([sentences.map((s) => s.text), recordings, name ?? null]);
    let plan = !fresh && saved?.planKey === planKey ? saved.plan : null, by = plan ? saved.by : null;
    const screens = await screenStrips(root, recordings, dir, signal).catch(() => []);
    if (plan) progress({ step: 'plan', status: 'skipped', reason: 'unchanged' });
    else {
      ({ plan, by } = await step(progress, 'plan', async () => {
        const answer = await ask(planPrompt(sentences, screens, { name }), (text) => parsePlan(text, sentences, screens, { name }),
          { signal, images: screens.map((s) => s.image) });
        return answer.value ? { plan: answer.value, by: answer.by } : { plan: fallbackPlan(sentences, screens, { name }), by: null };
      }));
    }
    let sections = layout(plan, sentences, duration);
    const onsetsOf = (said) => plan.lines.flatMap((line, i) => (line.words ?? []).map((w) => said[i].words[w.word].start - 0.04));
    let onsets = onsetsOf(sentences);

    /* 3. the archive: as many shots for each anchor as its cuts need (each coming round about twice) */
    const slots = { horizon: 0, logo: 0 };
    for (const seg of sections) if (seg.show === 'montage') slots[seg.anchor] += montageCuts(seg, onsets).length;
    const want = Object.fromEntries(Object.entries(slots).filter(([, n]) => n > 0).map(([anchor, n]) => [anchor, Math.min(MOST_SHOTS, Math.ceil(n / 2) + 4)]));
    const poolKey = hash([want, plan.terms, stage]);
    let pools = !fresh && saved?.poolKey === poolKey ? saved.pools : null;
    if (pools) progress({ step: 'archive', status: 'skipped', reason: 'unchanged' });
    else {
      pools = await step(progress, 'archive', async () => {
        const out = {}, targets = {};
        const seen = new Set();
        for (const [anchor, need] of Object.entries(want)) {
          const got = await matchAnchor(root, anchor, plan.terms[anchor] ?? [], { need, stage, dir: join(dir, 'archive'), ask, fetch, signal, skip: seen,
            progress: (message) => progress({ step: 'archive', status: 'running', anchor, message }) });
          out[anchor] = got.shots;
          targets[anchor] = got.target;
          for (const f of got.films) seen.add(f.identifier);
        }
        /* a shape that too few shots hold is no rhyme: those sections take the logo's shots (searched for when none) */
        if (out.horizon && out.horizon.length < 6) {
          if (!out.logo?.length) {
            const got = await matchAnchor(root, 'logo', plan.terms.logo ?? [], { need: Math.min(MOST_SHOTS, Math.ceil(slots.horizon / 2) + 4), stage,
              dir: join(dir, 'archive'), ask, fetch, signal, skip: seen, progress: (message) => progress({ step: 'archive', status: 'running', anchor: 'logo', message }) });
            out.logo = got.shots;
          }
          out.horizon = [];
        }
        return { ...out, targets };
      });
    }
    const { targets = {}, ...shotPools } = pools;
    /* sections whose anchor has no shots take the other's: the words and the name follow the shots shown */
    for (const seg of sections) if (seg.show === 'montage' && !shotPools[seg.anchor]?.length && shotPools[seg.anchor === 'horizon' ? 'logo' : 'horizon']?.length) {
      seg.anchor = seg.anchor === 'horizon' ? 'logo' : 'horizon';
    }

    /* 4. the screen parts */
    const screenParts = await step(progress, 'screens', async () => {
      const parts = [];
      for (const seg of sections.filter((s) => s.show === 'screen')) {
        const rec = screens.find((s) => s.id === seg.clip);
        if (!rec) continue;
        const length = Math.min(seg.to - seg.from, rec.duration - seg.clipFrom);
        const file = await cutScreen(root, rec.path, seg.clipFrom, length, signal);
        /* as long as the cut came out (a frame shorter, at times) */
        const made = (await probe(join(root, file), { signal })).duration;
        parts.push({ at: seg.from, length: Math.floor(Math.min(length, made - 0.01) * 1000) / 1000, file, from: 0, section: sections.indexOf(seg) });
      }
      return parts;
    });

    /* 5. the film, on the edit as it is now: the person may have edited while the archive was searched (only the cut
       and the build lock the timeline). When the talk was trimmed meanwhile but says the same, the sections are timed to
       it again; the archive's shots and the screens' parts are those found */
    const result = await step(progress, 'build', async () => {
      const latest = await film.readProjectFilm(root);
      const base = latest.value ? latest : current;
      let said = sentences, length = duration;
      const again = base === current ? null : await cutWords(root, base, signal).catch(() => null);
      if (again) {
        const fresh = sentencesOf(again.words);
        if (fresh.length === sentences.length && fresh.every((x, i) => x.text === sentences[i].text)) {
          said = fresh; length = again.duration;
          const was = sections;
          sections = layout(plan, said, length);
          sections.forEach((seg, i) => { if (was[i]?.anchor) seg.anchor = was[i].anchor; });
          onsets = onsetsOf(said);
          for (const part of screenParts) {
            const seg = sections[part.section];
            if (seg) { part.at = seg.from; part.length = Math.min(part.length, Math.max(0.5, seg.to - seg.from)); }
          }
        }
      }
      const title = plan.name || name || basename(root);
      const logoFile = logo ? await intoProject(root, logo, 'brand') : null;
      const logoInfo = logoFile ? await probe(join(root, logoFile), { signal }).catch(() => null) : null;
      const mark = logoFile ? { file: logoFile, aspect: logoInfo?.w && logoInfo?.h ? logoInfo.w / logoInfo.h : 1 } : null;
      /* each shot as long as its file is (one cut a frame short, or kept from before such cuts were measured): a clip
         asking past its file's end makes the whole film unreadable */
      for (const pool of Object.values(shotPools)) {
        for (const shot of pool ?? []) {
          const made = (await probe(join(root, shot.file), { signal }).catch(() => null))?.duration;
          if (made > 0) shot.length = Math.max(0.1, Math.min(shot.length, Math.floor((made - 0.02) * 1000) / 1000));
          if (shot.look > shot.length) shot.look = shot.length / 2;
        }
      }
      const archive = placeShots(sections, shotPools, onsets);
      const montage = sections.filter((s) => s.show === 'montage' && archive.some((c) => c.at >= s.from && c.at < s.to));
      const logoSections = montage.filter((s) => s.anchor === 'logo').map((s) => ({ from: s.from, to: s.to }));
      const end = { start: Math.round(length * 1000) / 1000, end: Math.round((length + END_LENGTH) * 1000) / 1000, text: title, logo: Boolean(mark) };
      /* the words and the name on two caption tracks: one line at a time on each, the name's row over the words' */
      const vtts = launchVtts({ cues: wordCues(plan, said, sections), stage, target: targets.horizon ?? {},
        marks: mark ? [] : logoSections.map((s) => ({ start: s.from, end: s.to, text: title })), end });
      await writeLaunchFiles(root, vtts.words, vtts.name);
      const value = withLaunch(base.value, { archive, screens: screenParts.map(({ section, ...part }) => part), montage, logo: mark, logoAt: logoSections, end, stage, named: Boolean(vtts.name) });
      const checked = film.readFilmFile(film.filmHtml(value, base.text));
      if (!checked.doc) throw new HttpError(422, checked.problems.join('\n'));
      await film.changeProjectFilm(root, () => ({ value: checked.value }));
      return { title, archive, screenParts };
    });

    /* 6. the music: a track of the person's library made for launch films, under the whole film (a film that has
       its music already keeps it) */
    const music = await step(progress, 'music', async () => {
      const latest = await film.readProjectFilm(root);
      if (!latest.value || latest.value.tracks.some((t) => t.attrs?.[LAUNCH] === 'music')) return null;
      const pick = pickLaunchTrack(await libraryTracks(join(await savedLibrary(), 'Promptcut Packs')), result.title);
      if (!pick) return null;
      const [src] = await bringIn(root, 'assets/music', [pick.file], 'auto');
      const facts = src ? await probe(join(root, src), { signal }).catch(() => null) : null;
      const length = Math.max(0, ...latest.value.tracks.flatMap((t) => t.clips.map((c) => (c.at ?? 0) + ((c.time?.[1] ?? 0) - (c.time?.[0] ?? 0)) / (c.speed ?? 1))));
      const clips = src && facts?.duration ? launchMusicClips(src, facts.duration, length) : [];
      if (!clips.length) return null;
      const value = structuredClone(latest.value);
      value.tracks.push({ clips, attrs: { [LAUNCH]: 'music', title: 'Music', 'data-sound-role': 'music' } });
      const mixed = (await mixSound(root, value, soundSetting(latest), signal).catch(() => null)) ?? value;
      await film.changeProjectFilm(root, () => ({ value: mixed }));
      return { title: pick.title, author: pick.author, credit: pick.credit, src };
    }).catch((error) => { signal?.throwIfAborted(); progress({ step: 'music', status: 'error', message: error.message }); return null; });

    await mkdir(join(root, '.autocut'), { recursive: true });
    await writeFile(join(root, SAVED), JSON.stringify({ planKey, by, plan, poolKey, pools }, null, 2));
    const used = new Map();
    for (const clip of result.archive) {
      const shot = Object.values(shotPools).flat().find((s) => s.file === clip.file);
      if (shot && !used.has(shot.identifier)) used.set(shot.identifier, { identifier: shot.identifier, title: shot.title, year: shot.year, license: shot.license, page: shot.page });
    }
    return {
      name: result.title, by, plan, sections: sections.map(({ from, to, show, anchor, pace, lines }) => ({ from, to, show, anchor, pace, lines })),
      shots: result.archive.length, screens: result.screenParts.length, credits: [...used.values()],
      ...(music ? { music: { title: music.title, author: music.author, credit: music.credit } } : {}),
    };
  });
}
