# Promptcut user guide

## First run

**Set up Promptcut** lets you prepare automatic cuts and chat independently.

- Under **Speech model**, choose **Download** for automatic cuts. You can start editing while it downloads. If it stops, follow the message and choose **Retry**.
- For **Edit with chat**, sign in to Claude or Codex. You can use automatic cuts without signing in to chat.
- If FFmpeg is missing, use the download button on its row.

Choose **Skip for now** to set things up later.

You can reopen setup from **Settings › Setup**.

## Home

Describe the edit in your own words and attach footage. Promptcut opens the new project and sends your request to the editor in chat. You can follow the work there, answer questions and fine-tune the timeline.

- **Auto cut** starts a talking-head cut from the selected video. Other clips stay in Media.
- **Launch video** sends your talk, screen recordings, product name and logo to the agent. Check which recording is marked as your talk before you start.
- **Copy video style** lets you choose a reference in the catalog, paste a public link or use a video file.
- **Recent** lists your projects, newest first.

## Copy video style

1. Choose a reference and add your own video, photos and sound. The reference is kept separate from your footage.
2. Choose **Auto** to leave audio decisions to the agent or **Keep my voice** for a voice-led edit. **Music reel** mutes the clips. You can choose library music, silence or the original reference audio.
3. Add an optional brief, file or target length with any of these choices.
4. Choose **Copy style**. Follow the edit in chat and review the plan if your project asks for one. You can also ask for a style directly in an existing project’s chat.

If you see **Your footage is saved**, select **Open project** and check chat before retrying. An unsent request needs **Send request** after you connect. If the reference link is inaccessible, provide a video file.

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

When Copy Style arranges your footage, the editor considers the transcript and frames from your clips.
It can leave a moment on the speaker, show a picture for a specific phrase, or use separate parts of the same take.

- New placements start at the selected word. Their duration follows the proposed edit. Video inserts are muted to keep your voice clear.
- The **Your B-roll** track sits above the talking head. You can move or trim its clips.
- Earlier arrangements retain their original timing and sound settings.

### B-roll spots

- Yellow bands mark places where a visual might help. Select one to see the suggestion and **Play this part** to hear the words.
- Edit the suggestion or clear it to let the agent decide. **Make this B-roll** sends the selected section to the AI editor. It can use your footage, find media online, capture a public page, or create an original animation. Follow the edit in chat.
- **Dismiss** removes the suggestion. Older projects can still show a list of planned shots.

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

- With Sound enabled, new audio is balanced and music follows changes to speech timing. Trimming an already balanced voice on its own preserves its level. Changing a volume leaves the other clips alone.
- For linked footage with separate audio, use the Sound tab to adjust the level and fades while the picture stays muted. Type a level such as `-8` to set it to −8 dB. When the field shows Mixed, signed values adjust each level by that amount.
- Drop a sound on the timeline and it's recognised by how it sounds:
  - under 6 seconds: an effect
  - plays on with a bass line, or tagged as a song: music
  - pauses like talking: a voice

  Each is set to the right level.
- **Mute** silences the clip. **Unmute** restores its previous level, even after reopening the project. To return to the original recording level, reset the volume to 0 dB.
- Auto Mix keeps levels you set by hand. If it adjusts the music after a trim, the timeline shows what changed. Use **Undo** beside the message to reverse just the mix.

### Chat

The AI editor can change anything in the project. An empty chat suggests the usual next steps:
- B-roll where it helps
- music under your voice
- a title, description and chapters
- a vertical short

Select a range on the timeline to ask about that moment.

## Export

1. Click **Export** at the top right.
2. Choose **Project shape** to keep the current frame, **YouTube & X** for widescreen, **Shorts / Reels** for vertical video, or **Custom**.
3. Choose the range and quality. Check **Output** for the resolution, frame rate, sound and subtitle settings.
4. Press **Export**.

While **Finishing edits…** is showing, Promptcut is saving changes such as a trim, its captions or the updated music timing. Press **Cancel** or Escape to close the dialog without starting a render. Your edits still finish saving.

Once rendering starts, follow progress in the export tray. You can keep editing, cancel a render or retry a failed export. If the timeline has changed, open **Export** again to review the current version.

Open **Advanced** to adjust the codec, frame rate, resolution, loudness, subtitle files, covers and render speed. Use the list on the left for other formats, including an editing project, transparent assets, GIF, audio, subtitles and images.

## Settings

- **General:** timeline scrolling, proxies for heavy footage, and preview smoothing.
- **Agents:** the AI editors on this Mac.
- **Setup** lets you check the speech model, chat connection and any missing video tools.
- **Keyboard shortcuts.**
