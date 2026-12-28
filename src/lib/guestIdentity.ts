const GUEST_NAME_KEY = "galaxy-guest-display-name";

/** Account ids (older seats) and campaign player ids. */
const ACCOUNT_ID_RE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{18})$/i;

/** Display name for turn seats, remembered in this browser. */
export function getGuestDisplayName(): string | null {
  try {
    const name = localStorage.getItem(GUEST_NAME_KEY)?.trim();
    return name || null;
  } catch {
    return null;
  }
}

export function setGuestDisplayName(name: string | null): void {
  try {
    const trimmed = name?.trim() ?? "";
    if (!trimmed) localStorage.removeItem(GUEST_NAME_KEY);
    else localStorage.setItem(GUEST_NAME_KEY, trimmed.slice(0, 48));
  } catch {
    // ignore
  }
}

/** Label for a seat identity: display name, else a short neutral placeholder. */
export function formatPlayerLabel(
  identity: string,
  displayName?: string | null,
): string {
  if (displayName?.trim()) return displayName.trim();
  if (/^g_[0-9a-f-]{36}@guest\.local$/i.test(identity)) {
    return `Guest ${identity.slice(2, 10)}`;
  }
  if (ACCOUNT_ID_RE.test(identity)) return `Player ${identity.slice(0, 4)}`;
  return identity;
}
