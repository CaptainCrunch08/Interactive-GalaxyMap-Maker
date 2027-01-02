import type { Campaign } from "../types/campaign";
import type { PlayActionType } from "./playActions";

/** Bump only when stored `project` objects need a migration. */
export const PROJECT_CONFIG_VERSION = 1;

export const PROJECT_MODULE_IDS = [
  "cartography",
  "worldbuilding",
  "military",
  "campaign",
  "economy",
  "warfare",
  "diplomacy",
  "chronicle",
] as const;

export type ProjectModuleId = (typeof PROJECT_MODULE_IDS)[number];

export const PROJECT_PRESET_IDS = [
  "universe",
  "narrative",
  "strategic",
  "custom",
] as const;

export type ProjectPresetId = (typeof PROJECT_PRESET_IDS)[number];

export type ProjectModules = Record<ProjectModuleId, boolean>;

export interface ProjectConfig {
  configVersion: typeof PROJECT_CONFIG_VERSION;
  preset: ProjectPresetId;
  modules: ProjectModules;
}

export interface ResolvedProjectConfig extends ProjectConfig {
  /** True when the campaign predates modular configuration. */
  legacy: boolean;
}

/**
 * Modules whose behaviour is implemented and can be toggled reliably.
 * Diplomacy is identified in the architecture but not exposed yet.
 */
export const IMPLEMENTED_MODULE_IDS = [
  "cartography",
  "worldbuilding",
  "military",
  "campaign",
  "economy",
  "warfare",
  "chronicle",
] as const satisfies readonly ProjectModuleId[];

export type ImplementedModuleId = (typeof IMPLEMENTED_MODULE_IDS)[number];

export const MODULE_LABELS: Record<ProjectModuleId, string> = {
  cartography: "Cartography",
  worldbuilding: "Worldbuilding",
  military: "Military",
  campaign: "Campaign management",
  economy: "Economy",
  warfare: "Warfare",
  diplomacy: "Diplomacy",
  chronicle: "Chronicle",
};

export const MODULE_SUMMARIES: Record<ImplementedModuleId, string> = {
  cartography: "Stars, worlds, hyperlanes, and the galaxy map.",
  worldbuilding: "Faction dossiers, notable characters, and lore notes.",
  military: "Fleets, detachments, and unit movement.",
  campaign: "Structured turns, seats, and round tracking.",
  economy: "Building points, recruiting, and construction during play.",
  warfare: "Battle reports and combat resolution.",
  chronicle: "Recorded map history and galactic events.",
};

/** Cartography is foundational. Other modules list the systems they need. */
export const MODULE_DEPENDENCIES: Record<ProjectModuleId, readonly ProjectModuleId[]> =
  {
    cartography: [],
    worldbuilding: ["cartography"],
    military: ["cartography"],
    campaign: ["cartography", "military"],
    economy: ["cartography", "military", "campaign"],
    warfare: ["cartography", "military"],
    diplomacy: ["cartography", "worldbuilding"],
    chronicle: ["cartography"],
  };

export const PRESET_COPY: Record<
  ProjectPresetId,
  { title: string; summary: string }
> = {
  universe: {
    title: "Fictional Universe",
    summary: "Map a setting and record its peoples, worlds, and history.",
  },
  narrative: {
    title: "Narrative Campaign",
    summary:
      "Run flexible, manually managed play with forces, battles, and a chronicle.",
  },
  strategic: {
    title: "Strategic Campaign",
    summary:
      "Use structured turns and the existing production, movement, and combat rules.",
  },
  custom: {
    title: "Custom Project",
    summary: "Choose the systems this project should use.",
  },
};

const ALL_OFF: ProjectModules = {
  cartography: true,
  worldbuilding: false,
  military: false,
  campaign: false,
  economy: false,
  warfare: false,
  diplomacy: false,
  chronicle: false,
};

function modulesFromEnabled(
  enabled: readonly ImplementedModuleId[],
): ProjectModules {
  const modules = { ...ALL_OFF };
  for (const id of enabled) modules[id] = true;
  return applyModuleDependencies(modules);
}

export const PRESET_MODULES: Record<
  Exclude<ProjectPresetId, "custom">,
  ProjectModules
> = {
  universe: modulesFromEnabled(["cartography", "worldbuilding"]),
  narrative: modulesFromEnabled([
    "cartography",
    "worldbuilding",
    "military",
    "warfare",
    "chronicle",
  ]),
  strategic: modulesFromEnabled([
    "cartography",
    "worldbuilding",
    "military",
    "campaign",
    "economy",
    "warfare",
    "chronicle",
  ]),
};

/** Existing campaigns keep the full current product until someone reconfigures them. */
export const LEGACY_PROJECT_CONFIG: ProjectConfig = {
  configVersion: PROJECT_CONFIG_VERSION,
  preset: "strategic",
  modules: PRESET_MODULES.strategic,
};

const ACTION_MODULES: Partial<Record<PlayActionType, ImplementedModuleId>> = {
  moveArmy: "military",
  landArmyAtAim: "military",
  claimWithArmy: "military",
  digTrenchWithArmy: "military",
  mergeArmies: "military",
  seizeRelayCrown: "military",
  moveFleet: "military",
  travelThroughWarpGate: "military",
  boardWarpGate: "military",
  loadTransportCargo: "military",
  unloadTransportCargo: "military",
  embarkArmyOnEscort: "military",
  disembarkArmyFromEscort: "military",
  seizeTransportFleet: "military",
  destroyEscortFleet: "military",
  transferFleetPower: "military",
  transferFleetShip: "military",
  renameFleet: "military",
  renameArmy: "military",
  buildManufactorumAtTile: "economy",
  buildBastionAtTile: "economy",
  buildOutpostAtTile: "economy",
  buildSpireAtTile: "economy",
  buildUnderhiveAtTile: "economy",
  buildDomedHabitatAtTile: "economy",
  buildOreMineAtTile: "economy",
  demolishSurfaceAtTile: "economy",
  addDistrictAtTile: "economy",
  recruitDetachment: "economy",
  recruitShip: "economy",
  resolveBattle: "warfare",
  resolveSpaceBattle: "warfare",
  addBattleLogEntry: "warfare",
  updateBattleLogEntry: "warfare",
  endTurn: "campaign",
  startNextRound: "campaign",
  addCharacter: "worldbuilding",
  updateCharacter: "worldbuilding",
  deleteCharacter: "worldbuilding",
  addTimelineEvent: "chronicle",
  updateTimelineEvent: "chronicle",
  deleteTimelineEvent: "chronicle",
};

function isPresetId(value: unknown): value is ProjectPresetId {
  return (
    typeof value === "string" &&
    (PROJECT_PRESET_IDS as readonly string[]).includes(value)
  );
}

function isModuleId(value: string): value is ProjectModuleId {
  return (PROJECT_MODULE_IDS as readonly string[]).includes(value);
}

export function applyModuleDependencies(input: Partial<ProjectModules>): ProjectModules {
  const modules: ProjectModules = { ...ALL_OFF, cartography: true };
  for (const id of PROJECT_MODULE_IDS) {
    if (id === "cartography") continue;
    modules[id] = Boolean(input[id]);
  }
  // Diplomacy is not implemented; never persist it as enabled.
  modules.diplomacy = false;
  modules.cartography = true;

  let changed = true;
  while (changed) {
    changed = false;
    for (const id of PROJECT_MODULE_IDS) {
      if (!modules[id]) continue;
      for (const dep of MODULE_DEPENDENCIES[id]) {
        if (!modules[dep]) {
          modules[dep] = true;
          changed = true;
        }
      }
    }
    for (const id of PROJECT_MODULE_IDS) {
      if (modules[id]) continue;
      for (const other of PROJECT_MODULE_IDS) {
        if (modules[other] && MODULE_DEPENDENCIES[other].includes(id)) {
          modules[other] = false;
          changed = true;
        }
      }
    }
  }
  return modules;
}

export function presetProjectConfig(
  preset: Exclude<ProjectPresetId, "custom">,
): ProjectConfig {
  return {
    configVersion: PROJECT_CONFIG_VERSION,
    preset,
    modules: { ...PRESET_MODULES[preset] },
  };
}

export function customProjectConfig(
  modules: Partial<ProjectModules>,
): ProjectConfig {
  return {
    configVersion: PROJECT_CONFIG_VERSION,
    preset: "custom",
    modules: applyModuleDependencies(modules),
  };
}

export function normalizeProjectConfig(value: unknown): ProjectConfig | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as {
    configVersion?: unknown;
    preset?: unknown;
    modules?: unknown;
  };
  if (raw.configVersion !== PROJECT_CONFIG_VERSION) return null;
  if (!isPresetId(raw.preset)) return null;
  const source =
    raw.modules && typeof raw.modules === "object"
      ? (raw.modules as Record<string, unknown>)
      : {};
  const partial: Partial<ProjectModules> = {};
  for (const [key, flag] of Object.entries(source)) {
    if (isModuleId(key)) partial[key] = flag === true;
  }
  const hasStoredFlags = PROJECT_MODULE_IDS.some((id) => id in partial);
  const modules = hasStoredFlags
    ? applyModuleDependencies(partial)
    : raw.preset === "custom"
      ? applyModuleDependencies(partial)
      : { ...PRESET_MODULES[raw.preset] };
  return {
    configVersion: PROJECT_CONFIG_VERSION,
    preset: raw.preset,
    modules,
  };
}

export function resolveProjectConfig(
  campaign: Pick<Campaign, "project"> | null | undefined,
): ResolvedProjectConfig {
  const normalized = normalizeProjectConfig(campaign?.project);
  if (!normalized) {
    return { ...LEGACY_PROJECT_CONFIG, modules: { ...LEGACY_PROJECT_CONFIG.modules }, legacy: true };
  }
  return { ...normalized, modules: { ...normalized.modules }, legacy: false };
}

export function moduleEnabled(
  campaign: Pick<Campaign, "project"> | null | undefined,
  id: ProjectModuleId,
): boolean {
  if (id === "cartography") return true;
  return resolveProjectConfig(campaign).modules[id] === true;
}

export function requiredModuleForAction(
  type: PlayActionType,
): ImplementedModuleId | null {
  return ACTION_MODULES[type] ?? null;
}

export function projectActionBlockReason(
  campaign: Pick<Campaign, "project">,
  type: PlayActionType,
): string | null {
  const required = requiredModuleForAction(type);
  if (!required) return null;
  if (moduleEnabled(campaign, required)) return null;
  return `${MODULE_LABELS[required]} is turned off for this project`;
}

export function enabledImplementedModules(
  config: Pick<ProjectConfig, "modules">,
): ImplementedModuleId[] {
  return IMPLEMENTED_MODULE_IDS.filter((id) => config.modules[id]);
}
