import { describe, expect, it } from "vitest";
import { buildStationMaze } from "../src/lib/stationMaze";
import { stationVisibleWalkableTiles } from "../src/lib/stationVision";
import type { Planet } from "../src/types/campaign";

describe("station vision", () => {
  it("shows the full maze in Edit Galaxy while play is active", () => {
    const maze = buildStationMaze("gate-edit", 0);
    const planet = {
      id: "gate-edit",
      type: "warp_gate",
      armies: [],
      structures: [],
    } as unknown as Planet;

    const fogged = stationVisibleWalkableTiles({
      maze,
      planet,
      playActive: true,
      viewerFactionId: "imperium",
    });
    expect(fogged).not.toBeNull();
    expect(fogged!.size).toBeLessThan(maze.walkable.size);

    expect(
      stationVisibleWalkableTiles({
        maze,
        planet,
        playActive: true,
        viewerFactionId: "imperium",
        revealAll: true,
      }),
    ).toBeNull();
  });
});
