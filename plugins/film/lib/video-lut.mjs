// @ts-check
/**
 * Live grading in the page. A video clip graded by `--pc-lut` (SPEC.md) plays a graded copy the host makes at the
 * file's own bit depth (seekable.mjs); until that copy is there, and while an editor shows a grade not written yet,
 * the clip is drawn through its grade here instead: each frame of the video as the browser decodes it (8 bits) through
 * the grade's 3D LUT, onto a canvas in the video's place with the video's CSS (followVideo). The two differ only in
 * the steps of a deep shadow's gradient (internal measurement: a peak of 1.7 codes here, 0.9 in the copy); the copy
 * takes over as soon as it is made. An export never draws here: a render waits for every copy first.
 *
 * One WebGL2 context draws for every clip, then each clip's canvas takes a copy of the picture: a page keeps only 16
 * contexts at once, and the film's own pages need theirs.
 */
import { followVideo } from './video-effects.mjs';

/**
 * @typedef {{ frames: Uint8Array, w: number, h: number, n: number, fps: number, mixer: number[], key: string }} Matte
 * a person's matte (gray pictures, `n` of `w`×`h`, `fps` a second from the file's start, white where the person is,
 * feathered as a graded copy's) and the matrix the background is changed by before the LUT (row by row)
 * @typedef {{ size: number, data: Float32Array, key: string, mix?: Matte | null }} Lut a 3D LUT: size³ RGB triples, red
 * fastest (`.cube` order), named by `key`; with `mix`, the person and the background graded apart first, as the copy is
 */

/** A picture drawn live is at most this many pixels on its long side: enough for any preview, and it keeps 4K at full speed. */
const LIVE_SIDE = 1920;
/** LUTs kept on the chip at once, the last used first. */
const KEPT = 8;

const vertex = `#version 300 es
in vec2 point; out vec2 uv;
void main() { gl_Position = vec4(point, 0., 1.); uv = vec2((point.x + 1.) * .5, (1. - point.y) * .5); }`;
/* the LUT looked up on its own points as ffmpeg's lut3d does (interp=tetrahedral, what a graded copy and an export
   are made with): the input scaled onto the grid, the cell it falls in split into six tetrahedra by the order of its
   three fractions, and the four corners of its own weighted (ops.mjs tetrahedral, the same in JS). With a matte
   (seekable.mjs mixFilter's, as a graded copy has it): the background changed by its matrix, laid under the picture
   by the matte (its two pictures either side of the frame's time blended, as ffmpeg's framerate does; scaled up
   bilinearly), then the LUT. `amount`: how much of the grade (1: all of it; a strength being dragged) */
const fragment = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 uv; out vec4 color;
uniform sampler2D picture; uniform sampler3D lut; uniform float size; uniform float amount;
uniform bool mixed; uniform sampler2D matteA; uniform sampler2D matteB; uniform float between; uniform mat3 mixer;
vec3 at(int r, int g, int b) { return texelFetch(lut, ivec3(r, g, b), 0).rgb; }
vec3 graded(vec3 c) {
  float last = size - 1.;
  vec3 x = c * last, lo = floor(x), f = x - lo;
  ivec3 a = ivec3(lo), z = ivec3(min(lo + 1., vec3(last)));
  vec3 n1, n2; vec4 w;
  if (f.r > f.g) {
    if (f.g > f.b) { n1 = at(z.r, a.g, a.b); n2 = at(z.r, z.g, a.b); w = vec4(1. - f.r, f.r - f.g, f.g - f.b, f.b); }
    else if (f.r > f.b) { n1 = at(z.r, a.g, a.b); n2 = at(z.r, a.g, z.b); w = vec4(1. - f.r, f.r - f.b, f.b - f.g, f.g); }
    else { n1 = at(a.r, a.g, z.b); n2 = at(z.r, a.g, z.b); w = vec4(1. - f.b, f.b - f.r, f.r - f.g, f.g); }
  } else if (f.b > f.g) { n1 = at(a.r, a.g, z.b); n2 = at(a.r, z.g, z.b); w = vec4(1. - f.b, f.b - f.g, f.g - f.r, f.r); }
  else if (f.b > f.r) { n1 = at(a.r, z.g, a.b); n2 = at(a.r, z.g, z.b); w = vec4(1. - f.g, f.g - f.b, f.b - f.r, f.r); }
  else { n1 = at(a.r, z.g, a.b); n2 = at(z.r, z.g, a.b); w = vec4(1. - f.g, f.g - f.r, f.r - f.b, f.b); }
  return w.x * at(a.r, a.g, a.b) + w.y * n1 + w.z * n2 + w.w * at(z.r, z.g, z.b);
}
void main() {
  vec4 p = texture(picture, uv);
  vec3 c = clamp(p.rgb, 0., 1.);
  if (mixed) c = mix(clamp(mixer * c, 0., 1.), c, mix(texture(matteA, uv).r, texture(matteB, uv).r, between));
  color = vec4(clamp(mix(clamp(p.rgb, 0., 1.), graded(c), amount), 0., 1.), p.a);
}`;

/** @type {{ gl: WebGL2RenderingContext, canvas: HTMLCanvasElement, size: WebGLUniformLocation | null, picture: WebGLTexture | null, at: (name: string) => WebGLUniformLocation | null, mattes: { texture: WebGLTexture | null, shows: string }[] } | null | undefined} */
let chip;
/** @type {Map<string, WebGLTexture | null>} the LUTs on the chip, by key, the last used last */
const textures = new Map();
/** @type {Map<object, HTMLCanvasElement>} each clip's canvas */
const canvases = new Map();
/** @type {WeakMap<object, number>} when each clip's canvas was last drawn (performance.now) */
const drawnAt = new WeakMap();
/** @type {HTMLStyleElement | undefined} */
let style;

/** The shared context, made the first time; null where WebGL2 is not (the clip then shows its video as it is). */
function context() {
  if (chip !== undefined) return chip;
  const canvas = document.createElement('canvas');
  /* on the stronger graphics chip where a computer has two: every graded video's frames go through here */
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false, powerPreference: 'high-performance' });
  if (!gl) return (chip = null);
  const shader = (/** @type {number} */ type, /** @type {string} */ text) => {
    const s = /** @type {WebGLShader} */ (gl.createShader(type));
    gl.shaderSource(s, text);
    gl.compileShader(s);
    return s;
  };
  const program = /** @type {WebGLProgram} */ (gl.createProgram());
  gl.attachShader(program, shader(gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return (chip = null);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const point = gl.getAttribLocation(program, 'point');
  gl.enableVertexAttribArray(point);
  gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);
  const at = (/** @type {string} */ name) => gl.getUniformLocation(program, name);
  gl.uniform1i(at('picture'), 0);
  gl.uniform1i(at('lut'), 1);
  gl.uniform1i(at('matteA'), 2);
  gl.uniform1i(at('matteB'), 3);
  /* the picture (unit 0), and a matte's two pictures (units 2 and 3), each made once */
  const plane = (/** @type {number} */ unit) => {
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return texture;
  };
  return (chip = { gl, canvas, size: at('size'), picture: plane(0), at, mattes: [{ texture: plane(2), shows: '' }, { texture: plane(3), shows: '' }] });
}

/** `lut` on the chip, bound to the LUT's unit; made once a key. @param {WebGL2RenderingContext} gl @param {Lut} lut */
function bindLut(gl, lut) {
  let texture = textures.get(lut.key);
  if (texture === undefined) {
    texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB32F, lut.size, lut.size, lut.size, 0, gl.RGB, gl.FLOAT, lut.data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, k, v);
    if (textures.size >= KEPT) {
      const [oldest, old] = textures.entries().next().value ?? [];
      if (oldest !== undefined) { gl.deleteTexture(old ?? null); textures.delete(oldest); }
    }
  } else textures.delete(lut.key);
  textures.set(lut.key, texture);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_3D, texture);
}

/** The most points a side a LUT's own grid is drawn with here (the chip's limit, and at most 129: a bigger one is
    baked smaller first); 0 where nothing is drawn here. */
export function largestLut() {
  const at = context();
  return at ? Math.min(129, at.gl.getParameter(at.gl.MAX_3D_TEXTURE_SIZE)) : 0;
}

/** Where the picture is split between the video as it is (left) and graded (right), 0–1 across; null: graded whole. */
let split = /** @type {number | null} */ (null);
/** Split each graded video's picture at `x` (0–1 across), or not (null). @param {number | null} x */
export function setVideoSplit(x) { split = x; }

/**
 * Draw clip `c`'s video's current frame through `lut` in the video's place, `amount` of it (1: all). False when it
 * can't be drawn here (no WebGL2, no frame yet): the video then shows as it is.
 * @param {{ el: HTMLVideoElement, id: string, shown?: boolean }} c @param {Lut} lut @param {number} [amount]
 */
export function drawVideoLut(c, lut, amount = 1) {
  const v = c.el;
  const at = context();
  if (!at || v.readyState < 2 || !v.videoWidth) return false;
  const { gl, canvas } = at;
  const fit = Math.min(1, LIVE_SIDE / Math.max(v.videoWidth, v.videoHeight));
  const w = Math.max(1, Math.round(v.videoWidth * fit)), h = Math.max(1, Math.round(v.videoHeight * fit));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  gl.viewport(0, 0, w, h);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, at.picture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v);
  bindLut(gl, lut);
  gl.uniform1f(at.size, lut.size);
  gl.uniform1f(at.at('amount'), amount);
  const mix = lut.mix;
  gl.uniform1i(at.at('mixed'), mix ? 1 : 0);
  if (mix) {
    /* the matte's pictures either side of this frame's time (the file's own second), blended by where it falls between
       them, as the copy's matte is (ffmpeg's framerate: none of the next below 15/256 of the way, all of it above 240) */
    const x = Math.max(0, v.currentTime * mix.fps), i = Math.min(mix.n - 1, Math.floor(x)), j = Math.min(mix.n - 1, i + 1), f = x - Math.floor(x);
    gl.uniform1f(at.at('between'), f * 256 < 15 ? 0 : f * 256 > 240 ? 1 : f);
    gl.uniformMatrix3fv(at.at('mixer'), true, mix.mixer);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    [i, j].forEach((k, unit) => {
      const plane = at.mattes[unit], shows = `${mix.key}\0${k}`;
      gl.activeTexture(gl.TEXTURE2 + unit);
      gl.bindTexture(gl.TEXTURE_2D, plane.texture);
      if (plane.shows !== shows) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, mix.w, mix.h, 0, gl.RED, gl.UNSIGNED_BYTE, mix.frames.subarray(k * mix.w * mix.h, (k + 1) * mix.w * mix.h));
        plane.shows = shows;
      }
    });
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const own = canvasOf(c, w, h);
  const draw = /** @type {CanvasRenderingContext2D} */ (own.getContext('2d'));
  draw.globalCompositeOperation = 'copy';
  draw.drawImage(canvas, 0, 0);
  if (split != null) {
    /* before and after: the frame as it is up to the line, a thin line between */
    const x = Math.round(split * w);
    draw.globalCompositeOperation = 'source-over';
    if (x > 0) draw.drawImage(v, 0, 0, (x / w) * v.videoWidth, v.videoHeight, 0, 0, x, h);
    draw.fillStyle = 'rgba(255,255,255,0.85)';
    draw.fillRect(Math.max(0, x - Math.max(1, Math.round(w / 960))), 0, Math.max(1, Math.round(w / 480)), h);
  }
  v.setAttribute('data-film-lut-source', '');
  followVideo(c, own);
  drawnAt.set(c, performance.now());
  return true;
}

/** Clip `c`'s canvas, `w` × `h`, made the first time. @param {{ id: string }} c @param {number} w @param {number} h */
function canvasOf(c, w, h) {
  let own = canvases.get(c);
  if (!own) {
    style ??= document.head.appendChild(document.createElement('style'));
    style.textContent = 'video[data-film-lut-source]{visibility:hidden!important}';
    own = document.createElement('canvas');
    own.setAttribute('data-film-lut', c.id);
    own.style.pointerEvents = 'none';
    canvases.set(c, own);
  }
  if (own.width !== w || own.height !== h) { own.width = w; own.height = h; }
  return own;
}

/**
 * Clip `c`'s picture held on screen as it is now, while its video is given another file or another grade (its graded
 * copy, its own file drawn through a new grade): the frame drawn here last, or the video's own frame copied, shown in
 * its place until a new one is drawn here or the hold is let go of (clearVideoLut). False when there is no picture yet.
 * @param {{ el: HTMLVideoElement, id: string, shown?: boolean }} c
 */
export function holdVideoLut(c) {
  const v = c.el;
  /* the canvas as it is only when it was drawn just now (the clip drawn through its grade here); else the video's own
     frame copied: a canvas kept hidden from an earlier grade holds an old picture */
  let own = performance.now() - (drawnAt.get(c) ?? -1e9) < 250 ? canvases.get(c) : undefined;
  if (!own) {
    if (v.readyState < 2 || !v.videoWidth) return false;
    const fit = Math.min(1, LIVE_SIDE / Math.max(v.videoWidth, v.videoHeight));
    own = canvasOf(c, Math.max(1, Math.round(v.videoWidth * fit)), Math.max(1, Math.round(v.videoHeight * fit)));
    const draw = /** @type {CanvasRenderingContext2D} */ (own.getContext('2d'));
    draw.globalCompositeOperation = 'copy';
    draw.drawImage(v, 0, 0, own.width, own.height);
  }
  v.setAttribute('data-film-lut-source', '');
  followVideo(c, own);
  return true;
}

/** Clip `c` off screen: its canvas hidden. @param {object} c */
export function hideVideoLut(c) {
  const own = canvases.get(c);
  if (own) own.style.visibility = 'hidden';
}

/** Clip `c` no longer drawn here (its copy came, or its grade went): its canvas gone, its video shown. @param {{ el: HTMLVideoElement }} c */
export function clearVideoLut(c) {
  canvases.get(c)?.remove();
  canvases.delete(c);
  c.el.removeAttribute('data-film-lut-source');
}
