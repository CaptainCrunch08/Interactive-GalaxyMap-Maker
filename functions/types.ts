export interface Env {
  DB: D1Database;
  MAPS: R2Bucket;
  GOOGLE_CLIENT_ID: string;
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
