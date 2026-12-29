import type { Campaign, CampaignPlay } from "../types/campaign";
import type { PlayAction } from "./playActions";

/** owner > gm (game master) > player > viewer (spectator). */
export type MapRole = "owner" | "gm" | "player" | "viewer";
export type MemberRole = Exclude<MapRole, "owner">;
export type InviteRole = "player" | "viewer";

export const ROLE_LABELS: Record<MapRole, string> = {
  owner: "Owner",
  gm: "Game master",
  player: "Player",
  viewer: "Spectator",
};

/** Owners and game masters may edit the galaxy and run the campaign at any time. */
export function canRunCampaign(role: MapRole | undefined): boolean {
  return role === "owner" || role === "gm";
}

export type CloudMapMeta = {
  id: string;
  name: string;
  updatedAt: string;
  createdAt: string;
  revision: number;
  role: MapRole;
  /** The signed-in account's player id in this campaign (seats, turns, names). */
  playerId: string;
};

export type CloudMapDetail = CloudMapMeta & {
  campaign: Campaign;
};

export type CloudMapMember = {
  playerId: string;
  role: MemberRole;
  createdAt: string;
  displayName?: string | null;
};

export type CloudMapBlock = {
  playerId: string;
  displayName: string | null;
  createdAt: string;
};

export type CloudMapMembersResponse = {
  you: string;
  role: MapRole;
  owner: { playerId: string; displayName: string | null };
  members: CloudMapMember[];
  /** Removed players (owner only). */
  blocked?: CloudMapBlock[];
};

export type CloudAccount = {
  id: string;
  email: string;
  displayName: string | null;
  termsVersion?: string | null;
  termsAcceptedAt?: string | null;
  needsTerms?: boolean;
  /** Cloud writes are paused until age and country are confirmed. */
  needsEligibility?: boolean;
  currentTermsVersion?: string;
};

export type CloudShareLink = {
  token: string;
  role: InviteRole;
  createdAt: string;
  expiresAt: string;
};

export type CloudSharePeek = {
  mapId: string;
  mapName: string;
  role: InviteRole;
  expiresAt?: string;
};

export type CloudShareJoinResult = {
  mapId: string;
  role: MapRole;
  playerId: string;
};

export class CloudApiError extends Error {
  status: number;
  code?: string;
  revision?: number;
  turnEmail?: string;
  body?: Record<string, unknown>;
  constructor(
    message: string,
    status: number,
    extras?: { code?: string; revision?: number; turnEmail?: string; body?: Record<string, unknown> },
  ) {
    super(message);
    this.status = status;
    this.code = extras?.code;
    this.revision = extras?.revision;
    this.turnEmail = extras?.turnEmail;
    this.body = extras?.body;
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
/** Large campaign uploads and downloads need longer than metadata calls. */
const CAMPAIGN_TIMEOUT_MS = 60_000;

type ApiInit = RequestInit & { timeoutMs?: number };

async function api<T>(path: string, init?: ApiInit): Promise<T> {
  const { timeoutMs, ...requestInit } = init ?? {};
  const timeout = AbortSignal.timeout(
    timeoutMs ?? (requestInit.body ? CAMPAIGN_TIMEOUT_MS : API_TIMEOUT_MS),
  );
  const signals = [timeout, accountRequests.signal];
  if (init?.signal) signals.push(init.signal);
  let res: Response;
  try {
    res = await fetch(path, {
      ...requestInit,
      signal: AbortSignal.any(signals),
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(requestInit.body ? { "Content-Type": "application/json" } : {}),
        ...(expectedAccountId ? { "X-Account-Id": expectedAccountId } : {}),
        ...(requestInit.headers ?? {}),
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
  if (res.status === 204 || res.status === 304) return undefined as T;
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
      body: obj,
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
      raw.role === "gm" || raw.role === "player" || raw.role === "viewer" || raw.role === "owner"
        ? raw.role
        : "owner",
    playerId: raw.playerId ?? "",
  };
}

export async function fetchMe(): Promise<CloudAccount> {
  return api("/api/me");
}

/** Age and country screen for a new account; the server keeps the result in an HttpOnly cookie. */
export async function checkRegistrationEligibility(age: number, country: string): Promise<void> {
  await api("/api/auth/eligibility", { method: "POST", body: JSON.stringify({ age, country }) });
}

/** The same questions for the signed-in account. */
export async function confirmAccountEligibility(age: number, country: string): Promise<void> {
  await api("/api/account/eligibility", { method: "POST", body: JSON.stringify({ age, country }) });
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

/** Confirm the current Google account without switching sessions. */
export async function reauthenticateAccount(credential: string): Promise<void> {
  await api("/api/account/reauth", {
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

export async function acceptTerms(version: string): Promise<void> {
  await api("/api/account/terms", { method: "POST", body: JSON.stringify({ version }) });
}

export async function exportAccountData(): Promise<unknown> {
  return api("/api/account/export");
}

export type DeletionMember = {
  playerId: string;
  displayName: string | null;
  role: MemberRole;
};

export type DeletionCampaign = {
  id: string;
  name: string;
  otherMembers: number;
  members: DeletionMember[];
};

export type DeletionPreview = {
  recentAuth: boolean;
  campaigns: DeletionCampaign[];
};

export async function fetchDeletionPreview(): Promise<DeletionPreview> {
  return api("/api/account/deletion-preview");
}

export async function deleteAccount(
  reviewedCampaigns: { id: string; otherMembers: number }[],
): Promise<void> {
  await api("/api/account/delete", {
    method: "POST",
    body: JSON.stringify({ confirm: true, reviewedCampaigns }),
  });
}

export async function listCloudMaps(): Promise<CloudMapMeta[]> {
  const data = await api<{ maps: CloudMapMeta[] }>("/api/maps");
  return (data.maps ?? []).map((m) => normalizeMeta(m));
}

export async function getCloudMap(id: string): Promise<CloudMapDetail> {
  const data = await api<CloudMapDetail>(`/api/maps/${encodeURIComponent(id)}`, {
    timeoutMs: CAMPAIGN_TIMEOUT_MS,
  });
  return {
    ...normalizeMeta(data),
    campaign: data.campaign,
  };
}

/** Matches the server's ETag for a revision the client already holds. */
export function mapEtag(revision: number, role: MapRole): string {
  return `"r${revision}-${role}"`;
}

/**
 * Revision check: `null` when the client's copy (revision and role) is
 * current, which costs the server one D1 read and no storage read.
 */
export async function getCloudMapIfChanged(
  id: string,
  known: { revision: number; role: MapRole },
): Promise<CloudMapDetail | null> {
  const data = await api<CloudMapDetail | undefined>(`/api/maps/${encodeURIComponent(id)}`, {
    headers: { "If-None-Match": mapEtag(known.revision, known.role) },
    timeoutMs: CAMPAIGN_TIMEOUT_MS,
  });
  if (!data) return null;
  return { ...normalizeMeta(data), campaign: data.campaign };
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
    /** Reused when retrying the same save so a lost response is not applied twice. */
    saveId: string;
  },
): Promise<CloudMapMeta> {
  const data = await api<CloudMapMeta>(
    `/api/maps/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      headers: { "If-Match": String(args.expectedRevision), "X-Save-Id": args.saveId },
      body: JSON.stringify({
        name: args.name,
        campaign: args.campaign,
        expectedRevision: args.expectedRevision,
      }),
    },
  );
  return normalizeMeta(data);
}

export type PlayActionReply = {
  revision: number;
  /** The server's campaign after the action (absent for retries and no-ops). */
  campaign?: Campaign;
  hint?: string | null;
  /** This action id was already applied (a retry). */
  duplicate?: boolean;
  /** Nothing to change (e.g. the planet was already prepared). */
  unchanged?: boolean;
};

/** Send one gameplay action; the server applies it to the stored campaign. */
export async function postPlayAction(
  mapId: string,
  args: { actionId: string; baseRevision: number; action: PlayAction },
): Promise<PlayActionReply> {
  return api<PlayActionReply>(`/api/maps/${encodeURIComponent(mapId)}/actions`, {
    method: "POST",
    body: JSON.stringify(args),
  });
}

export type MapRevisionInfo = { revision: number; createdAt: string; current: boolean };

export async function listMapRevisions(mapId: string): Promise<MapRevisionInfo[]> {
  const data = await api<{ revisions: MapRevisionInfo[] }>(
    `/api/maps/${encodeURIComponent(mapId)}/revisions`,
  );
  return data.revisions;
}

export async function restoreMapRevision(
  mapId: string,
  revision: number,
  expectedRevision: number,
): Promise<{ revision: number; restoredFrom: number }> {
  return api(`/api/maps/${encodeURIComponent(mapId)}/revisions/${revision}`, {
    method: "POST",
    body: JSON.stringify({ confirm: true, expectedRevision }),
  });
}

export async function deleteCloudMap(id: string): Promise<void> {
  await api(`/api/maps/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function listMapMembers(
  mapId: string,
): Promise<CloudMapMembersResponse> {
  return api(`/api/maps/${encodeURIComponent(mapId)}/members`);
}

export type CloudMapLive = CloudMapMembersResponse & {
  revision: number;
  playerId: string;
  /** Present when the campaign revision moved, so seats and turns can update before the full galaxy downloads. */
  play?: CampaignPlay | null;
  etag: string;
};

/**
 * Cheap multiplayer poll: roster, role, and (when the revision moved) play state.
 * `null` means the caller's copy is still current.
 */
export async function getCloudMapLive(
  id: string,
  etag?: string,
): Promise<CloudMapLive | null> {
  const data = await api<(Omit<CloudMapLive, "etag"> & { stamp: string }) | undefined>(
    `/api/maps/${encodeURIComponent(id)}/live`,
    { headers: etag ? { "If-None-Match": etag } : undefined },
  );
  if (!data) return null;
  return {
    ...data,
    etag: `"live-${data.revision}-${data.role}-${data.stamp}"`,
  };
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

/** Owner removes (and bans) a member, or a member passes their own id to leave. */
export async function removeMapMember(
  mapId: string,
  playerId: string,
): Promise<void> {
  await api(
    `/api/maps/${encodeURIComponent(mapId)}/members?player=${encodeURIComponent(playerId)}`,
    { method: "DELETE" },
  );
}

/** Let a removed player join again through an invite link. */
export async function unblockMapMember(mapId: string, playerId: string): Promise<void> {
  await api(
    `/api/maps/${encodeURIComponent(mapId)}/members?unblock=${encodeURIComponent(playerId)}`,
    { method: "DELETE" },
  );
}

export async function setMapMemberRole(
  mapId: string,
  playerId: string,
  role: MemberRole,
): Promise<CloudMapMembersResponse> {
  return api(
    `/api/maps/${encodeURIComponent(mapId)}/members?player=${encodeURIComponent(playerId)}`,
    { method: "PATCH", body: JSON.stringify({ role }) },
  );
}

/** Hand the galaxy to a member; the caller stays on as game master. */
export async function transferMapOwnership(mapId: string, playerId: string): Promise<void> {
  await api(`/api/maps/${encodeURIComponent(mapId)}/transfer`, {
    method: "POST",
    body: JSON.stringify({ playerId }),
  });
}

export async function getShareLink(
  mapId: string,
): Promise<{ link: CloudShareLink | null }> {
  return api(`/api/maps/${encodeURIComponent(mapId)}/share-link`);
}

export const INVITE_EXPIRY_DAYS = [1, 7, 30] as const;
export type InviteExpiryDays = (typeof INVITE_EXPIRY_DAYS)[number];

export async function createShareLink(
  mapId: string,
  role: InviteRole = "player",
  expiresInDays: InviteExpiryDays = 7,
): Promise<{ link: CloudShareLink }> {
  return api(`/api/maps/${encodeURIComponent(mapId)}/share-link`, {
    method: "POST",
    body: JSON.stringify({ role, expiresInDays }),
  });
}

export async function revokeShareLink(mapId: string): Promise<void> {
  await api(`/api/maps/${encodeURIComponent(mapId)}/share-link`, { method: "DELETE" });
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
