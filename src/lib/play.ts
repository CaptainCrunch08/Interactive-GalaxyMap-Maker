import type { Campaign, CampaignPlay } from "../types/campaign";
import {
  inactivePlayState,
  normalizeCampaignPlay,
} from "../types/campaign";
import {
  areFederated,
  federationMemberIds,
  federationTurnOrder,
  interleavedPlayerTurnOrder,
} from "./federation";

/**
 * Local actor identity for Play command checks (guest id / Access email).
 * Set from CloudBootstrap / setCloudUserEmail — used so the GM cannot move
 * another player's fleets/detachments on their turn.
 */
let playActorIdentity: string | null = null;
/**
 * Local/hotseat play leaves this true. Cloud players may control an unseated
 * faction only when the campaign setting allows it; Owner and Game Master
 * always may. Spectators never act.
 */
let playActorMayControlUnassigned = true;

export function setPlayActorIdentity(identity: string | null): void {
  playActorIdentity = identity?.trim().toLowerCase() || null;
}

export function getPlayActorIdentity(): string | null {
  return playActorIdentity;
}

export function setPlayActorMayControlUnassigned(allowed: boolean): void {
  playActorMayControlUnassigned = allowed;
}

export function getPlayActorMayControlUnassigned(): boolean {
  return playActorMayControlUnassigned;
}

/** True when players may act for a faction that has no seat. */
export function playersMayControlUnassigned(play: CampaignPlay): boolean {
  return play.unassignedFactionControl === "anyPlayer";
}

/** True when a seated turn belongs to `identity` (or the seat is open and allowed). */
export function isUsersPlayTurn(
  campaign: Campaign,
  identity?: string | null,
): boolean {
  const play = normalizeCampaignPlay(campaign.play);
  if (!play.active || !play.activeFactionId) return !play.active;
  const holders = seatHolders(play, play.activeFactionId);
  if (holders.length === 0) return playActorMayControlUnassigned;
  const actor = (identity ?? playActorIdentity)?.trim().toLowerCase() || null;
  return Boolean(actor && holders.includes(actor));
}

/** Seated player plus any co-players of a faction (normalized play). */
export function seatHolders(play: CampaignPlay, factionId: string): string[] {
  const primary = play.playerEmailsByFactionId?.[factionId];
  return primary ? [primary, ...(play.coPlayersByFactionId?.[factionId] ?? [])] : [];
}

/**
 * True when the active Play faction may command / spend for `unitFactionId`
 * (same faction or federation head controlling a member), AND the local user
 * is the seated player for that turn when a seat is assigned.
 * Owner/GM gets no bypass — only the seated player moves ships/detachments.
 */
export function activePlayerControlsFaction(
  campaign: Campaign,
  unitFactionId: string | undefined | null,
  actorIdentity?: string | null,
): boolean {
  const play = normalizeCampaignPlay(campaign.play);
  if (!play.active) return true;
  if (!play.activeFactionId || !unitFactionId) return false;
  if (
    !areFederated(campaign.factions, play.activeFactionId, unitFactionId)
  ) {
    return false;
  }
  return isUsersPlayTurn(campaign, actorIdentity ?? playActorIdentity);
}

/** Faction ids the active player may move / spend for this turn. */
export function playControlledFactionIds(campaign: Campaign): string[] {
  const play = normalizeCampaignPlay(campaign.play);
  if (!play.active || !play.activeFactionId) return [];
  return federationMemberIds(campaign.factions, play.activeFactionId);
}

export type PlayUnitKind = "fleet" | "army";

/** How many hexes a detachment may travel per turn. */
export const ARMY_MOVE_RANGE = 3;

/** Move points each fleet gets per turn. */
export const FLEET_MOVE_POINTS = 3;

/** Max detachments a fleet may land (disembark) per turn. */
export const FLEET_LANDING_LIMIT = 2;

export function fleetLandingsUsed(
  play: CampaignPlay,
  fleetId: string,
): number {
  const n = play.fleetLandingsUsed?.[fleetId] ?? 0;
  return Math.max(0, Math.floor(n));
}

export function fleetLandingsRemaining(
  play: CampaignPlay,
  fleetId: string,
): number {
  return Math.max(0, FLEET_LANDING_LIMIT - fleetLandingsUsed(play, fleetId));
}

export function withFleetLandingUsed(
  play: CampaignPlay,
  fleetId: string,
): Pick<CampaignPlay, "fleetLandingsUsed"> {
  return {
    fleetLandingsUsed: {
      ...(play.fleetLandingsUsed ?? {}),
      [fleetId]: fleetLandingsUsed(play, fleetId) + 1,
    },
  };
}

export function armyMovementUsed(
  play: CampaignPlay,
  armyId: string,
): number {
  const used = play.armyMovementUsed?.[armyId] ?? 0;
  return Math.max(0, Math.min(ARMY_MOVE_RANGE, Math.floor(used)));
}

export function armyMovementRemaining(
  play: CampaignPlay,
  armyId: string,
): number {
  return Math.max(0, ARMY_MOVE_RANGE - armyMovementUsed(play, armyId));
}

export function fleetMovementUsed(
  play: CampaignPlay,
  fleetId: string,
): number {
  const used = play.fleetMovementUsed?.[fleetId] ?? 0;
  return Math.max(0, Math.min(FLEET_MOVE_POINTS, Math.floor(used)));
}

export function fleetMovementRemaining(
  play: CampaignPlay,
  fleetId: string,
): number {
  return Math.max(0, FLEET_MOVE_POINTS - fleetMovementUsed(play, fleetId));
}

export function fleetHasBattled(play: CampaignPlay, fleetId: string): boolean {
  return (play.fleetBattledIds ?? []).includes(fleetId);
}

/** Spend `cost` MP on a fleet; returns updated play partial fields. */
export function withFleetMpSpent(
  play: CampaignPlay,
  fleetId: string,
  cost: number,
): Pick<CampaignPlay, "fleetMovementUsed"> {
  const spend = Math.max(0, Math.floor(cost));
  const used = Math.min(
    FLEET_MOVE_POINTS,
    fleetMovementUsed(play, fleetId) + spend,
  );
  return {
    fleetMovementUsed: {
      ...(play.fleetMovementUsed ?? {}),
      [fleetId]: used,
    },
  };
}

/** Mark fleet as having battled and exhaust remaining MP. */
export function withFleetBattled(
  play: CampaignPlay,
  fleetId: string,
): Pick<CampaignPlay, "fleetMovementUsed" | "fleetBattledIds"> {
  const battled = play.fleetBattledIds ?? [];
  return {
    fleetMovementUsed: {
      ...(play.fleetMovementUsed ?? {}),
      [fleetId]: FLEET_MOVE_POINTS,
    },
    fleetBattledIds: battled.includes(fleetId)
      ? battled
      : [...battled, fleetId],
  };
}

/** Exhaust a detachment's remaining hexes for the turn (claim / battle). */
export function withArmyActionsExhausted(
  play: CampaignPlay,
  armyId: string,
): Pick<CampaignPlay, "armyMovementUsed" | "movedArmyIds"> {
  const moved = play.movedArmyIds ?? [];
  return {
    armyMovementUsed: {
      ...(play.armyMovementUsed ?? {}),
      [armyId]: ARMY_MOVE_RANGE,
    },
    movedArmyIds: moved.includes(armyId) ? moved : [...moved, armyId],
  };
}

/** Why a unit move was blocked in Play mode (null = allowed). */
export function playMoveBlockReason(
  campaign: Campaign,
  unitFactionId: string,
  unitId: string,
  kind: PlayUnitKind,
  opts?: { mpCost?: number },
): string | null {
  const play = normalizeCampaignPlay(campaign.play);
  if (!play.active) return null;
  if (!activePlayerControlsFaction(campaign, unitFactionId)) {
    if (!isUsersPlayTurn(campaign)) {
      return "Waiting for the seated player — you can't move their units";
    }
    return "Only the active federation can move these units";
  }
  if (kind === "fleet") {
    const need = opts?.mpCost ?? 1;
    const left = fleetMovementRemaining(play, unitId);
    if (left < need) {
      return left <= 0
        ? `This fleet has used all ${FLEET_MOVE_POINTS} move points this turn`
        : `Need ${need} move point${need === 1 ? "" : "s"} (have ${left})`;
    }
    return null;
  }
  if (armyMovementRemaining(play, unitId) <= 0) {
    return `This detachment has used all ${ARMY_MOVE_RANGE} hexes this turn`;
  }
  return null;
}

export function playIsActive(campaign: Campaign): boolean {
  return normalizeCampaignPlay(campaign.play).active;
}

export function withPlay(
  campaign: Campaign,
  play: CampaignPlay | Partial<CampaignPlay> | null,
): Campaign {
  if (play == null) {
    return { ...campaign, play: inactivePlayState() };
  }
  return {
    ...campaign,
    play: normalizeCampaignPlay({
      ...normalizeCampaignPlay(campaign.play),
      ...play,
    }),
  };
}

export function turnLabel(
  round: number,
  factionName: string,
): string {
  return `R${round} · ${factionName}`;
}

/** Sanitize saved turn order / active id to federation heads only. */
export function sanitizePlayFederationTurn(
  campaign: Campaign,
): CampaignPlay {
  const play = normalizeCampaignPlay(campaign.play);
  // Prefer preserving an interleaved order already stored in turnOrder.
  // Rebuild from seats when the saved order is empty or stale.
  let turnOrder = federationTurnOrder(campaign.factions, play.turnOrder);
  const assignedCount = Object.keys(play.playerEmailsByFactionId ?? {}).length;
  if (assignedCount > 0) {
    const rebuilt = interleavedPlayerTurnOrder(
      campaign.factions,
      play.playerEmailsByFactionId,
      play.playerOrder,
      play.turnOrder,
    );
    // Keep saved order if it still lists the same set of roots.
    const sameSet =
      turnOrder.length === rebuilt.length &&
      turnOrder.every((id) => rebuilt.includes(id));
    turnOrder = sameSet && play.turnOrder.length > 0 ? turnOrder : rebuilt;
  }
  let activeFactionId = play.activeFactionId;
  if (activeFactionId) {
    const banner =
      federationTurnOrder(campaign.factions, [activeFactionId])[0] ?? null;
    activeFactionId = banner;
    if (activeFactionId && !turnOrder.includes(activeFactionId)) {
      activeFactionId = turnOrder[0] ?? null;
    }
  } else if (play.active && !play.roundBreak && turnOrder.length > 0) {
    activeFactionId = turnOrder[0]!;
  }
  return {
    ...play,
    turnOrder,
    activeFactionId,
  };
}

export { federationTurnOrder, interleavedPlayerTurnOrder };

/** Unique seated players (by identity) who have at least one root faction. */
export function seatedPlayerIds(
  play: CampaignPlay,
  factions: Campaign["factions"],
): string[] {
  const roots = new Set(
    federationTurnOrder(factions).map((id) => id),
  );
  const order: string[] = [];
  for (const id of play.playerOrder ?? []) {
    const key = id.trim().toLowerCase();
    if (!key || order.includes(key)) continue;
    const hasFaction = Object.entries(play.playerEmailsByFactionId ?? {}).some(
      ([fid, email]) => roots.has(fid) && email === key,
    );
    if (hasFaction) order.push(key);
  }
  for (const [fid, email] of Object.entries(play.playerEmailsByFactionId ?? {})) {
    if (!roots.has(fid)) continue;
    const key = email.trim().toLowerCase();
    if (key && !order.includes(key)) order.push(key);
  }
  return order;
}

export function playerDisplayName(
  play: CampaignPlay,
  identity: string | null | undefined,
): string | null {
  if (!identity) return null;
  const key = identity.trim().toLowerCase();
  const named = play.playerDisplayNamesById?.[key]?.trim();
  return named || null;
}
