---
name: media
description: Media for a Promptcut film. Read it before you add music, a sound effect, a sticker, a transition or an effect, and before you make voice-over, pictures, video or transcripts, or search the web.
---

# Media

`promptcut get` brings media into the project, under `assets/`. Alone it lists what works now; `promptcut get <what> --help` says what one takes. Look in this order:

1. The person's own: `get my-media --prompt "<words>"` searches what they keep for every film and what they linked in from this computer (`--kind video|image|audio`; without words, the newest). What they shot or already paid for comes before anything new.
2. The library, free: Promptcut's own packs and others' from the Community, what is on this computer offline too: `get music-search`, `get sfx-search`, `get sticker`, `get transition-search` (98 transitions for a cut) and `get effect-search` (69 effects laid over a stretch), each with `--prompt "<what>"` in any words and language. For a transition or an effect, `--take <id>` says exactly what to write in film.html; follow it so the timeline shows it as a transition. Each match says what of the prompt it has and lacks. Most are CC0; one whose licence asks for credit is credited in the film's CREDITS.md as it goes in.
3. For web B-roll, use the search and capture commands below.
4. A service the person connected in Studio: voice-over, music and sound effects made to your prompt and length (`get music`, `get sfx`), a voice in a recording changed for another's with its delivery kept (`get sts`, as long as what it changes, so it takes that part's place), transcripts, images, video, and web search. Make music or a sound when the person asks for something original, when it must fit the picture exactly, or when the library lacks it. A video costs a lot: the person confirms it in Studio first. For a kind nothing makes yet, `get` names the services that do: tell the person.

`--take <id>` brings the match you chose into the project and says how to use it. Media can also come from any service the person has a key for (with its API docs), or from your own code. A service not built in can be added as a provider: `promptcut get` ends by saying how.

The services and models are the person's choice: `get` uses the one they chose for each kind. Name another with `--via` or `--model` only when they ask, or when theirs cannot do the job (a picture changed in part needs a model that redraws where a mask says), and say which you used and why. Services, their keys, and which plugins and skills are on are theirs to change in Studio: tell them what to change.

Music and sound effect generation can use the selected service's credits. If the person sets that kind to None in Studio, use existing audio or the free library. If a generation fails, tell the person what happened and wait before making another request or changing services. If the result is uncertain, collect the original job when recovery is available. Otherwise check the original request with the provider before trying again.

To recover a paid job that supports recovery, use the exact same command (the same output, prompt, model and files). Use `--fresh` only when the person explicitly wants to pay for another take.


## Finding B-roll

1. Search with `promptcut get image-search "<subject>" --n 3`, `video-search "<subject>"`, or `gif-search "<reaction>"`. Openverse and Wikimedia Commons work without a key. Use `--via openverse` or `--via commons` for a specific source. If a reaction search is off-topic, try a concrete visual description such as "surprised".
2. Look at the candidates and read each `.source.json` sidecar. Non-commercial and no-derivatives results are excluded by default. Use `--allow-nc` for non-commercial work and `--allow-nd` for unmodified stills or footage. Choose one with the right subject and a licence that allows the intended use. Keep the recorded attribution. Use `promptcut credits` for Markdown credits. An empty licence is unknown.
3. For app artwork or an exact reference, use `app-icon "<app>"`, `web-shot <url>` or `post-shot <public-X-url>`. The Browser tools `save_media` and `save_screenshot` also save the asset with its source. Keyed GIF discovery is available with `gif-search "<query>" --preview --via giphy|klipy`.
4. Keep the copy under `assets/`. A public post or app icon still needs a permission or editorial-use check before publishing. App Store usage notes appear in both the source sidecar and the review returned by the B-roll tool. Never rip footage from a video platform or re-export GIPHY/KLIPY results. Use a licensed search result, an original graphic or an asset the person supplied and can use. Supply animations as seekable MP4 or WebM files.

## B-roll on a timeline range

1. Read the range from the Studio reference on the request. Run `autocut_broll-words` (`promptcut broll-words FROM TO`) for film-time word marks. Use `clipId` if more than one video is speaking. It reads audible sources with a timed transcript or Auto Cut analysis first, then runs local speech for the selected piece. A gap means there are no usable word marks there. Listen or inspect and use a checked explicit start in that case.
2. Make each image earn its time. Show the actual post for a quote, the actual icon for a named app, and a product screenshot for a feature. Show a short reaction for a punchline. Use a sticker for a turn in the argument, a sourced stat for a stated number, and versus or a list for a real comparison or steps. Mix real media and motion graphics across the film. Avoid replacing each spoken word with a sticker, using the same asset twice, squeezing panels to the edges, or showing an accelerated screen recording. Keep private account details out of the crop.
3. For a post or product screenshot, inspect the image at full size and measure the box around the exact phrase or control. The box is in percentages of the original image, with origin at the top left. Resolve the original post URL from the author and quote when the person hasn’t supplied it. For a public post, `post-shot` typesets the real public oEmbed text. For the original post layout or attached media, take a tight screenshot with the Browser's `save_screenshot` and check it for private details.
4. Call `autocut_broll-add` with `{from, to, shots: [...]}`. Each shot has a `template`, and can take project-relative `assets` or `fetch: [{verb, term, via?, selector?}]` for public acquisition. `cue` is the spoken phrase the shot starts on. Use an absolute `start` instead when needed. `emphasis` is an optional spoken phrase for the screenshot zoom, orange highlighter and sticker. `end` defaults to the next shot or the range end. Leave at least two seconds after every entrance. If the phrase is too late, lengthen the shot within the user's selection or choose an earlier cue. Use `placement: "pip"` to keep the presenter visible or `"full"` to cut away while their speech continues. Set `corner` (for example `"bottom-right"`) or `pipScale` (fraction of the stage width) to keep the box away from their face. The app leaves the base footage in place.
5. Inspect the returned contact sheet before responding. Check subject, real source, sticker readability, exact highlight, visual margins, cadence, and PIP placement over the presenter. If a frame is wrong, replace the shot and inspect again. If contact-sheet generation fails, read the error and use `promptcut look FROM-TO --count 4` to check the saved edit. Share frames first and render only the requested range when the person asks for an export.

| Template | Supply |
| --- | --- |
| `tweet-highlight` | Post image, optional `label`, and `region: {x,y,w,h}` for the quoted words |
| `screenshot-zoom` | Screenshot, optional `label`, optional `region` and `zoom` between 1 and 2.5 |
| `app-icon-pop` | One to three image assets or App Store lookups, with one short word or name per item in `labels` |
| `gif-reaction` | A licensed or original MP4 loop and an optional `label` |
| `meme-cut` | A still or a silent visual clip, optional `label` |
| `sticker-title` | A short `label` or two short `labels` |
| `stat` | Observed numeric `value`, `label`, `source`, optional `suffix` |
| `versus` / `list` | Two versus labels or two to three list `labels` |

`promptcut broll-add 6 10 --shots '[{"fetch":[{"verb":"app-icon","term":"324684580"}],"label":"Spotify","cue":"recreate"}]'` fetches the app icon by ID. For a highlight, acquire and inspect the image first, then add the box in the same call that places the shot. `autocut_broll-replace` takes the same input. `autocut_broll-remove` takes `{from,to}`. Select the complete clip when replacing or removing it. Both leave the sourced files available in the project.
