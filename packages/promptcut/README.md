# Promptcut command line

The open source AI video agent: films as web pages, the manual that teaches your coding agent to make them, the
`promptcut` command, and Studio, the editor to change anything in them.

Ask Codex, Claude Code or any coding agent to make a film. It writes the film as web pages (`film.html` cuts them
together with footage, pictures and sound), and Studio, a local editor in your browser (Chrome or Edge: films are drawn with Chromium), shows it taking shape. Then
change anything you like, by hand or by asking.

## Run

Promptcut includes its own copy of the `promptcut` command for agents. Give your agent the path to that copy
and ask it to run the command with no arguments to read its instructions.

## Commands

```sh
promptcut                          # the manual, and the skills it names: all an agent needs to know
promptcut open   [folder | url]    # show a film in Studio (a GitHub address fetches it first)
promptcut look   [what] [t | a-b]  # check the film, a page or a media file
promptcut render [a-b]             # the MP4; --4k, --blur, --alpha
promptcut get    [what]            # voice-over, music, sound effects, transcripts, images, video, from your services
promptcut doctor                   # what this computer has for Promptcut, to paste into an issue
```

`SYSTEM_PROMPT.md` (in this package) is what `promptcut` tells your agent, and `SPEC.md` is the film format, for anyone
building a player, renderer or editor.

## License

[MIT](LICENSE). See the Open-source licences in the desktop app.
