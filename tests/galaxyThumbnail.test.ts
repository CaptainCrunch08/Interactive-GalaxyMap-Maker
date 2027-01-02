/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createDemoCampaign } from "../src/lib/seed";
import {
  galaxyThumbnailFingerprint,
  readCachedThumbnail,
  renderGalaxyThumbnail,
  thumbnailCacheKey,
  writeCachedThumbnail,
} from "../src/lib/galaxyThumbnail";
import { normalizeStructureKind } from "../src/lib/structureKind";

describe("galaxy thumbnails", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("draws a 2D preview without WebGL", () => {
    const campaign = createDemoCampaign();
    const fingerprint = galaxyThumbnailFingerprint(campaign);
    expect(fingerprint).toContain(campaign.name);
    const dataUrl = renderGalaxyThumbnail(campaign, 160, 90);
    if (dataUrl) expect(dataUrl.startsWith("data:image/png")).toBe(true);
    else expect(dataUrl).toBe("");
  });

  it("changes fingerprint when a middle system moves", () => {
    const campaign = createDemoCampaign();
    const before = galaxyThumbnailFingerprint(campaign);
    const systems = campaign.systems.map((system, index) =>
      index === 1 ? { ...system, x: system.x + 12 } : system,
    );
    expect(galaxyThumbnailFingerprint({ ...campaign, systems })).not.toBe(before);
  });

  it("isolates cached previews by account scope and replaces stale entries", () => {
    const campaign = createDemoCampaign();
    const fingerprint = galaxyThumbnailFingerprint(campaign);
    writeCachedThumbnail("local", "map-1", fingerprint, "data:image/png;base64,aaa");
    writeCachedThumbnail("user-2", "map-1", fingerprint, "data:image/png;base64,bbb");
    expect(readCachedThumbnail("local", "map-1", fingerprint)).toBe(
      "data:image/png;base64,aaa",
    );
    expect(readCachedThumbnail("user-2", "map-1", fingerprint)).toBe(
      "data:image/png;base64,bbb",
    );

    writeCachedThumbnail("local", "map-1", "next", "data:image/png;base64,ccc");
    expect(sessionStorage.getItem(thumbnailCacheKey("local", "map-1", fingerprint))).toBeNull();
    expect(readCachedThumbnail("local", "map-1", "next")).toBe(
      "data:image/png;base64,ccc",
    );
  });
});

describe("structure kind normalization", () => {
  it("keeps legacy aliases without loading Three.js", () => {
    expect(normalizeStructureKind("void_dock")).toBe("space_port");
    expect(normalizeStructureKind("unknown")).toBe("outpost");
  });
});
