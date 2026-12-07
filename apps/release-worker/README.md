# Promptcut release server

A Cloudflare Worker (`src/index.mjs`). It gives a licensed Promptcut a link to the latest release. Releases are kept in a private R2 bucket. A link only goes out for a license key that Dodo Payments says is good, and it lasts 10 minutes.

| Request | Answer |
| --- | --- |
| `POST /latest` `{ key, instance, arch }` | `{ version, notes, url, sha512, size }` for the update `.zip`. The app sends this. |
| `GET /download?key=…&arch=arm64` | A 302 redirect to the `.dmg`. This is for the website's download page. |
| `POST /kill` with header `cf-webhook-auth: <KILL_SECRET>` | Writes `killed.json`, the hard stop. Cloudflare's 95% usage alerts call this. |

A bad key gets a 403. If Dodo can't be reached, the server answers 503 and the app tries again later.

## What it can cost: nothing

The only thing here that could ever charge is R2. Workers on the free plan never bill. Past 100,000 requests a day they return errors until the next day. Dodo's license endpoints are free. R2 is kept below 75% of its free monthly allowance in these ways, with a hard stop at 95%:

- **Storage.** `release:publish` keeps the newest 10 versions. It deletes older ones before uploading. It refuses an upload that would take the bucket over 7.5 GB (75% of the free 10 GB).
- **Pause switch.** Once a day a cron trigger (`src/usage.mjs`) asks Cloudflare's GraphQL Analytics API for this month's R2 use on the account. That is one call. Limits:

  | Measure | 75% limit |
  | --- | --- |
  | Storage | 7.5 GB |
  | Class A operations | 750,000 |
  | Class B operations | 7.5 million |

  When any of these is reached, the cron writes `paused.json` to the bucket. While that file is there, `/latest` and `/download` answer 503 `{ "paused": true }`, and the app says "Updates are paused for a bit. Your app keeps working." The cron removes the file once use is back under, which for operations means on the 1st of the month. It writes at most once a day.
- **Hard stop at 95%.** If storage or either operation class reaches 95% of the free allowance, `killed.json` is written to the bucket. Two things write it: the daily cron, and Cloudflare's own 95% usage alerts through a webhook to `/kill` (set up in step 3 below). While `killed.json` is there, `/latest` and `/download` answer 503 `{ "paused": true }`, the same as a pause. Nothing removes it automatically. Only `pnpm --filter @promptcut/desktop release:publish --unkill`, or deleting the object in the R2 dashboard, lifts it.
- **Few reads.** Each Worker instance reads `killed.json`, `paused.json` and `latest.json` at most once every 10 minutes. So a new release can take up to 10 minutes to be offered. The app checks by itself at most once every 6 hours, including across restarts. It never retries sooner after a failure. A click on "Check for Updates…" or Update checks at once.

The worker reads `latest.json` from the bucket. `pnpm --filter @promptcut/desktop release:publish` writes that file after it has uploaded the release's files. Before uploading, it deletes every version older than the newest 10, counting the new one. That removes all of `desktop/<version>/`, but never the version `latest.json` names. It prints what it removed. It then refuses the upload if the bucket would still go over 7.5 GB.

## Set up

### 1. Dodo Payments

1. Create the product. Under **License keys**, turn on license keys and set the **activation limit to 1**. One key works on one Mac. To move it to another Mac, the person uses Promptcut → License… → Deactivate this Mac, which frees the key. A second Mac trying the same key is told: "This key is already used on another Mac. Deactivate it there (Promptcut → License… → Deactivate this Mac), or contact support."
2. The product's id and the business id go in `packages/promptcut/product.json` as `desktop.dodo.productId` and `desktop.dodo.businessId`. The app refuses a key for any other product when it is activated, and gives that activation back. Its checkout link, `https://checkout.dodopayments.com/buy/<product id>?quantity=1`, goes in `desktop.dodo.buyUrl`. Put your support page or a `mailto:` address in `desktop.supportUrl`. The licence screen links to it next to that message. If someone can't reach their old Mac, you can deactivate the key's instance from the Dodo dashboard.
3. Both are `"live"`: `desktop.dodo.mode` and `DODO_MODE`. Set both to `"test"` only to try a test-mode product.

The license endpoints are public, so neither the app nor this worker needs a Dodo API key. Keep it that way. Dodo's validate endpoint only answers whether a key is valid, not which product it belongs to. So the worker can't tell a Promptcut key from another product's key. The app makes that check when the key is activated.

### 2. Cloudflare

The bucket `promptcut-releases` and its credentials already exist. They are in `~/.config/promptcut-release/cloudflare.env` (mode 600): `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `CF_ACCOUNT_ID` and `CF_ANALYTICS_TOKEN`. `release:publish` reads that file by default. To use another file, run `node apps/desktop/scripts/release-publish.mjs --env-file <path>`, or set `PROMPTCUT_RELEASE_ENV_FILE=<path>` when running through pnpm. pnpm handles a `--env-file` flag itself before the script sees it.

1. Make the kill secret and keep it beside the other credentials:

   ```sh
   openssl rand -hex 32 > ~/.config/promptcut-release/kill-secret && chmod 600 ~/.config/promptcut-release/kill-secret
   ```

2. Deploy the worker from this folder. Each secret is piped in from the file, so nothing is shown on screen:

   ```sh
   cd apps/release-worker
   npx wrangler login
   ENV=~/.config/promptcut-release/cloudflare.env
   for name in R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY CF_ANALYTICS_TOKEN; do
     grep "^$name=" "$ENV" | cut -d= -f2- | tr -d '"' | npx wrangler secret put "$name"
   done
   npx wrangler secret put KILL_SECRET < ~/.config/promptcut-release/kill-secret
   npx wrangler deploy
   ```

   The account ID and bucket name are in `wrangler.toml`. They aren't secret.
3. Put the worker's URL (for example `https://promptcut-releases.<subdomain>.workers.dev`, as printed by `wrangler deploy`) into `packages/promptcut/product.json` as `desktop.updatesUrl`.

### 3. The 95% webhook (after the worker is deployed)

1. Copy the kill secret to the clipboard without showing it: `pbcopy < ~/.config/promptcut-release/kill-secret`.
2. In the Cloudflare dashboard, go to **Notifications** → **Destinations**. Under **Webhooks**, click **Create**. Then:
   - **Name:** `Promptcut release kill`
   - **URL:** `https://<your worker URL>/kill`
   - **Secret:** paste the clipboard. Cloudflare sends it in the `cf-webhook-auth` header.

   Click **Save and Test**. Cloudflare sends a test message. The worker answers it with `{"ok":true,"test":true}` and stops nothing.
3. Go to **Notifications** → **All Notifications**. For each of the four existing 95% alerts: click **Edit**, add the `Promptcut release kill` webhook next to the email destination, and click **Save**. Leave the 50/75/80/85% alerts as email only.
4. Check that a wrong secret is refused: `curl -s -X POST https://<your worker URL>/kill -H 'cf-webhook-auth: wrong'` should print `{"error":"forbidden"}`. Don't try it with the real secret, because that stops updates.
5. If updates are ever stopped (by the alert or by the daily cron), check usage in the dashboard first. Then run `pnpm --filter @promptcut/desktop release:publish --unkill`. Updates come back within 10 minutes.

## Test

```sh
node --test src/index.test.mjs
node --test src/usage.test.mjs
```

The tests use a fake Dodo, a fake R2 and a fake GraphQL response. They also check the URL signing against AWS's published example. Once deployed, `npx wrangler dev --test-scheduled` and then `curl "http://localhost:8787/__scheduled"` runs the cron once.
