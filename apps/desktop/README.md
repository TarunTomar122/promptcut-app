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
it is unsigned.

## Updates

The official builds look for updates on the release server in `apps/release-worker`, whose address is `updatesUrl` in
`product.json`'s `desktop` section. With it empty, the app never looks. If you publish a fork, put your own address
there, or empty it: otherwise your app would update itself to the official one's version.

The app looks for a new version at most once every 6 hours, across restarts, and downloads it only when someone clicks
Update (`src/updates.mjs`, `src/release-update.mjs`). An app still on the disk image is asked to move to Applications first.
If Studio can't say whether it is busy, the update waits and says so, and quitting asks first. After a swap that failed, Update downloads again.

`pnpm --filter @promptcut/desktop release:publish` builds a release and uploads it (`--dry-run` to try it without
uploading). It reads the bucket's credentials from `~/.config/promptcut-release/cloudflare.env`. To use another file,
run `node --use-env-proxy --env-file=<path> scripts/release-publish.mjs`. It refuses to build until
`product.json` has `updatesUrl` (https). It uploads the new files, checks them,
writes `latest.json`, and only then deletes old ones: the bucket keeps the newest 10 versions, only the newest with its
`.dmg`. It refuses a version that isn't newer than the one out, and a release that would take the bucket over 7.5 GB (75% of
R2's free 10 GB) while it goes up beside everything already there. With no `latest.json`, it goes on only when the
bucket holds nothing but this build's own files. See `apps/release-worker` for the rest of the spending guard.
