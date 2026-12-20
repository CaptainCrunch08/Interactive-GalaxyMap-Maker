export interface Env {
  DB: D1Database;
  MAPS: R2Bucket;
  /** Public OAuth client id (wrangler.toml [vars]). */
  GOOGLE_CLIENT_ID?: string;
  /** "true" opens registration to every verified Google account; otherwise beta_testers only. */
  PUBLIC_REGISTRATION?: string;
}

export type MapRole = "owner" | "editor" | "viewer";

export type MapMeta = {
  id: string;
  name: string;
  updatedAt: string;
  createdAt: string;
  revision: number;
  role: MapRole;
  ownerId: string;
};

export type MapMember = {
  userId: string;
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
