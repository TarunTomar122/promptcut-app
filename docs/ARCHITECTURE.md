# How Promptcut is built

## Layout

| Path | What it is |
|---|---|
| `apps/desktop/` | The Electron app. `shell/` is the window (top bar, tabs, setup), `chat/` is the chat column, `src/` the main process. `scripts/start.mjs` builds both pages and runs **Promptcut Dev**. |
| `packages/promptcut/` | The core: the `promptcut` command, the film format, the local server, and **Studio** (`studio/ui`, the editor's React app: projects home, library drawer, settings, first-run setup). |
| `plugins/autocut/` | **Auto Cut / Auto edit** and the templates. See below. |
| `plugins/cut/` | The editor workbench: `ProjectView.tsx` (layout), `Timeline.tsx`, `TimelineMarkers.tsx` (markers and B-roll spot bands), `FilmInspector.tsx` (inspector, Quick section, B-roll spot panel), `ViewerBar.tsx` (transport), `export/` (Export). |
| `plugins/film/` | The film library: reading and writing `film.html`, markers, project settings (e.g. `loudness`), voice cleanup and the live sound mix. |
| `packages/promptcut/library/` | Bundled music, sound effects, looks and the B-roll kit (tweet highlight, screenshot zoom, app icon pop, GIF reaction, meme cut, sticker title, stat, versus, list). |

A project is a folder: `film.html` (the edit), `assets/`, `.promptcut/` (settings, markers, history) and `.autocut/`
(Auto Cut's saved analysis).

## Auto Cut (`plugins/autocut/`)

| File | What it does |
|---|---|
| `server.mjs` | Routes. **Start** brings in footage, applies a template's modules, cleans the voice and marks B-roll spots. **Apply / modules** re-cut. **Transcript** returns the words for the transcript view. **Live sound** re-balances the mix. **Spots** re-finds B-roll spots. |
| `edit.mjs` | The analysis (transcribe → retakes → plan → verify) and writing the cut into `film.html`. Clips of the cut keep their cleaned voice across module changes; hand edits are guarded (**Apply anyway**). |
| `speech.mjs` | Local Whisper (`whisper-cli`). `recoverSkipped` re-transcribes stretches of sound the first pass has no words for, since Whisper drops a take said again word for word. |
| `planner.mjs` | Cut placement: fillers, stutters, pauses by pace, retakes. `tidyCuts` trims dead air at both ends and folds slivers between cuts into one cut. |
| `retakes.mjs` | Repeated takes and false starts, by the AI agent with rules as a fallback. |
| `verify.mjs` | Re-transcribes every join to catch clipped words. |
| `arrange.mjs` | Your B-roll: the person's own clips in Media (no `.source.json`, not on the timeline) as frame strips for the agent with the numbered transcript; it answers the line, word, part and length for each, or why it fits nowhere. Placements are kept by the words they land on (`.autocut/arrange.json`) and written to a B-roll track above the talking head, at the music's level. |
| `spots.mjs` | B-roll spots: the agent picks sections and plans visual beats; each becomes a yellow marker with its plan as the note. |
| `agent.mjs` | Asks Claude Code (each signed-in account in turn), then Codex; with `images`, the agent can look at pictures. |
| `recipes.mjs` | Templates and recipes: Talking head explainer, plus their modules, loudness and voice settings. |
| `sound.mjs` | The project's Sound setting (on unless turned off). |
| `ui.js` | The Auto edit panel: summary card, step rows, review, transcript. |

## Make it like this reel (`plugins/autocut/reel/`)

| File | What it does |
|---|---|
| `index.mjs` | The run: reference → clips → plan → build, kept in `.promptcut/reel.json`. After the build, the shots' graded copies are made in the background so the preview and export don't wait for them. |
| `reference.mjs` | Downloads the reference (yt-dlp) and finds its cuts (ffmpeg scene detection), cold open and sound. It keeps its song and asks the agent for the style recipe: the title (size, place, how many shots it stays), the labels (sides or stacked, 12/24-hour clock), warmth and ending. |
| `dsp.mjs` | Plain-JS sound analysis: tempo and beat grid, sharp clicks and bursts of them, shot statistics. |
| `clips.mjs` | Each clip's recording time, light and warmth, and the frame sheets the agent looks at. |
| `plan.mjs` | The agent's plan, strictly checked. On a music reel, one shot per reference shot (`parseSlotPlan`, `fitSlots`); otherwise whole beats (`fitBudget`, `balanceBrand`). Rules when no agent answers. |
| `build.mjs` | `film.html` and the WebVTT labels. Times come from the reference's own cuts (`slotsFromCuts`) or the beat grid (`reelTiming`). |
| `brief.mjs` | Reads a brief from a .pptx, .pdf, .txt or .md file. |

## Make it like this video (`plugins/autocut/like-video/`)

A long-form talking head edited like a YouTube video, with Auto Cut's own modules so it stays changeable.

| File | What it does |
|---|---|
| `index.mjs` | The run: reference → clips → edit (as Start: place, modules, clean voice) → spots → arrange → music, kept in `.promptcut/like-video.json`. Several takes are joined in recording order (`assets/like-video/`). |
| `reference.mjs` | Downloads a light copy (480p; a video over 20 minutes only its first 10) and studies it: scene cuts, frame sheets the agent reads (face, B-roll or title card per frame; captions; punch-ins; grade), the picture's light and warmth. Rules when no agent answers. |
| `audio.mjs` | Plain-JS sound: the pauses left between phrases (the pace) and whether music plays under the voice, and how far under. |
| `clips.mjs` | What each file is: the talking head (talking in most of it, and the agent sees someone talking to the camera), B-roll, music (the film's `hearRole`), each with why. |
| `plan.mjs` | The recipe as modules (pace, captions, look and strength, music level, punch-ins, arrange), when to mark spots, the music clips. |

`edit.mjs`'s `punch` module frames every other part of a cut 112 % closer (its box made larger about a point above the middle) once a framing has held 3 s.

## Sound (`plugins/film/`)

| File | What it does |
|---|---|
| `server/sound-actions.mjs` | Voice cleanup: high-pass, denoise, de-ess, compression, presence. |
| `lib/sound-mix.mjs` | `planMix`: one voice level from the clips that carry the talking, music under speech with ramps in the gaps, effects under a ceiling. Hand-set and locked clips are left alone. |
| `server/sound-mix.mjs` | Measures each clip as the film plays it and applies the plan. |
| `server/sound-kind.mjs` | Recognises a dropped sound as an effect, music or a voice: its length, pauses, bass and song tags. |

## Where the code comes from

Promptcut started from [OpenFilm](https://github.com/openfilm/openfilm) (MIT): the film format, the command, Studio, the
timeline, the film library and much of the desktop app come from it, and have been changed here since. Auto Cut and all
of `plugins/autocut/`, the reel and creator styles, B-roll spots, the live sound mix and the fast Mac export were
written for Promptcut. `packages/promptcut/src/brand-compat.mjs` still reads projects and settings saved under
OpenFilm's names.
