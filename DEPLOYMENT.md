# Deployment

Production is the Cloudflare **Pages** project `galaxy-map-maker`, connected to GitHub.
It serves the static app from `dist/` and the API from `functions/`, with D1 and R2 bindings.

| Environment | URL | D1 (`DB`) | R2 (`MAPS`) |
|---|---|---|---|
| Production | galaxymapmaker.com, galaxy-map-maker.pages.dev | `galaxy-map-saves` | `galaxy-map-saves` |
| Authoritative staging | https://staging.galaxy-map-maker.pages.dev | `galaxy-map-saves-staging` | `galaxy-map-saves-staging` |
| Other previews | `<branch-or-id>.galaxy-map-maker.pages.dev` | `galaxy-map-saves-staging` | `galaxy-map-saves-staging` |
| Local (`npm run pages:dev`) | http://127.0.0.1:8788 | local simulation of staging | local simulation of staging |

Do not use `test-hardening.galaxy-map-maker.pages.dev` for tests until its routing and
bindings have been independently verified. Smoke and benchmark scripts refuse every host
except the staging allowlist and local `:8788`.

[`wrangler.toml`](wrangler.toml) is the source of truth for bindings and variables. Top-level
settings apply to previews and local dev; `[env.production]` applies only to production.
Dashboard edits to bindings or variables are overridden by this file.

## Current status and phased beta

Checked 28 December 2026. Production is unchanged.

| Item | Staging | Production |
|---|---|---|
| Live deployment | `f617faa4`, commit `767edac` | `bf822489`, commit `375a2d1` |
| Schema | `0001` through `0013` | `0001` through `0003` |
| Cloud accounts | Invite-only Google sessions | Fail-closed; signed-in routes return 503 |
| Registration | `PUBLIC_REGISTRATION` unset | No account tables yet |

Approved launch strategy:

1. **Public editor, invite-only cloud accounts.** The editor stays usable without an account.
   New cloud accounts still need a `beta_testers` row. Keep `PUBLIC_REGISTRATION` unset.
2. **Peer feedback and demand validation.** Use the invite-only beta to judge whether broader
   accounts are wanted. Do not treat that review as approval to open registration.
3. **Unrestricted registration** only after a later explicit approval, and only by setting
   `PUBLIC_REGISTRATION` to `"true"` in a reviewed change.

Until that later approval, a public editor is not public registration. Eligibility checks still
apply to every new account.

## Rules

- GitHub `main` is protected by the Production Protection ruleset: pull requests required,
  force pushes blocked, conversation resolution required, empty bypass list. Do not weaken it.
- Production deployments are manual and need explicit approval. Do not assume a merge to
  `main` is a safe automatic release.
- Work on `test/hardening`. Pushing that branch and merging into `main` both need approval.
- Production migrations require explicit approval and a fresh backup. Apply a migration to
  production before deploying code that depends on it.
- Manual deploys (`deploy:staging`) refuse a dirty tree and record the full commit hash.
  `deploy:production` is an emergency path only and needs approval.
- A deployment is finished only when the one it replaced is retired. See "Deploying".
- Never set development identity variables or bypasses in any environment.
- Pages "branch" (`--branch main`) selects the Pages production slot; it is unrelated to git branches.
- Do not disable Cloudflare Access to run tests. Do not add public API path overrides.

## Commands

```bash
npx wrangler login
npm run deploy:staging          # preview deployment on staging.galaxy-map-maker.pages.dev
npm run deploy:production       # emergency production deploy (approval required)
npm run db:migrate:local        # local D1
npm run db:migrate:staging      # remote staging D1
npm run db:migrate:production   # remote production D1 (approval + backup required)
npm test                        # Vitest
```

## Deploying

The same steps apply to staging and production. Production steps need approval, and a release has
more; see "Production release".

1. Commit, push, and wait for CI. Apply pending migrations to that environment.
2. Run the deploy command. It prints the new live deployment and the older ones that still answer.
   Record both ids and their commits.
3. Verify the new deployment: the smoke test for staging, the release checks for production.
4. **Retire the deployment it replaced.** Its URL keeps serving the old API on the current database.
   Check that no alias points to it, then run the printed `wrangler pages deployment delete` command
   for each older id in a normal terminal and answer the question with `y`. From a script, Wrangler
   answers "no" by itself, deletes nothing, and still reports success. For production, ask for
   approval first; to roll back later, redeploy the commit.
5. Confirm the result: the id is gone from the deployment list, and, signed in through Access,
   `/api/me` and `/api/share/nothing` on the retired URL give a 404 page. A JSON reply means that the
   API still runs.
6. Once a month, look through the complete list in the Pages dashboard. The command line shows only
   the newest 25 of each environment.

Do not use `--force` without approval. If Cloudflare refuses to delete a deployment because a branch
alias points to it, keep it behind Cloudflare Access and record it under "Historical deployments".

## Data retention and backups

Approved policy, 26 December 2026. The code enforces the automated rows. The operator carries
out the rest: nothing deletes a backup or a legacy campaign automatically.

| Data | Kept for | Then |
|---|---|---|
| Active campaigns | Until the owner deletes them | Deleted by the owner, or with the owner's account |
| Accounts | Until the user deletes them | No automatic deletion of inactive accounts |
| Campaign revisions, sessions, invite links, request counters | Existing automated limits (see "Data inventory") | Automatic |
| Deletion log | 120 days | Automatic, at a later Google sign-in |
| Routine manual backups and records files | 30 days | The operator deletes them |
| Pre-launch migration backup | 90 days | Operator review |
| Unclaimed legacy campaigns | 90 days after public launch | Operator review |
| D1 Time Travel | 30 days | Cloudflare discards it |

Deleted data may remain in backups and Time Travel until their scheduled expiration.

**D1 Time Travel: 30 days, checked 26 December 2026.** For both the production and staging
databases, `wrangler d1 time-travel info <database> --timestamp <31 days ago>` is rejected as
outside the plan's window, and production accepts a time 15 days back, which is past the 7-day
limit of the free plan. Time Travel is always on and has no separate charge. The window depends on
the Workers plan: moving to Workers Free would cut it to 7 days, and the privacy page would
need to change. It covers D1 only, not the campaign files in R2.

### Making and checking backups

`scripts/backup.mjs` needs only Node and Wrangler. It reads Cloudflare and never writes to it.

```bash
node scripts/backup.mjs create production routine      # or pre-launch; or staging
node scripts/backup.mjs records production             # deletions, permissions, and bans
node scripts/backup.mjs verify <backup or records name>
node scripts/backup.mjs status                         # expiry dates, reviews due, leftover files
node scripts/backup.mjs launch <YYYY-MM-DD>            # record the public launch date
```

- **Contents.** The full D1 export and every campaign file that `maps` or `map_revisions`
  references, in one `.gmmbak` file. Avoid running it during heavy use: files are read after the
  database, so one replaced in between is reported as missing.
- **Encryption.** AES-256-GCM, with a key derived from a passphrase by scrypt. The passphrase
  needs at least 16 characters and is asked for each time, or read from `GMM_BACKUP_PASSPHRASE`.
  Prefer the prompt: a variable can end up in shell history. The environment, class, dates, and row
  counts stay readable without it. Keep the passphrase in a password manager, apart from the
  backups. **A lost passphrase makes the backup unrecoverable.**
- **Location.** `~/galaxy-backups`, or `GMM_BACKUP_DIR`. The script refuses any folder inside a
  Git repository, and `.gitignore` excludes the file types as a second guard. If the folder is
  synced to a cloud drive, that provider also holds copies that must expire.
- **Expiration tracking.** `register.json` in that folder records each backup's class, date,
  expiry, SHA-256, and last verification. `status` lists what is expired or due for review. After
  deleting an expired backup, also empty the recycle bin and remove any other copies.
- **Integrity.** `create` reads the written file back. `verify` compares the SHA-256, decrypts
  (which detects any change), loads the database, runs SQLite's integrity and foreign-key checks,
  and compares row counts and campaign files. For an unencrypted older copy it checks only the
  SHA-256.

### Encrypting older backups

Backups made before this script are not encrypted. `adopt` tracks one without changing it, and
`encrypt` makes an encrypted copy with the same date, class, and expiry:

```bash
node scripts/backup.mjs adopt <path> production routine <date taken>   # once, if not registered
node scripts/backup.mjs encrypt <registered name>
node scripts/backup.mjs verify <new name>.gmmbak
```

`encrypt` checks the original against its registered SHA-256, reads the encrypted file back, compares
the database and every campaign file with the original, and lists the files it left out. It never
changes or deletes the original. Remove an original only when all of these are true: `verify`
passes in a new terminal with the passphrase taken from the password manager, the listed left-out
files are not needed, and the deletion is approved. Then empty the recycle bin.

### Before any restore: do not bring back deleted data

A backup still holds accounts and campaigns that people deleted after it was taken, and the
permissions of that day. Restoring it as it is would undo those deletions and removals.

`deletion_log` (migration `0013`) records the internal id and time of each deleted account and
campaign, with no name, email, Google identifier, or content. It is kept for 120 days, longer than
any backup's scheduled life. **A restore replaces this table**, so `records` saves it first, outside
the database, in an encrypted `.gmmrec` file with the current permissions, bans, account status, and
tester list. The file is read back and verified, and its SHA-256 is registered.

- Save it with each routine backup, in case the live database is ever lost completely, and again
  right before a restore. Records expire after 30 days, like a routine backup.
- The restore commands refuse records older than one hour, records from another environment, and a
  changed file. `--accept-old-records` is only for a live database that cannot be read.
- `records` compares the live log with the previous file. If it finds recorded deletions that are
  live again, it stops, because a restore has probably replaced the log. It never overwrites a file.

Using the records, the restore commands:

- leave out every account and campaign recorded as deleted;
- set roles, memberships, owners, bans, disabled accounts, and the tester list to their current
  state, not the state in the backup;
- clear sessions, invite links, eligibility tokens, and request counters, so everyone signs in again
  and owners create new links;
- hide a campaign whose current owner is not in the backup, until it is reassigned with
  `scripts/recover-legacy-map.mjs`;
- raise the revision of each campaign that goes back in time, so that a browser holding newer data
  keeps its edits as a copy instead of saving over the restored campaign;
- list anything in the backup that is not live and was not recorded as deleted. They stop if the
  log does not reach back to the backup. Continue with `--accept-gap` only after reviewing the list.

Accounts created after the backup are lost, with their memberships. If the current permissions are
themselves what was damaged, use an earlier records file and review the difference by hand.

### Restoring (the service stays closed until the data is reconciled)

Every restore needs approval. The rule is: **close, save records, restore, reconcile, check, and only
then reopen.** If any step fails or is unclear, leave the service closed. The local editor keeps
working while it is closed, and edits stay in each browser.

**1. Close**

1. In `wrangler.toml`, set `MAINTENANCE = "on"` under `[env.production.vars]` (`[vars]` for staging),
   commit, and deploy. Every API route except `/api/env` then answers 503 without reading the
   database. Any value other than `off`, `false`, `0`, or empty closes it, so a typo does not open it.
2. On every hostname, check that `/api/env` reports `"maintenance":true` and `/api/me` answers 503.
3. **Close the other deployments.** `MAINTENANCE` is fixed in each deployment when it is made. Every
   other deployment that reaches this database stays open on its own URL, including the one that was
   live until step 1. Delete them, or limit Cloudflare Access to the operator while the service is
   closed; approved testers can otherwise pass Access and use them. See "Historical deployments".
   If that is not done, do not restore in place: use a new database.
4. Wait two minutes for requests in progress.

Production has this switch only after the accounts release. Until then, close production by putting
its hostnames behind Cloudflare Access.

**2. Save the current state**

1. `node scripts/backup.mjs records production`, then `verify` the file. Do not continue without it.
2. `node scripts/backup.mjs create production routine`, if the database can still be read.

**3a. Restore into a new database (preferred)**

The damaged database stays as it is, and nothing uses the new one until step 4.

1. `node scripts/backup.mjs prepare-restore <backup> <records> <new folder>`. It verifies the backup,
   brings it to the current schema, reconciles it, and writes `restore.sql` and the campaign files.
2. `npx wrangler d1 create <new name>`, then
   `npx wrangler d1 execute <new name> --remote --file <new folder>/restore.sql`.
   Do not import a raw D1 export: it creates `maps` before `users`, which failed in local tests.
3. `node scripts/backup.mjs check-restored production <new folder> <new name>`. If it lists missing
   campaign files, put each one back under its key from `objects.json` and check again:
   `npx wrangler r2 object put "galaxy-map-saves/<key with % as %25>" --remote --file <new folder>/<file>`.
   `--accept-missing-files` is for files that were already missing when the backup was made.

**3b. Restore in place with Time Travel (up to 30 days)**

1. `npx wrangler d1 time-travel restore galaxy-map-saves --env production --timestamp <time>`, or
   `--bookmark <bookmark>` if one was noted. This overwrites the live database, including
   `deletion_log`. Keep the bookmark it prints; it can undo the restore. Deleted accounts and
   campaigns are now in the live database, which is why the service must be closed.
2. `npx wrangler d1 migrations list galaxy-map-saves --remote --env production`; apply any listed.
3. `node scripts/backup.mjs reapply-deletions production <records> <new folder> <time restored to>`,
   read `reapply.sql`, then run
   `npx wrangler d1 execute galaxy-map-saves --remote --env production --file <new folder>/reapply.sql`.
4. `node scripts/backup.mjs check-restored production <new folder>`. Time Travel does not cover R2:
   take any campaign file it reports as missing from a backup.

**4. Check, then reopen**

1. `check-restored` compares every table and campaign file with the prepared copy and fails on any
   difference. Its last result before reopening must be a pass.
2. After 3a, set the new `database_id` in `wrangler.toml`, with `MAINTENANCE` still `"on"`, and
   deploy. Repeat the checks from "Close".
3. Review what the commands listed: hidden campaigns, memberships left out, and unexplained items.
4. After approval, set `MAINTENANCE = "off"`, commit, and deploy. Check that an old browser session is
   signed out, that sign-in works, and that a few campaigns open with the right roles.
5. Run `cleanup` on the prepared folder, and make a new routine backup. Retire a damaged database only
   after a separate approval. Until then its deleted-data copies still exist.

Never delete an R2 object that `maps.r2_key` or `map_revisions` still references.

`node scripts/restore-drill.mjs` runs both procedures on disposable databases and a disposable bucket
with made-up data, and deletes them afterwards. It uses a few hundred operations, within the
included allowances. Run it after changing the schema or the backup scripts.

### Unencrypted restore files

`restore.sql`, `reapply.sql`, `expected.json`, and the `objects` folder are readable user data.

- Prepare a restore only on a computer with full-disk encryption. On an SSD, a deleted file can be
  recoverable, and overwriting it is not reliable; disk encryption is the actual protection.
- Use a new folder on the internal disk. The script refuses repositories and OneDrive folders. Also
  avoid other synced folders, network drives, USB sticks, and folders covered by File History or
  another backup program. Do not open the files in an online editor, or send them to anyone.
- Finish the restore in one session, then run `node scripts/backup.mjs cleanup <folder>`. It deletes
  only working folders this script made, without the recycle bin. `status` keeps listing a folder
  until it is gone, including a database export left in the temporary folder by an interrupted run.
- The script turns off Wrangler's debug log for its own commands. Wrangler commands run by hand
  still write queries and results to `%APPDATA%\xdg.config\.wrangler\logs`. Set
  `WRANGLER_WRITE_LOGS=false` before a manual restore step. Clear old logs from that folder only if
  no record of the work is needed. Wrangler deletes them after 30 days, so copy any that must be kept.
- Clear `GMM_BACKUP_PASSPHRASE` if it was set, and close the terminal.

### Operator responsibilities

- Run `status` at least monthly. Delete expired backups and records by hand, with every other copy.
- Save `records` with each routine backup.
- Keep the passphrase in a password manager, and test it by running `verify` in a new terminal.
- Run `verify` after moving a backup and before relying on it.
- Keep a second encrypted copy somewhere else if losing this computer would matter, and expire
  it on the same date.
- Turn on full-disk encryption on any computer that prepares a restore or holds an unencrypted copy.
- Private notes in the backup folder are not backups and have no expiry date here; review them by hand.
- Older backups:
  - [x] Encrypt all three, and run `verify` on each encrypted copy in a new terminal (27 December
        2026). The staging copy reports one missing campaign file. That is expected: the placeholder
        row `staging-marker` has the storage key `none` and never had a file.
  - [x] Make a second encrypted copy of each in another place, and run `verify` on it there.
        The owner independently verified those second encrypted copies on 28 December 2026.
  - [ ] Review whether any backup, log, or note must be kept longer, before anything is deleted.
  - [ ] Remove the unencrypted originals, only after the owner confirms both steps above. Keep the
        private notes and the four staging verification files (`time-travel.txt`, `state-*.json`).
  - [ ] Delete the encrypted copies when they expire, if the review allows it: production 19 January
        2027, staging 26 January 2027.
- On public launch day, record the date with `launch`. 90 days later, review the unclaimed legacy
  campaigns; deleting any of them needs a separate approval.
- 90 days after the pre-launch backup, review whether it is still needed. If it is kept beyond 120
  days, the deletion log no longer reaches back to it, and a restore needs manual review.
- Before each migration, note a bookmark from
  `npx wrangler d1 time-travel info <database> --json`. It is more exact than a time.
- Check the Time Travel window again after any change of Cloudflare plan.
- Delete or restrict older deployments, so that closing the service closes all of it. Repeat this
  each time the service is closed: the deployment that was live until then stays open on its own URL.
- After a restore, tell campaign owners what point it went back to and that invite links must be
  made again. Campaigns and accounts newer than that point are lost.
- Act on deletion requests that arrive while the service is closed, before reopening.

## Campaign revision storage

Each save writes a new immutable R2 object; `maps.r2_key` names the active one. `map_revisions`
keeps the newest 5 revisions per map plus the last revision of each UTC day for 7 days.
Older objects are queued in `r2_gc` and deleted after saves only when no `maps` or
`map_revisions` row references them. Uploads whose commit outcome is unknown stay queued for
15 minutes before the same check applies.

The campaign owner can restore an earlier stored revision from Maps → Restore earlier save.
The restore writes that revision's JSON as a **new** revision; membership, roles and invite
links stay as they are now. Operator restore remains available: download the object (`r2_key`
from `map_revisions`) and save it through the app as the current campaign.

Campaign files remain version 1 JSON. Import and export keep unknown extension fields.
Create and save validate that JSON, then store the original body. Membership, roles and
ownership come from D1, never from fields inside the campaign file. Play seats with
malformed values are dropped on import; they do not grant access.

## Limits and abuse prevention

Fixed limits live in `functions/_shared/limits.ts`: 8 MiB per campaign, 25 campaigns and
100 MiB of active campaigns per account. Request bodies are rejected as soon as they exceed the
limit. Campaigns that predate the limit can be given a fixed allowance (max 32 MiB):

```sql
UPDATE maps SET size_limit_bytes = <bytes> WHERE id = '<map id>';
```

Rate limits are fixed-window counters in D1 (`rate_limits`), keyed by account or a hashed
client IP. Stale counters are purged automatically.

Authenticated campaign reads are limited in each Worker isolate to 300 requests per
account per minute (`functions/_shared/readLimit.ts`). That budget covers normal 4-second
polls, several tabs, and reconnect bursts, and it avoids a D1 write on every poll. A 429
includes `Retry-After`; the client backs off and shows a retry hint. Isolate limits are
not a global quota. If monitoring shows sustained read abuse on either
`galaxymapmaker.com` or `galaxy-map-maker.pages.dev`, add a Cloudflare rate-limiting rule
for `/api/maps*` on both hosts. Do not rely on a production hostname denylist alone.

Earlier local or pre-cap measurements above 23 MB are not current cloud-save limits.
Cloud create and save reject campaign JSON over 8 MiB, or over the request envelope of
that limit plus 64 KiB. A legacy map may receive `size_limit_bytes` up to 32 MiB.
Gameplay actions are capped at 64 KiB. Local import is not the cloud request limit.

## Security headers

`public/_headers` sets the CSP and browser hardening headers for static assets (the CSP allows
Google Identity Services; fonts are served from `/fonts`). `functions/api/_middleware.ts` sets `no-store` and
hardening headers on every API response and rejects cross-site state-changing requests.
Preview hosts are served with `X-Robots-Tag: noindex`.

## External configuration (dashboard)

- **Pages project `galaxy-map-maker`**: custom domain `galaxymapmaker.com` (DNS managed by
  Cloudflare; do not change). Production branch `main`. Preview branch control (Settings >
  Builds > Branch control): "Custom branches" with `test/*` under "Include preview branches".
  With an empty include list, pushes create preview deployments that stay queued and never build.
- **Preview access**: Cloudflare Access protects preview deployments, including
  `staging.galaxy-map-maker.pages.dev`. The intended policy is an email Allow list for
  approved testers with one-time PIN. Application Google sign-in remains required for
  accounts and campaign permissions. Production custom domain and
  `galaxy-map-maker.pages.dev` stay outside that preview Access application.
- **Automatic production deployments**: disable Git-triggered production deploys in the
  Pages dashboard. Production releases are manual and need approval.
- **Access service tokens for smoke tests**: create a token only after approval, attach a
  Service Auth policy to the preview Access application, and store the client id and secret
  outside the repository.
- **Google OAuth client**: see "Google sign-in" below.

## Google sign-in

The browser loads Google Identity Services only after the visitor chooses to sign in to an
existing account or passes the eligibility questions for a new one. It then shows Google's button, and posts the resulting ID token to `/api/auth/google`. The server verifies it with
`jose` (Google's keys, issuer, audience, expiry, nonce, verified email), maps the Google `sub`
to `users.id`, and issues an opaque session cookie (`__Host-gmm_session`; only its SHA-256 is
stored in `sessions`). Sessions expire after 14 idle days or 30 days, rotate daily, and are
checked on every API request. No client secret, signing key or other secret is used.

Google Cloud Console > APIs & Services > Credentials > OAuth 2.0 Client ID (Web application):

- Authorised JavaScript origins: `https://galaxymapmaker.com`,
  `https://galaxy-map-maker.pages.dev`, `https://staging.galaxy-map-maker.pages.dev`,
  `http://localhost:8788`, `http://localhost:5173`. Google does not accept wildcards or
  `127.0.0.1`; open local dev at `localhost`. Add another preview origin only after that
  hostname is independently verified.
- Authorised redirect URIs: none (popup mode).
- OAuth consent screen: scopes `openid`, `email`, `profile` only. While the app is in
  "Testing", add each tester as a test user.
- The client secret is not used; do not store it anywhere.

Variables (all public, set in `wrangler.toml`):

| Variable | Value | Notes |
|---|---|---|
| `GOOGLE_CLIENT_ID` | the OAuth client id | Same client for all environments. Missing → sign-in shows "unavailable"; the app stays usable locally. |
| `PUBLIC_REGISTRATION` | unset | Only `"true"` opens registration. Otherwise new accounts need a `beta_testers` row. |
| `ELIGIBILITY_MIN_AGE` | `18` | Minimum self-reported age for a cloud account. Accepts 13 to 120. |
| `ELIGIBLE_COUNTRIES` | `US` | Comma-separated ISO 3166-1 alpha-2 codes, for example `US,CA`. |
| `MAINTENANCE` | `off` | Anything else closes the API; see "Restoring". |
| `GMM_DEPLOYMENT` | `staging` or `production` | Returned by `GET /api/env`. Does not name databases or buckets. Hostname or a static bundle alone is not enough to treat a target as staging. |

Approve a tester (staging shown; production needs `--env production` and approval):

```bash
npx wrangler d1 execute galaxy-map-saves-staging --remote --command \
  "INSERT INTO beta_testers (email, added_at) VALUES ('person@example.com', datetime('now'))"
```

Removing a `beta_testers` row prevents new sign-ups only. To lock out an existing account:
`UPDATE users SET status = 'disabled' WHERE id = '<user id>'` (its sessions stop working
immediately) and optionally `DELETE FROM sessions WHERE user_id = '<user id>'`.

### Registration eligibility

Initial policy: cloud accounts are for people aged 18 or over who live in one of the 50 United
States or Washington, D.C. US territories are not eligible in the initial release.
The local editor needs no account and asks nothing. Eligibility is separate from the tester
list: a new account needs both. `PUBLIC_REGISTRATION` stays unset through the invite-only beta
and until unrestricted registration is approved separately.

This is self-reported. It does not verify age, identity, or residence, and it is not a claim
that the site complies with any particular law.

How it is enforced:

- **New accounts.** `POST /api/auth/eligibility` takes `{ age, country }` and evaluates them on
  the server. A pass creates a random single-use token, valid for 30 minutes, in the HttpOnly
  cookie `__Host-gmm_eligibility`; D1 `registration_eligibility` holds only its hash.
  `/api/auth/google` will not insert a new `users` row without an unexpired token that meets the
  current policy (`eligibility_required`). The insert reads the token row and the same transaction
  deletes it, so calling the API directly or reusing a token does not create an account.
- **Refusals.** The reply does not say which answer failed. Nothing is stored in D1 except the
  usual rate-limit counter. The cookie `__Host-gmm_eligibility_hold` blocks another attempt from
  that browser for 24 hours. Someone who mistyped must wait or clear the site's cookies.
- **Existing accounts.** `POST /api/account/eligibility` asks the same questions once. Until it
  passes, cloud writes return `eligibility_required`. Sign-in, reading, galaxy and account
  export, ownership transfer, leaving, deleting an owned campaign, and account deletion stay open.
- **Stored on the account.** `users.eligibility_policy` (for example `18:US`) and
  `users.eligibility_confirmed_at`. The age is never stored. With one eligible country, the policy
  implies the country given.

Cloudflare country check: Pages Functions already receive `request.cf.country` on every plan, so
this adds no service or cost. A new registration is refused (`location_unavailable`) when that
country is known and not eligible, including Tor (`T1`). An unknown country (missing or `XX`)
falls back to the self-reported answer. It is not applied to existing accounts and is not stored.
Cloudflare describes IP location as an estimate and advises against using it as the only signal.
A VPN defeats it, and an eligible resident who is abroad cannot register until they return.

Changing the policy: edit both variables under `[vars]` and `[env.production.vars]`, update the
privacy and terms pages, bump `CURRENT_TERMS_VERSION`, and redeploy. A missing or malformed value
falls back to 18 and US. Lowering the age or adding countries keeps earlier confirmations;
raising the age or removing a country asks affected accounts again. US territories have their own
codes (`PR`, `GU`, `VI`, `AS`, `MP`, `UM`) in both the country list and Cloudflare's data, and are
not covered by `US`. The form notes that territories are listed separately. A territory resident
who picks "United States" anyway is stopped only when Cloudflare reports the territory's code.

### Campaigns saved before accounts

Maps created before migration 0006 have no `owner_user_id`. They are kept but hidden; their
old guest ids and invite links grant nothing. An operator assigns one to an account only after
confirming ownership with the person (guest ids and emails were never authenticated):

```bash
node scripts/recover-legacy-map.mjs staging <map id> <user id>          # dry run
node scripts/recover-legacy-map.mjs staging <map id> <user id> --apply
```

Recovery sets `owner_user_id` and a campaign-specific `owner_player_id`. It does not change
`owner_email`, membership rows, or `size_limit_bytes`. Legacy faction seats that still hold
emails or guest ids are left as they are; the owner reseats them with current player ids.
Unclaimed maps are kept for 90 days after public launch, then reviewed by the operator.
Nothing deletes them automatically.

The default cloud save limit stays 8 MiB. One recovered production campaign is 23,211,903 bytes
(about 22.1 MiB). After recovery it can be opened, but a save is refused until that map alone
receives an operator allowance of at least its current size and at most 32 MiB:

```sql
UPDATE maps SET size_limit_bytes = 23211903 WHERE id = '<that map id>';
```

Do not raise `MAX_CAMPAIGN_BYTES` for this. Other maps, including other recovered maps, stay on
the 8 MiB create and save limit unless they receive their own allowance. A disposable staging
rehearsal on 28 December 2026 confirmed that path: recovery, a refused save without the
allowance, a successful save with the allowance, and a continued 8 MiB refusal for an ordinary
map and for creating a new map from the oversized campaign.

The user id is shown in the account dialog. Local campaigns in a browser are never uploaded
automatically; signed-in users choose which ones to upload.

### Shared galaxies

Roles (enforced by the API; see `PERMISSIONS` in `functions/_shared/mapsDb.ts`):

| Role | Can |
|---|---|
| Owner (`maps.owner_user_id`) | everything, incl. invites, roles, removal, transfer, deletion |
| Game master (`gm`) | edit the galaxy and run the campaign at any time (whole-campaign saves) |
| Player (`player`) | send gameplay actions only; never saves whole campaigns |
| Spectator (`viewer`) | read only |

Each member has a campaign-specific `player_id`; faction seats, turn order and display names in
the campaign JSON use it, so account ids never reach other members. Invite links grant player or
spectator (never game master), expire after 1, 7 or 30 days, and can be revoked; creating a new
link revokes the old one. Joining is one statement that checks the link and the ban list, so a
join racing a removal cannot undo it, and rejoining never changes an existing member's role.

Removing a player deletes their `map_access` row and adds a `map_blocks` row, so the link no
longer lets them rejoin (`removed_by_owner`) until the owner chooses "Allow back". A player who
leaves on their own is not blocked. The owner cannot leave; they transfer ownership to a member
first and stay on as game master. Rate limits live in `RATE_LIMITS` in
`functions/_shared/limits.ts`.

### Gameplay actions

Players change a campaign only through `POST /api/maps/:id/actions` with
`{actionId, baseRevision, action: {type, args}}`. The accepted actions and their argument
schemas are `PLAY_ACTION_ARGS` in `src/lib/playActions.ts`; anything else is rejected (400).
The server loads the committed campaign, checks role, play phase, round break and the active
faction seat, then replays the action through the same store code the browser uses
(`src/store/playRunner.ts`), so movement allowances, resources, ownership and stacking rules
are identical. A rule rejection returns 422 with the store's message; a stale `baseRevision`
returns 409. The result is committed atomically together with a `map_actions` row, so a
retried `actionId` returns the original revision instead of applying twice, and a member
removed mid-action is refused at commit. `startNextRound` is reserved to the owner and game
masters. Unassigned factions may be played only by the Owner and Game Masters unless the
campaign setting `play.unassignedFactionControl` is `"anyPlayer"`. `preparePlanet` follows
the same turn gate; spectators cannot open an unprepared planet.

The browser applies an action locally for immediate feedback, queues it (per account in
`localStorage`), sends the queue in order and then adopts the server's campaign. A rule
rejection discards that action and any later queued actions, reloads the galaxy and shows why.
A revision conflict holds the queued actions so the player can retry or discard them.
`map_actions` rows are deleted after 7 days.

### Browser cache and cloud sync

Each account caches its galaxies under its own browser key; switching accounts reloads the
page, and the server rejects requests whose `X-Account-Id` no longer matches the session.
Sync stays paused until the cloud list has loaded and while the session is invalid.
For each cloud galaxy the browser remembers the last synced revision and whether it has
unsent edits. On load:

- unsent edits with the cloud unchanged are kept and uploaded;
- unsent edits with a newer cloud revision: the cloud version loads and the edits are kept as a
  local "(unsynced copy)" galaxy; copies of another owner's galaxy stay in this browser and
  are never uploaded automatically;
- galaxies the account can no longer open are removed from the cache; owned edits are kept
  as a local copy, never uploaded to the old galaxy;
- the starter galaxy of a new account is uploaded only after it is edited.

A save rejected as a revision conflict also keeps the local edits as a copy before reloading.
Saves run one at a time, are retried with backoff after network errors, and carry an
`X-Save-Id` so a retry of a save that already committed is recognised instead of reported as a
conflict. The open galaxy is polled every 2 s while the tab is visible, and not at all while it is
hidden. The poll asks `/api/maps/:id/live` first: an unchanged roster and revision are
answered 304 from D1, a roster or role change returns without the campaign, and a new
revision returns play state so seats and turns update before the full galaxy downloads.
Campaign downloads may take up to 60 s.

### Verifying an environment

```bash
node scripts/smoke-cloud.mjs local   http://127.0.0.1:8788
node scripts/smoke-cloud.mjs staging https://staging.galaxy-map-maker.pages.dev
```

The script refuses production, `test-hardening`, and any host that is not the allowlisted
target. It then checks `GET /api/env` for `staging` and, on remote staging, verifies the
staging D1 database and R2 bucket before creating fixtures. It records the local commit
under test. Staging requests need a Cloudflare Access service token in
`CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`. Keep those values outside the
repository. The minimum Access setup is a Service Auth policy for the staging preview
application, limited to that hostname. Do not disable Access, and do not add a public
bypass for `/api`. If the token is unavailable, local tests can still run; staging smoke
stays blocked.

The script creates two temporary accounts and sessions in the target D1, checks headers,
sign-in endpoints, sessions, access control, saving, conflicts and R2 objects, then deletes its
fixtures. Real Google sign-in must still be tried in a browser.

### Privacy, terms, and account deletion

Cloud writes require a current eligibility confirmation (see "Registration
eligibility") and the current draft terms version (`CURRENT_TERMS_VERSION` in
`functions/_shared/terms.ts`). That includes create, save, gameplay actions, join,
restore, invites, and membership changes. Ownership transfer is exempt so an
account that is leaving can hand over a shared campaign. Acceptance is stored
on `users.terms_version` and `users.terms_accepted_at`. Users who have not accepted
the current draft can still open the legal pages, sign out, export account data,
read campaigns they can already access, leave a campaign, delete a campaign they
own, and delete their account. Signed-in users can export account metadata from
`GET /api/account/export`, review owned campaigns from `GET /api/account/deletion-preview`,
and delete the account with `POST /api/account/delete` when `users.last_login_at`
is within the last 15 minutes. That timestamp is set when this application last
accepted a verified Google ID token for the account, at Google sign-in or at
`POST /api/account/reauth`. It is not Google's `auth_time` claim, and the server
does not require Google to prompt again for a password or second factor.
Reauth verifies the ID token signature, issuer, audience, expiry, nonce, and
verified email, then requires the token `sub` to match the current session. A
different Google account is rejected and the session is left unchanged. The
login nonce is bound to an HttpOnly cookie and cleared after the attempt. The
server does not keep a consumed-nonce ledger; replay protection depends on that
cookie clear and on token expiry. Transferring a shared campaign
and exporting data are optional. Deletion removes campaigns the account still
owns, including shared campaigns, and other members lose cloud access to those
campaigns. The delete request must include the reviewed campaign list; if
ownership or membership of those campaigns changed, the server returns
`ownership_changed` and the user must review the updated list. Campaign bans are stored in `map_blocks` and in `account_bans` as a
SHA-256 hash of the Google subject so recreating an account cannot bypass a removal.
Join checks still accept a legacy plaintext subject so existing staging bans keep
working. Account deletion rewrites any remaining plaintext ban for that subject
to the hash, keeps the owner's `map_blocks` row under that hash, and does not
return the hash to the owner. The owner can still review and lift the ban by
campaign player id. Deleting a campaign removes both `map_blocks` and
`account_bans` for that map.

Fonts are served from `/fonts` under the SIL Open Font License. Google Identity
Services remains the only third-party script. Migration `0010_privacy.sql` adds
`account_bans`. Migration `0011_ban_lifecycle.sql` lets `map_blocks` survive account
deletion. Migration `0012_eligibility.sql` adds the eligibility columns and
`registration_eligibility`. Migration `0013_deletion_log.sql` adds `deletion_log`. Apply pending migrations to staging before deploying code that depends on
them. Production application still needs approval.

### Built-in assets

| Asset | Provenance | Licence / action |
|---|---|---|
| `public/favicon.svg` | Original Galaxy Map Maker mark created for this project | Original work; no third-party licence |
| `public/fonts/Orbitron-Variable.ttf` | Display face | SIL Open Font License 1.1. Copyright 2018 The Orbitron Project Authors (https://github.com/theleagueof/orbitron), with Reserved Font Name “Orbitron”. Full licence: `public/fonts/Orbitron-OFL.txt`. The font file is unmodified and keeps that name |
| `public/fonts/Exo2-Variable.ttf` | Body face | SIL Open Font License 1.1. Copyright 2013 The Exo 2 Project Authors (https://github.com/googlefonts/Exo-2.0). No reserved font name is declared. Full licence: `public/fonts/Exo2-OFL.txt` |
| `public/models/districts/bastion.glb`, `docks.glb`, `manufactorum.glb`, `spire.glb` | District markers on the strategic map. Blender glTF 2.0 export (Khronos glTF Blender I/O v5.0.21). No embedded textures or licence text | Created independently for Galaxy Map Maker. The operator holds written permission for commercial use, modification, and distribution. Attribution is not required. The creator’s name is kept outside this repository |
| Inline SVG stars, planets, fleets, and UI icons | Drawn in this repository | Original work |
| `public/station-mazes-preview.svg` | Generated catalog preview | Not used by the shipped UI |

Internal campaign identifiers such as `manufactorum`, `underhive`, and `hive`
are unchanged so legacy exports still load.

### Data inventory (application)

| Data | Purpose | Location | Access | Retention | Deletion |
|---|---|---|---|---|---|
| Google `sub`, email, display name | Sign-in and tester approval | D1 `users` | Server; email shown to the signed-in user | Until account deletion | Account deletion |
| Eligibility policy met and time | Account eligibility | D1 `users` | Server; included in the account export | Until account deletion | Account deletion |
| Eligibility token hash | Single-use proof for a new account | D1 `registration_eligibility`; browser cookie | HttpOnly cookie; hash in D1 | 30 minutes | Account creation, a later ineligible answer, or purge on later sign-in |
| Eligibility hold cookie | Stop repeated answers | Browser cookie | HttpOnly; holds no answers | 24 hours | Expiry |
| Internal account id | Ownership and support | D1; shown in the account dialog | Signed-in user; never sent to other members | Until account deletion | Account deletion |
| Session cookie / hashed token | Stay signed in | Browser cookie; D1 `sessions` | HttpOnly cookie; hash in D1 | 14 idle days or 30 days | Sign-out, expiry purge on later sign-in, account deletion |
| Login nonce cookie | Google sign-in CSRF check | Browser cookie | HttpOnly, 10 minutes | 10 minutes | Cleared after sign-in |
| Campaign JSON and revisions | Save and restore galaxies | R2 objects; D1 metadata | Owner and current members | Active map until deleted; newest 5 revisions plus last daily save for 7 days | Owner delete; leftover objects queued in `r2_gc` |
| Membership, player ids, display names | Shared play | D1 `map_access` | Owner sees roster without account ids | While membership lasts | Leave, removal, map delete, account deletion |
| Invite tokens | Join a galaxy | D1 `map_share_links` | Owner API; anyone with the URL can peek | 1, 7, or 30 days | Revoke, replace, map delete. Expired rows are purged on later Google sign-in |
| Campaign bans | Stop removed players rejoining | D1 `map_blocks`, `account_bans` | Server; owner sees campaign player id and display name only | Until the owner allows the player back, or the map is deleted | Owner unblock; map delete. After account deletion the ban remains as a hashed subject so the owner can still lift it |
| Tester emails | Closed registration | D1 `beta_testers` | Operator | Until the operator removes the row | Operator SQL |
| Rate-limit counters | Abuse prevention | D1 `rate_limits` | Server | About one day | Automatic purge on later sign-in |
| Browser caches | Local editor and offline copy | `localStorage` keys per workspace | This browser only | Until the user clears site data or chooses to remove the cache | Sign-out cache removal; account deletion |
| Cloudflare request logs | Hosting and security | Cloudflare | Cloudflare account | Cloudflare account settings; not configured in this repo | Cloudflare dashboard |
| Deletion log: internal id and time of deleted accounts and campaigns | Keep a restore from bringing them back | D1 `deletion_log` | Server; operator | 120 days | Purge on later Google sign-in |
| Records files: the deletion log, permissions, bans, account status, and tester emails | Reconcile a restore | Encrypted, outside the repository | Operator | 30 days | Operator deletes them by hand |
| D1 Time Travel | Disaster recovery | Cloudflare | Operator | 30 days | Automatic |
| Operator backups | Disaster recovery | Encrypted, outside the repository | Operator | Routine 30 days; pre-launch 90 days, then review | Operator deletes them by hand |

Create and save validate campaign JSON, then store the original body. Gameplay
actions still parse the stored campaign so the server can replay the move.

### Cookies and third parties

Essential cookies: `__Host-gmm_session`, `__Host-gmm_login`,
`__Host-gmm_eligibility`, and `__Host-gmm_eligibility_hold`. All are HttpOnly, Secure, SameSite=Strict. Local storage holds the signed-out
workspace, each account cache, sync records, pending actions, an optional
guest display name, and an optional local performance flag. Google Identity
Services loads only when a Google sign-in button is shown and may set Google cookies
under Google's control. The application does not load advertising, analytics,
or Google Fonts. A consent banner is not used for the essential cookies above.
The draft privacy page describes those Google cookies. Launch is intended to
have no advertising, marketing email, or analytics scripts.

### Copyright, complaints, and age

Built-in UI labels already prefer generic names such as Factory and Undercity.
Internal campaign JSON still uses identifiers such as `manufactorum`,
`underhive`, and planet type `hive`. Those identifiers are part of saved
campaign files; renaming them would be a format change and needs approval.
User-entered campaign text is not scanned or rewritten.

Copyright, abuse, and account complaints go to `scottynix@galaxymapmaker.com`
and are described on `/contact`. There is no contact form and no automated
moderation. DMCA designated-agent registration has not been filed and is
deliberately deferred for the controlled invite-only beta. The drafts do not
claim that safe-harbor protection has been obtained.

Cloud accounts are limited to people who report being 18 or over and living in
the 50 United States or Washington, D.C.; see
"Registration eligibility". The local editor does not require an account. The
site does not collect birth dates or addresses. There is no process yet for
handling a report that an account holder is ineligible beyond disabling the
account and deleting it on request.

### Operator procedures (need approval before production use)

- Expired sessions, stale rate-limit rows, expired invite rows, expired eligibility tokens, and
  deletion-log rows older than 120 days are purged on later Google sign-in.
- Unused expired invite rows are purged by that same sign-in cleanup.
- Legacy maps with no `owner_user_id` stay hidden until recovery. They are reviewed 90 days
  after public launch and never deleted automatically. Production currently has 78 such maps.
- R2 cleanup deletes only objects no longer referenced by `maps` or
  `map_revisions`.
- Account deletion removes the user, sessions, remaining owned maps, and
  memberships on maps owned by other accounts. Shared owned maps may be
  transferred first; transfer is optional. Remaining shared maps are deleted
  with the account, and other members lose cloud access. Backups and D1 Time
  Travel can retain copies until they expire.
- Do not apply production retention changes, production migrations, or
  production deletion without approval and a fresh backup.

## Outstanding operator decisions

Approved for the drafts, and not yet published on production:

- Independent individual operator based in Washington State.
- Public contact email `scottynix@galaxymapmaker.com`.
- Proposed Washington governing law, subject to consumer protections that cannot be waived.
- Ordinary court proceedings. The drafts do not require arbitration.
- Free, 18+ open beta for residents of the 50 states and Washington, D.C.
- No advertising, marketing email, or analytics scripts at launch.
- Essential-cookie and Google sign-in disclosures, a homepage privacy link,
  a Do Not Track statement, and account-data correction steps.
- Manual moderation and abuse reports through the contact email.
- Draft copyright complaint, counter-notice, and repeat-infringer steps.

Deliberately deferred for the controlled invite-only beta. These are not
immediate technical release blockers:

- LLC formation.
- DMCA designated-agent registration. Do not claim that safe-harbor protection
  has been obtained.

Still outstanding:

- Business licensing determination.
- Legal review of the draft policies, including the eligibility policy and
  states where the age of majority is above 18.
- Review of the December 2026 security incident. Private notes stay outside
  this repository.
- The operator’s legal name, to be supplied separately.
- The mailing address.
- Which privacy, accessibility, and breach-notice duties apply.
- Approval of the draft privacy policy, terms, contact page, and accessibility statement.

Privacy and terms pages stay in draft until the outstanding legal review is
complete. Public registration stays disabled. Production still holds 78 legacy
campaigns and must not be migrated or deleted without approval.

## GitHub CI

`.github/workflows/ci.yml` runs `npm test`, `npm run lint`, `npm run build`, and
`npm audit --omit=dev` on `test/hardening`, `main`, and pull requests into `main`.
After the workflow has run once, make the `check` job a required status on the
Production Protection ruleset. Do not add bypass actors.

## Historical deployments

Every deployment keeps its own URL, `https://<first 8 characters of the id>.galaxy-map-maker.pages.dev`,
with the code, variables, and database it was made with. A later release or `MAINTENANCE` does not
change it. On 27 December 2026, all 31 older staging deployments were deleted, 27 of which still
accepted sign-ins and saves while staging was closed. The `test-hardening` alias went with `5e0921b6`.
These remain:

| Deployments | Database | While the service is closed |
|---|---|---|
| Production `bf822489` (live), `34014b62` | Production | No `MAINTENANCE` support. Signed-in routes already answer 503 because this code has no sign-in, but `/api/share/<token>` still reads the database |
| Staging `f617faa4` (live), commit `767edac` | Staging | Follows `MAINTENANCE` only through a new deployment, after which its own URL stays open |
| Queued previews, one for each push, and the failed `bed26eb8` | Staging | Not built; sampled idle and failed URLs answer 404 |

On 28 December 2026, authenticated checks of the previously deleted vulnerable deployments
`9763a5c4`, `c6c9512c`, `2513734d`, and `de9c4b0e`, and of the retired staging deployment
`407ec849`, returned 404. Those URLs cannot be used as a rollback target.

All of these URLs, including the two production ones, are behind Cloudflare Access. That keeps the
public out, but not approved testers. `galaxymapmaker.com` and `galaxy-map-maker.pages.dev` are public
and always follow the live production deployment.

`wrangler pages deployment list` shows only the newest 25 of each environment. Use the Deployments
page of the Pages project in the Cloudflare dashboard for the complete list. To retire one, record
its id and commit, then run
`npx wrangler pages deployment delete <full id> --project-name galaxy-map-maker` after approval.
`--force` is needed if it still has an alias; it also skips the question. Deleting a deployment does
not change any data.

## Production release (accounts, gameplay actions, migrations 0004–0013)

Every step that touches production requires the owner's explicit approval.
This release opens the accounts build to the public editor and keeps cloud
accounts invite-only. `PUBLIC_REGISTRATION` stays unset. The 78 legacy
production campaigns stay in place.

A disposable copy of the 19 December 2026 production backup was migrated
through `0013` on 28 December 2026. All 78 campaign ids, names, revisions,
storage keys, `owner_email` values, membership rows, and invite-link identity
fields were unchanged. `owner_user_id` stayed null. That rehearsal does not
replace the production migration, which still needs approval and a fresh backup.

1. **Confirm protections.** GitHub `main` ruleset is active. Production auto-deploy is
   disabled. Staging is `https://staging.galaxy-map-maker.pages.dev`. Preview Access is on, and
   the unique production URLs `bf822489` and `34014b62` redirect to the Access sign-in.
   Record the id and commit of every deployment, from the dashboard.
2. **Freeze and back up.** Run `node scripts/backup.mjs create production pre-launch`, then
   `verify` it. It is kept for 90 days and then reviewed. Note a D1 Time Travel bookmark.
3. **Migrate** in order through `0013_deletion_log.sql`:
   `npm run db:migrate:production`, then check
   `SELECT COUNT(*) FROM maps` (unchanged, currently 78), `SELECT COUNT(*) FROM map_revisions` (≥ maps),
   `SELECT COUNT(*) FROM maps WHERE owner_user_id IS NOT NULL` (0),
   and that `owner_email` and `map_members` are unchanged.
   Apply each migration before deploying code that depends on it.
4. **Approve testers**: insert their emails into `beta_testers` (`--env production`).
5. **Merge by pull request** from `test/hardening` into `main` after approval. Do not push
   directly to `main`.
6. **Deploy production manually** from the approved `main` commit. Record the commit and
   Pages deployment id.
7. **Remove Cloudflare Web Analytics** from production. On 27 December 2026,
   `https://galaxymapmaker.com/` loaded `https://static.cloudflareinsights.com/beacon.min.js`.
   Staging did not. The launch drafts say the site loads no analytics script.
   On 28 December 2026 the homepage HTML on both public hosts no longer contained
   that snippet. Confirm the dashboard setting as well; HTML alone is not the
   release check.
   - [ ] In the Cloudflare dashboard, turn off Web Analytics automatic setup for this site.
   - [ ] Confirm the homepage source on galaxymapmaker.com and galaxy-map-maker.pages.dev
         no longer contains `cloudflareinsights.com` or `beacon.min.js`.
   - [ ] Do this before public accounts. Do not change production until the release is approved.
8. **Verify** on galaxymapmaker.com **and** galaxy-map-maker.pages.dev: `/api/me` signed out → 401;
   `/api/env` reports `production`; a tester answers the eligibility questions and signs in; a non-tester gets "limited to approved testers";
   create, reload, share, remove and block a player with two tester accounts; seat the player,
   move a unit and end the turn as that player, and confirm Edit Galaxy is hidden for them;
   static pages and `/api` responses include CSP, HSTS, frame protections, and `no-store` on `/api`.
9. **Retire historical deployments**, only after the new production deployment is verified. Each
   deletion needs approval. See "Historical deployments" for the ids.
   - [ ] Delete production `34014b62` and `bf822489`, and any other production deployment except the
         new one. They ignore `MAINTENANCE` and may not be used for a rollback.
   - [x] Delete the 31 older staging deployments and the `test-hardening` alias (27 December 2026).
   - [ ] Until they are deleted, keep Access on their URLs, and do not restore in place.
   - [ ] Check in the dashboard that only the live deployment of each environment can reach its
         database, and check each deleted URL as in "Deploying", step 5.
   - [ ] After every later release, retire the deployment it replaced once it is not needed for rollback.
10. **Recover legacy maps** only on request, with `scripts/recover-legacy-map.mjs production`.
    If the stored campaign is over 8 MiB, set `size_limit_bytes` on that map only, as described
    under "Campaigns saved before accounts".

These production actions still need a separate manual approval: merging into
`main`, creating the pre-launch backup, applying production migrations, adding
production testers, deploying production, changing production dashboard settings
such as Web Analytics, retiring `bf822489` and `34014b62`, recovering a production
map, setting a production size allowance, and any later opening of
`PUBLIC_REGISTRATION`.

Rollback:

- Code: after this release, roll back only by redeploying a verified accounts commit that uses
  Google session authentication, the current security headers, invite-only registration, and
  eligibility checks. Do not restore `bf822489` or `34014b62`. Those hotfix deployments have no
  accounts, ignore later `MAINTENANCE`, and are not an accounts rollback.
- Do not restore, promote, or redeploy a deployment that trusted guest or Access identity
  headers. The previously deleted vulnerable deployments currently answer 404 and must stay
  deleted.
- If no verified accounts deployment is still live, redeploy the last verified candidate commit
  instead of an older unique URL.
- Keep `PUBLIC_REGISTRATION` unset after any rollback. Code from before `0012` does not enforce
  eligibility, so it is not a permitted rollback target.
- Data: only if data was damaged, follow "Restoring" under "Data retention and backups", using the
  bookmark noted in step 2. Close the service and save the records first. R2 revision objects are immutable and never
  overwritten.
- The migrated schema must stay compatible with the rollback target. Do not roll back across
  `0011` without confirming ban rows still load. Code from before `0013` does not
  record deletions, so note the dates: a later restore cannot rule out deletions made in that period.
