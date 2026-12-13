---
name: autocut
description: Clean up a talking-head clip using reversible Auto Cut modules and verify the audio at the joins; edit a long-form talking head like a YouTube video; make a reel like another and change it from the person's notes; make a launch film.
---

# Auto Cut

Use these automation workflows when the person specifically asks for them. For ordinary creative edits, reference matching and launch films, study the footage and work directly with the film skill, even on an empty timeline. A clip or project imported from Home carries no implied choice of recipe.

Read the film skill first. In Studio, use the clip ID the person selected. If the film is empty, use the project-relative `source` of their imported video. The local speech model needs word timings. Auto Cut uses whisper-cli with the cached large-v3-turbo model when available, then an installed Studio Whisper model. It uses no cloud transcriber.

- `autocut.plan` reads the clip and returns proposed removals and seconds saved. Times are in seconds relative to the start of the original source trim.
- `autocut.apply` builds the edit with the requested modules and verifies the joins by default. It returns the film revision, changed duration, removed spans and verification result.
- `autocut.modules` reads the current settings. Pass a partial `modules` object to change them, such as `{"mirror":{"on":true}}` or `{"cuts":{"on":false}}`. Other module settings carry forward. Cutting again always uses the original source trim. A 409 means the timeline changed or its generated clips were manually edited. Refresh and respect those edits.
- `autocut.verify` checks the current or proposed cuts locally and reports any repairs. It is read-only. Run apply to write the edit.

The defaults are natural cuts and quiet captions. Pace can be `loose`, `natural` or `tight`. Captions can be `quiet`, `bold` or `boxed`. The look takes a project-relative ACEScct-to-ACEScct `.cube` and integer strength from 0 to 100. For a creative B-roll request, use the media skill and the surrounding edit to design the shots yourself. The separate automatic B-roll module below is for explicit Auto Cut settings. It takes `on`, `amount` (`few` or `lots`) and enabled `sources`. `folder` matches project images by a spoken term. `web` looks for a matching image through keyless Openverse. Older settings can explicitly enable `generated` for local text stickers. New recipes leave it off. The module skips spans without a match or a free two-second interval. Use the media skill’s range tools for an exact post, app or reaction.

Use a conservative pace when asked to preserve delivery. For fillers, the planner can use a low-energy frame edge when speech runs together. These cuts require verification. It re-transcribes windows around the joins, matches words in order, and restores a cut when the adjacent words still fail to match after one repair. Report remaining issues and use the existing film render to inspect playback when asked.

From a terminal, `promptcut autocut <project-or-media> --pace natural --captions quiet` prints a JSON report. With a standalone video it makes a sibling `<name>-edit` project linked to the original. Optional flags are `--clip-id`, `--no-verify`, `--look path.cube` and `--mirror`. The `punch` module (`{on, scale}`, on by default at 112) frames every other part of the cut closer with a still zoom, so jump cuts change the framing. When the person asks for no zooms or punch-ins, turn it off with `{"punch":{"on":false}}`. The `sfx` module (`{on}`, off by default) adds a few sound effects on the edit's moments after the cut. Turn it on only when the person asks for sound effects.

The punch-in, screen-zoom and speed-loading skills offer optional shortcuts for those effects. Each works on the current timeline and writes one film edit.

## Reels made like another

A project made with the legacy reel command has `.promptcut/reel.json`: the reference it copies, its style, the plan
(each shot's clip, part, label, and whether the creator's face is in it) and the notes it was revised with. The reel
on the timeline is the person's film like any other: change it yourself, directly in the film, keeping everything the
note doesn't touch.

- **A note on the reel** ("swap the eggs for my new breakfast clip", "hold the last shot longer", "move the labels in",
  "drop the food shot"): make it in the film: swap a clip's source and part, trim or hold a shot, move or reword a
  label, take a shot out and close the gap on the beat. Look at the clips yourself (frames) to pick the right part.
- **Flip their face** (a selfie-camera mirror): `promptcut reel --mirror true` flips only the shots with their face in
  them, in the film as it is; `--mirror false` undoes it. The Auto panel's Mirror switch does the same.
- `promptcut reel --revise "<note>"` plans the whole reel again around a note: only when the person asks for a new
  version or a different structure. `promptcut reel --reference <link or file> [--length 30] [--brief "…"] --replace true`
  makes a new reel, only when asked for one.
- New clips the person mentions are brought into the project first (`assets/`).

Look at the result before you reply (frames of it, or a short render) and tell the person in a line or two what
changed and anything you couldn't do.

## Long-form videos made like another

Only use this shortcut when asked for this specific workflow.
`promptcut like-video <link or file> [--replace true] [--mirror true]` takes minutes. It:

- sorts the project's files: the talking head (someone talking to the camera for most of a clip, by its sound and by
  the AI editor's eye; several takes go in the order they were recorded), B-roll (no sustained talking, pictures) and
  music, each with why;
- studies the reference's first ten minutes: how tightly it is cut (its pauses), how much of it is B-roll, its
  captions, music under the voice, punch-ins (the framing changing between cuts) and its grade;
- edits with Auto Cut's own modules (pace, captions, look, sound level, punch-ins), cleans the voice, places the
  person's B-roll where it fits, marks places for more when the reference leans on B-roll and they gave few clips, and
  lays their music under the voice when the reference has music.

Everything stays changeable afterwards with `autocut.modules` (e.g. `{"punch":{"on":false}}`, `{"captions":{"style":"quiet"}}`).
What was made and why is in `.promptcut/like-video.json`. Tell the person in a few lines what each clip was taken as,
the style it copied, and its `notes` (what it couldn't copy: caption position, title cards). An edit already in the
film is replaced only with `--replace true`.

## Explicit launch automation

`promptcut launch-film [--name <product>] [--json '{"screenRecordings":["assets/screens/a.mov"]}']` makes the talking
head into a launch film: archive montages (public domain, from the Internet Archive), the person's screen recordings where
they talk about the product, their face on the key lines, ending on the product's name. It takes minutes; say so first.

## Studio API

Use the authenticated Studio routes under `/api/plugins/autocut/projects/:id`.

| Request | Input | Result |
| --- | --- | --- |
| GET `/modules` | Optional `clipId` or `source` query | `{clipId, source, applied, modules, report}` |
| POST `/plan` | `{clipId?, source?, pace?, requestId?}` | Report with `kept` source spans and a `timebase` |
| POST `/verify` | Same as plan | Report with verified or repaired spans |
| POST `/apply` | `{clipId?, source?, modules?, verify?, requestId?}` | Report with `modules`, film `revision`, and caption file path or null |
| PUT `/modules` | Same as apply, with a required partial `modules` object | Same as apply |
| POST `/like-video` | `{reference, replace?, mirror?, requestId?}` | `{clips, style, modules, why, arranged, music, notes}`; GET returns the last one kept |

Mutating calls return `{requestId, clipId, source, revision, modules, captions, broll, duration_before, duration_after, seconds_saved, removed, verify}`. The duration describes the selected clip. Other clips retain their timeline positions. The `verify` object has `checked`, `fixed` and `restored` join counts plus `remaining_issues`. A cached result can have checked joins even when the current request skipped verification.

Subscribe before posting, using `pluginApi('autocut').events(projectId, listener)`. Filter by the `requestId` you sent. Each plugin event's data has `{type:"progress", requestId, operation, step, status, reason?, message?}`. Steps are `transcribe`, `plan`, `verify`, `look`, `captions`, and `broll` (`like-video` adds `reference`, `clips`, `edit`, `voice`, `spots`, `arrange` and `music` around them); statuses are `running`, `done`, `skipped`, and `error`. The HTTP response is authoritative for completion.

Studio records each changed apply as one undo step. Source track mute and hide also apply to generated rows. Project versions retain the referenced Auto Cut state. In the verification report `fixed` counts repaired cuts that remain in the edit, and `restored` counts cuts that were dropped.

## Archive footage

`archive-footage "<what is seen>"` (`count`, `seconds`, `sources`) finds real footage, free to use commercially, from the Internet Archive, NASA and Wikimedia Commons. It cuts the steadiest shots into `assets/archive/`, each with its credits in `.source.json`, and keeps them in the Library. Look at the returned contact sheet before placing a shot. Place shots like any clip, and put each shot's `credit` line in the description when the person publishes. Share-alike shots (`shareAlike`) make the film share-alike: say so.
