const GUEST_ID_KEY = "galaxy-guest-id";
const GUEST_NAME_KEY = "galaxy-guest-display-name";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function newUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Fallback for older environments.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** Raw UUID stored in localStorage (no email shape). */
export function getOrCreateGuestId(): string {
  try {
    const existing = localStorage.getItem(GUEST_ID_KEY)?.trim().toLowerCase();
    if (existing && UUID_RE.test(existing)) return existing;
  } catch {
    // ignore
  }
  const id = newUuid().toLowerCase();
  try {
    localStorage.setItem(GUEST_ID_KEY, id);
  } catch {
    // ignore
  }
  return id;
}

/** Email-shaped identity used by the API/DB (`g_<uuid>@guest.local`). */
export function guestIdentityEmail(rawId = getOrCreateGuestId()): string {
  return `g_${rawId}@guest.local`;
}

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

export function formatPlayerLabel(
  identity: string,
  displayName?: string | null,
): string {
  if (displayName?.trim()) return displayName.trim();
  if (/^g_[0-9a-f-]{36}@guest\.local$/i.test(identity)) {
    const short = identity.slice(2, 10);
    return `Guest ${short}`;
  }
  return identity;
}
