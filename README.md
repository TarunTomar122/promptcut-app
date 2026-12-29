<div align="center">

<img src="apps/desktop/build/icon.png" width="96" alt="">

# Promptcut

**A free, open source video editor for Mac. Give your AI agent the timeline.**

[**Download for Mac**](https://promptcut.pro/download) · [Website](https://promptcut.pro) · [User guide](docs/USER_GUIDE.md)

<img src="docs/images/editor.webp" alt="Promptcut with a talking video open: 9 cuts made, 14 seconds shorter, and a request for B-roll typed in the chat">

</div>

Drop in a raw recording. Promptcut cuts the ums, pauses and retakes, then adds captions, color and clean sound.
Want something changed? Ask in the chat, or do it yourself on the timeline.

<table>
<tr>
<td width="29.5%"><img src="docs/images/transcript.webp" alt="The transcript, with every cut word crossed out"></td>
<td width="41%"><img src="docs/images/chat.webp" alt="The chat, with the request: add b-roll when I say timeline"></td>
<td width="29.5%"><img src="docs/images/looks.webp" alt="Nine color looks, previewed on the video"></td>
</tr>
<tr>
<td><b>See every cut.</b> Click a crossed-out word to put it back.</td>
<td><b>Just ask.</b> B-roll, music, titles, or a vertical Short.</td>
<td><b>Pick a look.</b> Previewed on your own video.</td>
</tr>
</table>

- **Copy a style.** Paste a link to a video you like and get yours edited that way.
- **Use the AI you already have.** Chat runs on your Claude Code or Codex. No extra subscription.
- **Cuts happen on your Mac.** No Promptcut account, and automatic cuts work without any AI sign-in.

## Install

You need a Mac with Apple silicon (M1 or later).

1. [Download Promptcut](https://promptcut.pro/download) and drag it into Applications.
2. Open it. macOS will stop it the first time, because Apple hasn't notarized it yet.
3. Go to **System Settings → Privacy & Security** and click **Open Anyway**.

On first run it downloads a speech model (about 1.6 GB).

## Build it yourself

You need Node.js 22.18 or later and pnpm 9.

```sh
pnpm install --frozen-lockfile
cd apps/desktop && node scripts/start.mjs
```

This opens **Promptcut Dev**, which is separate from your installed app. To run the tests, from the main folder:

```sh
pnpm --filter promptcut exec playwright-core install chromium-headless-shell
pnpm test
```

[How it's built](docs/ARCHITECTURE.md) · [Make a plugin](plugins/README.md) · [Contribute](CONTRIBUTING.md) · [Report a security problem](SECURITY.md)

## Credits and license

Built on [OpenFilm](https://github.com/openfilm/openfilm) (MIT). Promptcut is a separate project, not made or endorsed by
OpenFilm. Thank you to its contributors.

The code is [MIT](LICENSE). Bundled fonts, music, sounds and models have their own licenses: see the notices for
[the app](THIRD_PARTY_NOTICES.md), [the package](packages/promptcut/THIRD_PARTY_NOTICES.md) and
[the library](packages/promptcut/library/LICENSE.md). The Promptcut name and logo are
[not covered](packages/promptcut/TRADEMARK.md) by the code's license.
