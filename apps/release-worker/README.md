# Promptcut release server

A Cloudflare Worker (`src/index.mjs`). It gives Promptcut, and anyone downloading it, a link to the latest release. Releases are kept in a private R2 bucket, and a link lasts 15 minutes. This is the server of the official builds: to run or build Promptcut yourself you don't need it.

| Request | Answer |
| --- | --- |
| `POST /latest` `{ arch }` | `{ version, notes, url, sha512, size }` for the update `.zip`. The app sends this. |
| `GET /download` (`?arch=x64`) | The newest `.dmg`. promptcut.pro/download points here. |
| `GET /sample`, `GET /music/<id>.m4a` | The app's sample video and its music catalogue. |

Promptcut was sold with a license key up to 0.5.25. Those versions still send their key to `/latest`; it is ignored, and they get the update like everyone else.

## What it can cost: nothing

The only thing here that could ever charge is R2. Workers on the free plan never bill. Past 100,000 requests a day they return errors until the next day. R2 is kept below 75% of its free monthly allowance, with a hard stop at 95%:

- **Storage.** `release:publish` keeps the newest 10 versions, and only the newest keeps its `.dmg` (about 0.46 GB × 9 + 0.92 GB ≈ 5 GB). It uploads the new files and writes `latest.json` first, and deletes old ones only after that, printing what it removed. It refuses a release that would take the bucket over 7.5 GB (75% of the free 10 GB) while the new files sit beside everything already there. It also refuses a version that isn't newer than the one out, a `latest.json` with no valid version, and a missing `latest.json` when the bucket holds anything but this build's own files and this server's notes.
- **Pause.** Every hour a cron trigger asks Cloudflare's GraphQL Analytics API for this month's R2 use on the account. That is one call. Limits:

  | Measure | 75%: pause | 95%: hard stop |
  | --- | --- | --- |
  | Storage | 7.5 GB | 9.5 GB |
  | Class A operations | 750,000 | 950,000 |
  | Class B operations | 7.5 million | 9.5 million |

  At 75% the cron writes `paused.json` to the bucket. It deletes it once use is back under, which for operations means on the 1st of the month. At 95% it writes `paused.json` with `"hard": true`. Nothing removes that automatically. While `paused.json` is there, `/latest` answers 503 `{ "paused": true }` and the app says "Updates are paused for a bit. Your app keeps working." If the check itself fails for 24 hours in a row, the cron writes a soft pause too, and logs it; the next check that works lifts it. The cron writes only when the state changes.
- **Lifting a hard stop.** Check usage in the dashboard first, then delete the file:

  ```sh
  npx wrangler r2 object delete promptcut-releases/paused.json --remote
  ```

  Updates come back within 10 minutes.
- **Few reads.** Each Worker instance looks for `paused.json` (one `head`) and reads `latest.json` at most once every 10 minutes. So a new release can take up to 10 minutes to be offered. The app checks by itself at most once every 6 hours, including across restarts. It never retries sooner after a failure. A click on "Check for Updates…" or Update checks at once.

## Set up

The bucket `promptcut-releases` and its credentials already exist. They are in `~/.config/promptcut-release/cloudflare.env` (mode 600): `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `CF_ACCOUNT_ID` and `CF_ANALYTICS_TOKEN`. `release:publish` reads that file.

1. Deploy the worker from this folder. Each secret is piped in from its file, so nothing is shown on screen:

   ```sh
   cd apps/release-worker
   npx wrangler login
   ENV=~/.config/promptcut-release/cloudflare.env
   for name in R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY CF_ANALYTICS_TOKEN; do
     grep "^$name=" "$ENV" | cut -d= -f2- | tr -d '"' | npx wrangler secret put "$name"
   done
   npx wrangler deploy
   ```

   The account ID and bucket name are in `wrangler.toml`. They aren't secret.
2. Put the worker's URL (for example `https://promptcut-releases.<subdomain>.workers.dev`, as printed by `wrangler deploy`) into `packages/promptcut/product.json` as `desktop.updatesUrl`.

Cloudflare's own usage alerts stay as email. Nothing else needs setting up for them.

## Test

```sh
node --test src/index.test.mjs
```

The tests use a fake R2 and a fake GraphQL response. They also check the URL signing against AWS's published example. Once deployed, `npx wrangler dev --test-scheduled` and then `curl "http://localhost:8787/__scheduled"` runs the cron once.
