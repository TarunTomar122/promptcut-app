---
name: broll-animation
description: Make original B-roll for a section, combining the actual footage, frame cutouts and editable animation timed to speech or action.
---

# Animated B-roll

Look at the surrounding cut and understand the idea. Decide what the viewer needs to see, when to reveal it and how long it needs to read. A project look can guide the treatment. The current request and reference take priority.

## Direct the shot

Watch the lead-in, the moment and the return. Listen for the change in meaning. Find one thing the viewer could understand by seeing it happen. Decide where the eye should land on the way in and what to match on the way out. Keep the voice continuous. When the picture already tells the story, leave it in view. Work directly unless asked for ideas only.

These are examples of reasoning. Invent the image from this film each time. Never import a creator’s reel or assume its subject belongs in this project.

- A tiny object moves through a body. Push into the real speck until it fills the frame, travel alongside it at its own scale, then exit on the real destination. Make the illustration distinct from real evidence.
- An object comes apart. Lift it from a clean source frame, carry its rotation into a new space and pull the halves away to reveal the interior on the verb.
- Two impacts sound different. Align the real contacts on adjacent picture layers. Keep the original audio in sequence so the difference is audible. Only plot measured values.
- A practical trick uses a cut in a book. Take the edge of the real opening through a stack of offset pages to the original light on the other side. Match the perspective.
- A calendar changes the alarm. Make the cancellation physically turn the clock off. Use the actual time. A lost object might appear for an instant in a searching beam of light.
- A single action changes location. Anchor the hand or wheel and wrap the changing surroundings into a spinning world. For stop motion, pull neighbouring stills through a film gate. For a post spreading, show replication spreading out from one original. Avoid invented headlines or counts.

## Prepare original artwork

Use `promptcut broll-scene 12 15 --json '{"frames":[{"file":"assets/take.mp4","at":6.4,"crop":[10,5,75,90],"key":"22cc44"}]}'` or `autocut_broll-scene` with from, to and optional frames. Use actual project paths. Times are film seconds except for each frame's source second `at`. Use zero on stills. Crop is left, top, width, height in percent. Sample a uniform background before using a six-digit RGB key. Omit either option when unnecessary. Use up to twelve frames or none for a fully drawn scene. Inspect each extracted PNG. Keep sources.json beside the page.

This prepares a unique project page without changing the timeline or running speech recognition. Replace the entire starter body of `draw(t,u)`, including its unfinished marker, in the returned page. The app refuses the contact sheet. Use the full Canvas 2D API on ctx. W and H match the stage. Set a background for a full cutaway or keep alpha for an overlay. Keep editable labels in HTML with stable IDs. `t` is local seconds, `u` is progress from 0 to 1. Cached `words` are relative to this page start. With no words use the action or inspect the transcript. Do not move the scene start without adjusting word offsets.

- `photo(i,x,y,w,h,'cover')` draws extracted frame i centred at x,y. Omit fit to contain it. `frames[i]` is the decoded image for custom drawing.
- `layer(x,y,scale,radians,paint)` transforms a callback. `panel(x,y,w,h,paint,radius)` clips it. Stack them to isolate parts of a picture.
- `portal(x,y,w,h,fill,depth)` paints around an opening. Draw the far scene first. `spotlight(x,y,r,darkness)` shades everything outside a beam. `planet(i,x,y,r,angle)` wraps a landscape into a mirrored little world. Avoid faces and use a clean skyline.
- `progress(t,a,b)` eases between two local seconds. `seed(i)` gives repeatable texture or particle positions. Never depend on prior frames, wall time or random numbers. Write your own drawing code as needed. For continuous motion from footage use real video tracks, not sampled stills.

For example, for a reveal through two halves of a keyed product, draw the interior first. Inside a rotated layer, loop over signs −1 and +1. Clip one half with a panel and move the panel and its matching photo outwards together. Let the centre stay still. Match the source position and rotation at both joins.

Place your finished page using the same from and to, for example `promptcut broll-add 12 15 --json '{"shots":[{"page":"broll/scene-EXAMPLE/scene.html","start":12,"end":15,"label":"Inside the housing"}]}'`. Substitute the actual path. For multiple shots prepare each separately and place them together. Check the entry, the reveal, the last frame and the cut back. Revise the page in place.

## Sound

Only when effects are requested, listen to the original action first. Keep a real comparison audible. Prefer the recording or a quiet physical sound synced to contact. Use the film skill's sound-sfx with a separate cue at the film time. Search sound-library by action. Bundled IDs include sfx/paper-rip, sfx/foley-paper-slide, sfx/mechanical-latch-light, sfx/camera-shutter-snap, sfx/fast-cloth-whoosh and sfx/impact-medium-soft. Start quietly under speech. Leave room for the original sound before and after. No blanket hits, music changes or beeps.

## Making the picture

You can write HTML, CSS, SVG or JavaScript directly. You can also create assets with other tools and combine them with footage on the timeline. Keep text and independently adjustable elements editable where possible. See the film skill for the page format.

- HTML and CSS alone work for many graphics. Studio seeks CSS animations to the clip’s local time. For a scripted scene, define `window.film.frame(t)` so jumping straight to a time draws the correct picture.
- The page can respond to the stage size. For a fixed design, set the page dimensions and check the result in the actual film. Stable, descriptive element IDs let Studio keep a person’s changes when you revise the design.
- Use the transcript or `promptcut broll-words FROM TO` if you need word timing. A visual can anticipate a line, build through it, or let a point land before cutting away.

## Putting it on the timeline

For example, to show a page for four seconds starting at 12 seconds, put `<iframe id="comparison" src="broll/comparison.html#t=0,4" at="12"></iframe>` in a section above the base footage in film.html. Use separate sections for elements the person may want to move independently.

Alternatively, `autocut_broll-add` can place a page like `{ "page": "broll/comparison.html", "cue": "<words from the clip>" }` as part of a range. Its placement and timing options apply to that helper.

Inspect the result in the film. `promptcut look 12-16 --count 4` is one way to catch cropped text, missing fonts, awkward transitions or an overlap with the speaker or captions. Check motion and sound as well when timing matters.
