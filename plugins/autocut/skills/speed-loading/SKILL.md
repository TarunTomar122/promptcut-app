---
name: speed-loading
description: Shorten quiet, low-motion loading screens and installs with reversible speed changes while keeping speech at normal speed.
---

# Speed through loading

For “speed through the install” or “speed up the boring loading parts,” call `autocut_speed-loading` with the person's note. Pass the video `clipId` when there are several, and narrow the scan with `from` and `to` in timeline seconds when the person identifies an install or a time range. The default is 6× for stretches of at least 2.5 seconds. Use `rate` for a requested speed and `minSeconds` for the shortest pause to change.

The tool uses frame differences, audio quietness, and available timed words. It makes separate speed-adjusted pieces and moves later clips and caption timings back with the edit. It skips stretches with overlapping edits or speech. It reports the new ranges and seconds saved. The project can have one loading edit revised this way at a time. Repeat the tool to revise it, or use `remove: true` to restore it. If the pieces have since been edited manually, use the project's edit history to revisit the original.

In the project folder, run `promptcut speed-loading "<note>"`. Use `--clip-id`, `--rate`, `--min-seconds`, `--from` or `--to` to narrow the edit. Use `--remove` to restore the affected ranges.
