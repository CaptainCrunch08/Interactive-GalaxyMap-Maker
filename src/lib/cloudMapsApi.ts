import type { Campaign } from "../types/campaign";

export type MapRole = "owner" | "editor" | "viewer";

export type CloudMapMeta = {
  id: string;
  name: string;
  updatedAt: string;
  createdAt: string;
  revision: number;
  role: MapRole;
  ownerId: string;
};

export type CloudMapDetail = CloudMapMeta & {
  campaign: Campaign;
};

export type CloudMapMember = {
  userId: string;
  role: Exclude<MapRole, "owner">;
  createdAt: string;
  displayName?: string | null;
};

export type CloudMapBlock = {
  userId: string;
  displayName: string | null;
  createdAt: string;
};

export type CloudMapMembersResponse = {
  ownerId: string;
  members: CloudMapMember[];
  role: MapRole;
  /** Removed players (owner only). */
  blocked?: CloudMapBlock[];
};

export type CloudAccount = {
  id: string;
  email: string;
  displayName: string | null;
};

export type CloudShareLink = {
  token: string;
  role: Exclude<MapRole, "owner">;
  createdAt: string;
};

export type CloudSharePeek = {
  mapId: string;
  mapName: string;
  role: Exclude<MapRole, "owner">;
};

export type CloudShareJoinResult = {
  mapId: string;
  role: MapRole;
  identity: string;
  displayName: string | null;
};

export class CloudApiError extends Error {
  status: number;
  code?: string;
  revision?: number;
  turnEmail?: string;
  constructor(
    message: string,
    status: number,
    extras?: { code?: string; revision?: number; turnEmail?: string },
  ) {
    super(message);
    this.status = status;
    this.code = extras?.code;
    this.revision = extras?.revision;
    this.turnEmail = extras?.turnEmail;
  }
}

/** The account this page loaded; the server refuses requests from a different session. */
let expectedAccountId: string | null = null;
let accountRequests = new AbortController();

export function setApiAccount(id: string | null): void {
  expectedAccountId = id;
}

/** Cancel every in-flight request (sign-out, account switch). */
export function abortCloudRequests(): void {
  accountRequests.abort();
  accountRequests = new AbortController();
}

/** Fired when the session ends or another tab switches accounts. */
export const AUTH_LOST_EVENT = "gmm:auth-lost";

/** Abort hung /api calls (dead pages:dev used to freeze "Checking session…"). */
const API_TIMEOUT_MS = 8_000;
/** Large campaign uploads need longer than metadata calls. */
const UPLOAD_TIMEOUT_MS = 60_000;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const timeout = AbortSignal.timeout(init?.body ? UPLOAD_TIMEOUT_MS : API_TIMEOUT_MS);
  const signals = [timeout, accountRequests.signal];
  if (init?.signal) signals.push(init.signal);
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      signal: AbortSignal.any(signals),
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(expectedAccountId ? { "X-Account-Id": expectedAccountId } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new TypeError(
        "Cannot reach /api (timed out). Run `npm run pages:dev` on port 8788 alongside Vite.",
      );
    }
    throw err;
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  // Workers SPA deploy can return index.html (200) for missing /api routes.
  const looksLikeHtml =
    text.trimStart().toLowerCase().startsWith("<!doctype") ||
    text.trimStart().toLowerCase().startsWith("<html");
  if (looksLikeHtml || (data == null && text.trim().length > 0 && !res.ok)) {
    throw new CloudApiError(
      looksLikeHtml
        ? "Cloud API unavailable (got a web page instead of JSON). Deploy Pages Functions or run pages:dev locally."
        : `Request failed (${res.status})`,
      looksLikeHtml && res.ok ? 502 : res.status || 502,
      { code: "api_unavailable" },
    );
  }
  if (data == null && text.trim().length > 0) {
    throw new CloudApiError("Cloud API returned invalid JSON", 502, {
      code: "api_unavailable",
    });
  }
  if (!res.ok) {
    const obj =
      data && typeof data === "object" && data !== null
        ? (data as Record<string, unknown>)
        : {};
    const msg =
      typeof obj.error === "string"
        ? obj.error
        : `Request failed (${res.status})`;
    const code = typeof obj.code === "string" ? obj.code : undefined;
    if (expectedAccountId && (code === "signed_out" || code === "account_changed")) {
      window.dispatchEvent(new CustomEvent(AUTH_LOST_EVENT, { detail: code }));
    }
    throw new CloudApiError(msg, res.status, {
      code,
      revision: typeof obj.revision === "number" ? obj.revision : undefined,
      turnEmail: typeof obj.turnEmail === "string" ? obj.turnEmail : undefined,
    });
  }
  return data as T;
}

function normalizeMeta(raw: Partial<CloudMapMeta> & { id: string }): CloudMapMeta {
  return {
    id: raw.id,
    name: raw.name ?? "Untitled Galaxy",
    updatedAt: raw.updatedAt ?? new Date().toISOString(),
    createdAt: raw.createdAt ?? raw.updatedAt ?? new Date().toISOString(),
    revision:
      typeof raw.revision === "number" && raw.revision >= 1 ? raw.revision : 1,
    role:
      raw.role === "editor" || raw.role === "viewer" || raw.role === "owner"
        ? raw.role
        : "owner",
    ownerId: raw.ownerId ?? "",
  };
}

export async function fetchMe(): Promise<CloudAccount> {
  return api("/api/me");
}

/** Begin Google sign-in: returns the public client id and a one-time nonce. */
export async function startSignIn(): Promise<{ clientId: string; nonce: string }> {
  return api("/api/auth/start", { method: "POST" });
}

export async function completeGoogleSignIn(credential: string): Promise<CloudAccount> {
  return api("/api/auth/google", {
    method: "POST",
    body: JSON.stringify({ credential }),
  });
}

export async function signOutOfCloud(everywhere: boolean): Promise<void> {
  await api("/api/auth/logout", {
    method: "POST",
    body: JSON.stringify({ everywhere }),
  });
}

export async function listCloudMaps(): Promise<CloudMapMeta[]> {
  const data = await api<{ maps: CloudMapMeta[] }>("/api/maps");
  return (data.maps ?? []).map((m) => normalizeMeta(m));
}

export async function getCloudMap(id: string): Promise<CloudMapDetail> {
  const data = await api<CloudMapDetail>(
    `/api/maps/${encodeURIComponent(id)}`,
  );
  return {
    ...normalizeMeta(data),
    campaign: data.campaign,
  };
}

export async function createCloudMap(args: {
  id?: string;
  name?: string;
  campaign: Campaign;
}): Promise<CloudMapMeta> {
  const data = await api<CloudMapMeta>("/api/maps", {
    method: "POST",
    body: JSON.stringify(args),
  });
  return normalizeMeta(data);
}

export async function putCloudMap(
  id: string,
  args: {
    name?: string;
    campaign: Campaign;
    expectedRevision: number;
  },
): Promise<CloudMapMeta> {
  const data = await api<CloudMapMeta>(
    `/api/maps/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      headers: { "If-Match": String(args.expectedRevision) },
      body: JSON.stringify({
        name: args.name,
        campaign: args.campaign,
        expectedRevision: args.expectedRevision,
      }),
    },
  );
  return normalizeMeta(data);
}

export async function deleteCloudMap(id: string): Promise<void> {
  await api(`/api/maps/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function listMapMembers(
  mapId: string,
): Promise<CloudMapMembersResponse> {
  return api(`/api/maps/${encodeURIComponent(mapId)}/members`);
}

/** Persist the caller's display name into map membership (and campaign via sync). */
export async function updateMyDisplayName(
  mapId: string,
  displayName: string,
): Promise<CloudMapMembersResponse> {
  return api(`/api/maps/${encodeURIComponent(mapId)}/members`, {
    method: "POST",
    body: JSON.stringify({ displayName }),
  });
}

export async function removeMapMember(
  mapId: string,
  userId: string,
): Promise<void> {
  await api(
    `/api/maps/${encodeURIComponent(mapId)}/members?user=${encodeURIComponent(userId)}`,
    { method: "DELETE" },
  );
}

/** Let a removed player join again through an invite link. */
export async function unblockMapMember(mapId: string, userId: string): Promise<void> {
  await api(
    `/api/maps/${encodeURIComponent(mapId)}/members?unblock=${encodeURIComponent(userId)}`,
    { method: "DELETE" },
  );
}

export async function getShareLink(
  mapId: string,
): Promise<{ link: CloudShareLink | null }> {
  return api(`/api/maps/${encodeURIComponent(mapId)}/share-link`);
}

export async function createShareLink(
  mapId: string,
  role: "editor" | "viewer" = "editor",
): Promise<{ link: CloudShareLink }> {
  return api(`/api/maps/${encodeURIComponent(mapId)}/share-link`, {
    method: "POST",
    body: JSON.stringify({ role }),
  });
}

export async function peekShareLink(token: string): Promise<CloudSharePeek> {
  return api(`/api/share/${encodeURIComponent(token)}`);
}

export async function joinShareLink(
  token: string,
  displayName: string,
  expectedMapId?: string,
): Promise<CloudShareJoinResult> {
  return api("/api/share/join", {
    method: "POST",
    body: JSON.stringify({
      token,
      displayName,
      ...(expectedMapId ? { mapId: expectedMapId } : {}),
    }),
  });
}
