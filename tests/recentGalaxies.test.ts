/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  compareRecentlyOpened,
  markGalaxyOpened,
  readRecentGalaxies,
  recentGalaxiesStorageKey,
} from "../src/lib/recentGalaxies";
import { galaxyOpenErrorMessage } from "../src/lib/galaxyAccess";
import { CloudApiError } from "../src/lib/cloudMapsApi";

describe("recently opened galaxies", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("records opens separately for local and signed-in scopes", () => {
    markGalaxyOpened("local", "map-a", 10);
    markGalaxyOpened("user-1", "map-b", 20);
    expect(readRecentGalaxies("local")).toEqual({ "map-a": 10 });
    expect(readRecentGalaxies("user-1")).toEqual({ "map-b": 20 });
    expect(localStorage.getItem(recentGalaxiesStorageKey("local"))).toContain("map-a");
  });

  it("sorts by last open time, then map order", () => {
    const recent = { newer: 50, older: 10 };
    const order = ["older", "never", "newer"];
    const ids = ["older", "never", "newer"].sort((a, b) =>
      compareRecentlyOpened(a, b, recent, order),
    );
    expect(ids).toEqual(["newer", "older", "never"]);
  });
});

describe("direct galaxy access errors", () => {
  it("distinguishes sign-in, unauthorized, and missing galaxies", () => {
    expect(galaxyOpenErrorMessage(new CloudApiError("no", 401))).toBe(
      "Sign in to open this galaxy.",
    );
    expect(galaxyOpenErrorMessage(new CloudApiError("no", 403))).toBe(
      "You do not have access to this galaxy.",
    );
    expect(galaxyOpenErrorMessage(new CloudApiError("no", 404))).toBe(
      "That galaxy could not be found.",
    );
  });
});
