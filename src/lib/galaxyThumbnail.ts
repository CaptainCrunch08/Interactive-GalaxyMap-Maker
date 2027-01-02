import type { Campaign } from "../types/campaign";

const CACHE_PREFIX = "gmm-thumb:v2:";
const LEGACY_CACHE_PREFIX = "gmm-thumb:";

export function thumbnailCacheScope(accountId: string | null | undefined): string {
  return accountId?.trim() || "local";
}

export function galaxyThumbnailFingerprint(campaign: Campaign): string {
  const systems = (campaign.systems ?? [])
    .map(
      (system) =>
        `${system.id}:${Math.round(system.x)}:${Math.round(system.y)}:${system.controllingFactionId ?? ""}`,
    )
    .join(",");
  const factions = (campaign.factions ?? [])
    .map((faction) => `${faction.id}:${faction.color}`)
    .join(",");
  return [campaign.name, systems, factions].join("|");
}

export function thumbnailCacheKey(
  scope: string,
  mapId: string,
  fingerprint: string,
): string {
  return `${CACHE_PREFIX}${thumbnailCacheScope(scope)}:${mapId}:${fingerprint}`;
}

function cachePrefixForMap(scope: string, mapId: string): string {
  return `${CACHE_PREFIX}${thumbnailCacheScope(scope)}:${mapId}:`;
}

function pruneLegacyThumbnails(): void {
  try {
    const stale: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      if (
        key &&
        key.startsWith(LEGACY_CACHE_PREFIX) &&
        !key.startsWith(CACHE_PREFIX)
      ) {
        stale.push(key);
      }
    }
    for (const key of stale) sessionStorage.removeItem(key);
  } catch {
    // Legacy cache cleanup is optional.
  }
}

export function readCachedThumbnail(
  scope: string,
  mapId: string,
  fingerprint: string,
): string | null {
  try {
    pruneLegacyThumbnails();
    return sessionStorage.getItem(thumbnailCacheKey(scope, mapId, fingerprint));
  } catch {
    return null;
  }
}

function pruneStaleThumbnails(scope: string, mapId: string, keepKey: string): void {
  try {
    const prefix = cachePrefixForMap(scope, mapId);
    const stale: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      if (key && key.startsWith(prefix) && key !== keepKey) stale.push(key);
    }
    for (const key of stale) sessionStorage.removeItem(key);
  } catch {
    // Cache cleanup is optional.
  }
}

export function writeCachedThumbnail(
  scope: string,
  mapId: string,
  fingerprint: string,
  dataUrl: string,
): void {
  const key = thumbnailCacheKey(scope, mapId, fingerprint);
  try {
    sessionStorage.setItem(key, dataUrl);
    pruneStaleThumbnails(scope, mapId, key);
  } catch {
    // Cache is optional; the thumbnail can be redrawn.
  }
}

/** Draw a lightweight 2D star chart. Does not use WebGL or Three.js. */
export function renderGalaxyThumbnail(
  campaign: Campaign,
  width = 320,
  height = 180,
): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  ctx.fillStyle = "#081018";
  ctx.fillRect(0, 0, width, height);

  const systems = campaign.systems ?? [];
  if (systems.length === 0) {
    ctx.fillStyle = "#6a8296";
    ctx.font = "12px sans-serif";
    ctx.fillText("Empty map", 16, height / 2);
    return canvas.toDataURL("image/png");
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const system of systems) {
    minX = Math.min(minX, system.x);
    minY = Math.min(minY, system.y);
    maxX = Math.max(maxX, system.x);
    maxY = Math.max(maxY, system.y);
  }
  const pad = 18;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
  const ox = (width - spanX * scale) / 2;
  const oy = (height - spanY * scale) / 2;

  const factionColor = new Map(
    (campaign.factions ?? []).map((faction) => [faction.id, faction.color]),
  );

  for (const system of systems) {
    const x = ox + (system.x - minX) * scale;
    const y = oy + (system.y - minY) * scale;
    ctx.beginPath();
    ctx.fillStyle = system.controllingFactionId
      ? (factionColor.get(system.controllingFactionId) ?? "#4fd2ff")
      : "#c8d4de";
    ctx.arc(x, y, Math.max(1.6, Math.min(3.4, 18 / Math.sqrt(systems.length))), 0, Math.PI * 2);
    ctx.fill();
  }

  return canvas.toDataURL("image/png");
}

export function galaxyThumbnailDataUrl(
  scope: string,
  mapId: string,
  campaign: Campaign,
): string {
  const fingerprint = galaxyThumbnailFingerprint(campaign);
  const cached = readCachedThumbnail(scope, mapId, fingerprint);
  if (cached) return cached;
  const drawn = renderGalaxyThumbnail(campaign);
  if (drawn) writeCachedThumbnail(scope, mapId, fingerprint, drawn);
  return drawn;
}
