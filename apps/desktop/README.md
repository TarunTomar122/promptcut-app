# Promptcut for desktop

Studio, with a chat beside it for Claude Code, Codex and the other agents, as an Electron app.

## Run from source

```sh
npm start            # builds the window's page, then runs the app as "Promptcut Dev"
npm test
npm run typecheck
```

Run from source, the app is its own "Promptcut Dev": its own name, data folder, Studio home and port, so it never
shares anything with an installed Promptcut. Its renamed copy of Electron lives in `.dev/` (git-ignored).

Claude Code and Codex both work as the AI editor.

## Builds

`npm run release` builds the app into `.release/` (git-ignored). Without `PROMPTCUT_SIGN_IDENTITY` and `APPLE_TEAM_ID`
it is unsigned. Like a run from source, it never looks for updates: the feed comes from the `promptcut` package's
`product.json`, empty in the repository.

## License and updates

The packaged app asks for a Dodo Payments license key the first time it opens (`src/license.mjs`, `src/licensing.mjs`).
It checks the key on start and every 3 days, and stays usable for 14 days without a connection. Dev and preview builds
skip this. One key works on one Mac: License… → Deactivate this Mac frees it for another. Settings for it are in
`product.json`'s `desktop` section: `dodo.mode` (`live`, or `test` to try Dodo's test mode), `dodo.productId` and
`dodo.businessId` (a key must be for this product, checked when it is activated), `dodo.buyUrl`, `supportUrl` (a page or a `mailto:`
link, shown when a key is already used on another Mac), and `updatesUrl`, the release server in `apps/release-worker`. With `updatesUrl` empty, the app never checks for updates.

The app looks for a new version on start and every 6 hours, and downloads it only when someone clicks Update
(`src/licensed-updates.mjs`, `src/release-update.mjs`). `npm run release:publish` builds a release and uploads it
(`--dry-run` to try it without uploading). Before uploading it deletes every version older than the newest 10 from the
bucket, and it refuses to upload when the bucket would still go over 7.5 GB (75% of R2's free 10 GB). The app checks by
itself at most once every 6 hours, across restarts, and never retries sooner; see `apps/release-worker` for the rest of
the spending guard. The bucket's credentials are read from `~/.config/promptcut-release/cloudflare.env`.
`--unkill` lifts the release server's hard stop (95% of R2's free allowance).
