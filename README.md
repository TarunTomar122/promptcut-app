# Promptcut

Promptcut is a desktop video editor with an AI assistant.
Use it to assemble footage, edit on a timeline, and export videos.

## Run the desktop app

Use Node.js 22.18 or later, pnpm 9, and FFmpeg on your PATH.

```sh
pnpm install --frozen-lockfile
cd apps/desktop && node scripts/start.mjs
```

## Test

From the repository root, install the headless Chromium test dependency and run the checks.

```sh
pnpm --filter promptcut exec playwright-core install chromium-headless-shell
pnpm test
pnpm typecheck
```
