# Promptcut user guide

## First run

A setup window walks through three steps:

1. **Welcome:** what Promptcut does.
2. **Set up:**
   - The speech model (downloaded once, about 1.6 GB).
   - FFmpeg, if your Mac doesn't have it.
   - The **AI editor**: Promptcut looks for Claude Code or Codex. You can continue without one and connect it later in
     Settings.
3. **The basics:** four things worth knowing before your first edit.

You can reopen setup any time from Settings › Setup, which is also where an optional GIPHY key for reaction GIFs goes.

## Home

- **New video:** drop a video on the card, or click **Choose files**.
- **Make it like that:** paste a link to a reel (Instagram, TikTok) or a YouTube video on the card, then add your clips
  in the window that opens. A reel makes a reel in its style; a YouTube video cuts your talk at its pace, with its
  captions, zooms, look and music, and places your B-roll.
- **Templates:** a ready-made edit to start from. Click one, or drop footage on it.
  - **Talking head explainer:** cuts retakes, cleans the voice, and marks B-roll spots for explanations and news.
  - **Launch film:** your talk with archive montages, your screen recordings and your product's name at the end.
- **Recent:** your projects, newest first, each with its poster frame.

The project opens straight into the editor while Auto Cut works. The panel on the left shows each step as it runs.

## Make it like this video (YouTube)

For a long-form talking-head video edited like one you love.

1. Put your talking-head recording (one or several takes), your B-roll clips and, if you like, a song in a project.
2. Ask the AI editor: "edit this like https://youtube.com/…".

Promptcut works out which clip is you talking to the camera (several takes go in the order you recorded them), which
are B-roll and which is music, and tells you why. It studies the video's first ten minutes: how tightly it is cut,
how much of it is B-roll, its captions, music under the voice, punch-ins and its colour. Then it cuts yours the same way
with the Auto edit modules, cleans your voice, places your B-roll where it fits what you say, marks places for more
when you gave few clips, and plays your song under your voice when the video has music. Everything can be changed
afterwards in the Auto edit tab.

## Make it like that

For a reel or a video in the style of one you love.

1. On the home page, paste the link on the **Make it like that** card (or just press **Start**).
2. Drop your clips (videos and pictures).
3. Paste the reel's link (Instagram, TikTok, YouTube) or give its video file.
4. Optionally add a brief (words, or a .pptx, .pdf, .txt or .md file) and a length.
5. Press **Make my reel**.

Promptcut studies the reel:
- where it cuts, and any burst of very fast cuts at the start
- its song and beat
- its title: size, place, font
- its labels: a time and an activity, side by side or stacked, 12- or 24-hour clock
- how warm its grade is

Then it builds yours:
- It uses the same song, and on a music reel it cuts where the reference cuts.
- Your clips run in the order of the day you filmed them.
- Each shot is labelled with the time you recorded it and what you're doing.
- Clips that would clash are left out (a sunny sky among grey ones, a stranger's face close up), each with the reason.

The Auto edit panel follows the steps (reference, clips, plan, build); then everything can be edited like any project.
When the brief asks for a share of the reel on a brand, the brand's shots get the longer holds.

## The editor

```
┌ Auto edit · Media · Music · Text ┬──────── preview ────────┬──── Chat ────┐
│ the automatic steps              │  ◀◀  ▶  ▶▶   timecode   │ AI editor    │
├──────────────────────────────────┴─────────────────────────┴──────────────┤
│ B-roll spots · Captions · Video · Voice · Music        (timeline)         │
└───────────────────────────────────────────────────────────────────────────┘
```

### Auto edit (left)

- The summary card at the top shows:
  - How long the video was and is now (e.g. 1:15 → 1:10).
  - How many cuts were made, and that they were checked for clipped words.
  - How many B-roll spots are waiting.
- Each step is a row with a switch. Click the row to open its settings.
  - **Cuts:**
    - Pace (Loose / Natural / Tight).
    - Remove repeated takes (keeps your best take of each line).
    - **Review N cuts:** a list of every cut, with Keep.
    - **Read transcript:** the whole take.
  - **Look:** the grade and its strength.
  - **Captions:** the style.
  - **Mirror:** flips the picture left to right.
  - **Your B-roll:** places your own clips from Media (see below).
  - **Sound:**
    - How far music sits under your voice.
    - Voice cleanup and the -14 LUFS level are automatic.
- **Recut** re-runs the steps after you change them. While a cut runs, the steps are locked so nothing half-applies.
- If you changed the cut's clips by hand on the timeline, Auto edit asks before replacing your changes
  (**Apply anyway**).

### The transcript

- Struck-through words were cut. Click one to put it back; click again to cut it again.
- ⏸ chips are removed pauses. A **retake** marker shows a line you said again.
- Click any other word to play from there. Click a paragraph's time to jump to it.
- ⌘F searches. Enter goes to the next match, Esc clears.

### Your B-roll

1. Turn on **Your B-roll** in Auto edit. It's already on in the Talking head explainer.
2. Put your clips and pictures in Media.

Promptcut looks at each one (a strip of frames from a video, or the picture) along with your transcript. It places each
clip where it shows or illustrates what you're saying, on a **Your B-roll** track above the talking head:
- The clip starts just before the word it matches.
- It's trimmed to 2–6 seconds; a picture stays 3 seconds.
- Its sound sits low under your voice, about the music's level.

- **Where to see it:** open the row to see what was placed and why, and which clips weren't used and why.
- **Arrange again** thinks it over from scratch.
- **Adding clips:** new clips added to Media while the project is open are placed within a few seconds.
- **Your changes win:**
  - Delete any placement you don't want.
  - A clip you move or trim stays where you put it.
  - A recut moves each placement along with its line.

### B-roll spots

- Yellow bands above the tracks are sections the AI thinks need visuals.
- Click one to open its plan in the right column:
  - Each beat: what to show, the sticker words, and what to search for or screenshot.
  - **Play this part** to hear it.
  - **Make this B-roll** sends it to the AI editor in the chat, which builds it from real screenshots, icons, images and
    GIFs (about a minute).
  - **Dismiss** removes the spot.

### Timeline

- Tracks are named: Captions, Video, Voice, Music, B-roll.
- Red ticks are Auto Cut's joins. Hover for how much was removed; click to jump there.
- The film fits the width when it opens; zoom with the slider or ⌘ + scroll.
- Track buttons: lock, hide, mute, solo.

### Inspector

Select a clip and its settings show on the right.

- **Quick:**
  - Volume, when the clip carries its own sound.
  - Speed (0.25×–4×).
  - Zoom (punch-in).
  - Fit / Fill.
- **Position & size**, **Crop & fill**, **Fades**, and the Motion / Adjust / Effects / Audio tabs hold the rest.

### Sound, as you edit

- The mix balances itself a moment after each edit.
- Drop a sound on the timeline and it's recognised by how it sounds:
  - under 6 seconds: an effect
  - plays on with a bass line, or tagged as a song: music
  - pauses like talking: a voice

  Each is set to the right level.
- A volume you set by hand is never changed.

### Chat

The AI editor can change anything in the project. An empty chat suggests the usual next steps:
- B-roll where it helps (in your B-roll style)
- music under your voice
- a title, description and chapters
- a vertical short

Select a range on the timeline to ask about that moment.

## Export

1. Click **Export** at the top right.
2. Pick where it's going: **Original** (your project's shape), **YouTube & X** (1920×1080), **Shorts / Reels**
   (1080×1920), or **Custom**.
3. Choose the range and quality. The **You'll get** box sums up size, frame rate, loudness and subtitles.
4. Press **Export**.

**Advanced** holds the codec, frame rate, resolution, loudness, subtitle files, covers and render speed. The left list
has the other formats: an editing project, transparent assets, GIF, audio only, subtitles, images.

## Settings

- **General:** timeline scrolling, proxies for heavy footage, and preview smoothing.
- **Agents:** the AI editors on this Mac.
- **Setup:** the speech model, FFmpeg and the GIF key.
- **Keyboard shortcuts.**
