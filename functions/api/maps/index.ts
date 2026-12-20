import type { Env } from "../../types";
import { requireUserEmail } from "../../_shared/auth";
import { handleError, json, readJson, utf8Bytes } from "../../_shared/http";
import {
  MAX_CAMPAIGN_BYTES,
  assertCampaignSize,
  requestLimitFor,
} from "../../_shared/limits";
import { listMapsForUser } from "../../_shared/mapsDb";
import { createMapWithRevision } from "../../_shared/revisions";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const email = await requireUserEmail(context.request, context.env);
    const maps = await listMapsForUser(context.env, email);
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

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const email = await requireUserEmail(context.request, context.env);
    const body = await readJson<CreateBody>(
      context.request,
      requestLimitFor(MAX_CAMPAIGN_BYTES),
    );
    const id = body.id?.trim() || crypto.randomUUID();
    const name =
      (typeof body.name === "string" && body.name.trim()) ||
      (body.campaign &&
      typeof body.campaign === "object" &&
      body.campaign !== null &&
      "name" in body.campaign &&
      typeof (body.campaign as { name: unknown }).name === "string"
        ? (body.campaign as { name: string }).name
        : "Untitled Galaxy");
    const serialized = JSON.stringify(body.campaign ?? { version: 1, name });
    const sizeBytes = utf8Bytes(serialized);
    assertCampaignSize(sizeBytes, MAX_CAMPAIGN_BYTES);
    const meta = await createMapWithRevision(context.env, {
      id,
      ownerEmail: email,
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
