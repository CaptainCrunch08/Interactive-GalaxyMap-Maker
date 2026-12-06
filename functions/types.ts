export interface Env {
  DB: D1Database;
  MAPS: R2Bucket;
  /** e.g. yourteam.cloudflareaccess.com */
  CF_ACCESS_TEAM_DOMAIN?: string;
  /** Access application AUD tag */
  CF_ACCESS_AUD?: string;
  /**
   * Local/dev bypass when Access is not configured.
   * Only honored when team domain/AUD are unset.
   */
  DEV_AUTH_EMAIL?: string;
}

export type MapRole = "owner" | "editor" | "viewer";

export type MapMeta = {
  id: string;
  name: string;
  updatedAt: string;
  createdAt: string;
  revision: number;
  role: MapRole;
  ownerEmail: string;
};

export type MapMember = {
  email: string;
  role: Exclude<MapRole, "owner">;
  createdAt: string;
  displayName?: string | null;
};

export type MapShareLink = {
  token: string;
  mapId: string;
  role: Exclude<MapRole, "owner">;
  createdAt: string;
  createdBy: string;
};
