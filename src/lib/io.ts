import { z } from "zod";
import type { Campaign, Faction } from "../types/campaign";
import { normalizeCampaignPlay } from "../types/campaign";
import { ensurePlanetCities, normalizeDistrictKind } from "./settlements";
import { normalizeStarClass } from "./stars";
import { normalizePlanetClassification } from "./planetClass";
import { resolvePlanetVisualModelId } from "./planetModels";
import { enforceUniqueSymbolOwnership } from "./factionSymbols";
import { armyStrength, pruneDestroyedArmies } from "./battleResolve";
import { ensureCampaignBattleLog } from "./battleLog";
import { normalizeShip } from "./fleets";
import { normalizeStructureKind } from "./structureMeshes";
import { normalizeTerrainKind } from "./planetTerrain";
import { reportPersistSize, utf8ByteLength } from "./perfDebug";
import { sanitizePlayFederationTurn } from "./play";
import { classifyProjectConfig, normalizeProjectConfig } from "./projectConfig";

const modelCategoryIdSchema = z.enum([
  "swarm",
  "troops",
  "elites",
  "beasts",
  "monsters_vehicles",
  "titans",
]);

const factionModelCategoryConfigSchema = z.object({
  label: z.string().optional(),
  multiplier: z.number().int().nonnegative().optional(),
});

const battleCategoryCasualtySchema = z.object({
  models: z.number().nonnegative(),
  lore: z.number().nonnegative(),
  label: z.string().optional(),
  multiplier: z.number().int().nonnegative().optional(),
});

const battleCasualtyBreakdownSchema = z
  .record(modelCategoryIdSchema, battleCategoryCasualtySchema)
  .optional();

const factionSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  /** Banner this subfaction serves under; omit for a root federation. */
  parentFactionId: z.string().optional(),
  leader: z.string().optional(),
  epithet: z.string().optional(),
  origin: z.string().optional(),
  purpose: z.string().optional(),
  standing: z.string().optional(),
  /** @deprecated Prefer `standing`. Accepted on import for older dossier saves. */
  backstory: z.string().optional(),
  defaultSymbolId: z.string().optional(),
  symbolIds: z.array(z.string()).optional().default([]),
  modelCategories: z
    .record(modelCategoryIdSchema, factionModelCategoryConfigSchema)
    .optional(),
});

const hyperlaneSchema = z.looseObject({
  id: z.string(),
  a: z.string(),
  b: z.string(),
});

const hyperlaneEditsSchema = z.looseObject({
  added: z.array(hyperlaneSchema).default([]),
  removed: z.array(z.string()).default([]),
});

const armySymbolSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  imageDataUrl: z.string(),
});

const characterPlacementSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unknown") }),
  z.object({ kind: z.literal("system"), systemId: z.string() }),
  z.object({
    kind: z.literal("planet"),
    systemId: z.string(),
    planetId: z.string(),
  }),
  z.object({ kind: z.literal("fleet"), fleetId: z.string() }),
  z.object({
    kind: z.literal("army"),
    planetId: z.string(),
    armyId: z.string(),
  }),
]);

const characterFeatSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  detail: z.string().optional(),
});

const characterSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  nickname: z.string().optional(),
  title: z.string().default(""),
  factionId: z.string().optional(),
  affiliation: z.string().optional(),
  status: z.enum(["alive", "lost", "deceased"]).default("alive"),
  experienceLevel: z
    .enum(["green", "regular", "veteran", "elite", "heroic", "legendary"])
    .optional(),
  placement: characterPlacementSchema.optional(),
  location: z.string().default(""),
  background: z.string().optional(),
  feats: z.array(characterFeatSchema).optional(),
  notes: z.string().optional(),
});

const starSystemSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  x: z.number(),
  y: z.number(),
  notes: z.string(),
  starClass: z
    .enum([
      "O",
      "B",
      "A",
      "F",
      "G",
      "K",
      "M",
      "white_dwarf",
      "neutron",
      "pulsar",
      "black_hole",
    ])
    .default("G"),
  dysonSphere: z.boolean().optional().default(false),
  controllingFactionId: z.string().optional(),
});

const sphereDirSchema = z.looseObject({
  x: z.number(),
  y: z.number(),
  z: z.number(),
});

const districtSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  kind: z
    .string()
    .transform((k) => normalizeDistrictKind(k))
    .pipe(
      z.enum([
        "spire",
        "underhive",
        "domed_habitat",
        "docks",
        "bastion",
        "manufactorum",
        "camp",
        "cathedral",
        "reliquary",
        "ruins",
        "supply_station",
      ]),
    ),
  controllingFactionId: z.string().optional(),
  tileIndex: z.number().int().nonnegative(),
  dir: sphereDirSchema,
  notes: z.string().default(""),
});

const citySchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  tileIndex: z.number().int().nonnegative(),
  controllingFactionId: z.string().optional(),
  dir: sphereDirSchema,
  districts: z.array(districtSchema),
  notes: z.string().default(""),
});

const structureSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  kind: z
    .string()
    .transform((k) => normalizeStructureKind(k))
    .pipe(
      z.enum([
        "space_port",
        "ore_mine",
        "trench_line",
        "relay",
        "relay_crown",
        "outpost",
        "ruins_site",
        "supply_network",
      ]),
    ),
  tileIndex: z.number().int().nonnegative(),
  dir: sphereDirSchema,
  controllingFactionId: z.string().optional(),
  notes: z.string().default(""),
});

const armySchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  factionId: z.string(),
  symbolId: z.string().optional(),
  dir: sphereDirSchema,
  notes: z.string().default(""),
  strengthPercent: z.number().min(0).max(100).optional().default(100),
});

const battleSideParticipantSchema = z.looseObject({
  factionId: z.string(),
  casualtyBreakdown: battleCasualtyBreakdownSchema,
  casualties: z.number().optional(),
});

const battleEntrySchema = z.looseObject({
  id: z.string(),
  date: z.string(),
  summary: z.string(),
  outcome: z.string(),
  attackerFactionId: z.string().optional(),
  defenderFactionId: z.string().optional(),
  attackerParticipants: z.array(battleSideParticipantSchema).optional(),
  defenderParticipants: z.array(battleSideParticipantSchema).optional(),
  attackerArmyId: z.string().optional(),
  defenderArmyId: z.string().optional(),
  attackerSupportArmyIds: z.array(z.string()).optional(),
  defenderSupportArmyIds: z.array(z.string()).optional(),
  attackerVp: z.number().optional(),
  defenderVp: z.number().optional(),
  attackerCasualties: z.number().optional(),
  defenderCasualties: z.number().optional(),
  attackerCasualtyBreakdown: battleCasualtyBreakdownSchema,
  defenderCasualtyBreakdown: battleCasualtyBreakdownSchema,
  attackerStrengthLostPct: z.number().optional(),
  defenderStrengthLostPct: z.number().optional(),
  victoryKind: z
    .enum([
      "decisive",
      "major",
      "minor",
      "pyrrhic",
      "draw",
      "heroic",
      "epochal",
    ])
    .optional(),
  victorFactionId: z.string().nullable().optional(),
  victorFactionIds: z.array(z.string()).optional(),
  favorite: z.boolean().optional(),
  characterOutcomes: z
    .array(
      z.object({
        characterId: z.string(),
        fate: z.enum(["survived", "deceased", "lost"]),
      }),
    )
    .optional(),
  killedCharacterIds: z.array(z.string()).optional(),
});

const campaignBattleLogEntrySchema = battleEntrySchema.extend({
  theater: z.enum(["planetary", "space"]).default("planetary"),
  planetId: z.string().optional(),
  systemId: z.string().optional(),
  /** Chronicle title (e.g. "Fall of the Gate") — must persist through save/load. */
  name: z.string().optional(),
  locationLabel: z.string().default(""),
  attackerFleetId: z.string().optional(),
  defenderFleetId: z.string().optional(),
});

const famousBattleSiteSchema = z.looseObject({
  id: z.string(),
  battleId: z.string(),
  tileIndex: z.number().int().nonnegative(),
  dir: sphereDirSchema,
  tier: z.enum(["heroic", "epochal"]),
  date: z.string(),
  attackerCommander: z.string(),
  defenderCommander: z.string(),
  attackerForceStrength: z.number(),
  defenderForceStrength: z.number(),
  attackerVp: z.number(),
  defenderVp: z.number(),
  victorFactionId: z.string(),
  victorFactionIds: z.array(z.string()).optional(),
  victorLabel: z.string(),
});

const shipRoleSchema = z.preprocess((v) => {
  if (typeof v !== "string") return v;
  const legacy: Record<string, string> = {
    corvette: "escort",
    destroyer: "line",
    light_cruiser: "line",
    cruiser: "line",
    battlecruiser: "line",
    grand_cruiser: "line",
    battleship: "flagship",
    titan: "flagship",
    colossus: "flagship",
    science: "escort",
    construction: "transport",
  };
  return legacy[v] ?? v;
}, z.enum(["flagship", "line", "escort", "transport"]));

const shipSchema = z
  .looseObject({
    id: z.string(),
    name: z.string(),
    role: shipRoleSchema.optional(),
    /** Legacy field — migrated to `role`. */
    chassis: shipRoleSchema.optional(),
    notes: z.string().default(""),
    cargoBp: z.number().nonnegative().optional(),
    embarkedArmyIds: z.array(z.string()).optional(),
    embarkedArmies: z.array(armySchema).optional(),
  })
  .transform((s) => ({
    ...s,
    id: s.id,
    name: s.name,
    role: s.role ?? s.chassis ?? ("line" as const),
    notes: s.notes,
    cargoBp: s.cargoBp,
    embarkedArmyIds: s.embarkedArmyIds,
    embarkedArmies: s.embarkedArmies,
  }));

const fleetLocationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("system"),
    systemId: z.string(),
  }),
  z.object({
    kind: z.literal("orbit"),
    systemId: z.string(),
    planetId: z.string(),
  }),
]);

const fleetSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  factionId: z.string(),
  symbolId: z.string().optional(),
  ships: z.array(shipSchema).default([]),
  location: fleetLocationSchema,
  notes: z.string().default(""),
  status: z.enum(["alive", "lost", "dead"]).optional(),
});

const timelineEventSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  timeSec: z.number().nonnegative(),
  summary: z.string().default(""),
  significance: z
    .enum(["normal", "notable", "important"])
    .default("normal"),
});

const galaxyHistoryFleetSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  factionId: z.string(),
  location: fleetLocationSchema,
});

const galaxyHistoryFrameSchema = z.looseObject({
  id: z.string(),
  timeSec: z.number().nonnegative(),
  label: z.string().optional(),
  systemOwners: z.record(z.string(), z.string()).default({}),
  contestedSystems: z.record(z.string(), z.array(z.string())).default({}),
  fleets: z.array(galaxyHistoryFleetSchema).default([]),
});

const campaignTimelineSchema = z
  .looseObject({
    frames: z.array(galaxyHistoryFrameSchema).default([]),
    events: z.array(timelineEventSchema).default([]),
    /** Legacy field from video-based chronicle; ignored on import. */
    videoUrl: z.string().optional(),
  })
  .transform(({ frames, events, videoUrl: _videoUrl, ...rest }) => ({
    ...rest,
    frames,
    events,
  }));

const planetSchema = z.looseObject({
  id: z.string(),
  systemId: z.string(),
  name: z.string(),
  orbitIndex: z.number(),
  type: z.enum([
    "hive",
    "forge",
    "agri",
    "death",
    "shrine",
    "feudal",
    "fortress",
    "homeworld",
    "trade",
    "mining",
    "archaeological",
    "abandoned_colony",
    "asteroid_belt",
    "warp_gate",
    "custom",
  ]),
  customTypeLabel: z.string().optional(),
  classification: z
    .enum([
      "ice",
      "tundra",
      "water",
      "islands",
      "jungle",
      "earthlike",
      "super_earth",
      "desert",
      "arid",
      "savannah",
      "swamp",
      "volcanic",
      "magma",
      "toxic",
      "barren",
      "gas_giant",
      "tidally_locked",
    ])
    .default("earthlike"),
  visualModelId: z.string().optional(),
  controllingFactionId: z.string().optional(),
  linkedGateId: z.string().optional(),
  /** Fixed warp-gate station maze catalog id (0–11). */
  stationMazeId: z.number().int().min(0).max(11).optional(),
  notes: z.string().default(""),
  battles: z.array(battleEntrySchema).default([]),
  cities: z.array(citySchema).default([]),
  independentDistricts: z.array(districtSchema).optional().default([]),
  structures: z.array(structureSchema).default([]),
  surfaceReady: z.boolean().optional(),
  tileClaims: z.record(z.string(), z.string()).optional().default({}),
  tileTerrain: z.record(z.string(), z.string()).optional().default({}),
  armies: z.array(armySchema).default([]),
  famousBattleSites: z.array(famousBattleSiteSchema).optional().default([]),
  /** Per-faction BP banks on this world — must survive save/load. */
  buildingPoints: z.record(z.string(), z.number()).optional().default({}),
});

const campaignPlaySchema = z.object({
  active: z.boolean(),
  round: z.number().int().positive().default(1),
  turnOrder: z.array(z.string()).default([]),
  activeFactionId: z.string().nullable().default(null),
  fleetMovementUsed: z.record(z.string(), z.number()).optional().default({}),
  fleetBattledIds: z.array(z.string()).optional().default([]),
  fleetLandingsUsed: z.record(z.string(), z.number()).optional().default({}),
  /** Legacy — migrated into fleetMovementUsed. */
  movedFleetIds: z.array(z.string()).optional().default([]),
  movedArmyIds: z.array(z.string()).default([]),
  armyMovementUsed: z.record(z.string(), z.number()).optional().default({}),
  armyCampEnteredRound: z
    .record(z.string(), z.number())
    .optional()
    .default({}),
  incomePaidThroughRound: z
    .record(z.string(), z.number())
    .optional()
    .default({}),
  playerEmailsByFactionId: z
    .record(z.string(), z.unknown())
    .optional()
    .default({})
    .transform((seats) => {
      const out: Record<string, string> = {};
      for (const [id, player] of Object.entries(seats)) {
        if (typeof player === "string" && player.trim()) out[id] = player;
      }
      return out;
    }),
  playerOrder: z.array(z.string()).optional().default([]),
  playerDisplayNamesById: z
    .record(z.string(), z.string())
    .optional()
    .default({}),
  coPlayersByFactionId: z
    .record(z.string(), z.unknown())
    .optional()
    .transform((seats) => {
      if (!seats) return undefined;
      const out: Record<string, string[]> = {};
      for (const [id, list] of Object.entries(seats)) {
        if (!Array.isArray(list)) continue;
        const ids = list.filter((p): p is string => typeof p === "string" && Boolean(p.trim()));
        if (ids.length > 0) out[id] = ids;
      }
      return out;
    }),
  roundBreak: z.boolean().optional(),
  unassignedFactionControl: z.enum(["runners", "anyPlayer"]).optional(),
});

const campaignSchema = z.looseObject({
  version: z.literal(1),
  name: z.string(),
  factions: z.array(factionSchema),
  symbols: z.array(armySymbolSchema).default([]),
  systems: z.array(starSystemSchema),
  planets: z.array(planetSchema),
  fleets: z.array(fleetSchema).default([]),
  characters: z.array(characterSchema).default([]),
  hyperlanes: z.array(hyperlaneSchema).optional(),
  hyperlaneEdits: hyperlaneEditsSchema.optional(),
  timeline: campaignTimelineSchema.optional(),
  battleLog: z.array(campaignBattleLogEntrySchema).optional().default([]),
  mapSize: z.number().positive().optional(),
  territoryMode: z
    .enum(["soi", "metaball", "voronoi", "voronoi_soft", "voronoi_shaky"])
    .optional(),
  play: campaignPlaySchema.optional(),
  /**
   * Optional modular project configuration. Unreadable values stay on the
   * campaign so they can be repaired; they do not grant extra tools.
   */
  project: z.unknown().optional(),
});

function normalizeTileTerrain(
  raw: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const kind = normalizeTerrainKind(v);
    if (kind) out[k] = kind;
  }
  return out;
}

/** Check a parsed version 1 campaign without rebuilding settlements or ships. */
export function validateCampaign(data: unknown): void {
  campaignSchema.parse(data);
}

/** Check version 1 campaign JSON without rebuilding settlements or ships. */
export function validateCampaignJson(json: string): void {
  validateCampaign(JSON.parse(json) as unknown);
}

export function parseCampaignJson(json: string): Campaign {
  const data = JSON.parse(json) as unknown;
  const campaign = campaignSchema.parse(data) as Campaign;
  return {
    ...(typeof data === "object" && data ? (data as Campaign) : {}),
    ...campaign,
    symbols: campaign.symbols ?? [],
    fleets: (campaign.fleets ?? []).map((f) => ({
      ...f,
      ships: (f.ships ?? []).map((s) => normalizeShip(s)),
    })),
    characters: campaign.characters ?? [],
    hyperlanes: campaign.hyperlanes,
    hyperlaneEdits: campaign.hyperlaneEdits,
    factions: enforceUniqueSymbolOwnership(
      campaign.factions.map((f) => {
        const legacy = f as Faction & { backstory?: string };
        const { backstory, ...rest } = legacy;
        if (rest.standing?.trim() || !backstory?.trim()) return rest;
        return { ...rest, standing: backstory };
      }),
    ),
    timeline: {
      frames: campaign.timeline?.frames ?? [],
      events: campaign.timeline?.events ?? [],
    },
    battleLog: ensureCampaignBattleLog(campaign),
    mapSize: campaign.mapSize,
    territoryMode: campaign.territoryMode,
    project:
      campaign.project === undefined
        ? undefined
        : classifyProjectConfig(campaign.project) === "valid"
          ? normalizeProjectConfig(campaign.project)
          : campaign.project,
    play: (() => {
      const play = normalizeCampaignPlay(campaign.play);
      if (!play.active) return play;
      // Federation members never hold a turn seat — collapse to banner heads.
      return sanitizePlayFederationTurn({ ...campaign, play });
    })(),
    systems: campaign.systems.map((s) => {
      const hasGate = campaign.planets.some(
        (p) => p.systemId === s.id && p.type === "warp_gate",
      );
      return {
        ...s,
        starClass: normalizeStarClass(s.starClass),
        dysonSphere: Boolean(s.dysonSphere) || hasGate,
      };
    }),
    planets: campaign.planets.map((p) => {
      const classification = normalizePlanetClassification(p.classification);
      const ensured = ensurePlanetCities({
        ...p,
        classification,
        visualModelId: resolvePlanetVisualModelId(
          classification,
          p.visualModelId,
          p.id,
        ),
        structures: p.structures ?? [],
        cities: p.cities ?? [],
        independentDistricts: p.independentDistricts ?? [],
        armies: p.armies ?? [],
      });
      return {
        ...ensured,
        tileClaims: ensured.tileClaims ?? {},
        tileTerrain: normalizeTileTerrain(
          p.tileTerrain ?? ensured.tileTerrain ?? {},
        ),
        armies: pruneDestroyedArmies(
          (ensured.armies ?? []).map((a) => ({
            ...a,
            strengthPercent: armyStrength(a),
          })),
        ),
        famousBattleSites: p.famousBattleSites ?? [],
        structures: ensured.structures ?? [],
        independentDistricts: ensured.independentDistricts ?? [],
        buildingPoints: p.buildingPoints ?? {},
      };
    }),
  };
}

export function serializeCampaign(campaign: Campaign): string {
  const json = JSON.stringify(campaign, null, 2);
  reportPersistSize(utf8ByteLength(json), "serializeCampaign");
  return json;
}

export function downloadCampaign(campaign: Campaign, filename?: string) {
  const blob = new Blob([serializeCampaign(campaign)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download =
    filename ??
    `${campaign.name.replace(/[^\w-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "galaxy"}.json`;
  // Must stay in the user-gesture stack: append + click (not just a.click()).
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke after the browser has a chance to start the download.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function readCampaignFile(file: File): Promise<Campaign> {
  const text = await file.text();
  return parseCampaignJson(text);
}
