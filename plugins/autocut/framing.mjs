import { hash } from './layers.mjs';

export const framingModes = ['punch-in', 'screen-zoom'];
export const ownedFraming = (mode) => `data-pc-${mode}`;
export const framing = (clip, mode) => {
  try { return JSON.parse(clip.attrs?.[ownedFraming(mode)] ?? 'null'); } catch { return null; }
};
const namesOwned = (entry, name) => entry.split(/\s+/).includes(name);
export function clearFraming(film, clip, mode, names = new Set()) {
  const edit = framing(clip, mode);
  if (!edit) return clip;
  names.add(edit.name);
  const attrs = { ...clip.attrs };
  delete attrs[ownedFraming(mode)];
  const remaining = (value) => film.cssList(value).filter((entry) => !namesOwned(entry, edit.name)).join(', ');
  const declarations = film.declarations(clip.style ?? '');
  const animationNames = film.cssList(declarations.findLast(([key]) => key === 'animation-name')?.[1] ?? '');
  const keep = animationNames.flatMap((name, index) => namesOwned(name, edit.name) ? [] : [index]);
  const style = declarations.flatMap(([key, value]) => {
    if (key === 'animation' || key === 'animation-name') value = remaining(value);
    else if (key.startsWith('animation-') && keep.length < animationNames.length) {
      const entries = film.cssList(value);
      value = keep.map((i) => entries[i % entries.length]).join(', ');
    }
    return value ? [`${key}: ${value}`] : [];
  }).join('; ');
  const { style: _, attrs: _attrs, ...rest } = clip;
  return { ...rest, ...(style ? { style } : {}), ...(Object.keys(attrs).length ? { attrs } : {}) };
}

export const withoutFraming = (film, clip) => framingModes.reduce((next, mode) => clearFraming(film, next, mode), clip);

const identity = [0, 0, 1];
const fixed = (n) => Number(n.toFixed(4));
const stylePose = ([x, y, scale]) => `translate: ${fixed(x)}px ${fixed(y)}px; scale: ${fixed(scale)};`;

function ownedCurves(film, value, clips, mode) {
  return clips.flatMap((clip) => {
    const edit = framing(clip, mode);
    const body = edit && value.keyframes?.[edit.name];
    if (!body) return [];
    const from = clip.time?.[0] ?? 0;
    const speed = film.clipSpeed(clip);
    const points = [...body.matchAll(/([\d.]+)%\s*\{\s*translate:\s*(-?[\d.]+)px\s+(-?[\d.]+)px;\s*scale:\s*([\d.]+)/g)]
      .map(([, at, x, y, scale]) => [from + Number(at) / 100 * edit.duration * speed, [Number(x), Number(y), Number(scale)]]);
    return points.length ? [{ edit, clip, from, to: clip.time?.[1] ?? from + edit.duration * speed, points }] : [];
  });
}

function poseAt(points, time) {
  const i = points.findIndex(([at]) => at >= time);
  if (i <= 0) return (i === 0 ? points[0] : points.at(-1))[1];
  const [a, left] = points[i - 1], [b, right] = points[i];
  const weight = b === a ? 1 : (time - a) / (b - a);
  return left.map((n, key) => n + (right[key] - n) * weight);
}

/** A new cut keeps the framing where it still plays the same source seconds. */
export function carryFraming(film, before, after, sourceClips, targetClips) {
  if (!sourceClips.length) return;
  for (const mode of framingModes) {
    const curves = ownedCurves(film, before, sourceClips, mode);
    if (!curves.length) continue;
    const replaced = new Set(curves.map(({ edit }) => edit.name));
    for (const clip of targetClips) {
      const from = clip.time?.[0] ?? 0;
      const speed = film.clipSpeed(clip);
      const to = clip.time?.[1] ?? Math.max(from, ...curves.filter((curve) => curve.clip.src === clip.src).map((curve) => curve.to));
      const active = curves.filter((curve) => curve.clip.src === clip.src && curve.from < to - .001 && curve.to > from + .001);
      if (!active.length || !(to > from)) continue;
      const exact = active.find(({ clip: old, from: a, to: b }) => old.id === clip.id && a === from && b === to && film.clipSpeed(old) === speed);
      const exactBody = exact && before.keyframes[exact.edit.name];
      const duration = fixed((to - from) / speed);
      const name = exact ? exact.edit.name : `pc-${mode}-${hash(JSON.stringify([clip.id, from, to, speed]))}`;
      const edit = exact?.edit ?? { ...active[0].edit, name, duration };
      const points = new Map([[0, identity], [100, identity]]);
      for (const curve of active) {
        const a = Math.max(from, curve.from), b = Math.min(to, curve.to);
        const percent = (time) => fixed((time - from) / (to - from) * 100);
        if (a > from) points.set(percent(Math.max(from, a - .002)), identity);
        points.set(percent(a), poseAt(curve.points, a));
        for (const [at, pose] of curve.points) if (at > a && at < b) points.set(percent(at), pose);
        points.set(percent(b), poseAt(curve.points, b));
        if (b < to) points.set(percent(Math.min(to, b + .002)), identity);
      }
      (after.keyframes ??= {})[name] = exactBody || [...points].sort(([a], [b]) => a - b).map(([at, pose]) => `${at}% { ${stylePose(pose)} }`).join(' ');
      const declarations = film.declarations(clip.style ?? '');
      const animationIndex = declarations.findLastIndex(([key]) => key === 'animation');
      const entry = `${name} ${edit.duration}s ease-in-out both`;
      if (animationIndex < 0) declarations.push(['animation', entry]);
      else declarations[animationIndex][1] += `, ${entry}`;
      clip.style = declarations.map(([key, value]) => `${key}: ${value}`).join('; ');
      clip.attrs = { ...clip.attrs, [ownedFraming(mode)]: JSON.stringify(edit) };
    }
    const all = after.tracks.flatMap((track) => track.clips);
    for (const name of replaced) if (!all.some((clip) => clip.style?.includes(name))) delete after.keyframes?.[name];
  }
}
