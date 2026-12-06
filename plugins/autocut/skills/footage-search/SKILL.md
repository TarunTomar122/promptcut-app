---
name: footage-search
description: Find a shot in the project's own clips by what it shows or says. Watch keyframes and choose local B-roll before making the edit.
---

# Find shots in project footage

Run these from the project folder.

- `promptcut footage find "wide shot of the street at night"`
- `promptcut footage find "where I say pricing" --source assets/interview.mov --count 5`
- `promptcut footage index --background` starts indexing and returns a project-relative progress log. The final JSON line lists the files and warnings. Use plain `promptcut footage index` when you want to wait for the result.
- Indexing prepares or refreshes the index. Search automatically does this for new or changed media. Use `--agent=false` to use timed speech and measured picture cues without asking another agent.

The matching shots carry a project-relative `file`, source `in` and `out` in seconds, `keyframe` JPEG, a speech excerpt, matching word timings and match reasons. Open `contactSheet` to scan a batch, then open individual JPEGs to check framing and subjects. A midpoint may miss a brief gesture or laugh. Use `promptcut look` on a placed candidate to verify the actual range and rhythm before keeping it. If the query returns only partial matches, try more concrete terms or search the spoken wording.

For B-roll from the person's own media, search for what would be visible during the line, open the matching pictures and choose the best usable range. Follow the film skill to place a clip on an existing overlay track at the desired **film** time, with the returned path and source trim `#t=in,out`. Keep the existing dialogue clear by muting the overlay clip unless its sound is wanted. Use film `look` to watch the placement. Searching alone leaves the timeline untouched.
