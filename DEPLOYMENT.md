# Deployment

Production is the Cloudflare **Pages** project `galaxy-map-maker`, connected to GitHub.
It serves the static app from `dist/` and the API from `functions/`, with D1 and R2 bindings.

| Environment | URL | D1 (`DB`) | R2 (`MAPS`) |
|---|---|---|---|
| Production (git `main`) | galaxymapmaker.com, galaxy-map-maker.pages.dev | `galaxy-map-saves` | `galaxy-map-saves` |
| Previews (other git branches, manual `staging` deploys) | `<branch>.galaxy-map-maker.pages.dev`, staging.galaxy-map-maker.pages.dev | `galaxy-map-saves-staging` | `galaxy-map-saves-staging` |
| Local (`npm run pages:dev`) | http://127.0.0.1:8788 | local simulation of staging | local simulation of staging |

[`wrangler.toml`](wrangler.toml) is the source of truth for bindings and variables. Top-level
settings apply to previews and local dev; `[env.production]` applies only to production.
Dashboard edits to bindings or variables are overridden by this file.

## Rules

- Merging or pushing to git `main` deploys production immediately. Work on `test/*` branches;
  merging to `main` requires the owner's explicit approval.
- Production migrations require explicit approval and a fresh backup. Apply a migration to
  production before merging code that depends on it.
- Manual deploys (`deploy:staging`) are for development; they refuse a dirty tree.
  `deploy:production` is an emergency path only and needs approval.
- Never set development identity variables or bypasses in any environment.
- Pages "branch" (`--branch main`) selects the Pages production slot; it is unrelated to git branches.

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
- **Preview access**: Settings > General > "Enable access policy" protects all preview
  deployments with Cloudflare Access (free for up to 50 users). Production is not affected.
- **Google OAuth client**: see "Google sign-in" below.

## Google sign-in

The browser loads Google Identity Services only when the sign-in dialog opens, shows Google's
button, and posts the resulting ID token to `/api/auth/google`. The server verifies it with
`jose` (Google's keys, issuer, audience, expiry, nonce, verified email), maps the Google `sub`
to `users.id`, and issues an opaque session cookie (`__Host-gmm_session`; only its SHA-256 is
stored in `sessions`). Sessions expire after 14 idle days or 30 days, rotate daily, and are
checked on every API request. No client secret, signing key or other secret is used.

Google Cloud Console > APIs & Services > Credentials > OAuth 2.0 Client ID (Web application):

- Authorised JavaScript origins: `https://galaxymapmaker.com`,
  `https://galaxy-map-maker.pages.dev`, `https://staging.galaxy-map-maker.pages.dev`,
  `https://test-hardening.galaxy-map-maker.pages.dev` (one per preview branch you test on),
  `http://localhost:8788`, `http://localhost:5173`. Google does not accept wildcards or
  `127.0.0.1`; open local dev at `localhost`.
- Authorised redirect URIs: none (popup mode).
- OAuth consent screen: scopes `openid`, `email`, `profile` only. While the app is in
  "Testing", add each tester as a test user.
- The client secret is not used; do not store it anywhere.

Variables (both public, set in `wrangler.toml`):

| Variable | Value | Notes |
|---|---|---|
| `GOOGLE_CLIENT_ID` | the OAuth client id | Same client for all environments. Missing → sign-in shows "unavailable"; the app stays usable locally. |
| `PUBLIC_REGISTRATION` | unset | Only `"true"` opens registration. Otherwise new accounts need a `beta_testers` row. |

Approve a tester (staging shown; production needs `--env production` and approval):

```bash
npx wrangler d1 execute galaxy-map-saves-staging --remote --command \
  "INSERT INTO beta_testers (email, added_at) VALUES ('person@example.com', datetime('now'))"
```

Removing a `beta_testers` row prevents new sign-ups only. To lock out an existing account:
`UPDATE users SET status = 'disabled' WHERE id = '<user id>'` (its sessions stop working
immediately) and optionally `DELETE FROM sessions WHERE user_id = '<user id>'`.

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
node scripts/smoke-cloud.mjs staging https://test-hardening.galaxy-map-maker.pages.dev
```

The script creates two temporary accounts and sessions in the target D1, checks headers,
sign-in endpoints, sessions, access control, saving, conflicts and R2 objects, then deletes its
fixtures. It refuses production. Real Google sign-in must still be tried in a browser.

### Privacy, terms, and account deletion

Cloud writes require the current terms version (`CURRENT_TERMS_VERSION` in
`functions/_shared/terms.ts`). Acceptance is stored on `users.terms_version` and
`users.terms_accepted_at`. Signed-in users can export account metadata from
`GET /api/account/export` and delete the account with `POST /api/account/delete`
after a sign-in in the last 15 minutes. Shared galaxies must be transferred or
deleted first. Campaign bans are also stored in `account_bans` as a SHA-256 hash
of the Google subject so recreating an account cannot bypass a removal. Join
checks still accept a legacy plaintext subject so existing staging bans keep
working. Account deletion rewrites any remaining plaintext ban for that subject
to the hash.

Fonts are served from `/fonts` under the SIL Open Font License. Google Identity
Services remains the only third-party script. Migration `0010_privacy.sql` adds
`account_bans`. Apply it to staging before deploying code that writes bans.
Production application still needs approval.

### Built-in assets

| Asset | Provenance | Licence / action |
|---|---|---|
| `public/favicon.svg` | Original Galaxy Map Maker mark created for this project | Original work; no third-party licence |
| `public/fonts/Orbitron-Variable.ttf`, `Exo2-Variable.ttf` | Bundled webfonts | SIL Open Font License 1.1; licence texts in `public/fonts/` |
| `public/models/districts/*.glb` | Blender glTF export (`Khronos glTF Blender I/O v5.0.21`); node names HiveSpireMain, Bastion, Manufactorum, SpacePort; added as authored models | No embedded copyright or licence. Operator should confirm authorship or replace before public launch |
| Inline SVG stars, planets, fleets, and UI icons | Drawn in this repository | Original work |
| `public/station-mazes-preview.svg` | Generated catalog preview | Not used by the shipped UI |

Internal campaign identifiers such as `manufactorum`, `underhive`, and `hive`
are unchanged so legacy exports still load.

### Data inventory (application)

| Data | Purpose | Location | Access | Retention | Deletion |
|---|---|---|---|---|---|
| Google `sub`, email, display name | Sign-in and tester approval | D1 `users` | Server; email shown to the signed-in user | Until account deletion | Account deletion |
| Internal account id | Ownership and support | D1; shown in the account dialog | Signed-in user; never sent to other members | Until account deletion | Account deletion |
| Session cookie / hashed token | Stay signed in | Browser cookie; D1 `sessions` | HttpOnly cookie; hash in D1 | 14 idle days or 30 days | Sign-out, expiry purge on later sign-in, account deletion |
| Login nonce cookie | Google sign-in CSRF check | Browser cookie | HttpOnly, 10 minutes | 10 minutes | Cleared after sign-in |
| Campaign JSON and revisions | Save and restore galaxies | R2 objects; D1 metadata | Owner and current members | Active map until deleted; newest 5 revisions plus last daily save for 7 days | Owner delete; leftover objects queued in `r2_gc` |
| Membership, player ids, display names | Shared play | D1 `map_access` | Owner sees roster without account ids | While membership lasts | Leave, removal, map delete, account deletion |
| Invite tokens | Join a galaxy | D1 `map_share_links` | Owner API; anyone with the URL can peek | 1, 7, or 30 days | Revoke, replace, map delete. Expired rows are purged on later Google sign-in |
| Campaign bans | Stop removed players rejoining | D1 `map_blocks`, `account_bans` | Server | Until the owner allows the player back, or the map is deleted | Owner unblock; map delete. `account_bans` survives account deletion as a hashed Google subject |
| Tester emails | Closed registration | D1 `beta_testers` | Operator | Until the operator removes the row | Operator SQL |
| Rate-limit counters | Abuse prevention | D1 `rate_limits` | Server | About one day | Automatic purge on later sign-in |
| Browser caches | Local editor and offline copy | `localStorage` keys per workspace | This browser only | Until the user clears site data or chooses to remove the cache | Sign-out cache removal; account deletion |
| Cloudflare request logs | Hosting and security | Cloudflare | Cloudflare account | Cloudflare account settings; not configured in this repo | Cloudflare dashboard |
| Operator backups | Disaster recovery | Outside the repository | Operator | Needs operator decision | Needs operator decision |

Create and save validate campaign JSON, then store the original body. Gameplay
actions still parse the stored campaign so the server can replay the move.

### Cookies and third parties

Essential cookies: `__Host-gmm_session` and `__Host-gmm_login`. Both are
HttpOnly, Secure, SameSite=Strict. Local storage holds the signed-out
workspace, each account cache, sync records, pending actions, an optional
guest display name, and an optional local performance flag. Google Identity
Services loads only when the sign-in dialog opens and may set Google cookies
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

A minimum age for cloud accounts is still undecided. The local editor does
not require an account. The site does not collect birth dates.

### Operator procedures (need approval before production use)

- Expired sessions, stale rate-limit rows, and expired invite rows are purged on later Google sign-in.
- Unused expired invite rows are purged by that same sign-in cleanup.
- Legacy maps with no `owner_user_id` stay hidden until recovery or an approved
  retention policy. Production currently has 78 such maps.
- R2 cleanup deletes only objects no longer referenced by `maps` or
  `map_revisions`.
- Account deletion removes the user, sessions, unshared owned maps, and
  memberships. Shared owned maps must be transferred or deleted first.
  Backups and D1 Time Travel can retain copies until they expire.
- Do not apply production retention changes, production migrations, or
  production deletion without approval and a fresh backup.

## Outstanding operator decisions

These items are recorded, not decided:

- District GLB asset authorship and licensing.
- Operator identity and contact information.
- Backup retention policy.
- Minimum-age eligibility.
- Google sign-in cookie disclosures.
- Final privacy policy and terms.
- Copyright complaint procedures and potential DMCA registration.

Privacy and terms pages stay in draft until those decisions are made. Public
registration stays disabled. Production still holds 78 legacy campaigns and
must not be migrated or deleted without approval.

## Production release (accounts, gameplay actions, migrations 0004–0010)

Every step that touches production requires the owner's explicit approval.

1. **Freeze and back up.** Export D1 and the R2 objects (see Backups) to a private folder.
   Note the time for D1 Time Travel.
2. **Migrate** (new tables and columns, revision backfill; 0008 rebuilds `map_access`, which
   is still empty in production at this point; 0009 adds `map_actions`; 0010 adds `account_bans`):
   `npm run db:migrate:production`, then check
   `SELECT COUNT(*) FROM maps` (unchanged), `SELECT COUNT(*) FROM map_revisions` (≥ maps),
   `SELECT COUNT(*) FROM maps WHERE owner_user_id IS NOT NULL` (0).
   The currently deployed code keeps working on the migrated schema.
3. **Approve testers**: insert their emails into `beta_testers` (`--env production`).
4. **Deploy**: merge `test/hardening` into `main`; the Git build deploys production.
5. **Verify** on galaxymapmaker.com: `/api/me` signed out → 401; a tester signs in; a
   non-tester gets "limited to approved testers"; create, reload, share, remove and block a
   player with two tester accounts; seat the player, move a unit and end the turn as that
   player, and confirm Edit Galaxy is hidden for them; response headers include the CSP and `no-store` on `/api`.
6. **Recover legacy maps** only on request, with `scripts/recover-legacy-map.mjs production`.

Rollback:

- Code: Pages > Deployments > previous production deployment > "Rollback to this deployment"
  (or revert the merge on `main`). The migrated schema stays compatible with the old code;
  galaxies created under accounts are invisible to it but left intact.
- Data: only if data was damaged, restore D1 with
  `npx wrangler d1 time-travel restore galaxy-map-saves --env production --timestamp <step 1 time>`
  or re-import the export. R2 revision objects are immutable and never overwritten.
