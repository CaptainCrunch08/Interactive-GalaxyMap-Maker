import type { Army, Planet, PlanetStructure } from "../types/campaign";
import { STRUCTURE_KIND_LABELS } from "../types/campaign";
import { stationAdjacentTiles, stationTileCoord } from "./stationHex";
import type { StationMaze } from "./stationMaze";

export function stationTileRole(maze: StationMaze, tile: number): string {
  if (tile === maze.entranceA) return "Boarding Lock A";
  if (tile === maze.entranceB) return "Boarding Lock B";
  if (tile === maze.crownTile) return "Relay Crown chamber";
  if (maze.chamberTiles.includes(tile)) return "Chamber";
  return "Corridor";
}

/** Gameplay text for one visible station square. Hidden squares are omitted by the caller. */
export function describeStationTile(args: {
  maze: StationMaze;
  tile: number;
  structure?: PlanetStructure;
  occupants: { name: string; faction: string }[];
}): string {
  const { maze, tile, structure, occupants } = args;
  const { x, y } = stationTileCoord(tile);
  const links = [...stationAdjacentTiles(tile, maze.walkable)].filter((n) => n !== tile);
  const parts = [
    `${stationTileRole(maze, tile)} at column ${x + 1}, row ${y + 1}`,
  ];
  if (structure && structure.kind !== "relay_crown") {
    parts.push(
      `${structure.name} (${STRUCTURE_KIND_LABELS[structure.kind] ?? structure.kind})`,
    );
  }
  parts.push(
    occupants.length
      ? `Occupied by ${occupants.map((o) => `${o.name}, ${o.faction}`).join("; ")}`
      : "Empty",
  );
  parts.push(
    links.length
      ? `Connects to ${links.length} open square${links.length === 1 ? "" : "s"}`
      : "No open connections",
  );
  return parts.join(". ");
}

export function armiesOnStationTile(
  armies: Army[],
  tile: number,
  tileOf: (army: Army) => number,
): Army[] {
  return armies.filter((army) => tileOf(army) === tile);
}

export function stationPlanetReady(planet: Planet | undefined): planet is Planet {
  return planet?.type === "warp_gate";
}
