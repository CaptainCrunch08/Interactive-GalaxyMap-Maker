export interface Env {
  DB: D1Database;
  MAPS: R2Bucket;
  /** Public OAuth client id (wrangler.toml [vars]). */
  GOOGLE_CLIENT_ID?: string;
  /** "true" opens registration to every verified Google account; otherwise beta_testers only. */
  PUBLIC_REGISTRATION?: string;
  /** Minimum self-reported age for a cloud account (default 18). */
  ELIGIBILITY_MIN_AGE?: string;
  /** Comma-separated ISO country codes whose residents may use cloud accounts (default US). */
  ELIGIBLE_COUNTRIES?: string;
  /** "production" on the production Pages slot; previews and local dev report staging. */
  GMM_DEPLOYMENT?: string;
  /** Anything but unset or "off" closes every API route except /api/env. */
  MAINTENANCE?: string;
}

/**
 * owner: everything, including membership, transfer and deletion.
 * gm: edits the galaxy and runs the campaign (seats, rounds, host overrides).
 * player: plays assigned factions on their turn.
 * viewer: spectator, read-only.
 */
export type MapRole = "owner" | "gm" | "player" | "viewer";
export type MemberRole = Exclude<MapRole, "owner">;
/** Roles an invite link can grant. */
export type InviteRole = "player" | "viewer";

export type MapMeta = {
  id: string;
  name: string;
  updatedAt: string;
  createdAt: string;
  revision: number;
  role: MapRole;
  /** The caller's campaign-specific player id. */
  playerId: string;
};

export type MapMember = {
  playerId: string;
  role: MemberRole;
  createdAt: string;
  displayName?: string | null;
};

export type MapShareLink = {
  token: string;
  mapId: string;
  role: InviteRole;
  createdAt: string;
  createdBy: string;
  expiresAt: string;
};
