# Promptcut

**Free and open source.** [Download for Mac](https://promptcut.pro/download) (Apple silicon) · [promptcut.pro](https://promptcut.pro)

Promptcut is a macOS video editor for talking-head creators. Drop in your raw recording and it comes back cut,
cleaned, graded, captioned and mixed. It also marks where B-roll would help. Then you finish the edit by chatting
with an AI editor, by working through the transcript, or on a normal timeline.

Everything runs on your Mac: the speech recognition, the cuts and the render. The AI editor is the Claude Code or
Codex you already have signed in.

> **Built on [OpenFilm](https://github.com/openfilm/openfilm).** The film format, Studio, the timeline and much of the
> desktop app come from OpenFilm (MIT). Promptcut adds Auto Cut, your-own-clips B-roll, reel and creator styles, the live
> sound mix and a faster Mac export. It is a separate project, not made or endorsed by OpenFilm. Thank you to its
> contributors.

## What it does

**Start a video**
- Drop raw footage on the home page, or start from a template. **Talking head explainer** cuts retakes, cleans your
  voice and marks B-roll spots.
- A short first-run setup downloads the speech model, finds Claude Code or Codex on your Mac, and explains the basics.

**Auto edit** (the left panel, a row per step you can turn on, off or tune)
- **Cuts:**
  - Removes ums, uhs, stutters and long silences.
  - Picks your best take when you said a line more than once. Takes the speech model skips are transcribed on their
    own, so they are caught too.
  - Trims dead air at the start and end.
- **Pace:** loose, natural or tight.
- **Joins:** every one is re-checked for clipped words.
- **Review cuts:** every cut in a list, each with **Keep** to put it back.
- **Read transcript:** the whole take with the cuts struck through.
  - Click a cut to restore it.
  - Click a word to play from there.
  - Search with ⌘F.
- **Look:** a colour grade (e.g. Warm film) at the strength you choose.
- **Captions:** burned-in subtitles in a quiet or bold style.
- **Mirror:** flips a selfie-camera recording.
- **Sound:**
  - Your voice is cleaned (high-pass, denoise, de-ess, compression, presence) and leveled to -14 LUFS.
  - Music sits under your speech and comes up in the gaps.
  - It mixes live as you edit. A sound you drop on the timeline is recognised as an effect, music or a voice and
    leveled for you. Volumes you set by hand are left alone.

**Your B-roll** (an Auto edit step, on in the Talking head explainer template)
- Put your own clips and pictures in the project's Media.
- Each one is placed where it shows or illustrates what you're saying. The AI looks at the clips themselves, not just
  their names.
- It's trimmed to the line, starting on the word it matches, and plays quietly under your voice (about the music's
  level).
- New clips you add while the project is open are placed automatically.
- Each placement says why it's there; clips that fit nowhere are listed with the reason. Delete any you don't want.
  A clip you move by hand stays where you put it.

**Make it like this reel**
- Give your clips and a link to a reel you love. Promptcut studies its cuts, song, title and labels and makes yours the
  same way: your clips in the order of your day, cut where it cuts, labelled with the time and what you're doing.

**B-roll spots**
- The AI marks the sections that need visuals (explanations, news, numbers, products) as yellow bands above the tracks.
- Click one to see its plan beat by beat: what to show, a screenshot to grab, a sticker word, a reaction GIF.
- **Make this B-roll** asks the AI editor to build it in the chat, from real screenshots, app icons, images and GIFs.
- B-roll is never made without you asking.

**Edit by chatting**
- Ask for anything in your own words: "add background music under my voice", "write a YouTube title, description
  and chapters", "make a 60-second vertical short from the best part".
- Select a range on the timeline to ask about that moment.

**Timeline and inspector**
- Tracks are named (Captions, Video, Voice, Music, B-roll).
- Auto Cut's joins are marked in red. Hover one to see what was removed; click to jump there.
- Previous / next cut buttons sit beside play.
- The inspector's **Quick** section has volume, speed, zoom (punch-in) and fit / fill. Position, crop, motion and
  effects are a click away.

**Export**
- Pick a destination (Original, YouTube & X, Shorts / Reels, Custom) and press Export.
- Loudness follows the project's standard (-14 LUFS) unless you change it.
- Codecs, frame rates, covers, subtitles files and other formats are under **Advanced**.

## Requirements

- A Mac with Apple silicon (M1 or later).
- FFmpeg. The app downloads it if it's missing.
- The speech model (Whisper Large v3 Turbo, about 1.6 GB), downloaded once in setup.
- For the AI editor: Claude Code or Codex, signed in. If one Claude account hits its limit, the next one signed in on
  your Mac is used, then Codex.

## Install

[Download the app](https://promptcut.pro/download), open the `.dmg` and drag Promptcut into Applications. It isn't
notarized by Apple yet, so macOS stops it the first time: open it once, then go to **System Settings → Privacy &
Security** and click **Open Anyway**.

## Run from source

Use Node.js 22.18 or later and pnpm 9.

```sh
pnpm install --frozen-lockfile
cd apps/desktop && node scripts/start.mjs
```

This builds the window and the editor, then opens **Promptcut Dev**. It has its own name, data folder and port, so it
never touches an installed Promptcut.

## Test

```sh
pnpm --filter promptcut exec playwright-core install chromium-headless-shell
pnpm test
pnpm typecheck
```

The Auto Cut and sound checks alone: `node --test plugins/autocut/test/`.

## More

- [User guide](docs/USER_GUIDE.md): the app screen by screen.
- [How it's built](docs/ARCHITECTURE.md): where each feature lives in the code.
- [Making a plugin](plugins/README.md).
- [Contributing](CONTRIBUTING.md) and [reporting a security problem](SECURITY.md).

## License

The code is [MIT](LICENSE). Fonts, music, sounds, models and other bundled material have their own licenses: see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [the package's notices](packages/promptcut/THIRD_PARTY_NOTICES.md) and
[the library's](packages/promptcut/library/LICENSE.md). The Promptcut name and logo are not covered by the code's
license: see [TRADEMARK.md](packages/promptcut/TRADEMARK.md).
