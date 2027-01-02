import { useEffect, useMemo, useState } from "react";
import { normalizeCampaignPlay } from "../types/campaign";
import { useCampaignStore } from "../store/useCampaignStore";
import { FactionSwatch } from "./FactionSwatch";
import { formatPlayerLabel } from "../lib/guestIdentity";
import { canRunCampaign } from "../lib/cloudMapsApi";
import {
  isUsersPlayTurn,
  playerDisplayName,
  seatedPlayerIds,
} from "../lib/play";
import { moduleEnabled } from "../lib/projectConfig";

function activeTurnEmail(
  play: ReturnType<typeof normalizeCampaignPlay>,
): string | null {
  if (!play.active || !play.activeFactionId) return null;
  const email = play.playerEmailsByFactionId?.[play.activeFactionId];
  return email?.trim().toLowerCase() || null;
}

export function PlayTurnHud() {
  const campaign = useCampaignStore((s) => s.campaign);
  const playMoveHint = useCampaignStore((s) => s.playMoveHint);
  const startPlayCampaign = useCampaignStore((s) => s.startPlayCampaign);
  const stopPlayCampaign = useCampaignStore((s) => s.stopPlayCampaign);
  const endTurn = useCampaignStore((s) => s.endTurn);
  const startNextRound = useCampaignStore((s) => s.startNextRound);
  const clearPlayMoveHint = useCampaignStore((s) => s.clearPlayMoveHint);
  const cloudUserEmail = useCampaignStore((s) => s.cloudUserEmail);
  const activeMapId = useCampaignStore((s) => s.activeMapId);
  const mapRoles = useCampaignStore((s) => s.mapRoles);
  const cloudSyncHint = useCampaignStore((s) => s.cloudSyncHint);
  const [confirmEnd, setConfirmEnd] = useState(false);

  const play = normalizeCampaignPlay(campaign.play);
  const campaignModuleOn = moduleEnabled(campaign, "campaign");
  const hasFactions = campaign.factions.length > 0;
  const activeFaction = play.activeFactionId
    ? campaign.factions.find((f) => f.id === play.activeFactionId)
    : undefined;
  const role = mapRoles[activeMapId] ?? "owner";
  const seatEmail = activeTurnEmail(play);
  const seatName = seatEmail
    ? formatPlayerLabel(seatEmail, playerDisplayName(play, seatEmail))
    : null;
  const myTurn = play.active && isUsersPlayTurn(campaign, cloudUserEmail);
  // Seated turns: only the seated player commands units (owner/GM included).
  const waitingForOther =
    play.active &&
    Boolean(seatEmail) &&
    !myTurn &&
    role !== "viewer";
  const isViewer = role === "viewer";
  const runsCampaign = canRunCampaign(role);
  const roundBreak = play.active && Boolean(play.roundBreak);
  const mySeat = myTurn && Boolean(seatEmail);

  const playerCount = useMemo(() => {
    const seated = seatedPlayerIds(play, campaign.factions);
    if (seated.length > 0) return seated.length;
    const roster = play.playerOrder?.length ?? 0;
    return roster;
  }, [play, campaign.factions]);

  useEffect(() => {
    if (!playMoveHint) return;
    const t = window.setTimeout(() => clearPlayMoveHint(), 3500);
    return () => window.clearTimeout(t);
  }, [playMoveHint, clearPlayMoveHint]);

  useEffect(() => {
    if (!play.active) setConfirmEnd(false);
  }, [play.active]);

  if (!campaignModuleOn) return null;

  return (
    <div className="flex items-center gap-2 shrink-0">
      {!play.active ? (
        <button
          type="button"
          className="hud-btn"
          disabled={!hasFactions || !runsCampaign}
          title={
            !runsCampaign
              ? "Only the owner or a game master can start the campaign"
              : hasFactions
                ? "Start hotseat — turns rotate across players one faction at a time (assign under Maps → Multiplayer)"
                : "Add factions in Maps → Edit Galaxy first"
          }
          onClick={() => startPlayCampaign()}
        >
          Start campaign
        </button>
      ) : (
        <>
          <div className="hud-panel flex items-center gap-2 px-2.5 py-1 text-[11px]">
            <FactionSwatch color={activeFaction?.color} />
            <span className="text-muted whitespace-nowrap">
              Round {play.round}
            </span>
            {playerCount > 0 && (
              <span
                className="text-muted whitespace-nowrap"
                title="Players with assigned factions"
              >
                {playerCount}p
              </span>
            )}
            <span className="text-cyan font-display uppercase tracking-wider whitespace-nowrap">
              {roundBreak ? "Between rounds" : (activeFaction?.name ?? "—")}
            </span>
            {seatName && (
              <span
                className={`hidden lg:inline whitespace-nowrap truncate max-w-[10rem] ${
                  waitingForOther ? "text-brass" : "text-muted"
                }`}
                title={seatEmail ?? seatName}
              >
                {waitingForOther
                  ? `Waiting · ${seatName}`
                  : mySeat
                    ? `Your turn · ${seatName}`
                    : seatName}
              </span>
            )}
          </div>
          {roundBreak &&
            (runsCampaign ? (
              <button
                type="button"
                className="hud-btn"
                onClick={() => startNextRound()}
                title="Faction seats can be changed under Maps → Multiplayer before starting"
              >
                Start round {play.round}
              </button>
            ) : (
              <span className="text-[11px] text-brass whitespace-nowrap">
                Waiting for the host to start round {play.round}
              </span>
            ))}
          {!roundBreak &&
            (myTurn ||
              (!seatEmail && !isViewer && (runsCampaign || play.unassignedFactionControl === "anyPlayer")) ||
              runsCampaign) &&
            !isViewer && (
              <button
                type="button"
                className="hud-btn"
                onClick={() => endTurn()}
                title={
                  runsCampaign && waitingForOther
                    ? "Host override — end their turn"
                    : "End turn and pass to the next player/faction"
                }
              >
                End turn
              </button>
            )}
          {waitingForOther ? (
            <span className="text-[11px] text-brass whitespace-nowrap hidden sm:inline">
              {runsCampaign
                ? "Their turn — you can't move their fleets or detachments"
                : "Their device will sync here"}
            </span>
          ) : confirmEnd ? (
            <span className="flex items-center gap-1">
              <button
                type="button"
                className="hud-btn text-danger"
                onClick={() => {
                  stopPlayCampaign();
                  setConfirmEnd(false);
                }}
              >
                Confirm end
              </button>
              <button
                type="button"
                className="hud-btn"
                onClick={() => setConfirmEnd(false)}
              >
                Cancel
              </button>
            </span>
          ) : (
            runsCampaign && (
              <button
                type="button"
                className="hud-btn"
                onClick={() => setConfirmEnd(true)}
                title="Leave Play mode (map data is kept)"
              >
                End campaign
              </button>
            )
          )}
        </>
      )}
      {!play.active && !hasFactions && runsCampaign && (
        <span className="text-[11px] text-brass max-w-[16rem] truncate">
          Add factions in Maps → Edit Galaxy before starting structured turns.
        </span>
      )}
      {cloudSyncHint && (
        <span
          className="hidden md:inline text-[11px] text-cyan max-w-[14rem] truncate"
          title={cloudSyncHint}
        >
          {cloudSyncHint}
        </span>
      )}
      {playMoveHint && (
        <span
          className="hidden md:inline text-[11px] text-brass max-w-[16rem] truncate"
          title={playMoveHint}
        >
          {playMoveHint}
        </span>
      )}
    </div>
  );
}
