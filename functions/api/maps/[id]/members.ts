import type { Env } from "../../../types";
import { requireUser } from "../../../_shared/auth";
import {
  ApiError,
  handleError,
  json,
  noContent,
  readJson,
} from "../../../_shared/http";
import { limitRequests } from "../../../_shared/limits";
import {
  can,
  getAccessibleMap,
  leaveMap,
  listMapBlocks,
  listRoster,
  parseMemberRole,
  removeAndBlockMember,
  requirePermission,
  setMemberRole,
  setMyDisplayName,
  unblockMember,
  type AccessibleMap,
} from "../../../_shared/mapsDb";
import { requireCloudWriteAccess } from "../../../_shared/cloudAccess";
import { limitCampaignReads } from "../../../_shared/readLimit";

/**
 * Members see the roster by campaign player id; account ids never leave the
 * server. Only the owner sees removed players.
 */
async function membersResponse(env: Env, mapId: string, access: AccessibleMap) {
  const roster = await listRoster(env, mapId);
  return json({
    you: access.playerId,
    role: access.role,
    owner: roster.owner,
    members: roster.members,
    ...(can(access.role, "manageMembers") ? { blocked: await listMapBlocks(env, mapId) } : {}),
  });
}

async function loadAccess(context: Parameters<PagesFunction<Env>>[0]) {
  const user = requireUser(context);
  const mapId = context.params.id;
  if (typeof mapId !== "string" || !mapId) throw new ApiError("Missing map id", 400);
  const access = await getAccessibleMap(context.env, user.id, mapId);
  if (!access) throw new ApiError("Not found", 404);
  return { user, mapId, access };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const { user, mapId, access } = await loadAccess(context);
    limitCampaignReads(user.id);
    return membersResponse(context.env, mapId, access);
  } catch (err) {
    return handleError(err);
  }
};

/** Set the caller's own display name in this campaign. */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { user, mapId, access } = await loadAccess(context);
    await requireCloudWriteAccess(context.env, user.id);
    const body = await readJson<{ displayName?: string }>(context.request);
    const name = typeof body.displayName === "string" ? body.displayName.trim().slice(0, 48) : "";
    if (!name) return json({ error: "displayName required" }, 400);
    await setMyDisplayName(context.env, access, user.id, name);
    return membersResponse(context.env, mapId, access);
  } catch (err) {
    return handleError(err);
  }
};

/** Owner: change a member's role (`?player=<id>`, body `{ role }`). */
export const onRequestPatch: PagesFunction<Env> = async (context) => {
  try {
    const { user, mapId, access } = await loadAccess(context);
    requirePermission(access, "manageMembers");
    await requireCloudWriteAccess(context.env, user.id);
    await limitRequests(context.env, "membership", user.id);
    const player = new URL(context.request.url).searchParams.get("player")?.trim() ?? "";
    const body = await readJson<{ role?: unknown }>(context.request);
    const role = parseMemberRole(body.role);
    if (!player || !role) return json({ error: "player and a valid role are required" }, 400);
    if (!(await setMemberRole(context.env, mapId, player, role))) {
      return json({ error: "Player not found" }, 404);
    }
    return membersResponse(context.env, mapId, access);
  } catch (err) {
    return handleError(err);
  }
};

/**
 * `?player=<id>`: the owner removes and bans a member, or a member leaves
 * (their own id; leaving does not ban). `?unblock=<id>`: the owner lifts a ban.
 */
export const onRequestDelete: PagesFunction<Env> = async (context) => {
  try {
    const { user, mapId, access } = await loadAccess(context);
    const params = new URL(context.request.url).searchParams;

    const unblock = params.get("unblock")?.trim() ?? "";
    if (unblock) {
      requirePermission(access, "manageMembers");
      await requireCloudWriteAccess(context.env, user.id);
      await unblockMember(context.env, mapId, unblock);
      return noContent();
    }

    const player = params.get("player")?.trim() ?? "";
    if (!player) return json({ error: "player query param required" }, 400);
    if (player === access.playerId) {
      if (access.role === "owner") {
        throw new ApiError("Transfer ownership before leaving this galaxy", 400, {
          code: "owner_cannot_leave",
        });
      }
      await leaveMap(context.env, mapId, user.id);
      return noContent();
    }
    requirePermission(access, "manageMembers");
    await requireCloudWriteAccess(context.env, user.id);
    await limitRequests(context.env, "membership", user.id);
    if (!(await removeAndBlockMember(context.env, mapId, player, new Date().toISOString()))) {
      return json({ error: "Player not found" }, 404);
    }
    return noContent();
  } catch (err) {
    return handleError(err);
  }
};
