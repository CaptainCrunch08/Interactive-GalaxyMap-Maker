# Galaxy Map Maker

Interactive sector map for narrative wargame campaigns. Pan and zoom a galaxy view, drill into star systems and planets, and track factions, notes, and battle logs. Signed-in maps sync to Cloudflare (D1 + R2). The browser keeps a local cache. Export/Import JSON remains available as backup.

**Live site:** [galaxymapmaker.com](https://galaxymapmaker.com)

**Staging:** [staging.galaxy-map-maker.pages.dev](https://staging.galaxy-map-maker.pages.dev) (Cloudflare Access, then Google sign-in)

Public registration is closed. New cloud accounts need an approved tester email and self-reported eligibility (18 or over, resident of the 50 United States or Washington, D.C.). The local editor needs no account. Privacy and terms pages are drafts until the operator approves them. The draft contact email is `scottynix@galaxymapmaker.com`.

## Features

- **Accounts** — Google sign-in. The server issues an HttpOnly session cookie. Client identity headers are never trusted.
- **Cloud saves** — galaxy maps stored per account (D1 metadata + R2 JSON blobs)
- **Share-link multiplayer** — copy an invite URL (Maps → Multiplayer). Signed-in players join with a display name. Assign federation turn seats, then play across devices. Autosave uses revision locks.
- **Galaxy view** — pan/zoom (mouse wheel, drag), click a star to open its system
- **System view** — planets on orbital rings; click a planet for details
- **Planet / strategic view** — settlements, armies, and battle logs
- **Fleets** — compose and move fleets between systems along hyperlanes
- **Territory** — faction ownership and influence blobs across the map
- **Hotseat turns (Play mode)** — **Start campaign** in the top bar; only the active faction can move fleets/armies (one move each per turn). **Edit Galaxy** and free editing stay fully unrestricted. Building points: each owned factory on a planet banks **10 BP/turn** on that world; spend **500** at a War Camp for a detachment, **1000** to build a factory next to an owned city, or build ships at a Space Port (**50 BP** escort, other hulls scaled by class)
- **Galactic chronicle** — in-game recorded timelapse of ownership and fleet history with event markers
- **Editor** — **Maps → Edit Galaxy** for factions, galaxy contents (stars, hyperlanes, planets, structures), and upcoming events; Details panel for selection-focused edits
- **Persistence** — cloud autosave (source of truth); `localStorage` as cache; **Save** / Export / Import JSON for backup and sharing

## Keyboard shortcuts

| Key | Action |
|-----|--------|
| `Escape` | Close Edit Galaxy, or go up one level (timeline/planet → system → galaxy) |

## Development

```bash
npm install
npm run dev          # Vite SPA on http://localhost:5173
```

For cloud API locally (second terminal):

```bash
npm run db:migrate:local   # once: apply D1 schema to local DB
npm run pages:dev          # Pages Functions + local D1/R2 on :8788
```

Vite proxies `/api/*` to port `8788`. Open [http://localhost:5173](http://localhost:5173). Google sign-in on localhost needs `http://localhost:5173` and `http://localhost:8788` as authorised JavaScript origins.

```bash
npm test                   # Vitest
npm run lint
npm run build              # production build -> dist/
npm run deploy:staging     # preview deployment with staging D1/R2 (clean tree only)
npm run preview            # vite preview of dist only (no Functions)
```

Production deploys, bindings and external configuration: see [DEPLOYMENT.md](DEPLOYMENT.md).

## API

Auth: Google ID token → session cookie. Unauthenticated requests return `401`. Client identity headers are never trusted.

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/env` | Non-sensitive deployment marker (`staging` or `production`) |
| `GET` | `/api/me` | Signed-in account |
| `GET` | `/api/maps` | List owned + shared map metadata |
| `GET` | `/api/maps/:id` | Full campaign JSON (+ revision, role) |
| `PUT` | `/api/maps/:id` | Revisioned save; turn-gated when Play is active |
| `POST` | `/api/maps` | Create map |
| `DELETE` | `/api/maps/:id` | Delete metadata + R2 objects (owner) |
| `GET` | `/api/maps/:id/members` | Owner + member list |
| `POST` | `/api/maps/:id/members` | Set own display name |
| `PATCH` | `/api/maps/:id/members?player=` | Change a member role (owner) |
| `DELETE` | `/api/maps/:id/members?player=` | Remove and ban a member, or leave |
| `GET` | `/api/maps/:id/share-link` | Current invite link (owner) |
| `POST` | `/api/maps/:id/share-link` | Create / rotate invite link (owner) |
| `GET` | `/api/share/:token` | Public peek (map name + role) |
| `POST` | `/api/share/join` | Join map via token + display name |

Cloud writes require acceptance of the current draft terms version. Sign-out, account export, account deletion, and campaign reads remain available without a new acceptance.

## Campaign JSON format

```json
{
  "version": 1,
  "name": "My Sector",
  "factions": [{ "id": "...", "name": "Solar Concord", "color": "#c9a227" }],
  "systems": [{ "id": "...", "name": "Halcyon Gate", "x": 1800, "y": 1900, "notes": "" }],
  "planets": [{
    "id": "...",
    "systemId": "...",
    "name": "Halcyon",
    "orbitIndex": 0,
    "type": "hive",
    "controllingFactionId": "...",
    "notes": "",
    "battles": [{ "id": "...", "date": "05.07.2026", "summary": "...", "outcome": "..." }]
  }]
}
```

Planet `type` is one of: `hive`, `forge`, `agri`, `death`, `shrine`, `custom`.

## Stack

Vite, React, TypeScript, Tailwind CSS, Zustand, Zod, react-zoom-pan-pinch, Three.js, Cloudflare Pages Functions, D1, R2, Google Identity Services. Staging previews are additionally protected by Cloudflare Access.
