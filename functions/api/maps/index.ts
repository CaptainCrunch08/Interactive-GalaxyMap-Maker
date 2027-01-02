import type { Env } from "../../types";
import { requireUser } from "../../_shared/auth";
import { ApiError, handleError, json, readJson, utf8Bytes } from "../../_shared/http";
import {
  MAX_CAMPAIGN_BYTES,
  assertCampaignSize,
  assertOwnerQuota,
  limitRequests,
  requestLimitFor,
} from "../../_shared/limits";
import { listMapsForUser } from "../../_shared/mapsDb";
import { createMapWithRevision } from "../../_shared/revisions";
import { validateCampaign } from "../../../src/lib/io";
import { incomingProjectBlockReason } from "../../../src/lib/campaignWriteGuard";
import { assertSafeCampaignImages } from "../../../src/lib/symbolUrl";
import { requireCloudWriteAccess } from "../../_shared/cloudAccess";
import { limitCampaignReads } from "../../_shared/readLimit";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    limitCampaignReads(user.id);
    const maps = await listMapsForUser(context.env, user.id);
    return json({ maps });
  } catch (err) {
    return handleError(err);
  }
};

type CreateBody = {
  id?: string;
  name?: string;
  campaign?: unknown;
};

const MAP_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    await requireCloudWriteAccess(context.env, user.id);
    await limitRequests(context.env, "mapCreate", user.id);
    const body = await readJson<CreateBody>(
      context.request,
      requestLimitFor(MAX_CAMPAIGN_BYTES),
    );
    const requestedId = typeof body.id === "string" ? body.id.trim() : "";
    if (requestedId && !MAP_ID_RE.test(requestedId)) {
      return json({ error: "Invalid map id" }, 400);
    }
    const id = requestedId || crypto.randomUUID();
    const name =
      (typeof body.name === "string" && body.name.trim().slice(0, 120)) ||
      (body.campaign &&
      typeof body.campaign === "object" &&
      body.campaign !== null &&
      "name" in body.campaign &&
      typeof (body.campaign as { name: unknown }).name === "string"
        ? (body.campaign as { name: string }).name.slice(0, 120)
        : "Untitled Galaxy");
    const campaign = body.campaign ?? { version: 1, name, factions: [], systems: [], planets: [] };
    try {
      validateCampaign(campaign);
      assertSafeCampaignImages(campaign);
    } catch {
      throw new ApiError("Campaign JSON is not valid", 400, { code: "invalid_campaign" });
    }
    const projectBlock = incomingProjectBlockReason(campaign);
    if (projectBlock) {
      throw new ApiError(projectBlock.message, 400, { code: projectBlock.code });
    }
    const serialized = JSON.stringify(campaign);
    const sizeBytes = utf8Bytes(serialized);
    assertCampaignSize(sizeBytes, MAX_CAMPAIGN_BYTES);
    await assertOwnerQuota(context.env, user.id, { newBytes: sizeBytes });
    const meta = await createMapWithRevision(context.env, {
      id,
      ownerId: user.id,
      name,
      body: serialized,
      sizeBytes,
      now: new Date(),
    });
    return json(meta, 201);
  } catch (err) {
    return handleError(err);
  }
};
