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
import { SiteTitle } from "./SiteTitle";
import { ViewErrorBoundary } from "./ViewErrorBoundary";
import { useCampaignStore } from "../store/useCampaignStore";
import { formatPlayerLabel } from "../lib/guestIdentity";
import { isUsersPlayTurn } from "../lib/play";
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
import { MapNavigator } from "./MapNavigator";
import { moduleEnabled } from "../lib/projectConfig";
import { settingsPath } from "../lib/appRoutes";
import { SyncStatusBadge } from "./SyncStatusBadge";

export function AppShell({
  onOpenLibrary,
  onOpenSettings,
  onOpenMap,
}: {
  onOpenLibrary?: () => void;
  onOpenSettings?: (path: string) => void;
  onOpenMap?: (mapId: string) => void;
} = {}) {
  const viewLevel = useCampaignStore((s) => s.viewLevel);
  const goBack = useCampaignStore((s) => s.goBack);
  const toggleSideMenu = useCampaignStore((s) => s.toggleSideMenu);
  const sideMenuOpen = useCampaignStore((s) => s.sideMenuOpen);
  const inspectorOpen = useCampaignStore((s) => s.inspectorOpen);
  const toggleInspector = useCampaignStore((s) => s.toggleInspector);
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
  const [storageQuotaFailed, setStorageQuotaFailed] = useState(false);
  const [navigatorOpen, setNavigatorOpen] = useState(false);
  const play = campaign.play;
  const seatEmail = (() => {
    if (!play?.active || !play.activeFactionId) return null;
    const email = play.playerEmailsByFactionId?.[play.activeFactionId];
    return email?.trim().toLowerCase() || null;
  })();
  const seatLabel = seatEmail
    ? formatPlayerLabel(seatEmail, play?.playerDisplayNamesById?.[seatEmail])
    : null;
  const waitingForOther =
    playActive &&
    Boolean(seatEmail) &&
    Boolean(cloudUserEmail) &&
    !isUsersPlayTurn(campaign, cloudUserEmail);
  // Full-screen overlays: unmount the map so typing/edits don't re-render WebGL/SVG.
  const pauseMapView = galaxyOverviewOpen || galaxyEditorOpen;
  const turnNotice = playActive
    ? waitingForOther
      ? `Waiting for ${seatLabel}`
      : `Play mode${play?.activeFactionId ? `, ${campaign.factions.find((f) => f.id === play.activeFactionId)?.name ?? "faction"} turn` : ""}`
    : "";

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

  return (
    <div
      className={`h-full flex flex-col relative transition-[padding] duration-200 ${
        sideMenuOpen ? "md:pl-64" : ""
      }`}
    >
      <a className="skip-link" href="#main-content">
        Skip to map
      </a>
      <p className="sr-only" aria-live="polite">
        {[turnNotice, playMoveHint, cloudSyncHint].filter(Boolean).join(". ")}
      </p>
      <GalaxyMapsSidebar onOpenMap={onOpenMap} />
      <MapNavigator open={navigatorOpen} onClose={() => setNavigatorOpen(false)} />
      <EditGalaxyOverlay />
      <GalacticOverviewOverlay />
      {moduleEnabled(campaign, "warfare") && <BattleResolveModal />}
      {moduleEnabled(campaign, "warfare") && <SpaceBattleResolveModal />}
      <EscortCrashNotices />
      <header className="shrink-0 hud-topbar flex flex-wrap items-center gap-3 px-3 py-2.5">
        {onOpenLibrary && (
          <button type="button" className="hud-btn shrink-0" onClick={onOpenLibrary}>
            Library
          </button>
        )}
        <button
          type="button"
          className={`hud-btn shrink-0 ${sideMenuOpen ? "hud-btn-active" : ""}`}
          onClick={toggleSideMenu}
          title="Outliner — galaxy maps"
          aria-label="Toggle galaxy maps menu"
          aria-expanded={sideMenuOpen}
        >
          ☰ Maps
        </button>
        <SiteTitle />
        <SyncStatusBadge />
        <span className="text-panel-border/80 hidden sm:inline text-xs">│</span>
        <Breadcrumbs />
        <div className="flex-1" />
        <PlayTurnHud />
        {viewLevel !== "galaxy" && (
          <button
            type="button"
            className="hud-btn"
            onClick={goBack}
            title="Back (Escape)"
          >
            ← Back
          </button>
        )}
        <button
          type="button"
          className="hud-btn shrink-0"
          onClick={() => setNavigatorOpen(true)}
          aria-haspopup="dialog"
        >
          Navigate
        </button>
        <button
          type="button"
          className={`hud-btn shrink-0 ${inspectorOpen ? "hud-btn-active" : ""}`}
          onClick={toggleInspector}
          title="Toggle details panel"
          aria-label="Toggle details panel"
          aria-expanded={inspectorOpen}
        >
          Details
        </button>
        {onOpenSettings && (
          <button
            type="button"
            className="hud-btn shrink-0"
            onClick={() => onOpenSettings(settingsPath(activeMapId))}
          >
            Settings
          </button>
        )}
      </header>

      {(playActive || cloudSyncHint || storageQuotaFailed) && (
        <div
          className="shrink-0 px-3 py-1 text-[11px] text-muted border-b border-panel-border/60 bg-panel/40 flex items-center gap-3"
          role="status"
        >
          {waitingForOther ? (
            <span className="text-brass">
              Waiting for {seatLabel} — this map will refresh when they end
              their turn. You can still look around.
            </span>
          ) : playActive ? (
            <span>
              Play mode — only this faction&apos;s fleets and armies can move
              (one move each per turn). Select a detachment to see fightable
              hexes, then click a red hex (or rival there) to battle. Edit
              Galaxy stays free for GM edits.
            </span>
          ) : null}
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

      <div className="flex-1 flex min-h-0 relative">
        <main id="main-content" className="flex-1 min-w-0 relative" tabIndex={-1}>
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
        {inspectorOpen && <InspectorPanel />}
      </div>
    </div>
  );
}
