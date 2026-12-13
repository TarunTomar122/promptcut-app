---
name: first-cut
description: Make one editable first cut across recordings, screen captures, photos or voiceovers. Use for Make first cut, a story from multiple clips or a script-based rough cut.
---

# A first cut the creator can watch

Follow the person's brief. Preserve any requested opening, audience, shape, length and must-keep moments. For Make first cut on a blank timeline, place the edit directly on the timeline once the project’s Plan first instructions allow it. If the person asks only for ideas or a plan, leave the film alone. Never replace an existing edit with a new assembly.

## Find the story

Run `promptcut footage overview --speech` from the project. Pass the requested files explicitly when the project contains unrelated material. Inspect the numbered sheets and open the returned speech transcript and details. For long demos or missing moments, inspect `promptcut footage overview "assets/demo.mp4" --detailed`. Speech runs locally and can take minutes. If interrupted, repeat with the same files to reuse finished transcripts. Report unreadable sources.

Choose an opening that makes the subject clear, then build the thought in the order a viewer needs. Check that each answer, correction and payoff still has its setup. Listen on both sides of a restart. Prefer one complete delivery of the thought. Keep intentional repeats. A different number, name or negation can change the story. Use the creator's corrections and surrounding evidence, and flag genuinely unresolved facts. Never infer a fact from the order of takes alone.

Choose the frame from the requested format or the main subject and dominant footage. State a significant assumption briefly. Keep the story concise when no length was requested. Let useful shots play long enough to read the screen or see the action. Pick supporting visuals for specific spoken moments and keep their sound off. Use the creator's own files first.

## Edit the timeline

Run `promptcut footage assemble --json` with your selections in story order. An example request follows. Substitute actual file paths, source times and words from this project.

```json
{
  "apply": true, "width": 1080, "height": 1920, "captions": true,
  "selections": [
    {"file":"assets/intro.mp4","words":[3,7],"expect":"Here is what changed today."},
    {"file":"assets/voice.wav","start":1,"end":4,"picture":{"file":"assets/demo.mp4","start":8}},
    {"file":"assets/result.mp4","start":0.5,"end":3}
  ],
  "inventory": [
    {"file":"assets/intro.mp4"},{"file":"assets/demo.mp4"},{"file":"assets/voice.wav"},{"file":"assets/result.mp4"},
    {"file":"assets/restart.mp4","reason":"The speaker stops halfway through the same introduction."}
  ]
}
```

Use inclusive zero-based word indices in each source. Include the exact quote in `expect` for each word selection. For silent video or deliberate visual beats, use source seconds without a quote. Split long stretches around flubs. Avoid overlapping words. Attach a `picture` for the full length of a voiceover or its screen will be black. Use `cutaway` on a camera line for a muted insert. For a screenshot or other still, use `"picture":{"file":"assets/screen.png","start":0}` behind narration or `"cutaway":{"file":"assets/screen.png","start":0,"end":2}` to show it for two seconds over a video. Use PNG, JPEG, static WebP, AVIF or BMP. Stills need a video or voice to attach to. A short `lead` on the incoming line can cover a jump cut. See footage-search for timing examples. Include all considered originals in `inventory`. Give a short, specific reason for each unused source. Explain any requested material the draft could not include.

Check the returned duration, coverage and warnings. Inspect questionable cuts and correct accidental repeats, missing pictures, cut words or unreadable framing. Recheck after revisions. Confirm the tool returned `applied: true` before reporting success. Check the film with `promptcut look` and give a short playback cue. Only call attention to decisions that still need the creator. Omitting `apply` only checks a proposed sequence in a private file and does not change the timeline.
