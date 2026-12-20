import { describe, expect, it } from "vitest";
import * as mapById from "../functions/api/maps/[id]";
import * as revisions from "../functions/api/maps/[id]/revisions";
import * as revision from "../functions/api/maps/[id]/revisions/[rev]";
import { call, createMap, grant, setup, signedIn, stubCampaign } from "./apiHarness";

describe("revision restoration", () => {
  it("lets the owner restore an older revision as a new one without changing membership", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const player = await signedIn(db, env, "player");
    await createMap(env, owner, "m1");
    grant(db, "m1", "player", "player");
    const params = { id: "m1" };
    expect(
      (
        await call(env, mapById.onRequestPut, "/api/maps/m1", {
          method: "PUT",
          cookie: owner,
          params,
          body: { campaign: stubCampaign({ marker: 2 }), expectedRevision: 1 },
        })
      ).status,
    ).toBe(200);

    const listed = await call(env, revisions.onRequestGet, "/api/maps/m1/revisions", {
      cookie: owner,
      params,
    });
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { revisions: { revision: number }[] }).revisions.map((r) => r.revision)).toEqual([
      2, 1,
    ]);

    expect(
      (await call(env, revisions.onRequestGet, "/api/maps/m1/revisions", { cookie: player, params })).status,
    ).toBe(403);

    const unrestored = await call(env, revision.onRequestPost, "/api/maps/m1/revisions/1", {
      method: "POST",
      cookie: owner,
      params: { id: "m1", rev: "1" },
      body: { expectedRevision: 2 },
    });
    expect(unrestored.status).toBe(400);

    const restored = await call(env, revision.onRequestPost, "/api/maps/m1/revisions/1", {
      method: "POST",
      cookie: owner,
      params: { id: "m1", rev: "1" },
      body: { confirm: true, expectedRevision: 2 },
    });
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({ revision: 3, restoredFrom: 1 });

    const got = await call(env, mapById.onRequestGet, "/api/maps/m1", { cookie: owner, params });
    expect(await got.json()).toMatchObject({ revision: 3, campaign: { name: "Galaxy" } });
    expect(db.rows(`SELECT user_id, role FROM map_access WHERE map_id = 'm1'`)).toEqual([
      { user_id: "player", role: "player" },
    ]);
    expect(db.rows(`SELECT revision FROM map_revisions WHERE map_id = 'm1' ORDER BY revision`)).toEqual([
      { revision: 1 },
      { revision: 2 },
      { revision: 3 },
    ]);
  });
});
