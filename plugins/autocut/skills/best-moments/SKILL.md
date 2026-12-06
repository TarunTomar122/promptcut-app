---
name: best-moments
description: Find the strongest self-contained excerpts in a podcast, talk or stream and make editable clip projects or vertical shorts. Use for requests such as make 5 shorts from this podcast or find the best 3 moments about pricing.
---

# Best moments

From the recording's project, run one of:

- `promptcut moments --count 5 --length 30-60 --for shorts --source assets/podcast.mov`
- `promptcut moments --count 3 --length 30-60 --for clips "pricing"`

Give `--source` when the project has multiple recordings and the user indicated which to use. The default is the longest source with audio. `--agent=false` ranks with timed local speech and audio features alone.

Each result has a source time range, reasons and a project path under `moments/`. These are editable films with a trim into the recording. Shorts use a 1080×1920 stage and a crop based on sampled faces when available. Clips keep the video aspect. Open the returned films and review the opening, ending and short framing before sharing. Tell the person if only some of the requested number fit the topic, duration and clean boundaries.
