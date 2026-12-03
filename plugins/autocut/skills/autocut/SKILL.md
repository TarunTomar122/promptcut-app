---
name: autocut
description: Clean up a talking-head clip using reversible Auto Cut modules and verify the audio at the joins.
---

# Auto Cut

Read the film skill first. In Studio, use the clip ID the person selected. If the film is empty, use the project-relative `source` of their imported video. The local speech model needs word timings. Auto Cut uses whisper-cli with the cached large-v3-turbo model when available, then an installed Studio Whisper model. It uses no cloud transcriber.

- `autocut.plan` reads the clip and returns proposed removals and seconds saved. Times are in seconds relative to the start of the original source trim.
- `autocut.apply` builds the edit with the requested modules and verifies the joins by default. It returns the film revision, changed duration, removed spans and verification result.
- `autocut.modules` reads the current settings. Pass a partial `modules` object to change them, such as `{"mirror":{"on":true}}` or `{"cuts":{"on":false}}`. Other module settings carry forward. Cutting again always uses the original source trim. A 409 means the timeline changed or its generated clips were manually edited. Refresh and respect those edits.
- `autocut.verify` checks the current or proposed cuts locally and reports any repairs. It is read-only. Run apply to write the edit.

The defaults are natural cuts and quiet captions. Pace can be `loose`, `natural` or `tight`. Captions can be `quiet`, `bold` or `boxed`. The look takes a project-relative ACEScct-to-ACEScct `.cube` and integer strength from 0 to 100. B-roll uses the media skill’s templates and the kept word timings. It takes `on`, `amount` (`few` or `lots`) and enabled `sources`. `folder` matches project images by a spoken term. `web` looks for a matching image through keyless Openverse. `generated` builds a local sticker from the spoken words. The module skips spans without a match or a free two-second interval. Use the media skill’s range tools for an exact post, app or reaction.

Use a conservative pace when asked to preserve delivery. For fillers, the planner can use a low-energy frame edge when speech runs together. These cuts require verification. It re-transcribes windows around the joins, matches words in order, and restores a cut when the adjacent words still fail to match after one repair. Report remaining issues and use the existing film render to inspect playback when asked.

From a terminal, `promptcut autocut <project-or-media> --pace natural --captions quiet` prints a JSON report. With a standalone video it makes a sibling `<name>-edit` project linked to the original. Optional flags are `--clip-id`, `--no-verify`, `--look path.cube` and `--mirror`.

## Studio API

Use the authenticated Studio routes under `/api/plugins/autocut/projects/:id`.

| Request | Input | Result |
| --- | --- | --- |
| GET `/modules` | Optional `clipId` or `source` query | `{clipId, source, applied, modules, report}` |
| POST `/plan` | `{clipId?, source?, pace?, requestId?}` | Report with `kept` source spans and a `timebase` |
| POST `/verify` | Same as plan | Report with verified or repaired spans |
| POST `/apply` | `{clipId?, source?, modules?, verify?, requestId?}` | Report with `modules`, film `revision`, and caption file path or null |
| PUT `/modules` | Same as apply, with a required partial `modules` object | Same as apply |

Mutating calls return `{requestId, clipId, source, revision, modules, captions, broll, duration_before, duration_after, seconds_saved, removed, verify}`. The duration describes the selected clip. Other clips retain their timeline positions. The `verify` object has `checked`, `fixed` and `restored` join counts plus `remaining_issues`. A cached result can have checked joins even when the current request skipped verification.

Subscribe before posting, using `pluginApi('autocut').events(projectId, listener)`. Filter by the `requestId` you sent. Each plugin event's data has `{type:"progress", requestId, operation, step, status, reason?, message?}`. Steps are `transcribe`, `plan`, `verify`, `look`, `captions`, and `broll`; statuses are `running`, `done`, `skipped`, and `error`. The HTTP response is authoritative for completion.

Studio records each changed apply as one undo step. Source track mute and hide also apply to generated rows. Project versions retain the referenced Auto Cut state. In the verification report `fixed` counts repaired cuts that remain in the edit, and `restored` counts cuts that were dropped.
