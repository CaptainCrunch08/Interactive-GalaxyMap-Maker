import { describe, expect, it } from "vitest";
import {
  campaignWriteBlockReason,
  incomingProjectBlockReason,
} from "../src/lib/campaignWriteGuard";
import { parseCampaignJson, serializeCampaign } from "../src/lib/io";
import {
  customProjectConfig,
  moduleEnabled,
  presetProjectConfig,
  resolveProjectConfig,
} from "../src/lib/projectConfig";
import { createDemoCampaign, createEmptyCampaign } from "../src/lib/seed";
import { withPlay } from "../src/lib/play";

describe("campaign write guard", () => {
  it("allows a missing project on create and rejects a present invalid one", () => {
    const empty = createEmptyCampaign();
    expect(incomingProjectBlockReason(empty)).toBeNull();
    expect(
      incomingProjectBlockReason({
        ...empty,
        project: { configVersion: 1, preset: "nope" },
      }),
    ).toMatchObject({ code: "invalid_project_config" });
    expect(
      incomingProjectBlockReason({
        ...empty,
        project: { configVersion: 99, preset: "custom", modules: {} },
      }),
    ).toMatchObject({ code: "invalid_project_config" });
  });

  it("does not let a configured project drop back to legacy full features", () => {
    const stored = {
      ...createEmptyCampaign(),
      project: presetProjectConfig("universe"),
    };
    const incoming = { ...stored };
    delete (incoming as { project?: unknown }).project;
    expect(campaignWriteBlockReason(stored, incoming)).toMatchObject({
      code: "invalid_project_config",
    });
  });

  it("locks configuration changes while structured play is active", () => {
    const demo = createDemoCampaign();
    const stored = withPlay(
      { ...demo, project: presetProjectConfig("strategic") },
      { active: true, round: 1 },
    );
    const incoming = {
      ...stored,
      project: presetProjectConfig("universe"),
    };
    expect(campaignWriteBlockReason(stored, incoming)).toMatchObject({
      code: "project_config_locked",
    });
  });

  it("does not let unrecovered configuration repair change rules during active play", () => {
    const demo = createDemoCampaign();
    const stored = withPlay(
      { ...demo, project: { configVersion: 99, preset: "custom" } },
      { active: true, round: 1 },
    );
    const incoming = {
      ...stored,
      project: presetProjectConfig("strategic"),
    };
    expect(campaignWriteBlockReason(stored, incoming)).toMatchObject({
      code: "project_config_locked",
    });
    expect(
      campaignWriteBlockReason(stored, incoming, {
        priorProject: { established: false },
      }),
    ).toMatchObject({ code: "project_config_locked" });
    expect(
      campaignWriteBlockReason(stored, incoming, {
        priorProject: {
          established: true,
          project: presetProjectConfig("universe"),
        },
      }),
    ).toMatchObject({ code: "project_config_locked" });
    expect(
      campaignWriteBlockReason(stored, incoming, {
        priorProject: {
          established: true,
          project: presetProjectConfig("strategic"),
        },
      }),
    ).toBeNull();
  });

  it("allows repairing an unreadable configuration after the campaign has ended", () => {
    const stored = {
      ...createDemoCampaign(),
      project: { configVersion: 99, preset: "custom" },
    };
    const incoming = {
      ...stored,
      project: presetProjectConfig("strategic"),
    };
    expect(campaignWriteBlockReason(stored, incoming)).toBeNull();
  });

  it("freezes military data while that module stays off", () => {
    const demo = createDemoCampaign();
    const stored = {
      ...demo,
      project: presetProjectConfig("universe"),
    };
    const fleet = (stored.fleets ?? [])[0];
    expect(fleet).toBeTruthy();
    const incoming = {
      ...stored,
      fleets: (stored.fleets ?? []).map((item) =>
        item.id === fleet!.id ? { ...item, name: "Renamed" } : item,
      ),
    };
    expect(campaignWriteBlockReason(stored, incoming)).toMatchObject({
      code: "module_disabled",
    });
    expect(campaignWriteBlockReason(stored, stored)).toBeNull();
  });

  it("keeps fleets when military is disabled and restores access after re-enable", () => {
    const demo = createDemoCampaign();
    const fleets = demo.fleets?.length ?? 0;
    const disabled = {
      ...demo,
      project: customProjectConfig({ cartography: true, worldbuilding: true }),
    };
    const parsed = parseCampaignJson(serializeCampaign(disabled));
    expect(parsed.fleets?.length).toBe(fleets);
    expect(moduleEnabled(parsed, "military")).toBe(false);

    const restored = {
      ...parsed,
      project: presetProjectConfig("strategic"),
    };
    expect(campaignWriteBlockReason(disabled, restored)).toBeNull();
    const loaded = parseCampaignJson(serializeCampaign(restored));
    expect(loaded.fleets?.length).toBe(fleets);
    expect(moduleEnabled(loaded, "military")).toBe(true);
  });
});

describe("malformed project load", () => {
  it("preserves an unreadable project block without granting extra tools", () => {
    const empty = createEmptyCampaign();
    const blob = { configVersion: 1, preset: "nope", leftover: true };
    const parsed = parseCampaignJson(JSON.stringify({ ...empty, project: blob }));
    expect(parsed.project).toEqual(blob);
    const resolved = resolveProjectConfig(parsed);
    expect(resolved.legacy).toBe(false);
    expect(resolved.status).toBe("invalid");
    expect(resolved.modules.military).toBe(false);
    expect(resolved.modules.campaign).toBe(false);
    expect(moduleEnabled(parsed, "military")).toBe(false);
  });

  it("preserves an unsupported configuration version without granting extra tools", () => {
    const empty = createEmptyCampaign();
    const blob = { configVersion: 99, preset: "strategic", modules: { military: true } };
    const parsed = parseCampaignJson(JSON.stringify({ ...empty, project: blob }));
    expect(parsed.project).toEqual(blob);
    expect(resolveProjectConfig(parsed).status).toBe("unsupported");
    expect(moduleEnabled(parsed, "military")).toBe(false);
  });

  it("still treats a missing project as the legacy full feature set", () => {
    const parsed = parseCampaignJson(serializeCampaign(createDemoCampaign()));
    expect(parsed.project).toBeUndefined();
    expect(resolveProjectConfig(parsed).legacy).toBe(true);
    expect(moduleEnabled(parsed, "economy")).toBe(true);
  });
});
