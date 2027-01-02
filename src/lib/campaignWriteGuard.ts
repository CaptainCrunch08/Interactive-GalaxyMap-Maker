import type { Campaign, Faction, Planet } from "../types/campaign";
import { normalizeCampaignPlay } from "../types/campaign";
import { parseCampaignJson } from "./io";
import {
  classifyProjectConfig,
  moduleEnabled,
  normalizeProjectConfig,
  projectConfigsEqual,
} from "./projectConfig";

export type CampaignWriteBlock = {
  message: string;
  code:
    | "invalid_project_config"
    | "project_config_locked"
    | "module_disabled"
    | "invalid_campaign";
};

export type PriorProjectEstablishment =
  | { established: true; project: unknown }
  | { established: false };

const ACTIVE_RECOVERY_UNAVAILABLE =
  "Project systems cannot change during an active campaign. End the campaign first, then repair the configuration. Saved data stays in the project.";

const ACTIVE_RECOVERY_MISMATCH =
  "During an active campaign, an unreadable configuration can only be restored to the last known valid project systems. End the campaign to choose a different configuration.";

const LORE_FIELDS = [
  "leader",
  "epithet",
  "origin",
  "purpose",
  "standing",
] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function parseLoose(value: unknown): Campaign | null {
  try {
    return parseCampaignJson(JSON.stringify(value));
  } catch {
    return null;
  }
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function factionLore(faction: Faction): Record<string, unknown> {
  const lore: Record<string, unknown> = { id: faction.id };
  for (const field of LORE_FIELDS) {
    lore[field] = faction[field] ?? null;
  }
  return lore;
}

function planetSlice(
  planets: Planet[],
  pick: (planet: Planet) => unknown,
): unknown {
  return planets.map((planet) => ({ id: planet.id, data: pick(planet) }));
}

function campaignProjectValue(campaign: unknown): unknown {
  const record = asRecord(campaign);
  if (!record || !("project" in record) || record.project === undefined) {
    return undefined;
  }
  return record.project;
}

/**
 * Walk older campaign bodies, newest first, and return the most recent
 * readable project. Legacy campaigns without `project` count as established.
 */
export function establishedPriorProject(
  olderCampaignsNewestFirst: unknown[],
): PriorProjectEstablishment {
  for (const campaign of olderCampaignsNewestFirst) {
    const project = campaignProjectValue(campaign);
    const status = classifyProjectConfig(project);
    if (status === "legacy") return { established: true, project: undefined };
    if (status === "valid") {
      return { established: true, project: normalizeProjectConfig(project) };
    }
  }
  return { established: false };
}

function incomingMatchesEstablishedPrior(
  incomingHasProject: boolean,
  incomingProject: unknown,
  prior: PriorProjectEstablishment,
): boolean {
  if (!prior.established) return false;
  if (prior.project === undefined) return !incomingHasProject;
  return incomingHasProject && projectConfigsEqual(incomingProject, prior.project);
}

/** Create and import may omit `project`. A present block must be valid. */
export function incomingProjectBlockReason(
  campaign: unknown,
): CampaignWriteBlock | null {
  const record = asRecord(campaign);
  if (!record || !("project" in record) || record.project === undefined) {
    return null;
  }
  const status = classifyProjectConfig(record.project);
  if (status === "valid") return null;
  return {
    code: "invalid_project_config",
    message:
      status === "unsupported"
        ? "This project configuration version is not supported"
        : "This project configuration is not valid",
  };
}

/**
 * Whole-campaign writes: Owners and Game Masters only reach this path.
 * Players cannot change `project`. Disabled modules keep their stored data
 * unless the configuration itself is being repaired or reconfigured while
 * structured play is inactive.
 */
export function campaignWriteBlockReason(
  stored: unknown,
  incoming: unknown,
  options?: {
    freezeModules?: boolean;
    priorProject?: PriorProjectEstablishment;
  },
): CampaignWriteBlock | null {
  const freezeModules = options?.freezeModules !== false;
  const storedCampaign = parseLoose(stored);
  const incomingCampaign = parseLoose(incoming);
  if (!storedCampaign || !incomingCampaign) {
    return { code: "invalid_campaign", message: "Campaign JSON is not valid" };
  }

  const storedRecord = asRecord(stored);
  const incomingRecord = asRecord(incoming);
  const storedProject = storedRecord?.project;
  const incomingProject = incomingRecord?.project;
  const storedStatus = classifyProjectConfig(
    storedRecord && "project" in storedRecord ? storedProject : undefined,
  );
  const incomingHasProject =
    Boolean(incomingRecord) &&
    "project" in incomingRecord! &&
    incomingProject !== undefined;
  const incomingStatus = incomingHasProject
    ? classifyProjectConfig(incomingProject)
    : "legacy";

  if (incomingHasProject && incomingStatus !== "valid") {
    if (same(storedProject, incomingProject)) {
      // Preserve an already-stored unreadable block; do not treat it as a repair.
    } else {
      return incomingProjectBlockReason(incoming);
    }
  }

  if (storedStatus === "valid" && !incomingHasProject) {
    return {
      code: "invalid_project_config",
      message: "A configured project cannot drop its configuration",
    };
  }

  const configChanged =
    storedStatus !== incomingStatus ||
    (storedStatus === "valid" &&
      incomingStatus === "valid" &&
      !projectConfigsEqual(storedProject, incomingProject)) ||
    (storedStatus === "legacy" && incomingHasProject) ||
    ((storedStatus === "invalid" || storedStatus === "unsupported") &&
      incomingStatus === "valid");

  const playActive = normalizeCampaignPlay(storedCampaign.play).active;
  const recovering =
    storedStatus === "invalid" || storedStatus === "unsupported";
  if (configChanged && playActive && !recovering) {
    return {
      code: "project_config_locked",
      message:
        "Project systems cannot change during an active campaign. End the campaign first.",
    };
  }
  if (configChanged && playActive && recovering) {
    const prior = options?.priorProject ?? { established: false };
    if (!prior.established) {
      return {
        code: "project_config_locked",
        message: ACTIVE_RECOVERY_UNAVAILABLE,
      };
    }
    if (
      incomingStatus !== "valid" &&
      !(prior.project === undefined && !incomingHasProject)
    ) {
      return {
        code: "project_config_locked",
        message: ACTIVE_RECOVERY_UNAVAILABLE,
      };
    }
    if (!incomingMatchesEstablishedPrior(incomingHasProject, incomingProject, prior)) {
      return {
        code: "project_config_locked",
        message: ACTIVE_RECOVERY_MISMATCH,
      };
    }
  }

  const freezeCampaign = configChanged ? incomingCampaign : storedCampaign;

  if (
    freezeModules &&
    !moduleEnabled(freezeCampaign, "campaign") &&
    normalizeCampaignPlay(incomingCampaign.play).active
  ) {
    return {
      code: "module_disabled",
      message: "Campaign management is turned off for this project",
    };
  }

  if (
    freezeModules &&
    !moduleEnabled(freezeCampaign, "military") &&
    (!same(storedCampaign.fleets ?? [], incomingCampaign.fleets ?? []) ||
      !same(
        planetSlice(storedCampaign.planets, (planet) => planet.armies ?? []),
        planetSlice(incomingCampaign.planets, (planet) => planet.armies ?? []),
      ))
  ) {
    return {
      code: "module_disabled",
      message: "Military is turned off for this project",
    };
  }

  if (
    freezeModules &&
    !moduleEnabled(freezeCampaign, "warfare") &&
    (!same(storedCampaign.battleLog ?? [], incomingCampaign.battleLog ?? []) ||
      !same(
        planetSlice(storedCampaign.planets, (planet) => ({
          battles: planet.battles ?? [],
          famousBattleSites: planet.famousBattleSites ?? [],
        })),
        planetSlice(incomingCampaign.planets, (planet) => ({
          battles: planet.battles ?? [],
          famousBattleSites: planet.famousBattleSites ?? [],
        })),
      ))
  ) {
    return {
      code: "module_disabled",
      message: "Warfare is turned off for this project",
    };
  }

  if (
    freezeModules &&
    !moduleEnabled(freezeCampaign, "chronicle") &&
    !same(storedCampaign.timeline ?? null, incomingCampaign.timeline ?? null)
  ) {
    return {
      code: "module_disabled",
      message: "Chronicle is turned off for this project",
    };
  }

  if (
    freezeModules &&
    !moduleEnabled(freezeCampaign, "worldbuilding") &&
    (!same(storedCampaign.characters ?? [], incomingCampaign.characters ?? []) ||
      !same(
        storedCampaign.factions.map(factionLore),
        incomingCampaign.factions.map(factionLore),
      ))
  ) {
    return {
      code: "module_disabled",
      message: "Worldbuilding is turned off for this project",
    };
  }

  if (
    freezeModules &&
    !moduleEnabled(freezeCampaign, "economy") &&
    !same(
      planetSlice(
        storedCampaign.planets,
        (planet) => planet.buildingPoints ?? {},
      ),
      planetSlice(
        incomingCampaign.planets,
        (planet) => planet.buildingPoints ?? {},
      ),
    )
  ) {
    return {
      code: "module_disabled",
      message: "Economy is turned off for this project",
    };
  }

  return null;
}
