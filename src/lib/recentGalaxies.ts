const PREFIX = "gmm-recent-galaxies:";

export function recentGalaxyScope(accountId: string | null | undefined): string {
  return accountId?.trim() || "local";
}

export function recentGalaxiesStorageKey(scope: string): string {
  return `${PREFIX}${recentGalaxyScope(scope)}`;
}

export function readRecentGalaxies(scope: string): Record<string, number> {
  try {
    const raw = localStorage.getItem(recentGalaxiesStorageKey(scope));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const next: Record<string, number> = {};
    for (const [id, value] of Object.entries(parsed ?? {})) {
      if (typeof value === "number" && Number.isFinite(value)) next[id] = value;
    }
    return next;
  } catch {
    return {};
  }
}

export function markGalaxyOpened(
  scope: string,
  mapId: string,
  at = Date.now(),
): void {
  if (!mapId) return;
  try {
    const current = readRecentGalaxies(scope);
    current[mapId] = at;
    localStorage.setItem(
      recentGalaxiesStorageKey(scope),
      JSON.stringify(current),
    );
  } catch {
    // Recency is optional; the library can still sort by name or type.
  }
}

export function compareRecentlyOpened(
  aId: string,
  bId: string,
  recent: Record<string, number>,
  mapOrder: string[],
): number {
  const a = recent[aId] ?? 0;
  const b = recent[bId] ?? 0;
  if (a !== b) return b - a;
  return mapOrder.indexOf(bId) - mapOrder.indexOf(aId);
}
