---
name: punch-in
description: Add or revise face-tracked punch-ins at talking-head jump cuts, including lighter zoom, fewer punch-ins, and removal.
---

# Punch in at jump cuts

For “punch in on my face at the jump cuts,” call `autocut_punch-in` with the person's note. Pass the selected `clipId` when available. A piece of an Auto Cut selects its talking-head cut. On a manually split take, the tool looks for touching segments from the same source separated by a source-time jump.

The default is 1.18× at every other jump. Pass `scale` as a multiplier and `every` as the jump interval. Use `every: 1` to alternate strong and subtle framing at every jump or `every: 3` for a sparser edit. For “less zoom,” use the note or a smaller multiplier. For “remove the punch-ins,” use `remove: true`. These controls revise the framing made by this tool. If the older Auto Cut Punch module made the framing, use that module’s switch. Check the returned clip IDs and report when it found no face or skipped existing framing.

Run `promptcut punch-in "<note>" [--clip-id ID] [--scale 1.18] [--every 2] [--remove]` from the project folder.
