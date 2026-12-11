---
name: broll-animation
description: Design and make a B-roll shot of your own, an animation that explains a moment of the video (a diagram that builds, a process, a number or chart, a timeline, a comparison, a map, a line of type), as a page placed over the video with autocut_broll-add. Read it before making any animation shot, and when a B-roll plan has an "animation" shot.
---

# Animated B-roll

An animation shot is a page you write for one moment of the video, to show what is said there. Read the film skill's "A page" first: the picture depends only on t.

## Make one

1. Read the words: `autocut_broll-words` over the stretch, a few seconds either side. Know what is said and when.
2. Write the page under `broll/`, one shot per page (`broll/agent-loop.html`), at the stage's size. Everything it uses is in it or beside it: no network.
3. Time it to the words. A step appears at the second its word is said, counted from where the shot starts. CSS `@keyframes` that start at 0 are fine (the host sets them to t); count numbers, grow bars and draw lines in `frame(t)`.
4. Look at it: `promptcut look broll/agent-loop.html 0-4` for a sheet, `look broll/agent-loop.html 2.5` for one frame. It says when text is cut off or a font is missing. Fix and look again.
5. Place it with `autocut_broll-add`: a shot `{ "page": "broll/agent-loop.html", "cue": "<the words it starts on>" }`, in the same call as the section's other shots. `placement`, `corner` and `pipScale` work as for any shot. Read the contact sheet it returns.
6. A sound on a big entrance can help (the media skill's sound effects). Leave it out when it would be noise.

## Design

- One idea per shot. Few words on screen, large enough to read on a phone: body text at least 44 px on a 1080 px tall stage, headlines much bigger.
- Build it in 2 to 4 steps that follow the words. Each part comes in over 0.3 to 0.6 s and eases out; parts of a group come 0.1 to 0.2 s apart. Then hold the finished picture at least 1.5 s. Nothing moves without a reason.
- Keep about 6% clear at every edge. Nothing overlaps unless it is meant to.
- Vary it. Pick the layout the idea needs: a flow, a cycle, a stack, a split, a big number, a chart, a timeline, a map, parts of a whole. Change the layout and type from the shots around it. Not every shot is words in a box.
- Stay close to the project's B-roll style (the `promptcut-broll-style` meta in film.html), without copying it:
  - notebook: paper #fbf8f1 with a faint blue grid, ink #1d2433, yellow marker #ffe45c, red #e11d48, green #15803d, handwritten notes and inked arrows
  - swiss: off-white #f3f2ee, black #111, one orange #ff3b00, big heavy type, thin rules, nothing tilted
  - desktop: a pastel gradient (#ffb4d8, #ffd49a, #a9c8ff), app windows with black outlines and hard shadows
  - terminal: near black, amber #ffb43a, green #5cff7a, monospace, lines typed out
  - explainer: paper #e7e0d1, mustard #d9b23e, brick #a8382e, ink #1f1d1a, heavy capitals, cut-out prints
  - custom: the colours and font in `.promptcut/broll-custom-style.json`
- Fonts: what this Mac has (system-ui, "Avenir Next", Futura, "Helvetica Neue", "Gill Sans", Georgia, Didot, Rockwell, "American Typewriter", Menlo), and the B-roll kit's (Caveat, "Archivo Black") from a `saved/promptcut/broll-*/` folder when the project has one. Pair a display face with a plain one.
