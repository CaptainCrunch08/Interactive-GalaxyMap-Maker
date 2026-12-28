import type { Faction, Planet, SphereDir } from "../types/campaign";
import { isDetachmentTileBlocked } from "./armyActions";
import { areFederated } from "./federation";
import {
  buildHexSphere,
  hexTileDistance,
  nearestTileIndex,
  type HexSphere,
} from "./hexSphere";
import {
  normalizeTerrainKind,
  sampleTerrainAtDirection,
} from "./planetTerrain";
import { isSettlementForbiddenTerrain } from "./terrainGenerate";
import { SETTLEMENT_HEX_FREQUENCY } from "./settlements";

/** Max hex distance from the aimed tile when not landing on a Space Port. */
export const LANDING_SCATTER_RANGE = 4;

function planetSphere(): HexSphere {
  return buildHexSphere(SETTLEMENT_HEX_FREQUENCY);
}

function portOwnedByFaction(
  ownerId: string | undefined | null,
  factionId: string,
  factions: Faction[],
): boolean {
  if (!ownerId) return false;
  if (ownerId === factionId) return true;
  return factions.length > 0 && areFederated(factions, ownerId, factionId);
}

/** Controlled docks district or owned space_port structure tile. */
export function isControlledSpacePortTile(
  planet: Planet,
  tileIndex: number,
  factionId: string,
  factions: Faction[] = [],
): boolean {
  for (const city of planet.cities ?? []) {
    for (const d of city.districts) {
      if (
        d.kind === "docks" &&
        d.tileIndex === tileIndex &&
        portOwnedByFaction(d.controllingFactionId, factionId, factions)
      ) {
        return true;
      }
    }
  }
  for (const d of planet.independentDistricts ?? []) {
    if (
      d.kind === "docks" &&
      d.tileIndex === tileIndex &&
      portOwnedByFaction(d.controllingFactionId, factionId, factions)
    ) {
      return true;
    }
  }
  return (planet.structures ?? []).some(
    (s) =>
      s.kind === "space_port" &&
      s.tileIndex === tileIndex &&
      portOwnedByFaction(s.controllingFactionId, factionId, factions),
  );
}

function isLandableTile(planet: Planet, sphere: HexSphere, tileIndex: number): boolean {
  const dir = sphere.tiles[tileIndex]?.center;
  if (!dir) return false;
  const override = normalizeTerrainKind(planet.tileTerrain?.[String(tileIndex)]);
  const sample = sampleTerrainAtDirection(
    dir.x,
    dir.y,
    dir.z,
    planet.id,
    planet.classification,
    planet.type,
    override,
  );
  return !isSettlementForbiddenTerrain(sample.kind);
}

/**
 * Resolve where a detachment lands after the player aims at a hex.
 * Controlled Space Port → exact tile (if empty). Otherwise → random empty
 * land tile within LANDING_SCATTER_RANGE hexes of the aim.
 * Never stacks on another detachment (friend or foe).
 */
export function resolveLandingTile(
  planet: Planet,
  aimTileIndex: number,
  factionId: string,
  factions: Faction[] = [],
  excludeArmyId?: string | null,
): { tileIndex: number; exactPort: boolean } | null {
  const empty = (tile: number) =>
    !isDetachmentTileBlocked(planet, tile, excludeArmyId);

  if (
    isControlledSpacePortTile(planet, aimTileIndex, factionId, factions) &&
    empty(aimTileIndex)
  ) {
    return { tileIndex: aimTileIndex, exactPort: true };
  }

  const sphere = planetSphere();
  const n = sphere.tiles.length;
  const aim = Math.max(0, Math.min(n - 1, Math.floor(aimTileIndex)));

  // Near-miss on a tall/wide port mesh: aim one hex off still snaps to the port.
  let nearestPort: number | null = null;
  let nearestPortDist = Infinity;
  for (let i = 0; i < n; i++) {
    if (!isControlledSpacePortTile(planet, i, factionId, factions)) continue;
    if (!empty(i)) continue;
    const dist = hexTileDistance(sphere, aim, i);
    if (!Number.isFinite(dist) || dist > 1) continue;
    if (dist < nearestPortDist) {
      nearestPortDist = dist;
      nearestPort = i;
    }
  }
  if (nearestPort != null) {
    return { tileIndex: nearestPort, exactPort: true };
  }

  const candidates: number[] = [];
  for (let i = 0; i < n; i++) {
    const dist = hexTileDistance(sphere, aim, i);
    if (!Number.isFinite(dist) || dist > LANDING_SCATTER_RANGE) continue;
    if (!isLandableTile(planet, sphere, i)) continue;
    if (!empty(i)) continue;
    candidates.push(i);
  }

  if (candidates.length === 0) return null;
  const tileIndex =
    candidates[Math.floor(Math.random() * candidates.length)]!;
  return { tileIndex, exactPort: false };
}

export function dirForTileIndex(tileIndex: number): SphereDir {
  const sphere = planetSphere();
  const c = sphere.tiles[tileIndex]?.center ?? { x: 0, y: 1, z: 0 };
  return { x: c.x, y: c.y, z: c.z };
}

export function tileIndexFromDir(dir: SphereDir): number {
  return nearestTileIndex(planetSphere(), dir);
}
