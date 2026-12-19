# Detailed workout data for ChatGPT and Claude

Ask about your power on a climb, map GPS points from a run, or compare pace and heart rate across intervals. HealthFit MCP reads the samples inside your FIT files and makes them available to ChatGPT and Claude. Set up the connector once, then sync new workouts from a private Google Drive folder. [Step-by-step web guide](https://byjeremycheung.com/fitness-connectors/healthfit/)

| What you can query | Examples |
|---|---|
| Route and elevation | GPS coordinates on explicit request, altitude and elevation changes |
| Effort | Recorded power, cadence and heart rate |
| Pace and distance | Timestamped speed and distance, complete kilometre splits and laps |
| Other sports | Swim lengths and strength sets when included in the export |

HealthFit on iPhone is the export source for this setup. Use FIT files for routes and sensor streams. The importer skips standalone GPX files. Fields depend on what your device recorded and what the export includes.

Use the public code to set up a **separate private GitHub repository** on its `main` branch. The import Worker accepts GitHub Actions jobs only from the configured private repository. Scheduled scans sync the folder daily. Enable upload-triggered imports to pick up new workouts as they reach Drive.

## 1. Confirm the export

1. On your iPhone open HealthFit and find Google Drive under its export or sync destinations. Check which Google account and folder it uses. Choose FIT and automatic export for your desired activities if already authorized. If asked for new permissions, review them first.
2. After a workout, open that folder in Drive. Confirm a file ending in .fit appears directly inside. The importer ignores subfolders, shortcuts, ZIPs and GPX files. Keep general access Restricted. No public links are needed.
3. For history, use HealthFit's export of existing activities to the same destination. Check a few older dates. This importer cannot retrieve workouts that never reached Drive.
4. To validate your first export, run `node validate.js "/path/outside/repo/example.fit"` after installing dependencies. It prints field names and counts. Compare totals and units against HealthFit during the pilot.

## 2. Review the privacy and cost decision

The Worker is the only component with a Google credential. It streams FIT bytes to a temporary **GitHub-hosted Linux runner** in your private repository. This is an additional processor of your health data, including routes. Leave sync off unless you approve that. Garmin's SDK runs there because [Workers Free](https://developers.cloudflare.com/workers/platform/limits/) allows 10 ms CPU per invocation.

The job sends decoded FIT messages, including GPS, to Cloudflare D1 in pages. No files are committed, cached as artifacts or printed. Drive holds originals. Cloudflare KV holds OAuth state. A connected AI client can request GPS explicitly. Default filtering is not a separate permission boundary. Treat anyone with repository write, Cloudflare admin, owner key or connected client access as trusted. Keep Actions debug logging and Worker request tracing off.

Checked 12 Dec 2026. [GitHub Free](https://github.com/pricing) lists 2,000 included Actions minutes monthly. One scheduled run daily averaging one billed minute would use about 31 minutes in a 31-day month. Uploads, shared usage, retries and backfills add to that total. Set a zero paid Actions budget with spending blocked. Use [Google Drive Standard](https://developers.google.com/workspace/drive/api/guides/limits) and [Workers Free](https://developers.cloudflare.com/workers/platform/pricing/). [D1 Free](https://developers.cloudflare.com/d1/platform/pricing/) includes 5 million rows read and 100,000 written daily, 5 GB total. Observe the [per-database limit](https://developers.cloudflare.com/d1/platform/limits/) as well. Full streams can fill a free database. Measure storage during the pilot before importing history. HealthFit, Drive storage and AI client plan eligibility are separate.

## 3. Deploy from the local checkout

Use a computer once or a trusted temporary development environment. No computer needs to stay on. Use a password manager for credentials. Never put them in chat, source files or GitHub variables.

1. Install Node.js 24 and Git. Open a terminal inside this project and run `npm ci`, then `npm test`. On Linux or macOS run `bash smoke.sh` for local OAuth with dummy data. Review Garmin's bundled FIT license in node_modules/@garmin/fitsdk/LICENSE.txt.
2. Verify that your deployment repository is private and leave `SYNC_ENABLED` unset. Run `gh api repos/OWNER/REPOSITORY --jq .id` with the names of your private repository to get its numeric ID.
3. In Google Cloud create a dedicated project, enable Google Drive API, then open IAM & Admin → Service Accounts. Create a dedicated account with no project roles or domain delegation. Create a JSON key, keep it outside the project and copy the service account email. In Drive share only the dedicated folder with this email as Viewer. The drive.readonly scope covers everything visible to this identity. Never use a personal credential. Copy the folder ID after /folders/ in its URL.
4. Sign in with `npx wrangler login` and approve in your browser. Run `npx wrangler whoami` and verify Workers Free in the matching Cloudflare account's Workers & Pages dashboard. Check for the `healthfit` Worker with `npx wrangler deployments list --name healthfit` and review its dashboard bindings if it exists. List the D1 databases and KV namespaces before provisioning:

```sh
npx wrangler d1 list
npx wrangler kv namespace list
```

5. Reuse any dedicated HealthFit resources. If a resource is absent, create it with `npx wrangler d1 create healthfit` or `npx wrangler kv namespace create healthfit-oauth`. Set the verified `DB` and `OAUTH_KV` identifiers in `wrangler.jsonc`. If a Worker already exists, review its settings before deploying. Use the account's workers.dev hostname. Apply the idempotent schema, check the bundle, then deploy. A fresh Worker denies requests until its origin is configured.

```sh
npx wrangler d1 execute healthfit --remote --file schema.sql
npx wrangler deploy --dry-run
npx wrangler deploy
```

6. Copy the HTTPS address printed by Wrangler without a final slash. In Cloudflare open the healthfit Worker → Settings → Variables and Secrets. Add these as **Secret** values and deploy the settings. Keep these out of wrangler.jsonc.

| Name | Value |
| --- | --- |
| ORIGIN | Worker HTTPS address without trailing slash |
| OWNER_KEY | New random 48-character password used only on your Worker consent page |
| GOOGLE_SA | Entire service account JSON key as one JSON object |
| FOLDER | Drive folder ID |
| REPO | Exact OWNER/REPOSITORY including case |
| REPO_ID | Numeric repository ID as text |
| ZONES | Increasing bpm cutoffs as JSON, e.g. [110,130,150,170]. Replace with your own. Changes trigger reimport |
| CALLBACKS | JSON array of exact client redirect URLs. Use the redirect shown in ChatGPT's app management view. It may be specific to the app. Add Claude's redirect after confirming it in the connector setup or official documentation. |
| GITHUB_DISPATCH_TOKEN | For upload-triggered sync, a GitHub fine-grained token for your private HealthFit repository only, with repository Actions read and write access. Enter and rotate it in Cloudflare. |

## 4. Connect and check

1. In ChatGPT web, open [Plugins](https://chatgpt.com/plugins), click the plus button, and select Add custom MCP server. Use your Worker URL ending in /mcp and select OAuth with dynamic registration. See [OpenAI's custom MCP server setup](https://developers.openai.com/api/docs/guides/custom-mcp-server).
2. In Claude, go to Customize → Connectors → Add custom connector. Use the same /mcp address and select OAuth with Automatic registration (DCR). Confirm its exact redirect is configured first. Connector availability depends on your plan and workspace settings. See [Claude's custom connector setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
3. For each connection verify the browser is on your Worker hostname and the destination shown belongs to the intended client before entering the owner key. Do not paste it into a conversation.
4. Before enabling sync, verify the deployed `/mcp` requires OAuth, the client can complete consent, and the connected client can discover the tools and call `get_sync_status`.
5. In GitHub open Settings → Secrets and variables → Actions → Variables. Set `ORIGIN` to the Worker origin and `SYNC_ENABLED` to `yes`. Actions → Import → Run workflow on main starts a scan. The backup scan runs daily at 20:17 UTC, subject to GitHub scheduling delays. Each scan imports up to 100 successes, newest first. Unset `SYNC_ENABLED` to pause future jobs.
6. After the initial import, check that the expected workouts are present and `failedFiles` is zero. Run Import again with the same Drive contents and confirm the workout count is unchanged. After enabling upload-triggered imports, confirm that a subsequent HealthFit export starts an import.
7. In each connected client, check the last few workouts against Drive. Query the most recent run's splits and heart-rate samples without specifying `includeGps`. Confirm that the returned records omit coordinates.

## Enable upload-triggered imports

Apply the current `schema.sql` with Wrangler before deploying the Worker. Add `GITHUB_DISPATCH_TOKEN` in Cloudflare, then run the Import workflow on main once. Its log should show `Drive notifications active.` The Import workflow renews the Drive notification channel before it expires.

The Worker verifies Drive notifications against the registered channel, checks for new or updated FIT exports directly inside the HealthFit folder, and triggers the existing private workflow on main. It checkpoints the Drive change list after GitHub accepts the dispatch. The scheduled scan covers missed notifications and recovers files that failed to import. To verify the event path, look for a new workflow run after a genuine HealthFit upload. [Google Drive notifications](https://developers.google.com/workspace/drive/api/guides/push) · [GitHub workflow dispatch permissions](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)

## Reading the results and recovering

- get_workouts uses inclusive UTC dates and exact FIT sport or subtype strings. Check the reported labels first. Strength, functional fitness and HIIT labels depend on HealthFit. Unknown categories are preserved. Multi-session files are flagged as failures to avoid misleading totals.
- get_workout_details lists available groups including lapMesgs, segmentLapMesgs, setMesgs or lengthMesgs where present. Request a group by name. get_workout_streams supports metrics, every, offset and limit. Follow nextOffset until null, even for empty sampled pages. Missing fields are absent or null. FIT SDK scaling and date conversion apply. Coordinates may use semicircles. Opaque developer fields are suppressed by default along with position fields.
- get_workout_splits uses the first sample crossing each kilometre. Overshoot is reported. Pauses count and partial kilometres are excluded. Distance drops of up to 2 m from the running maximum are reported and retain the first crossing. Larger drops or skipped boundaries invalidate splits. FIT 64-bit integers are decimal strings to preserve precision. Zone seconds use the preceding observed heart rate for gaps up to ten seconds. Longer gaps and missing HR intervals are excluded. Lap pace uses recorded timer time. Derived sample pace uses speed.
- get_training_load reports summed timer seconds and distance with coverage counts. compare_workouts returns side-by-side summaries. get_personal_records reports longest time, farthest distance and fastest observed aligned kilometre per sport. No physiological score or rolling best effort is inferred.
- get_sync_status reports the last attempt and last successful full scan. A null failed flag after an attempt can indicate interruption. Check Actions if no attempt appears. Verify secret names, service account sharing, direct folder membership and quotas. Failed files retry on the next scan. Replace damaged files in Drive. Previously valid results can remain during failure.
- Identity uses session start, sport and subtype. Matching exports collapse to one workout. Conflicting copies can overwrite one another. Changed identity or metadata can produce separate entries. Drive deletions do not purge cached data. Old and interrupted pages may occupy storage. To rebuild or erase, pause sync, cancel running jobs, disconnect clients, then after confirming backups delete the dedicated D1 database and recreate it with the schema if needed. For full revocation remove the Worker, OAuth KV namespace, Google key and folder share. Rotating the owner key alone does not revoke existing tokens.

## License

Use, modify and share this project under the [MIT License](LICENSE). Keep the copyright and permission notices. Created by Jeremy Cheung ([@Jerebearz](https://github.com/Jerebearz)). The Garmin FIT SDK has its own license.
