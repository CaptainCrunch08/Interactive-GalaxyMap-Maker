import type { Env } from "../../../types";
import { requireUser } from "../../../_shared/auth";
import { ApiError, handleError, json, readJson, utf8Bytes } from "../../../_shared/http";
import {
  assertCampaignSize,
  assertOwnerQuota,
  campaignLimitFor,
  limitRequests,
} from "../../../_shared/limits";
import { assertCanWriteCampaign, can, getAccessibleMap } from "../../../_shared/mapsDb";
import {
  commitRevision,
  findAppliedAction,
  maintainRevisions,
  readActiveRevision,
} from "../../../_shared/revisions";
import {
  ACTION_ID_RE,
  ANYTIME_ACTIONS,
  CAMPAIGN_RUNNER_ACTIONS,
  parsePlayAction,
} from "../../../../src/lib/playActions";
import { applyPlayAction } from "../../../../src/store/playRunner";
import { requireCloudWriteAccess } from "../../../_shared/cloudAccess";
import type { Campaign } from "../../../../src/types/campaign";

const ACTION_BODY_LIMIT = 64 * 1024;

type ActionBody = { actionId?: unknown; baseRevision?: unknown; action?: unknown };

function applied(revision: number, extra: Record<string, unknown> = {}): Response {
  return json({ revision, duplicate: true, ...extra });
}

/**
 * A player's gameplay action. The server loads the stored campaign, checks
 * who may act, replays the action with the shared store rules and commits the
 * result atomically. Owner and Game Master may also use it; their broader
 * edits still go through PUT /api/maps/:id.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) return json({ error: "Missing map id" }, 400);
    const access = await getAccessibleMap(context.env, user.id, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    if (!can(access.role, "playTurn")) {
      throw new ApiError("Spectators cannot take actions", 403, { code: "viewer_readonly" });
    }
    await requireCloudWriteAccess(context.env, user.id);
    await limitRequests(context.env, "mapAction", user.id);

    const body = await readJson<ActionBody>(context.request, ACTION_BODY_LIMIT);
    const actionId = typeof body.actionId === "string" ? body.actionId : "";
    if (!ACTION_ID_RE.test(actionId)) {
      throw new ApiError("actionId is required", 400, { code: "action_id_required" });
    }
    const baseRevision =
      typeof body.baseRevision === "number" && Number.isInteger(body.baseRevision)
        ? body.baseRevision
        : null;
    if (baseRevision == null) {
      throw new ApiError("baseRevision is required", 428, { code: "revision_required" });
    }
    const parsed = parsePlayAction(body.action);
    if (!parsed.ok) throw new ApiError(parsed.error, 400, { code: "invalid_action" });
    const { action } = parsed;
    const runsCampaign = can(access.role, "editAnytime");
    if (CAMPAIGN_RUNNER_ACTIONS.has(action.type) && !runsCampaign) {
      throw new ApiError("Only the Owner or a Game Master can do that", 403, {
        code: "forbidden_role",
      });
    }

    const already = await findAppliedAction(context.env, mapId, actionId);
    if (already != null) return applied(already);

    const current = await readActiveRevision(context.env, mapId);
    if (!current || current.row.owner_user_id == null) return json({ error: "Not found" }, 404);
    if (current.body == null) return json({ error: "Map data missing" }, 404);
    const revision = current.row.revision ?? 1;
    if (revision !== baseRevision) {
      throw new ApiError("The campaign changed before your action arrived", 409, {
        code: "revision_conflict",
        revision,
      });
    }
    const campaign = JSON.parse(current.body) as Campaign;
    if (!runsCampaign && !ANYTIME_ACTIONS.has(action.type)) {
      assertCanWriteCampaign(access, campaign);
    }

    const outcome = applyPlayAction(campaign, action, access.playerId || null, {
      runsCampaign,
    });
    if (!outcome.ok) {
      throw new ApiError(outcome.reason, 422, { code: "action_rejected", action: action.type });
    }
    if (outcome.unchanged) return json({ revision, unchanged: true });

    const serialized = JSON.stringify(outcome.campaign);
    const sizeBytes = utf8Bytes(serialized);
    assertCampaignSize(sizeBytes, campaignLimitFor(current.row));
    await assertOwnerQuota(context.env, current.row.owner_user_id, {
      newBytes: sizeBytes,
      replacingMapId: mapId,
    });

    const now = new Date();
    let newRevision: number;
    try {
      newRevision = await commitRevision(context.env, {
        mapId,
        actor: user.id,
        expectedRevision: baseRevision,
        saveId: actionId,
        actionType: action.type,
        name: current.row.name,
        body: serialized,
        sizeBytes,
        now,
      });
    } catch (err) {
      // A concurrent retry of this same action may have committed first.
      if (err instanceof ApiError && err.status === 409) {
        const winner = await findAppliedAction(context.env, mapId, actionId);
        if (winner != null) return applied(winner);
      }
      throw err;
    }
    context.waitUntil(
      maintainRevisions(context.env, mapId, now).catch((err) =>
        console.warn("[actions] background cleanup failed", err),
      ),
    );
    const meta = JSON.stringify({
      revision: newRevision,
      updatedAt: now.toISOString(),
      hint: outcome.hint,
    });
    // Splice the serialized campaign in rather than stringifying it twice.
    return new Response(`${meta.slice(0, -1)},"campaign":${serialized}}`, {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch (err) {
    return handleError(err);
  }
};
