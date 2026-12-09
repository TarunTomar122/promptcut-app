/**
 * Promptcut's own recipes: a saved set of Auto Cut's modules, picked at the start (Studio's DropStart) or in the Modules
 * tab (ui.js). A look is named by its bundled preset (`look.preset`): the server installs it in the project and fills
 * `look.path` before applying. The person's own recipes are kept in their browser and laid over these.
 */
export const RECIPES = Object.freeze({
  /* a template (shown on the home page's Templates): a recipe with `template` set. `spots`: after the cut, the places
     for B-roll are marked on the timeline (spots.mjs), none made. `loudness`: the film delivered at this many LUFS (the
     project's settings; the preview and the export bring the mix there). `voice`: the dialogue cleaned after the cut
     (high-pass, denoise, de-ess, compression, presence EQ) */
  explainer: {
    name: 'Talking head explainer',
    poster: 'explainer-poster.jpg',
    about: 'Retakes cut · clean voice · your B-roll placed',
    /* no longer on the home page's Templates: dropping footage there does the same */
    loudness: -14,
    voice: true,
    modules: { sound: { on: true, music: 'medium' }, cuts: { on: true, pace: 'natural', retakes: true }, mirror: { on: true }, look: { on: true, preset: 'clean-natural', strength: 90 }, captions: { on: true, style: 'quiet' }, broll: { on: false, amount: 'few', sources: ['web', 'generated'] }, arrange: { on: false } },
  },
  'x-edit': {
    name: 'My X edit',
    loudness: -14,
    voice: true,
    about: 'Cut ums · mirror back · clean look · quiet captions',
    modules: { sound: { on: true, music: 'medium' }, cuts: { on: true, pace: 'natural', retakes: true }, mirror: { on: true }, look: { on: true, preset: 'clean-natural', strength: 90 }, captions: { on: true, style: 'quiet' }, broll: { on: false, amount: 'few', sources: ['folder', 'web', 'generated'] } },
  },
  'dev-explainer': {
    name: 'Dev explainer',
    loudness: -14,
    voice: true,
    about: 'Tight cuts · clean look · bold captions',
    modules: { sound: { on: true, music: 'medium' }, cuts: { on: true, pace: 'tight', retakes: true }, mirror: { on: false }, look: { on: true, preset: 'clean-natural', strength: 90 }, captions: { on: true, style: 'bold' }, broll: { on: false, amount: 'lots', sources: ['web', 'generated'] } },
  },
  'vlog-broll': {
    name: 'Vlog',
    loudness: -14,
    voice: true,
    about: 'Loose cuts · pastel film · quiet captions',
    modules: { sound: { on: true, music: 'medium' }, cuts: { on: true, pace: 'loose', retakes: true }, mirror: { on: true }, look: { on: true, preset: 'portra-film', strength: 80 }, captions: { on: true, style: 'quiet' }, broll: { on: false, amount: 'few', sources: ['folder', 'web'] } },
  },
});

/** The looks the Modules tab offers, in its order (bundled LUTs: packages/promptcut/library/luts), with their names. */
export const LOOK_NAMES = Object.freeze({
  'clean-natural': 'Clean natural', 'golden-room': 'Golden room', 'teal-orange': 'Teal & orange', 'portra-film': 'Portra film', 'moody-night': 'Moody night', 'bright-airy': 'Bright & airy', 'seventies-faded': '70s faded', 'classic-chrome': 'Classic chrome',
});
export const LOOKS = Object.freeze(Object.keys(LOOK_NAMES));
