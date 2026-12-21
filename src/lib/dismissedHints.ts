const PREFIX = "gmm-dismissed-hint:";

/** Stable id for the strategic-view Hint panel. */
export const STRATEGIC_HINT_ID = "strategic";

/**
 * Who dismissed a hint. A signed-in campaign player is kept apart from a
 * hotseat faction and from the local editor on this browser.
 */
export function strategicHintPlayerKey(input: {
  cloudPlayerId: string | null;
  mapId: string;
  factionId: string | null;
}): string {
  if (input.cloudPlayerId) return `player:${input.cloudPlayerId}`;
  if (input.factionId) return `faction:${input.mapId}:${input.factionId}`;
  return `local:${input.mapId}`;
}

function storageKey(playerKey: string, hintId: string): string {
  return `${PREFIX}${playerKey}:${hintId}`;
}

export function isHintDismissed(playerKey: string, hintId: string): boolean {
  try {
    return localStorage.getItem(storageKey(playerKey, hintId)) === "1";
  } catch {
    return false;
  }
}

export function dismissHint(playerKey: string, hintId: string): void {
  try {
    localStorage.setItem(storageKey(playerKey, hintId), "1");
  } catch {
    // A full or blocked store still hides the hint for this page view.
  }
}
