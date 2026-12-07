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
It checks the key every 3 days, and stays usable for 14 days without a connection. Setting the clock back locks the
app until a check online works. The license screen's "Check again" validates the key already on this Mac. The kept license is signed with this Mac's hardware id, so a copied or edited file doesn't count. When a
license stops being good while the app is open, the app hides its window and stops Studio once no export is running.
Dev and preview builds skip this. One key works on one Mac: License… → Deactivate this Mac frees it for another.

Settings are in `product.json`'s `desktop` section: `dodo.mode` (`live`, or `test` to try Dodo's test mode),
`dodo.productId` and `dodo.businessId` (a key must be for this product), `dodo.buyUrl`, `supportUrl` (a page or a
`mailto:` link, shown when a key is already used on another Mac), and `updatesUrl`, the release server in
`apps/release-worker`. With `updatesUrl` set, keys are activated through that server, which checks the product. With it
empty, the app never checks for updates.

The app looks for a new version at most once every 6 hours, across restarts, and downloads it only when someone clicks
Update (`src/updates.mjs`, `src/release-update.mjs`). An app still on the disk image is asked to move to Applications first.
If Studio can't say whether it is busy, the update waits and says so. After a swap that failed, Update downloads again.

`pnpm --filter @promptcut/desktop release:publish` builds a release and uploads it (`--dry-run` to try it without
uploading). It reads the bucket's credentials from `~/.config/promptcut-release/cloudflare.env`. To use another file,
run `node --use-env-proxy --env-file=<path> scripts/release-publish.mjs`. It refuses a paid build until
`product.json` has `updatesUrl` (https) and the Dodo product and business ids. It uploads the new files, checks them,
writes `latest.json`, and only then deletes old ones: the bucket keeps the newest 10 versions, only the newest with its
`.dmg`. It refuses a release that would take the bucket over 7.5 GB (75% of R2's free 10 GB) while it goes up beside the
old ones. See `apps/release-worker` for the rest of the spending guard.
