import { describe, expect, it } from "vitest";
import { contrastRatio, contrastingInk, normalizeHex } from "../src/lib/contrast";
import { describeStationTile, stationTileRole } from "../src/lib/stationAccess";
import { buildStationMaze } from "../src/lib/stationMaze";

describe("faction colour contrast helpers", () => {
  it("keeps user colours and picks readable ink", () => {
    expect(normalizeHex("#0A1018")).toBe("#0a1018");
    expect(contrastingInk("#0a1018")).toBe("#e8f0f8");
    expect(contrastingInk("#f4f7fb")).toBe("#060b12");
    expect(contrastRatio("#e8f0f8", "#060b12")).toBeGreaterThan(7);
    expect(contrastRatio("#ff8b9a", "#060b12")).toBeGreaterThan(4.5);
  });
});

describe("station corridor descriptions", () => {
  it("names rooms, occupants, and connections without inventing hidden tiles", () => {
    const maze = buildStationMaze("gate-a", 0);
    expect(stationTileRole(maze, maze.entranceA)).toBe("Boarding Lock A");
    expect(stationTileRole(maze, maze.crownTile)).toBe("Relay Crown chamber");
    const text = describeStationTile({
      maze,
      tile: maze.entranceA,
      occupants: [{ name: "1st Company", faction: "Ultramarines" }],
    });
    expect(text).toContain("Boarding Lock A");
    expect(text).toContain("1st Company, Ultramarines");
    expect(text).toMatch(/Connects to \d+ open square/);
  });
});