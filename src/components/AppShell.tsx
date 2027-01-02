import { useEffect, useState } from "react";
import { BattleResolveModal } from "./BattleResolveModal";
import { SpaceBattleResolveModal } from "./SpaceBattleResolveModal";
import { EscortCrashNotices } from "./EscortCrashNotices";
import { Breadcrumbs } from "./Breadcrumbs";
import { EditGalaxyOverlay } from "./editGalaxy/EditGalaxyOverlay";
import { GalacticOverviewOverlay } from "./overview/GalacticOverviewOverlay";
import { GalaxyMapsSidebar } from "./GalaxyMapsSidebar";
import { InspectorPanel } from "./InspectorPanel";
import { PlayTurnHud } from "./PlayTurnHud";
import { ViewErrorBoundary } from "./ViewErrorBoundary";
import { useCampaignStore } from "../store/useCampaignStore";
import { formatPlayerLabel } from "../lib/guestIdentity";
import { isUsersPlayTurn, playerDisplayName } from "../lib/play";
import {
  discardHeldPlayActions,
  heldPlayActions,
  pendingPlayActionCount,
  retryHeldPlayActions,
} from "../lib/cloudSync";
import { downloadCampaign } from "../lib/io";
import { GalaxyView } from "../views/GalaxyView";
import { PlanetView } from "../views/PlanetView";
import { StrategicView } from "../views/StrategicView";
import { SystemView } from "../views/SystemView";
import { TimelineView } from "../views/TimelineView";
import { moduleEnabled } from "../lib/projectConfig";
import { settingsPath } from "../lib/appRoutes";
import { SyncStatusBadge } from "./SyncStatusBadge";
import { useAccountControls } from "../lib/accountContext";
import { normalizeCampaignPlay } from "../types/campaign";

const NARROW_QUERY = "(max-width: 799px)";

function useNarrowLayout() {
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia(NARROW_QUERY).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(NARROW_QUERY);
    const onChange = () => setNarrow(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

export function AppShell({
  onOpenLibrary,
  onOpenSettings,
}: {
  onOpenLibrary?: () => void;
  onOpenSettings?: (path: string) => void;
  onOpenMap?: (mapId: string) => void;
} = {}) {
  const viewLevel = useCampaignStore((s) => s.viewLevel);
  const goBack = useCampaignStore((s) => s.goBack);
  const sideMenuOpen = useCampaignStore((s) => s.sideMenuOpen);
  const inspectorOpen = useCampaignStore((s) => s.inspectorOpen);
  const mapFocus = useCampaignStore((s) => s.mapFocus);
  const setSideMenuOpen = useCampaignStore((s) => s.setSideMenuOpen);
  const setInspectorOpen = useCampaignStore((s) => s.setInspectorOpen);
  const toggleMapFocus = useCampaignStore((s) => s.toggleMapFocus);
  const galaxyOverviewOpen = useCampaignStore((s) => s.galaxyOverviewOpen);
  const galaxyEditorOpen = useCampaignStore((s) => s.galaxyEditorOpen);
  const playActive = useCampaignStore(
    (s) =>
      Boolean(s.campaign.play?.active) && moduleEnabled(s.campaign, "campaign"),
  );
  const playMoveHint = useCampaignStore((s) => s.playMoveHint);
  const cloudSyncHint = useCampaignStore((s) => s.cloudSyncHint);
  const activeMapId = useCampaignStore((s) => s.activeMapId);
  const held = heldPlayActions(activeMapId);
  const pending = pendingPlayActionCount(activeMapId);
  const cloudUserEmail = useCampaignStore((s) => s.cloudUserEmail);
  const campaign = useCampaignStore((s) => s.campaign);
  const maps = useCampaignStore((s) => s.maps);
  const isDirty = useCampaignStore((s) => s.isDirty);
  const account = useAccountControls();
  const [storageQuotaFailed, setStorageQuotaFailed] = useState(false);
  const narrow = useNarrowLayout();
  const play = normalizeCampaignPlay(campaign.play);
  const seatEmail = (() => {
    if (!play?.active || !play.activeFactionId) return null;
    const email = play.playerEmailsByFactionId?.[play.activeFactionId];
    return email?.trim().toLowerCase() || null;
  })();
  const seatLabel = seatEmail
    ? formatPlayerLabel(seatEmail, playerDisplayName(play, seatEmail))
    : null;
  const waitingForOther =
    playActive &&
    Boolean(seatEmail) &&
    Boolean(cloudUserEmail) &&
    !isUsersPlayTurn(campaign, cloudUserEmail);
  const pauseMapView = galaxyOverviewOpen || galaxyEditorOpen;
  const turnNotice = playActive
    ? waitingForOther
      ? `Waiting for ${seatLabel}`
      : `Play mode${play?.activeFactionId ? `, ${campaign.factions.find((f) => f.id === play.activeFactionId)?.name ?? "faction"} turn` : ""}`
    : "";
  const navVisible = sideMenuOpen && !mapFocus;
  const inspectorVisible = inspectorOpen && !mapFocus;

  useEffect(() => {
    const onQuota = (event: Event) => {
      const message =
        event instanceof CustomEvent && typeof event.detail === "string"
          ? event.detail
          : "This browser's storage is full. Unsaved work is kept in memory; download the galaxy to keep a copy.";
      useCampaignStore.setState({ cloudSyncHint: message });
      setStorageQuotaFailed(true);
    };
    window.addEventListener("gmm-storage-quota", onQuota);
    return () => window.removeEventListener("gmm-storage-quota", onQuota);
  }, []);

  useEffect(() => {
    if (viewLevel === "timeline" && !moduleEnabled(campaign, "chronicle")) {
      goBack();
    }
  }, [viewLevel, campaign, goBack]);

  useEffect(() => {
    if (!narrow) return;
    if (sideMenuOpen && inspectorOpen) setInspectorOpen(false);
  }, [narrow, sideMenuOpen, inspectorOpen, setInspectorOpen]);

  const toggleNav = () => {
    if (mapFocus) useCampaignStore.getState().setMapFocus(false);
    const next = !sideMenuOpen;
    if (next && narrow) setInspectorOpen(false);
    setSideMenuOpen(next);
  };

  const toggleDetails = () => {
    if (mapFocus) useCampaignStore.getState().setMapFocus(false);
    const next = !inspectorOpen;
    if (next && narrow) setSideMenuOpen(false);
    setInspectorOpen(next);
  };

  return (
    <div className={`chart-table ${mapFocus ? "chart-table-focus" : ""}`}>
      <a className="skip-link" href="#main-content">
        Skip to map
      </a>
      <p className="sr-only" aria-live="polite">
        {[turnNotice, playMoveHint, cloudSyncHint].filter(Boolean).join(". ")}
      </p>
      <EditGalaxyOverlay />
      <GalacticOverviewOverlay />
      {moduleEnabled(campaign, "warfare") && <BattleResolveModal />}
      {moduleEnabled(campaign, "warfare") && <SpaceBattleResolveModal />}
      <EscortCrashNotices />

      <header className="chart-header">
        {onOpenLibrary && (
          <button type="button" className="hud-btn shrink-0" onClick={onOpenLibrary}>
            Library
          </button>
        )}
        <p className="chart-galaxy-name" title={campaign.name}>
          {campaign.name}
        </p>
        <Breadcrumbs />
        <div className="chart-map-controls" role="toolbar" aria-label="Map controls">
          {viewLevel !== "galaxy" && (
            <button
              type="button"
              className="hud-btn"
              onClick={goBack}
              title="Back (Escape)"
            >
              Back
            </button>
          )}
          <button
            type="button"
            className={`hud-btn ${navVisible ? "hud-btn-active" : ""}`}
            onClick={toggleNav}
            aria-pressed={navVisible}
            aria-expanded={navVisible}
          >
            Navigate
          </button>
          <button
            type="button"
            className={`hud-btn ${inspectorVisible ? "hud-btn-active" : ""}`}
            onClick={toggleDetails}
            aria-pressed={inspectorVisible}
            aria-expanded={inspectorVisible}
          >
            Details
          </button>
          <button
            type="button"
            className={`hud-btn ${mapFocus ? "hud-btn-active" : ""}`}
            onClick={toggleMapFocus}
            aria-pressed={mapFocus}
          >
            {mapFocus ? "Exit map focus" : "Map focus"}
          </button>
        </div>
        <div className="chart-header-spacer" />
        <div className="chart-status" role="status">
          <SyncStatusBadge />
          {isDirty && <span className="text-brass">Unsaved backup</span>}
          {playActive && (
            <span className={waitingForOther ? "text-brass" : ""}>
              {waitingForOther
                ? `Waiting for ${seatLabel}`
                : play?.activeFactionId
                  ? `${campaign.factions.find((f) => f.id === play.activeFactionId)?.name ?? "Faction"} turn`
                  : "Play mode"}
            </span>
          )}
        </div>
        {onOpenSettings && (
          <button
            type="button"
            className="hud-btn shrink-0"
            onClick={() => onOpenSettings(settingsPath(activeMapId))}
          >
            Settings
          </button>
        )}
        {account?.account ? (
          <button
            type="button"
            className="hud-btn shrink-0"
            onClick={account.openAccount}
          >
            Account
          </button>
        ) : (
          <button
            type="button"
            className="hud-btn shrink-0"
            onClick={() => account?.openSignIn()}
          >
            Sign in
          </button>
        )}
      </header>

      {(playActive || cloudSyncHint || storageQuotaFailed) && (
        <div className="chart-play-strip" role="status">
          {waitingForOther ? (
            <span className="text-brass">
              Waiting for {seatLabel}. This map will refresh when they end
              their turn. You can still look around.
            </span>
          ) : null}
          <PlayTurnHud />
          {cloudSyncHint && (
            <span className="text-cyan truncate">{cloudSyncHint}</span>
          )}
          {storageQuotaFailed && (
            <span className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                className="hud-btn"
                onClick={() => downloadCampaign(campaign)}
              >
                Download this galaxy
              </button>
              {Object.keys(maps).length > 1 && (
                <button
                  type="button"
                  className="hud-btn"
                  onClick={() => {
                    for (const item of Object.values(maps)) downloadCampaign(item);
                  }}
                >
                  Download all galaxies
                </button>
              )}
            </span>
          )}
          {held && (
            <span className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                className="hud-btn"
                onClick={() => void retryHeldPlayActions(activeMapId)}
              >
                Retry {held.count} held action{held.count === 1 ? "" : "s"}
              </button>
              <button
                type="button"
                className="hud-btn"
                onClick={() => discardHeldPlayActions(activeMapId)}
              >
                Discard
              </button>
            </span>
          )}
          {!held && pending > 0 && (
            <span className="text-muted whitespace-nowrap">
              {pending} action{pending === 1 ? "" : "s"} pending
            </span>
          )}
          {playMoveHint && (
            <span className="text-brass md:hidden truncate">{playMoveHint}</span>
          )}
        </div>
      )}

      {!playActive && moduleEnabled(campaign, "campaign") && (
        <div className="chart-play-strip chart-play-strip-idle">
          <PlayTurnHud />
        </div>
      )}

      <div className="chart-body">
        {narrow && navVisible && (
          <button
            type="button"
            className="chart-sheet-backdrop"
            aria-label="Close navigation"
            onClick={() => setSideMenuOpen(false)}
          />
        )}
        <GalaxyMapsSidebar />
        <main id="main-content" className="chart-map" tabIndex={-1}>
          {!pauseMapView && (
            <ViewErrorBoundary
              key={viewLevel}
              label={
                viewLevel === "galaxy"
                  ? "Galaxy map"
                  : viewLevel === "system"
                    ? "System map"
                    : viewLevel === "planet"
                      ? "Planet view"
                      : viewLevel === "strategic"
                        ? "Strategic map"
                        : viewLevel === "timeline"
                          ? "Timeline"
                          : "View"
              }
            >
              {viewLevel === "galaxy" && <GalaxyView />}
              {viewLevel === "timeline" &&
                moduleEnabled(campaign, "chronicle") && <TimelineView />}
              {viewLevel === "system" && <SystemView />}
              {viewLevel === "planet" && <PlanetView />}
              {viewLevel === "strategic" && <StrategicView />}
            </ViewErrorBoundary>
          )}
        </main>
        {narrow && inspectorVisible && (
          <button
            type="button"
            className="chart-sheet-backdrop"
            aria-label="Close details"
            onClick={() => setInspectorOpen(false)}
          />
        )}
        {inspectorVisible && <InspectorPanel />}
      </div>
    </div>
  );
}
