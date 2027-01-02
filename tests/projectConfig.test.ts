import { describe, expect, it } from "vitest";
import { parseCampaignJson, serializeCampaign } from "../src/lib/io";
import {
  applyModuleDependencies,
  customProjectConfig,
  moduleEnabled,
  presetProjectConfig,
  projectActionBlockReason,
  resolveProjectConfig,
} from "../src/lib/projectConfig";
import { createDemoCampaign, createEmptyCampaign } from "../src/lib/seed";
import { generateGalaxyCampaign } from "../src/lib/generateGalaxy";

describe("project configuration", () => {
  it("treats campaigns without a project block as the current full feature set", () => {
    const demo = createDemoCampaign();
    expect(demo.project).toBeUndefined();
    const resolved = resolveProjectConfig(demo);
    expect(resolved.legacy).toBe(true);
    expect(resolved.modules.cartography).toBe(true);
    expect(resolved.modules.military).toBe(true);
    expect(resolved.modules.campaign).toBe(true);
    expect(resolved.modules.economy).toBe(true);
    expect(resolved.modules.diplomacy).toBe(false);
    expect(moduleEnabled(demo, "chronicle")).toBe(true);
  });

  it("keeps named presets as starting configurations", () => {
    expect(presetProjectConfig("universe").modules).toMatchObject({
      cartography: true,
      worldbuilding: true,
      military: false,
      campaign: false,
      economy: false,
      warfare: false,
      chronicle: false,
    });
    expect(presetProjectConfig("narrative").modules.campaign).toBe(false);
    expect(presetProjectConfig("narrative").modules.military).toBe(true);
    expect(presetProjectConfig("strategic").modules.economy).toBe(true);
  });

  it("enforces module dependencies without enabling unimplemented diplomacy", () => {
    const modules = applyModuleDependencies({
      economy: true,
      diplomacy: true,
    });
    expect(modules.cartography).toBe(true);
    expect(modules.military).toBe(true);
    expect(modules.campaign).toBe(true);
    expect(modules.economy).toBe(true);
    expect(modules.diplomacy).toBe(false);

    const enabledByCampaign = applyModuleDependencies({
      campaign: true,
      warfare: true,
    });
    expect(enabledByCampaign.military).toBe(true);
    expect(enabledByCampaign.campaign).toBe(true);
    expect(enabledByCampaign.warfare).toBe(true);

    const withoutMilitary = applyModuleDependencies({
      military: false,
      campaign: false,
      warfare: false,
    });
    expect(withoutMilitary.campaign).toBe(false);
    expect(withoutMilitary.warfare).toBe(false);
  });

  it("round-trips project configuration through save and load", () => {
    const campaign = {
      ...generateGalaxyCampaign("small", "Atlas Reach", 7),
      project: presetProjectConfig("universe"),
    };
    const parsed = parseCampaignJson(serializeCampaign(campaign));
    expect(parsed.project).toEqual(presetProjectConfig("universe"));
    expect(parsed.systems).toHaveLength(campaign.systems.length);
    expect(moduleEnabled(parsed, "military")).toBe(false);
  });

  it("does not drop existing campaign data when a module is turned off", () => {
    const demo = createDemoCampaign();
    const fleets = demo.fleets?.length ?? 0;
    const configured = {
      ...demo,
      project: customProjectConfig({
        cartography: true,
        worldbuilding: true,
      }),
    };
    const parsed = parseCampaignJson(serializeCampaign(configured));
    expect(parsed.fleets?.length).toBe(fleets);
    expect(parsed.planets.some((p) => (p.armies?.length ?? 0) > 0)).toBe(
      demo.planets.some((p) => (p.armies?.length ?? 0) > 0),
    );
    expect(moduleEnabled(parsed, "military")).toBe(false);
  });

  it("keeps a malformed project block and fails closed instead of treating it as legacy", () => {
    const empty = createEmptyCampaign();
    const blob = { configVersion: 99, preset: "nope" };
    const parsed = parseCampaignJson(JSON.stringify({ ...empty, project: blob }));
    expect(parsed.project).toEqual(blob);
    expect(resolveProjectConfig(parsed).legacy).toBe(false);
    expect(resolveProjectConfig(parsed).status).toBe("unsupported");
    expect(moduleEnabled(parsed, "military")).toBe(false);
  });

  it("blocks play actions whose module is turned off", () => {
    const campaign = {
      ...createEmptyCampaign(),
      project: presetProjectConfig("universe"),
    };
    expect(projectActionBlockReason(campaign, "moveFleet")).toMatch(/Military/);
    expect(projectActionBlockReason(campaign, "endTurn")).toMatch(
      /Campaign management/,
    );
    expect(projectActionBlockReason(campaign, "preparePlanet")).toBeNull();
  });
});
