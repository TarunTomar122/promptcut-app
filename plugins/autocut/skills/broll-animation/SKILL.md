---
name: broll-animation
description: Optional techniques for original animated B-roll, including editable HTML, diagrams, type, visual explanations and footage combined with motion.
---

# Animated B-roll

Look at the surrounding cut and understand the idea. Decide what the viewer needs to see, when to reveal it and how long it needs to read. A project look can guide the treatment. The current request and reference take priority.

## Making the picture

You can write HTML, CSS, SVG or JavaScript directly. You can also create assets with other tools and combine them with footage on the timeline. Keep text and independently adjustable elements editable where possible. See the film skill for the page format.

- HTML and CSS alone work for many graphics. Studio seeks CSS animations to the clip’s local time. For a scripted scene, define `window.film.frame(t)` so jumping straight to a time draws the correct picture.
- The page can respond to the stage size. For a fixed design, set the page dimensions and check the result in the actual film. Stable, descriptive element IDs let Studio keep a person’s changes when you revise the design.
- Use the transcript or `promptcut broll-words FROM TO` if you need word timing. A visual can anticipate a line, build through it, or let a point land before cutting away.

## Putting it on the timeline

For example, to show a page for four seconds starting at 12 seconds, put `<iframe id="comparison" src="broll/comparison.html#t=0,4" at="12"></iframe>` in a section above the base footage in film.html. Use separate sections for elements the person may want to move independently.

Alternatively, `autocut_broll-add` can place a page like `{ "page": "broll/comparison.html", "cue": "<words from the clip>" }` as part of a range. Its placement and timing options apply to that helper.

Inspect the result in the film. `promptcut look 12-16 --count 4` is one way to catch cropped text, missing fonts, awkward transitions or an overlap with the speaker or captions. Check motion and sound as well when timing matters.
