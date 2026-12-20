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

## Campaign revision storage

Each save writes a new immutable R2 object; `maps.r2_key` names the active one. `map_revisions`
keeps the newest 5 revisions per map plus the last revision of each UTC day for 7 days.
Older objects are queued in `r2_gc` and deleted after saves only when no `maps` or
`map_revisions` row references them. Uploads whose commit outcome is unknown stay queued for
15 minutes before the same check applies.

Operator restore of an older revision: download its object (`r2_key` from `map_revisions`) and
save it through the app as the current campaign, so it becomes a new revision.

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
Google Identity Services and Google Fonts). `functions/api/_middleware.ts` sets `no-store` and
hardening headers on every API response and rejects cross-site state-changing requests.
Preview hosts are served with `X-Robots-Tag: noindex`.

## External configuration (dashboard)

- **Pages project `galaxy-map-maker`**: custom domain `galaxymapmaker.com` (DNS managed by
  Cloudflare; do not change). Production branch `main`. Preview branch control: limit preview
  builds to `test/*` (Settings > Builds > Branch control).
- **Preview access**: Settings > General > "Enable access policy" protects all preview
  deployments with Cloudflare Access (free for up to 50 users). Production is not affected.
- **Google OAuth client** (Phase 2): see "Google sign-in" below.
