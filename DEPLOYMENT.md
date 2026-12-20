# Deployment

Production is the Cloudflare **Pages** project `galaxy-map-maker` (Direct Upload, not Git-connected).
It serves the static app from `dist/` and the API from `functions/`, with D1 and R2 bindings.

| Environment | URL | D1 (`DB`) | R2 (`MAPS`) |
|---|---|---|---|
| Production (Pages branch `main`) | galaxymapmaker.com, galaxy-map-maker.pages.dev | `galaxy-map-saves` | `galaxy-map-saves` |
| Staging (Pages preview, branch `staging`) | staging.galaxy-map-maker.pages.dev | `galaxy-map-saves-staging` | `galaxy-map-saves-staging` |
| Local (`npm run pages:dev`) | http://127.0.0.1:8788 | local simulation of staging | local simulation of staging |

[`wrangler.toml`](wrangler.toml) is the source of truth for these bindings. Top-level bindings apply to
preview deployments and local dev; `[env.production]` applies only to production.

## Rules

- Deploy only from a clean, committed tree. `scripts/pages-deploy.mjs` refuses otherwise.
- Production deploys and production migrations require the owner's explicit approval.
- Apply a migration to production before merging code that depends on it. Merging to `main` deploys immediately.
- Never push unreviewed work to git `main`. Work happens on `test/*` branches.
- Never set development identity variables or bypasses in any environment.
- Pages "branch" (`--branch main`) selects the Pages production slot; it is unrelated to git branches.

## Commands

```bash
npx wrangler login
npm run deploy:staging          # preview deployment, staging bindings
npm run deploy:production       # production deployment (approval required)
npm run db:migrate:local        # local D1
npm run db:migrate:staging      # remote staging D1
npm run db:migrate:production   # remote production D1 (approval + backup required)
```

## Backups (before any production data change)

```bash
npx wrangler d1 export galaxy-map-saves --remote --env production --output <private dir>/d1.sql
```

R2 objects: list `r2_key` from the D1 export, then for each key
`npx wrangler r2 object get "galaxy-map-saves/<key with % escaped as %25>" --remote --file <private dir>/r2/<id>.json`.
Store backups outside any repository; they contain user content. D1 Time Travel (30 days) is a secondary fallback.

## Campaign revision storage

Each save writes a new immutable R2 object; `maps.r2_key` names the active one and
`map_revisions` lists the newest 5 per map. Older objects are queued in `r2_gc` and deleted
after saves only when no `maps` or `map_revisions` row references them. Uploads whose commit
outcome is unknown stay queued for 15 minutes before the same check applies.

## External configuration (dashboard)

- **Pages project `galaxy-map-maker`**: custom domain `galaxymapmaker.com` (DNS managed by Cloudflare; do not change).
  Connected to GitHub: git `main` builds production, other branches build previews with staging bindings.
  Bindings and compatibility date are managed by `wrangler.toml`.
- **Google OAuth client** (Phase 2): authorized JavaScript origins for production, staging and `http://localhost:5173`.
