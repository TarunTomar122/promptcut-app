---
name: screen-zoom
description: Add or refine eased zooms into what is happening in a screen recording, including a lighter zoom or an opening section without zoom.
---

# Zoom into screen activity

For “zoom into what I'm doing on screen,” call `autocut_screen-zoom` with the person's note. Use `clipId` when you know which clip is a screen recording. With no selection, it looks for localized movement in landscape footage and screens out recurring presenter faces. It estimates where to zoom from changes in the picture. It has no separate pointer or click feed.

Use `scale` as a multiplier, normally 1.5×. “Zoom less” reduces the previous zoom. Interpret “no zoom on the first part” using the selection, playhead, or time the person named. Pass `from` and optionally `to` in timeline seconds for the part to keep zooming. The new pass replaces this tool's earlier zooms on the clip. Use `remove: true` to take them all out. Existing manual framing and animations are left in place.

Run `promptcut screen-zoom "<note>" [--clip-id ID] [--scale 1.5] [--from SECONDS] [--to SECONDS] [--remove]` from the project folder.
