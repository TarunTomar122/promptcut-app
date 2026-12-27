# Contributing

Bug reports, ideas and pull requests are welcome.

## Set up

You need a Mac, Node.js 22.18 or later, pnpm 9 (`corepack enable`), git and ffmpeg.

```sh
pnpm install --frozen-lockfile
pnpm --filter promptcut exec playwright-core install chromium-headless-shell
pnpm dev:desktop    # opens Promptcut Dev, apart from an installed Promptcut
```

[How it's built](docs/ARCHITECTURE.md) says where each feature lives.

## Before a pull request

```sh
pnpm typecheck
pnpm test                       # everything: slow, and it opens hidden browsers
node --test path/to/one.test.mjs  # one file, while you work
pnpm audit:public               # no secrets or personal paths (needs gitleaks)
```

- Keep a pull request to one change, and say what you tried it on.
- Add a test when you fix a bug, one that fails without the fix.
- For anything large, open an issue first so nobody does the work twice.
- Only add code, media, fonts or models you have the right to share, and note their license in the notices.

A fix to something Promptcut shares with [OpenFilm](https://github.com/openfilm/openfilm) may help its users too: please
consider sending it there as well.

By contributing you agree that your work is released under this repository's [MIT license](LICENSE).
