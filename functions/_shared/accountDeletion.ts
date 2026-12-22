import type { Env } from "../types";

/**
 * Account deletion requires `users.last_login_at` within this window.
 * That timestamp is set when the app last accepted a verified Google ID token
 * for the account. It is not Google's `auth_time` claim.
 */
export const RECENT_AUTH_MS = 15 * 60 * 1000;

export type DeletionMember = {
  playerId: string;
  displayName: string | null;
  role: "gm" | "player" | "viewer";
};

export type DeletionCampaign = {
  id: string;
  name: string;
  otherMembers: number;
  members: DeletionMember[];
};

export type ReviewedCampaign = {
  id: string;
  otherMembers: number;
};

function memberRole(role: string): DeletionMember["role"] {
  return role === "gm" ? "gm" : role === "viewer" ? "viewer" : "player";
}

export function hasRecentAuth(lastLoginAt: string | null | undefined, now = new Date()): boolean {
  if (!lastLoginAt) return false;
  const at = Date.parse(lastLoginAt);
  if (!Number.isFinite(at)) return false;
  return now.getTime() - at <= RECENT_AUTH_MS;
}

/** Owned campaigns the deletion dialog must show, including other members. */
export async function listOwnedCampaignsForDeletion(
  env: Env,
  userId: string,
): Promise<DeletionCampaign[]> {
  const maps = await env.DB.prepare(
    `SELECT id, name FROM maps WHERE owner_user_id = ? ORDER BY name COLLATE NOCASE, id`,
  )
    .bind(userId)
    .all<{ id: string; name: string }>();
  const campaigns: DeletionCampaign[] = [];
  for (const map of maps.results ?? []) {
    const members = await env.DB.prepare(
      `SELECT player_id, role, display_name FROM map_access
       WHERE map_id = ? ORDER BY created_at ASC, player_id ASC`,
    )
      .bind(map.id)
      .all<{ player_id: string; role: string; display_name: string | null }>();
    const rows = members.results ?? [];
    campaigns.push({
      id: map.id,
      name: map.name,
      otherMembers: rows.length,
      members: rows.map((row) => ({
        playerId: row.player_id,
        displayName: row.display_name,
        role: memberRole(row.role),
      })),
    });
  }
  return campaigns;
}

export function reviewedCampaignsMatch(
  current: DeletionCampaign[],
  reviewed: ReviewedCampaign[],
): boolean {
  if (current.length !== reviewed.length) return false;
  const expected = [...current]
    .map((campaign) => ({ id: campaign.id, otherMembers: campaign.otherMembers }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const got = [...reviewed]
    .map((campaign) => ({ id: campaign.id, otherMembers: campaign.otherMembers }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return expected.every(
    (campaign, index) =>
      campaign.id === got[index]?.id && campaign.otherMembers === got[index]?.otherMembers,
  );
}

export function parseReviewedCampaigns(value: unknown): ReviewedCampaign[] | null {
  if (!Array.isArray(value)) return null;
  const reviewed: ReviewedCampaign[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const id = "id" in item && typeof item.id === "string" ? item.id.trim() : "";
    const otherMembers =
      "otherMembers" in item && typeof item.otherMembers === "number" ? item.otherMembers : NaN;
    if (!id || !Number.isInteger(otherMembers) || otherMembers < 0) return null;
    reviewed.push({ id, otherMembers });
  }
  return reviewed;
}
