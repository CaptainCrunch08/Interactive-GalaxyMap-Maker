import { createStore, type StateCreator, type StoreApi } from "zustand/vanilla";
import type { Campaign } from "../types/campaign";
import { normalizeCampaignPlay } from "../types/campaign";
import {
  activePlayerControlsFaction,
  getPlayActorIdentity,
  getPlayActorMayControlUnassigned,
  playersMayControlUnassigned,
  setPlayActorIdentity,
  setPlayActorMayControlUnassigned,
} from "../lib/play";
import type { PlayAction } from "../lib/playActions";
import { ensurePlanetSurface } from "../lib/settlements";
import { projectActionBlockReason } from "../lib/projectConfig";
import { campaignStateCreator, type CampaignState } from "./useCampaignStore";

/**
 * Applies gameplay actions to a stored campaign with the same store actions
 * the browser runs, so the server computes every result itself.
 */

export type PlayOutcome =
  | { ok: true; campaign: Campaign; hint: string | null; unchanged?: boolean }
  | { ok: false; reason: string };

const RUNNER_MAP_ID = "server";

let headless: StoreApi<CampaignState> | null = null;

function runnerStore(): StoreApi<CampaignState> {
  headless ??= createStore<CampaignState>()(
    campaignStateCreator as unknown as StateCreator<CampaignState>,
  );
  return headless;
}

/** Store guards that do not check unit control themselves. */
function controlBlock(campaign: Campaign, action: PlayAction, actor: string | null): string | null {
  if (!normalizeCampaignPlay(campaign.play).active) return null;
  const fleets = campaign.fleets ?? [];
  const fleetFaction = (fleetId: string) => fleets.find((f) => f.id === fleetId)?.factionId;
  let factionId: string | undefined;
  switch (action.type) {
    case "transferFleetPower":
    case "transferFleetShip":
    case "resolveSpaceBattle":
      factionId = fleetFaction(action.args[0]);
      break;
    case "mergeArmies": {
      const planet = campaign.planets.find((p) => p.id === action.args[0]);
      factionId = planet?.armies?.find((a) => a.id === action.args[1])?.factionId;
      break;
    }
    case "renameFleet":
      factionId = fleetFaction(action.args[0]);
      break;
    case "renameArmy": {
      const planet = campaign.planets.find((p) => p.id === action.args[0]);
      factionId = planet?.armies?.find((a) => a.id === action.args[1])?.factionId;
      break;
    }
    case "updateCharacter":
    case "deleteCharacter": {
      const characterId = action.args[0];
      factionId = (campaign.characters ?? []).find((c) => c.id === characterId)?.factionId;
      if (!factionId) return "Only characters of a faction you command can be changed";
      break;
    }
    case "addCharacter":
      factionId = action.args[0].factionId;
      if (!factionId) return "Choose a faction you command for this character";
      break;
    default:
      return null;
  }
  if (!factionId) return "Unit not found";
  return activePlayerControlsFaction(campaign, factionId, actor)
    ? null
    : "Only the player whose turn it is can command these units";
}

function invoke(state: CampaignState, action: PlayAction): unknown {
  switch (action.type) {
    case "resolveBattle": {
      const [planetId, attackerArmyId, defenderArmyId, result] = action.args;
      state.openBattleResolve(planetId, attackerArmyId, defenderArmyId);
      if (!runnerStore().getState().battleResolve) return false;
      return runnerStore().getState().resolveBattle(result);
    }
    case "resolveSpaceBattle": {
      const [attackerFleetId, defenderFleetId, result] = action.args;
      state.openSpaceBattleResolve(attackerFleetId, defenderFleetId);
      if (!runnerStore().getState().spaceBattleResolve) return false;
      return runnerStore().getState().resolveSpaceBattle(result);
    }
    case "preparePlanet":
      return false;
    case "renameFleet": {
      const [fleetId, patch] = action.args;
      state.updateFleet(fleetId, patch);
      return true;
    }
    case "renameArmy": {
      const [planetId, armyId, patch] = action.args;
      state.updateArmy(planetId, armyId, patch);
      return true;
    }
    case "addCharacter":
      return state.addCharacter(action.args[0]);
    case "addTimelineEvent":
      return state.addTimelineEvent(action.args[0]);
    case "addBattleLogEntry":
      return state.addBattleLogEntry(action.args[0], action.args[1]);
    default: {
      const fn = state[action.type] as (...args: unknown[]) => unknown;
      return fn(...action.args);
    }
  }
}

/**
 * Run one action as `actor` (the caller's campaign player id). Rejections
 * carry the same explanation the browser shows.
 */
export function applyPlayAction(
  campaign: Campaign,
  action: PlayAction,
  actor: string | null,
  opts?: { runsCampaign?: boolean },
): PlayOutcome {
  const moduleBlock = projectActionBlockReason(campaign, action.type);
  if (moduleBlock) return { ok: false, reason: moduleBlock };
  if (action.type === "preparePlanet") {
    const prepared = preparePlanetSurface(campaign, action.args[0]);
    if (!prepared) return { ok: true, campaign, hint: null, unchanged: true };
    if ("error" in prepared) return { ok: false, reason: prepared.error };
    return { ok: true, campaign: prepared.campaign, hint: null };
  }
  const store = runnerStore();
  const previousActor = getPlayActorIdentity();
  const previousUnassigned = getPlayActorMayControlUnassigned();
  setPlayActorIdentity(actor);
  setPlayActorMayControlUnassigned(
    Boolean(opts?.runsCampaign) || playersMayControlUnassigned(normalizeCampaignPlay(campaign.play)),
  );
  try {
    const block = controlBlock(campaign, action, actor);
    if (block) return { ok: false, reason: block };
    if (
      action.type === "updateCharacter" &&
      action.args[1].factionId &&
      !activePlayerControlsFaction(campaign, action.args[1].factionId, actor)
    ) {
      return { ok: false, reason: "Characters can only be assigned to a faction you command" };
    }
    store.setState({
      campaign,
      maps: { [RUNNER_MAP_ID]: campaign },
      mapOrder: [RUNNER_MAP_ID],
      activeMapId: RUNNER_MAP_ID,
      cloudUserEmail: actor,
      playMoveHint: null,
      battleResolve: null,
      spaceBattleResolve: null,
      galaxyEditorOpen: false,
    });
    const result = invoke(store.getState(), action);
    const after = store.getState();
    if (result === false || result === null || result === 0 || after.campaign === campaign) {
      return { ok: false, reason: after.playMoveHint ?? "That action is not allowed right now" };
    }
    return { ok: true, campaign: after.campaign, hint: after.playMoveHint };
  } finally {
    setPlayActorIdentity(previousActor);
    setPlayActorMayControlUnassigned(previousUnassigned);
    store.setState({ campaign: undefined as unknown as Campaign, maps: {} });
  }
}

/**
 * Generate a planet's surface the first time anyone opens it, so every
 * client sees the same server-generated surface. Null when already prepared.
 */
export function preparePlanetSurface(
  campaign: Campaign,
  planetId: string,
): { campaign: Campaign } | { error: string } | null {
  const planet = campaign.planets.find((p) => p.id === planetId);
  if (!planet) return { error: "Planet not found" };
  if (planet.surfaceReady || planet.type === "asteroid_belt") return null;
  const ensured = ensurePlanetSurface(campaign.factions, planet);
  return {
    campaign: {
      ...campaign,
      planets: campaign.planets.map((p) => (p.id === planetId ? ensured : p)),
    },
  };
}
