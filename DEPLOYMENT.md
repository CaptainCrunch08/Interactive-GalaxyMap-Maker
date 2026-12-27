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

## Backups (before any production data change)

```bash
npx wrangler d1 export galaxy-map-saves --remote --env production --output <private dir>/d1.sql
```

R2 objects: list `r2_key` from the D1 export, then for each key
`npx wrangler r2 object get "galaxy-map-saves/<key with % escaped as %25>" --remote --file <private dir>/r2/<id>.json`.
Store backups outside any repository; they contain user content. D1 Time Travel (30 days) is a secondary fallback.

Restore a D1 backup only with approval. D1 dumps create `maps` before `users`, so prepend
`PRAGMA foreign_keys=OFF;` to the export, then
`npx wrangler d1 execute galaxy-map-saves --remote --env production --file <private dir>/d1.sql`
after confirming the export. Restore R2 by putting each saved object back under its original key.
Never delete an object that `maps.r2_key` or `map_revisions` still references.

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
list: a new account needs both, and `PUBLIC_REGISTRATION` stays unset until release is approved.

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

Recovery sets `owner_user_id` and a campaign-specific `owner_player_id`. Legacy faction seats
that still hold emails or guest ids are left as they are; the owner reseats them with current
player ids. Unrecovered maps are kept until a retention policy is approved.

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
conflict. The open galaxy is polled with `If-None-Match` (answered 304 from D1 alone) every 4 s
while the user is active, 20 s after 2 minutes idle, 60 s after 10 minutes, and not at all
while the tab is hidden.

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
`registration_eligibility`. Apply pending migrations to staging before deploying code that depends on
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
| Operator backups | Disaster recovery | Outside the repository | Operator | Needs operator decision | Needs operator decision |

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
Whether Google sign-in cookies need a separate notice is an operator decision
to confirm against the intended audience.

### Copyright, complaints, and age

Built-in UI labels already prefer generic names such as Factory and Undercity.
Internal campaign JSON still uses identifiers such as `manufactorum`,
`underhive`, and planet type `hive`. Those identifiers are part of saved
campaign files; renaming them would be a format change and needs approval.
User-entered campaign text is not scanned or rewritten.

Copyright, abuse, and account complaints go through `/contact`. There is no
contact form and no automated moderation. DMCA designated-agent registration
has not been verified.

Cloud accounts are limited to people who report being 18 or over and living in
the 50 United States or Washington, D.C.; see
"Registration eligibility". The local editor does not require an account. The
site does not collect birth dates or addresses. There is no process yet for
handling a report that an account holder is ineligible beyond disabling the
account and deleting it on request.

### Operator procedures (need approval before production use)

- Expired sessions, stale rate-limit rows, expired invite rows, and expired eligibility tokens are purged on later Google sign-in.
- Unused expired invite rows are purged by that same sign-in cleanup.
- Legacy maps with no `owner_user_id` stay hidden until recovery or an approved
  retention policy. Production currently has 78 such maps.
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

These items are recorded, not decided:

- Operator identity and contact information.
- Backup retention policy.
- Legal review of the eligibility policy, including states where the age of majority is above 18.
- Google sign-in cookie disclosures.
- Final privacy policy and terms.
- Copyright complaint procedures and potential DMCA registration.

Privacy and terms pages stay in draft until those decisions are made. Public
registration stays disabled. Production still holds 78 legacy campaigns and
must not be migrated or deleted without approval.

## GitHub CI

`.github/workflows/ci.yml` runs `npm test`, `npm run lint`, `npm run build`, and
`npm audit --omit=dev` on `test/hardening`, `main`, and pull requests into `main`.
After the workflow has run once, make the `check` job a required status on the
Production Protection ruleset. Do not add bypass actors.

## Historical production deployments

Unique production deployment URLs can remain reachable after a later release.
Some of those historical deployments still lack the candidate CSP and HSTS headers
and may still bind production D1 and R2. Do not delete or rewrite them until an
approved release. During that release, disable or delete historical production
deployments that still serve an older authentication implementation or that still
reach production data. Keep a record of each deployment id and commit first.

## Production release (accounts, gameplay actions, migrations 0004–0012)

Every step that touches production requires the owner's explicit approval.
Public registration stays disabled. The 78 legacy production campaigns stay in place.

1. **Confirm protections.** GitHub `main` ruleset is active. Production auto-deploy is
   disabled. Staging is `https://staging.galaxy-map-maker.pages.dev`. Preview Access is on.
2. **Freeze and back up.** Export D1 and the R2 objects (see Backups) to a private folder.
   Note the time for D1 Time Travel. Record backup retention separately.
3. **Migrate** in order through `0012_eligibility.sql`:
   `npm run db:migrate:production`, then check
   `SELECT COUNT(*) FROM maps` (unchanged, currently 78), `SELECT COUNT(*) FROM map_revisions` (≥ maps),
   `SELECT COUNT(*) FROM maps WHERE owner_user_id IS NOT NULL` (0).
   Apply each migration before deploying code that depends on it.
4. **Approve testers**: insert their emails into `beta_testers` (`--env production`).
5. **Merge by pull request** from `test/hardening` into `main` after approval. Do not push
   directly to `main`.
6. **Deploy production manually** from the approved `main` commit. Record the commit and
   Pages deployment id.
7. **Verify** on galaxymapmaker.com **and** galaxy-map-maker.pages.dev: `/api/me` signed out → 401;
   `/api/env` reports `production`; a tester answers the eligibility questions and signs in; a non-tester gets "limited to approved testers";
   create, reload, share, remove and block a player with two tester accounts; seat the player,
   move a unit and end the turn as that player, and confirm Edit Galaxy is hidden for them;
   static pages and `/api` responses include CSP, HSTS, frame protections, and `no-store` on `/api`.
8. **Retire unsafe historical deployments** only after the new production deployment is verified.
9. **Recover legacy maps** only on request, with `scripts/recover-legacy-map.mjs production`.

Rollback:

- Code: roll back only to a verified deployment that already uses Google session authentication
  and the current security headers. Do not restore a deployment that trusted guest or Access
  identity headers, or that lacks fail-closed session checks.
- If no such production deployment exists, redeploy the last verified candidate commit instead
  of an older unique URL.
- Data: only if data was damaged, restore D1 with
  `npx wrangler d1 time-travel restore galaxy-map-saves --env production --timestamp <step 1 time>`
  or re-import the export. R2 revision objects are immutable and never overwritten.
- The migrated schema must stay compatible with the rollback target. Do not roll back across
  `0011` without confirming ban rows still load. Code from before `0012` runs on the new schema
  but does not enforce eligibility, so keep registration invite-only after such a rollback.
