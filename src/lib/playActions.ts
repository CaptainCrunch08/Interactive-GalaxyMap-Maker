import { z } from "zod";

/**
 * Gameplay actions a player may send instead of a whole campaign. Each is the
 * name of a campaign store action plus its arguments; the server replays it on
 * the stored campaign with the same rules the browser uses.
 */

const id = z.string().min(1).max(80);
const tile = z.number().int().min(0).max(100_000);
const dir = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict();
const amount = z.number().int().min(0).max(1_000_000).optional();
const count = z.number().finite().min(0).max(1_000_000_000);
const vp = z.number().finite().min(0).max(1_000_000);
const pct = z.number().finite().min(0).max(100);
const ids = z.array(id).max(256);

const location = z.union([
  z.object({ kind: z.literal("system"), systemId: id }).strict(),
  z.object({ kind: z.literal("orbit"), systemId: id, planetId: id }).strict(),
]);

const casualties = z.record(
  z.enum(["swarm", "troops", "elites", "beasts", "monsters_vehicles", "titans"]),
  z
    .object({
      models: count,
      lore: count,
      label: z.string().max(80).optional(),
      multiplier: count.optional(),
    })
    .strict(),
);

const participants = z
  .array(
    z
      .object({ factionId: id, casualtyBreakdown: casualties.optional(), casualties: count.optional() })
      .strict(),
  )
  .max(32);

const groundResult = z
  .object({
    attackerVp: vp,
    defenderVp: vp,
    attackerCasualties: count,
    defenderCasualties: count,
    attackerCasualtyBreakdown: casualties.optional(),
    defenderCasualtyBreakdown: casualties.optional(),
    attackerParticipants: participants.optional(),
    defenderParticipants: participants.optional(),
    attackerStrengthLostPct: pct,
    defenderStrengthLostPct: pct,
    attackerSupportArmyIds: ids.optional(),
    defenderSupportArmyIds: ids.optional(),
    killedCharacterIds: ids.optional(),
    characterOutcomes: z
      .array(
        z
          .object({ characterId: id, fate: z.enum(["survived", "deceased", "lost"]) })
          .strict(),
      )
      .max(256)
      .optional(),
    favorite: z.boolean().optional(),
    description: z.string().max(4000).optional(),
  })
  .strict();

const spaceResult = z
  .object({
    attackerVp: vp,
    defenderVp: vp,
    attackerFleetDestroyed: z.boolean(),
    defenderFleetDestroyed: z.boolean(),
    attackerFlagshipDestroyed: z.boolean(),
    defenderFlagshipDestroyed: z.boolean(),
  })
  .strict();

const cityBuild = z.tuple([id, id, tile]);

export const PLAY_ACTION_ARGS = {
  moveArmy: z.tuple([id, id, dir]),
  landArmyAtAim: z.tuple([id, id, dir]),
  claimWithArmy: z.tuple([id, id]),
  digTrenchWithArmy: z.tuple([id, id]),
  mergeArmies: z.tuple([id, id, id]),
  seizeRelayCrown: z.tuple([id, id]),
  buildManufactorumAtTile: cityBuild,
  buildBastionAtTile: cityBuild,
  buildOutpostAtTile: cityBuild,
  buildSpireAtTile: cityBuild,
  buildUnderhiveAtTile: cityBuild,
  buildDomedHabitatAtTile: cityBuild,
  buildOreMineAtTile: z.tuple([id, tile]),
  demolishSurfaceAtTile: z.tuple([id, tile]),
  addDistrictAtTile: z.tuple([
    id,
    id,
    tile,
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
  ]),
  recruitDetachment: z.tuple([id]),
  recruitShip: z.union([
    z.tuple([id, z.enum(["flagship", "line", "escort", "transport"])]),
    z.tuple([id, z.enum(["flagship", "line", "escort", "transport"]), id]),
  ]),
  moveFleet: z.tuple([id, location]),
  travelThroughWarpGate: z.tuple([id]),
  boardWarpGate: z.tuple([id]),
  loadTransportCargo: z.union([z.tuple([id]), z.tuple([id, amount])]),
  unloadTransportCargo: z.union([z.tuple([id]), z.tuple([id, amount])]),
  embarkArmyOnEscort: z.tuple([id, id, id]),
  disembarkArmyFromEscort: z.tuple([id, id, id]),
  seizeTransportFleet: z.tuple([id, id]),
  destroyEscortFleet: z.tuple([id, id]),
  transferFleetPower: z.tuple([id, id]),
  transferFleetShip: z.tuple([id, id, id]),
  /** planetId, attackerArmyId, defenderArmyId, tabletop result. */
  resolveBattle: z.tuple([id, id, id, groundResult]),
  /** attackerFleetId, defenderFleetId, tabletop result. */
  resolveSpaceBattle: z.tuple([id, id, spaceResult]),
  endTurn: z.tuple([]),
  startNextRound: z.tuple([]),
  /** First opening of a planet from an older save: the server generates its surface. */
  preparePlanet: z.tuple([id]),
} as const;

export type PlayActionType = keyof typeof PLAY_ACTION_ARGS;

export type PlayAction = {
  [K in PlayActionType]: { type: K; args: z.infer<(typeof PLAY_ACTION_ARGS)[K]> };
}[PlayActionType];

export const PLAY_ACTION_TYPES = Object.keys(PLAY_ACTION_ARGS) as PlayActionType[];

/** Wording for sync messages ("Your fleet move was not applied…"). */
export const PLAY_ACTION_LABELS: Record<PlayActionType, string> = {
  moveArmy: "detachment move",
  landArmyAtAim: "landing",
  claimWithArmy: "claim",
  digTrenchWithArmy: "trench",
  mergeArmies: "detachment merge",
  seizeRelayCrown: "relay crown seizure",
  buildManufactorumAtTile: "construction",
  buildBastionAtTile: "construction",
  buildOutpostAtTile: "construction",
  buildSpireAtTile: "construction",
  buildUnderhiveAtTile: "construction",
  buildDomedHabitatAtTile: "construction",
  buildOreMineAtTile: "construction",
  demolishSurfaceAtTile: "demolition",
  addDistrictAtTile: "construction",
  recruitDetachment: "recruitment",
  recruitShip: "ship recruitment",
  moveFleet: "fleet move",
  travelThroughWarpGate: "warp gate transit",
  boardWarpGate: "boarding",
  loadTransportCargo: "cargo loading",
  unloadTransportCargo: "cargo unloading",
  embarkArmyOnEscort: "embarkation",
  disembarkArmyFromEscort: "disembarkation",
  seizeTransportFleet: "transport seizure",
  destroyEscortFleet: "escort attack",
  transferFleetPower: "fleet transfer",
  transferFleetShip: "ship transfer",
  resolveBattle: "battle report",
  resolveSpaceBattle: "space battle report",
  endTurn: "end of turn",
  startNextRound: "round start",
  preparePlanet: "planet preparation",
};

/** Only those who run the campaign (Owner / Game Master) may send these. */
export const CAMPAIGN_RUNNER_ACTIONS: ReadonlySet<PlayActionType> = new Set(["startNextRound"]);

/** Not gameplay: allowed for any player at any time. */
export const ANYTIME_ACTIONS: ReadonlySet<PlayActionType> = new Set(["preparePlanet"]);

export function isPlayActionType(value: unknown): value is PlayActionType {
  return typeof value === "string" && Object.hasOwn(PLAY_ACTION_ARGS, value);
}

export type ParsedPlayAction = { ok: true; action: PlayAction } | { ok: false; error: string };

export function parsePlayAction(value: unknown): ParsedPlayAction {
  if (!value || typeof value !== "object") return { ok: false, error: "Action is required" };
  const { type, args } = value as { type?: unknown; args?: unknown };
  if (!isPlayActionType(type)) return { ok: false, error: "Unknown action" };
  const parsed = PLAY_ACTION_ARGS[type].safeParse(args ?? []);
  if (!parsed.success) return { ok: false, error: `Invalid arguments for ${type}` };
  return { ok: true, action: { type, args: parsed.data } as PlayAction };
}

/** Client-chosen action id: retries reuse it so the server applies an action once. */
export const ACTION_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
