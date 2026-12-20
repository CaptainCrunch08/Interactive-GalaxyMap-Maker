# Interactive-GalaxyMap-Maker

A passion project I used to explore Cursor AI capabilities and how to best work with Cursor AI

Allows for custom or procedural generation of interactive galaxies for long term campaigns. Includes an optional hotseat turn tracker per faction, fleet movements, regiment movements, area control, a timelapse of events, and more.

Interactive sector map for narrative wargame campaigns. Pan and zoom a galaxy view, drill into star systems and planets, and track factions, notes, and battle logs. Maps sync to Cloudflare (D1 + R2) after invite-only login; the browser keeps a local cache. Export/Import JSON remains available as backup.

**Live site:** [galaxymapmaker.com](https://galaxymapmaker.com) (cloud saves temporarily paused; local saves work)

## Features

- **Accounts** — Google sign-in (in development; cloud features are paused until it ships)
- **Cloud saves** — galaxy maps stored per allowlisted email (D1 metadata + R2 JSON blobs)
- **Share-link multiplayer** — copy an invite URL (Maps → Multiplayer); guests join with a display name (no Access required). Assign federation turn seats, then hotseat across devices. Autosave uses revision locks; off-turn editors wait and poll until the active seat saves. Access email invites still work as a parallel path.
- **Galaxy view** — pan/zoom (mouse wheel, drag), click a star to open its system
- **System view** — planets on orbital rings; click a planet for details
- **Planet / strategic view** — settlements, armies, and battle logs
- **Fleets** — compose and move fleets between systems along hyperlanes
- **Territory** — faction ownership and influence blobs across the map
- **Hotseat turns (Play mode)** — **Start campaign** in the top bar; only the active faction can move fleets/armies (one move each per turn). **Edit Galaxy** and free editing stay fully unrestricted. Building points: each owned manufactorum on a planet banks **10 BP/turn** on that world; spend **500** at a War Camp for a detachment, **1000** to build a manufactorum next to an owned city, or build ships at a Space Port (**50 BP** escort, other hulls scaled by class)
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

Vite proxies `/api/*` to port `8788`. Open [http://localhost:5173](http://localhost:5173). Cloud sign-in is temporarily disabled: authenticated `/api` routes return `503` and the app runs on local saves until Google sign-in ships.

```bash
npm run build              # production build -> dist/
npm run deploy:staging     # preview deployment with staging D1/R2 (clean tree only)
npm run preview            # vite preview of dist only (no Functions)
```

Production deploys, bindings and external configuration: see [DEPLOYMENT.md](DEPLOYMENT.md).

## API

Auth: temporarily unavailable — every authenticated route returns `503` (`code: "api_unavailable"`). Client identity headers are never trusted.

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/me` | Identity (`email` / `id`, guest or Access) |
| `GET` | `/api/maps` | List owned + shared map metadata |
| `GET` | `/api/maps/:id` | Full campaign JSON (+ revision, role) |
| `PUT` | `/api/maps/:id` | Revisioned upsert (`If-Match` / `expectedRevision`); turn-gated when Play is active |
| `POST` | `/api/maps` | Create map |
| `DELETE` | `/api/maps/:id` | Delete metadata + R2 object (owner) |
| `GET` | `/api/maps/:id/members` | Owner + member list |
| `POST` | `/api/maps/:id/members` | Invite member by email (owner) |
| `DELETE` | `/api/maps/:id/members?email=` | Remove member / leave |
| `GET` | `/api/maps/:id/share-link` | Current invite link (owner) |
| `POST` | `/api/maps/:id/share-link` | Create / rotate invite link (owner) |
| `GET` | `/api/share/:token` | Public peek (map name + role) |
| `POST` | `/api/share/join` | Join map via token + display name |

## Campaign JSON format

```json
{
  "version": 1,
  "name": "My Sector",
  "factions": [{ "id": "...", "name": "Imperium", "color": "#c9a227" }],
  "systems": [{ "id": "...", "name": "Cadian System", "x": 1800, "y": 1900, "notes": "" }],
  "planets": [{
    "id": "...",
    "systemId": "...",
    "name": "Cadia",
    "orbitIndex": 0,
    "type": "hive",
    "controllingFactionId": "...",
    "notes": "",
    "battles": [{ "id": "...", "date": "999.M41", "summary": "...", "outcome": "..." }]
  }]
}
```

Planet `type` is one of: `hive`, `forge`, `agri`, `death`, `shrine`, `custom`.

## Stack

Vite, React, TypeScript, Tailwind CSS, Zustand, Zod, react-zoom-pan-pinch, Three.js, Cloudflare Pages Functions, D1, R2, Access (Zero Trust).
