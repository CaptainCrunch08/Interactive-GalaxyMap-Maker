import { describe, expect, it } from "vitest";
import {
  libraryPath,
  parseAppPath,
  settingsPath,
  workspacePath,
} from "../src/lib/appRoutes";

describe("application routes", () => {
  it("parses library, workspace, and settings paths", () => {
    expect(parseAppPath("/")).toEqual({ env: "library" });
    expect(parseAppPath("/g/map-1")).toEqual({
      env: "workspace",
      mapId: "map-1",
    });
    expect(parseAppPath("/g/map-1/settings")).toEqual({
      env: "settings",
      mapId: "map-1",
      section: "general",
    });
    expect(parseAppPath("/g/map-1/settings/modules")).toEqual({
      env: "settings",
      mapId: "map-1",
      section: "modules",
    });
  });

  it("rejects unknown settings sections and unrelated paths", () => {
    expect(parseAppPath("/g/map-1/settings/rulesets")).toEqual({ env: "unknown" });
    expect(parseAppPath("/privacy")).toEqual({ env: "unknown" });
  });

  it("builds stable paths", () => {
    expect(libraryPath()).toBe("/");
    expect(workspacePath("abc")).toBe("/g/abc");
    expect(settingsPath("abc")).toBe("/g/abc/settings");
    expect(settingsPath("abc", "data")).toBe("/g/abc/settings/data");
  });
});
