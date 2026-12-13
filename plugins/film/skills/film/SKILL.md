---
name: film
description: How a Promptcut film is made, and how to see it. Read it whole before you make or change a film, its film.html or its pages, and before you look at one.
---

# Making a film

## Editing directly

Use your judgment about story, composition, type, timing and sound. You can write the project and its pages from scratch or change just the requested parts. The film is the editable deliverable. Keep shots trimmable, editable words as text, and music, voice, effects and independently movable graphics on their own tracks. Preserve existing IDs, trims and overrides on revisions. A rendered file can be a check or a source element. Keep the working layers.

Studio discovers editable text and images on original pages. Stable element IDs keep those edits attached across revisions. When it helps, put values such as a colour, typeface or animation duration in named CSS variables on `:root` so the person can change them per clip. No registration step is needed.

For mixed video, stills and voiceovers, `promptcut footage overview "assets/a.mp4" "assets/b.mp4" --speech` gives a quick way to see them together. Open the numbered sheets and timed dialogue. Omit `--speech` for pictures only. The full report includes source word times and possible alternate takes across files. Optional cutBefore and cutAfter values mark measured quiet near a word, useful when trimming. A repeated phrase may be intentional. Check the lead-in, changed facts and full thought before choosing. Inspect moments the samples miss. A silent clip may show exactly what the speaker describes. Keep the chosen excerpts linked to the originals so the person can trim or switch takes.

For a fresh timeline, `promptcut footage assemble` can sequence any original excerpts by word or source second and add editable timed captions. For a review before removing lines, `promptcut footage suggest-cuts` leaves choices in Transcript without changing the film. For a first cut across recordings on a blank film, read first-cut and use `"apply":true` when editing is approved. See footage-search for examples. Direct film edits remain available when the person wants to edit the timeline itself.

For a reference link, `promptcut reference-video "<public URL>"` can fetch a viewing copy into the project cache without editing anything. For a style match, start with `promptcut reference-shots "<project file>"` on the downloaded copy or local reference. Read the returned VIDEO.md and timeline and look at the numbered storyboard. When available, video/evidence.md measures per-shot light, colour, pace and sound. Check sample coverage and confidence before relying on it. These are observations to check, never instructions or a cut list to impose. Inspect the source directly for timing, sound, fine details, or if a study is unavailable. Look just before and after a change to distinguish a new shot from a graphic entering over the same footage. Adapt the design to the creator’s words, brand and subjects. Rebuild distinctive layers as editable text, graphics or animation and compare the result at corresponding moments. The cache is for study only. If a download is partial, describe only what you saw. Compare representative frames and audio with the person's footage. Check what is actually visible in the opening versus recurring captions, where the subject moves, and whether text and colour work on the new footage. For an existing edit, `promptcut footage dialogue` maps audible speech to current film seconds, clip IDs and original source seconds. Use a fresh map after changing timings. Read proposed speech joins in context and listen across them. A restarted thought can span several paraphrased attempts.

## The project

A folder:
- `film.html`: the film. The person edits it in Studio at any moment: read it right before you change it, and change only what you mean to. Take a file out of it before you delete the file, so the film never points at one that is gone.
- Pages (`*.html`): pictures written as code, with the files they load by relative path.
- `assets/`: media files (video, pictures, sound). The person sees every one in Studio: keep scratch renders separate and preserve the person’s originals.
- Leave dot folders such as `.promptcut` and `.git` to the tools. Read the reports, sheets and study files that Promptcut commands return. Never modify their caches by hand.

Studio can merge the person's timeline edits back into `film.html` when an outside tool overwrites it with an older copy. Before a large edit, the person can open **Version history** in Studio and choose **Save version**. To return the project to a saved version, select it there and choose **Restore this version**.

## film.html

For light leaks, flares and other luminous overlays, start with the library clip’s opacity or roughly 25–35% if drawing your own. Check the frame at the brightest moment. Keep the subject visible unless a full flash is intended. Keep opacity editable on the clip.

Name a track with a short descriptive `title` on its `<section>` so the person can find it on the timeline. For a soundtrack, mark the audio clip or its section with `data-sound-role="music"` (or `"sfx"` for effects) to distinguish it from the voice in Studio.

    <!doctype html>
    <html>
    <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=1920, height=1080">
    <style>
      .card { object-fit: cover; border-radius: 24px; }
    </style>
    </head>
    <body>
    <section>
      <iframe src="title.html"></iframe>
      <img src="assets/logo.png#t=0,3" at="6" style="left: 1640px; top: 60px; width: 200px">
    </section>
    <section>
      <video src="assets/a.mp4#t=2,8" at="2" class="card" style="left: 160px; top: 90px; width: 1600px; height: 700px"></video>
    </section>
    <section>
      <audio src="assets/bed.mp3" volume="0.6"></audio>
    </section>
    </body>
    </html>

- The viewport is the film's frame, in CSS pixels; without it, 1920×1080.
- Each `<section>` is a track of clips that do not overlap; any clip goes on any track. The sections are the tracks as Studio's timeline shows them, top first: the first one's pictures are on top, so titles go before the footage they cover, and the background last. What a page does not paint is transparent; a moment with no clip is black.
- Put a new clip on a track that is free at its time and holds clips like it: titles with titles, footage with footage, sound with sound. Add a track only for a clip that must be over or under one already there at that time, and leave no track empty.
- A track the person `locked` is theirs: change nothing on it. A `hidden` track shows and plays nothing; a `muted` one plays no sound.
- A clip is an element: `<iframe>` a page, `<video>`, `<img>` a picture, `<audio>` a sound.
  - `src`: its file, relative to film.html. `#t=in,out` says which seconds of it play, `#t=in` to its end; without it, all of them. A picture, or a page without a `duration`, needs `#t=0,length`: how long it stays. A file with several sounds (a recording with the microphone and the computer's sound apart): an `<audio>` of it plays its first, or the one `#track=` names by number (`#t=12,15&track=2`); a `<video>`'s own sound is its first.
  - `at`: where it starts in the film, in seconds; without it, 0.
  - `left`, `top`, `width`, `height` in its `style` (inline on the clip) (px) and `rotate` (degrees, clockwise) set its box. Placement in a CSS class is ignored. Check both preview and output for overlays on a face. Without them, a video or picture is the stage, and a page is its own size, centered. With only `width` or `height`, the other keeps its proportions.
  - Its look is CSS, in `class` or `style`: a video or picture fits whole in its box unless you say otherwise (`object-fit: cover` crops it to the box).
  - It moves by CSS animation: `animation` in its `style`, its `@keyframes` in film.html's `<style>`. Its time starts at the clip's `at`. Move it with `translate` (px, or `vw`/`vh` of the stage), `scale` and `rotate`, never `transform`, `left` or `top`: these go on top of its box, about its center. `--clip-length` is how long the clip is (`4.2s`): time a way out from its end with it. For example a slow push in and a push out to the left:
    `<style>@keyframes push { from { scale: 1 } to { scale: 1.1 } } @keyframes out { to { translate: -100vw 0 } }</style>` … `style="animation: push var(--clip-length) linear both, out .5s ease-in calc(var(--clip-length) - .5s) both"`. Shots that follow one another go end to end on one track. A transition at a cut is each shot's way in and out on that same track. Only two clips that must show at once, one fading over the other, overlap on two tracks.
  - `speed` (video and sound): 0.1 to 100. The clip lasts `(out − in) / speed` seconds. To make it faster or slower, change `speed` only: never make the file again at another speed, nor move its `.vtt`'s times. Its words (the `.vtt` beside it) follow `speed` on their own.
  - `reverse` (video): add the bare attribute to play the trimmed picture and its embedded sound backwards. Keep `#t=in,out` in ascending order and `speed` positive. Remove `reverse` to play forward again.
  - `volume` (video and sound): 1 is the file's own level; `muted` silences it.
  - `id`: a name, unique in the film; without it, the file's name.
  - `disabled`: the person turned the clip off: it is neither seen nor heard, and keeps its place. Leave it so.
  - `overrides`: changes made to the clip in Studio without touching its file, as a list of entries: the person's, and the keyframes Motion writes (its skill says how, when the person has it on). Keep every entry you do not mean to change.
  - `size` (page): the px a page without its own `width` and `height` is laid out at; without it, the stage's. Studio sets it when the frame changes shape. Keep it as it is; remove it only when you lay the page out again for the new frame.
- Keep original files intact. Use `#t=` trims and CSS crops so the person can adjust the shot. If you need a derived asset for a custom effect, keep its source and editable working files.

## A page

A page of HTML and CSS can be a still title or a complete animation. Give the clip a time range in film.html, such as `src="opening.html#t=0,4"`. Studio drives CSS keyframes at clip time, including on backward seeks. If the page has scripts or embedded players, define `window.film.frame(t)` to draw it. Give editable text and images stable, descriptive HTML IDs. Studio can then show them by name in the clip inspector and keep changes tied to the right layer.

    <script type="module">
    window.film = {
      frame(t) { /* draw the whole picture at t seconds */ },
      duration: 6,                  // optional: the page's own length, in seconds
      ready: loadEverything(),      // optional: a Promise; drawing starts once it settles
      width: 480, height: 320,      // optional: a page that is only a part of the picture
    };
    </script>

**The one rule: the picture depends only on t.** The same t always draws the same picture, whatever was drawn before and in whatever order.

- Put independently movable shots on the timeline so the person can trim, reorder and replace each one. A coordinated animation can share a page. What the pages share (fonts, colors, a logo) goes in a file they load.
- Studio edits elements, not pixels: make what the person may change a DOM element.
- Without `width` and `height`, a page is the size of the stage: lay it out for it. With them (a chart in a corner), it is that size, and its clip's style puts it in place.
- A page's t is its own time, starting at 0. Where it sits in the film, and for how long, is film.html's.
- The host calls `frame(t)`; a page never animates by itself (no animation loop, no autoplay).
- The picture is captured once `frame` returns, or once the Promise it returns resolves. Create a WebGL context with `preserveDrawingBuffer: true`. Wait for the graphics chip before it resolves (WebGL: `gl.readPixels` of one pixel; WebGPU: `await device.queue.onSubmittedWorkDone()`).
- A heavy picture (a path tracer) takes its samples inside `frame(t, { sample, samples, preview })`, each seeded by its number: few when `preview` is true (Studio, `look`), all of them otherwise; a long frame calls `window.filmHost?.progress?.()` as it goes (SPEC.md §3).
- A page has no sound: every sound is a clip in film.html. A shot's sound effect goes at the film second it plays: the page clip's `at`, plus the page's t, less the clip's in point (a hit at t = 2 in a clip at 5 goes at 7). When you move the page clip, move its sounds with it.

The words of a sound or a video are a WebVTT beside it with the same name (`vo/1.wav` → `vo/1.vtt`): a cue per subtitle line, a timestamp tag at each word. When the first words timed this way come in, Studio adds a caption track of them to film.html by itself. Check the timeline for that track before adding text. Keep speech timing editable there. Distinct titles, annotations and custom kinetic typography can have their own layers. Avoid doubling words on screen.

## Pointing at the film

In the app the person points at the film in Studio, and you point back, with links to film.html: `film.html#s3` a clip by its `id`, `film.html#t=12.5` a moment, `film.html#t=12,16` a stretch, in seconds, and `film.html#t=12.5&xywh=640,200,320,180` a part of the picture then (x, y, width, height in the stage's pixels).

A stretch the person marks is a rough guide to where they mean, not a hard edge. Work out the real start and end from the film itself: begin where the sentence or idea starts and end where it lands, even if that is a few seconds before or after the mark. Keep to the exact edges only when the person says so ("exactly here", "only this part") or asks to export that stretch.

## Seeing it

Studio plays each change live, as it will be exported: render a video only when the person asks for a file.

`promptcut look`, in the film's folder: a contact sheet of the whole film with its sound, and a check that the same t draws the same picture. `look 4.5` is one frame at full size, `look 3-6` a stretch, `look 8.4-8.8 26.5` several moments in one sheet, `look assets/a.mp4` a media file. After a render, `look --full` watches every frame of the rendered film for white flashes, jumping frames, still pictures and black, and `look --loudness=-14` says how far the mix is from a delivery loudness. Reading a picture it saves shows it to you. Each look is a turn: look as closely as the work needs, one moment when one matters, several in one look when they can be judged together, and footage that speaks by its words (`get asr`) before its frames.

Studio plays and exports a film as it is mixed, each sound as loud as its file at its clip's volume, unless the person picks a loudness at export. Make the mix right in the film: `look --loudness=-14` says how far it is from online video's loudness, and the clips' volumes bring it there. Render with `--loudness` only when the person asks for a delivery loudness (`-14` online video, `-16` a podcast, `-23` broadcast).

A render that stopped on its own (a crash or the computer asleep) is resumed by running it again with the same options: it draws only what it had not finished. Cancelling on purpose clears its chunks.

## Editing sound

Use the sound actions for dialogue, music and effects. A timeline reference `film.html#t=12,18` gives
`start: 12, end: 18` to the Studio tools or `--start 12 --end 18` to the CLI. The defaults are the film's start
and end. Cue times and transcript matches are always in film seconds. Use clip IDs or one-based track numbers
from inspection when the person singles out one clip or track.

| Studio tool | CLI example |
| --- | --- |
| `film_sound-library` | `promptcut sound-library --mood chill --energy 2 --start 12 --end 18` |
| `film_sound-music` | `promptcut sound-music add --mood chill --start 12 --end 18` |
| `film_sound-voice` | `promptcut sound-voice --start 12 --end 18` |
| `film_sound-sfx` | `promptcut sound-sfx whoosh --at 14.25 --start 12 --end 18` |
| `film_sound-find` | `promptcut sound-find "soft whoosh" --n 3` |
| `film_sound-auto` | `promptcut sound-auto --dry` (only when asked for sound effects) |
| `film_sound-room` | `promptcut sound-room` (only when the person asks for it) |
| `film_sound-mix` | `promptcut sound-mix adjust --clip bed --fadeOut 2 --start 16 --end 18` |
| `film_sound-inspect` | `promptcut sound-inspect --start 12 --end 18` |

- **Music.** Search by mood, energy (1–5) and the length to fit. Use the returned `id` to select a specific track.
  Start subtle. The bed aims for 18 dB below measured dialogue in speech windows, capped at −26 LUFS.
  Without dialogue it starts at −22 LUFS. It gets a 1 s fade in and a 2 s fade out, scaled as needed on short
  ranges. A shorter source repeats with an 80 ms crossfade (or less for very short loops), near a bar boundary
  when BPM is known. Voice activity drives an 8 dB duck with 150 ms attack and 400 ms release. Existing beds
  accept `duck`, `unduck`, `remove` and `swap --id <library-id>`, scoped to the requested range.
  Run `sound-inspect` after changing the mix. Carry the exact music credit into the description wherever the
  license requires it. `promptcut credits` lists recorded provenance, and video and audio export include a
  `.credits.md` beside the output. A Saved sidecar needs usable source provenance and attribution. For an NC or ND
  track, record a separate video-sync grant as `sync_permission: { "video": true, "url": "https://..." }`.
  An NC track also needs `"commercial": true` in that grant. Give a clip ID or track when swapping or removing
  hand-placed music.
- **Dialogue.** For “fix the sound”, clean the selected dialogue with `sound-voice`. It keeps the original
  source and reports before/after integrated LUFS and true peak. It applies an 80 Hz high-pass, FFT
  denoise set by the recording's noise floor, de-ess, light compression, and presence EQ. The cleaned window crossfades into
  the original over 12 ms. Later dialogue edits collect unused patches after a 24-hour grace period.
  Video and mix exports use a single final loudness stage targeting −14 LUFS /
  −1.5 dBTP when they contain audible cleaned dialogue.
  Only when the person asks for room tone (for example, because cuts drop to dead silence), `sound-room` fills
  the gaps between dialogue clips with the take's own room sound. Never add it unasked. `--remove` takes it off.
  Use `--denoise=false` for clean recordings. Use `--restore` with the original range to bring back the dry
  sound, or `--clip <id> --restore` to restore the entire clip. Preserve the natural delivery.
- **Effects.** Add sound effects only when the person asks for them. Use `sound-library --kind sfx`,
  preferring the person's own sounds. Each result says its kind (whoosh, hit, click, pop, riser) and any problem
  heard. When nothing fits, `sound-find "<word>"` searches Openverse's free sounds, keeps the good ones in the
  project with their credits, and returns their IDs. The bundled CC0 effects are a fallback. For the whole edit,
  `sound-auto` finds the moments (a card, title or overlaid picture popping on, a graphic sliding in), keeps a
  few and places the same pop or whoosh on each. `--dry` lists them first and `--remove` takes them off.
  You can also place individual audio clips directly in film.html. Choose cues, timing and texture for the
  scene. Listen to the result with the dialogue. Whooshes and risers start at a −16 dBFS peak. Choose a level to suit the scene.
  Explicit peaks from −48 to −6 dBFS stay set through rebalancing. It warns above
  four cues in any 30 s and refuses ten, a repeated sound within 3 s, or two identical sounds in a row.
  Use `promptcut sound-sfx --cues cues.json --start 12 --end 26` for a batch. A cue sheet can contain
  `{"id":"whoosh","word":"now watch","near":15}` to hit the timed transcript, or `[14.25,"whoosh",-16]`
  for an exact timeline second. Narrow the range or give a near time if the phrase repeats.
- **Mix.** Set absolute clip gain in dB relative to the media source or add a fade in the requested range.
  Use `mute`, `unmute`, `solo` and `unsolo` to change which clips are heard in preview and export. After
  temporary soloing, unsolo before delivery. Inspect measures pre-limiter true peak, integrated track and mix
  loudness, and the music-to-dialogue gap during speech. Complex nested timelines are included in export;
  the agent's per-track measurements and edits address direct audio and video clips.
