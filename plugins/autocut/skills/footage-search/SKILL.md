---
name: footage-search
description: Find a shot in the project's own clips by what it shows or says. Preview candidate B-roll from the project. Place a shot only when the person explicitly asks for an edit.
---

# Find shots in project footage

Run these from the project folder.

- `promptcut footage find "wide shot of the street at night"`
- `promptcut footage find "where I say pricing" --source assets/interview.mov --count 5`
- `promptcut footage index --background` returns a job ID and a project-relative progress log. Use `promptcut footage index --status` to see jobs and their results, including how many shots still need descriptions. Running indexing again can fill them in. Use plain `promptcut footage index` to wait for the result.
- `promptcut footage index --stop --job <id>` stops that job. Omit `--job` to stop all active footage indexing jobs in the project.
- Indexing prepares or refreshes the index. Search automatically does this for new or changed media. Use `--agent=false` to use timed speech and measured picture cues without asking another agent.

The matching shots carry a project-relative `file`, source `in` and `out` in seconds, `keyframe` JPEG, a speech excerpt, matching word timings and match reasons. Open `contactSheet` to scan a batch, then open individual JPEGs to check framing and subjects. A midpoint may miss a brief gesture or laugh. If the query returns only partial matches, try more concrete terms or search the spoken wording.

For a search or B-roll discovery request, stop after returning the candidate source ranges, reasons and previews. Change the timeline only when the person explicitly asks for an edit. Then follow the film skill to place the chosen source trim `#t=in,out` on an existing overlay track at the desired **film** time. Mute the overlay unless its sound is wanted, and use film `look` to verify the placement.
