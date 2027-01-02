import { useEffect, useState } from "react";
import { useDialogFocus } from "../lib/useDialogFocus";
import { useCampaignStore } from "../store/useCampaignStore";
import {
  NewGalaxyDialog,
  type NewGalaxyOptions,
} from "./NewGalaxyDialog";
import { createMapOnCloud, deleteMapOnCloud } from "../lib/cloudSync";
import {
  campaignTerritoryMode,
  type TerritoryMode,
} from "../types/campaign";
import { ShareMapPanel } from "./ShareMapPanel";
import { ViewErrorBoundary } from "./ViewErrorBoundary";
import { useAccountControls } from "../lib/accountContext";
import {
  ROLE_LABELS,
  canRunCampaign,
  listMapRevisions,
  restoreMapRevision,
  type MapRevisionInfo,
} from "../lib/cloudMapsApi";
import { getMapRevision, reloadMapFromCloud } from "../lib/cloudSync";
import { SyncStatusBadge } from "./SyncStatusBadge";
import { moduleEnabled } from "../lib/projectConfig";

type LeaveAction =
  | { kind: "switch"; mapId: string }
  | { kind: "create"; options: NewGalaxyOptions }
  | { kind: "delete"; mapId: string; name: string };

export function GalaxyMapsSidebar({
  onOpenMap,
}: {
  onOpenMap?: (mapId: string) => void;
} = {}) {
  const sideMenuOpen = useCampaignStore((s) => s.sideMenuOpen);
  const mapOrder = useCampaignStore((s) => s.mapOrder);
  const maps = useCampaignStore((s) => s.maps);
  const activeMapId = useCampaignStore((s) => s.activeMapId);
  const campaign = useCampaignStore((s) => s.campaign);
  const isDirty = useCampaignStore((s) => s.isDirty);
  const switchMap = useCampaignStore((s) => s.switchMap);
  const [busy, setBusy] = useState(false);
  const saveGalaxy = useCampaignStore((s) => s.saveGalaxy);
  const openGalaxyEditor = useCampaignStore((s) => s.openGalaxyEditor);
  const openGalaxyOverview = useCampaignStore((s) => s.openGalaxyOverview);
  const setCampaignName = useCampaignStore((s) => s.setCampaignName);
  const setTerritoryMode = useCampaignStore((s) => s.setTerritoryMode);
  const toggleSideMenu = useCampaignStore((s) => s.toggleSideMenu);
  const territoryMode = campaignTerritoryMode(campaign);
  const mapRoles = useCampaignStore((s) => s.mapRoles);
  const runsActiveCampaign = canRunCampaign(mapRoles[activeMapId] ?? "owner");
  const accountControls = useAccountControls();
  const [newGalaxyOpen, setNewGalaxyOpen] = useState(false);
  const [leaveAction, setLeaveAction] = useState<LeaveAction | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [revisions, setRevisions] = useState<MapRevisionInfo[] | null>(null);
  const [restoreRev, setRestoreRev] = useState<number | null>(null);
  const restorePanel = useDialogFocus(restoreRev != null, () => setRestoreRev(null));
  const deletePanel = useDialogFocus(pendingDelete != null, () => setPendingDelete(null));
  const leavePanel = useDialogFocus(leaveAction != null, () => setLeaveAction(null));
  const isOwner = (mapRoles[activeMapId] ?? "owner") === "owner";

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!useCampaignStore.getState().isDirty) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const runLeaveAction = (action: LeaveAction) => {
    if (action.kind === "switch") {
      switchMap(action.mapId);
      onOpenMap?.(action.mapId);
      return;
    }
    setBusy(true);
    const run =
      action.kind === "create"
        ? createMapOnCloud(action.options)
        : deleteMapOnCloud(action.mapId);
    void run
      .then(() => {
        const id = useCampaignStore.getState().activeMapId;
        if (id) onOpenMap?.(id);
      })
      .catch((err) => {
        console.warn("[maps] cloud action failed", err);
        window.alert(
          err instanceof Error ? err.message : "Cloud map action failed",
        );
      })
      .finally(() => setBusy(false));
  };

  const requestLeave = (action: LeaveAction) => {
    if (!isDirty) {
      runLeaveAction(action);
      return;
    }
    setLeaveAction(action);
  };

  if (!sideMenuOpen) return null;

  return (
    <>
      <button
        type="button"
        className="fixed inset-0 z-20 bg-void/60 md:hidden"
        aria-label="Close galaxy list"
        onClick={toggleSideMenu}
      />
      <aside
        className="absolute left-0 top-0 bottom-0 z-30 w-64 flex flex-col border-r hud-side shadow-lg"
        aria-label="Galaxy maps"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-panel-border">
          <h2 className="font-display text-[10px] text-cyan uppercase tracking-[0.18em]">
            Outliner
          </h2>
          <button
            type="button"
            className="icon-btn text-muted hover:text-cyan text-lg leading-none px-1"
            onClick={toggleSideMenu}
            title="Close menu"
            aria-label="Close menu"
          >
            ×
          </button>
        </div>

        {accountControls && (
          <div className="px-3 py-2 border-b border-panel-border flex items-center justify-between gap-2">
            {accountControls.account ? (
              <>
                <p className="min-w-0 text-[10px] text-muted">
                  <span className="block font-display uppercase tracking-wider text-cyan">
                    Cloud · <SyncStatusBadge />
                  </span>
                  <span className="block truncate text-star">
                    {accountControls.account.displayName ?? accountControls.account.email}
                  </span>
                </p>
                <button
                  type="button"
                  className="hud-btn shrink-0 text-[10px]"
                  onClick={accountControls.openAccount}
                >
                  Account
                </button>
              </>
            ) : (
              <>
                <p className="min-w-0 text-[10px] text-muted">
                  <span className="block font-display uppercase tracking-wider">
                    Local only
                  </span>
                  <span className="block">Saved in this browser</span>
                </p>
                <button
                  type="button"
                  className="hud-btn shrink-0 text-[10px]"
                  onClick={accountControls.openSignIn}
                >
                  Sign in
                </button>
              </>
            )}
          </div>
        )}

        <div className="px-3 pt-3 pb-1 flex items-center justify-between gap-2">
          <p className="text-[10px] font-display uppercase tracking-wider text-muted">
            Galaxy maps
          </p>
          {isDirty && (
            <span className="text-[9px] uppercase tracking-wider text-brass">
              Unsaved
            </span>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
          {mapOrder.map((id) => {
            const map = maps[id];
            if (!map) return null;
            const active = id === activeMapId;
            const role = mapRoles[id] ?? "owner";
            const canDelete = role === "owner" && mapOrder.length > 1;
            return (
              <div key={id} className="group flex items-center gap-0.5">
                <button
                  type="button"
                  className={`outliner-item flex-1 min-w-0 ${active ? "outliner-item-active" : ""}`}
                  onClick={() => {
                    if (id === activeMapId) return;
                    requestLeave({ kind: "switch", mapId: id });
                  }}
                >
                  <span className="block truncate">
                    {map.name}
                    {active && isDirty ? " •" : ""}
                  </span>
                  {role !== "owner" && (
                    <span className="block text-[9px] uppercase tracking-wider text-muted truncate">
                      Shared · {ROLE_LABELS[role]}
                    </span>
                  )}
                </button>
                {canDelete && (
                  <button
                    type="button"
                    className="shrink-0 text-muted hover:text-danger text-xs px-1.5"
                    title="Remove map"
                    aria-label={`Delete ${map.name}`}
                    onClick={() =>
                      setPendingDelete({ id, name: map.name })
                    }
                  >
                    ✕
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="p-3 border-t border-panel-border space-y-2 overflow-y-auto max-h-[55%]">
          <button
            type="button"
            className="hud-btn w-full"
            onClick={() =>
              openGalaxyOverview(
                moduleEnabled(campaign, "military") ? "strategic" : "systems",
              )
            }
          >
            Galactic Overview
          </button>
          {!runsActiveCampaign && (
            <p className="text-[10px] text-muted">
              Editing this galaxy is reserved to its Owner and Game Masters.
            </p>
          )}
          {runsActiveCampaign && (
          <button
            type="button"
            className="hud-btn w-full"
            onClick={() => openGalaxyEditor("factions")}
          >
            Edit Galaxy
          </button>
          )}
          {runsActiveCampaign && (
          <button
            type="button"
            className="hud-btn w-full"
            title="Cycle territory style: SOI → clean → soft → shaky sectors"
            onClick={() => {
              const order: TerritoryMode[] = [
                "soi",
                "voronoi",
                "voronoi_soft",
                "voronoi_shaky",
              ];
              const i = order.indexOf(territoryMode);
              setTerritoryMode(order[(i + 1) % order.length]!);
            }}
          >
            {territoryMode === "soi"
              ? "Territories: spheres of influence"
              : territoryMode === "voronoi"
                ? "Territories: clean sectors"
                : territoryMode === "voronoi_soft"
                  ? "Territories: soft sectors"
                  : "Territories: shaky sectors"}
          </button>
          )}
          <button
            type="button"
            className={`hud-btn w-full ${isDirty ? "hud-btn-active" : ""}`}
            onClick={() => saveGalaxy()}
            title="Download this galaxy as a JSON file"
          >
            {isDirty ? "Save galaxy…" : "Save galaxy"}
          </button>
          <button
            type="button"
            className="hud-btn w-full"
            disabled={busy}
            onClick={() => setNewGalaxyOpen(true)}
          >
            + New project
          </button>
          <label className="block text-[10px] font-display uppercase tracking-wider text-muted">
            Rename active
          </label>
          <input
            className="hud-input"
            value={maps[activeMapId]?.name ?? ""}
            onChange={(e) => setCampaignName(e.target.value)}
            disabled={!runsActiveCampaign}
          />
          {isOwner && activeMapId && accountControls?.account && (
            <div className="space-y-1">
              <button
                type="button"
                className="hud-btn w-full"
                onClick={() => {
                  void listMapRevisions(activeMapId)
                    .then(setRevisions)
                    .catch((err) =>
                      window.alert(err instanceof Error ? err.message : "Could not list revisions"),
                    );
                }}
              >
                Restore earlier save…
              </button>
              {revisions && (
                <ul className="max-h-32 overflow-y-auto text-[10px] text-muted space-y-0.5">
                  {revisions.map((r) => (
                    <li key={r.revision}>
                      <button
                        type="button"
                        className="underline"
                        disabled={r.current}
                        onClick={() => setRestoreRev(r.revision)}
                      >
                        Revision {r.revision}
                        {r.current ? " (current)" : ""} · {new Date(r.createdAt).toLocaleString()}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {activeMapId && (
            <ViewErrorBoundary label="Multiplayer panel">
              <ShareMapPanel mapId={activeMapId} />
            </ViewErrorBoundary>
          )}
        </div>
      </aside>

      <NewGalaxyDialog
        open={newGalaxyOpen}
        onCancel={() => setNewGalaxyOpen(false)}
        busy={busy}
        onConfirm={(options) => {
          setNewGalaxyOpen(false);
          requestLeave({ kind: "create", options });
        }}
      />

      {restoreRev != null && activeMapId && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-void/75">
          <div
            ref={restorePanel}
            role="dialog"
            aria-modal="true"
            aria-labelledby="restore-revision-title"
            tabIndex={-1}
            className="hud-panel p-4 max-w-sm space-y-3 outline-none"
          >
            <h2 id="restore-revision-title" className="font-display text-sm text-cyan uppercase tracking-[0.14em]">
              Restore revision
            </h2>
            <p className="text-sm text-star">
              Restore revision {restoreRev}? This writes that save as a new revision.
              Current membership and access stay unchanged.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                className="hud-btn"
                onClick={() => {
                  const rev = restoreRev;
                  setRestoreRev(null);
                  void restoreMapRevision(activeMapId, rev, getMapRevision(activeMapId))
                    .then(() => reloadMapFromCloud(activeMapId))
                    .then(() => listMapRevisions(activeMapId).then(setRevisions))
                    .catch((err) =>
                      window.alert(err instanceof Error ? err.message : "Restore failed"),
                    );
                }}
              >
                Confirm restore
              </button>
              <button type="button" className="hud-btn" onClick={() => setRestoreRev(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDelete && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-void/75"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-galaxy-title"
        >
          <div
            ref={deletePanel}
            tabIndex={-1}
            className="hud-panel w-full max-w-sm p-4 shadow-xl space-y-4 outline-none"
          >
            <h2
              id="delete-galaxy-title"
              className="font-display text-sm text-cyan uppercase tracking-[0.14em]"
            >
              Delete galaxy
            </h2>
            <p className="text-xs text-muted leading-relaxed">
              Are you sure you want to delete{" "}
              <span className="text-star">{pendingDelete.name}</span>? This
              cannot be undone.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                className="hud-btn flex-1"
                onClick={() => setPendingDelete(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="hud-btn flex-1 text-danger border-crimson/40"
                onClick={() => {
                  const { id, name } = pendingDelete;
                  setPendingDelete(null);
                  if (id === activeMapId && isDirty) {
                    requestLeave({ kind: "delete", mapId: id, name });
                  } else {
                    setBusy(true);
                    void deleteMapOnCloud(id)
                      .catch((err) => {
                        console.warn("[maps] delete failed", err);
                        window.alert(
                          err instanceof Error
                            ? err.message
                            : "Failed to delete map",
                        );
                      })
                      .finally(() => setBusy(false));
                  }
                }}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {leaveAction && (
        <div
          className="fixed inset-0 z-[85] flex items-center justify-center p-4 bg-void/75"
          role="dialog"
          aria-modal="true"
          aria-labelledby="leave-galaxy-title"
        >
          <div
            ref={leavePanel}
            tabIndex={-1}
            className="hud-panel w-full max-w-sm p-4 shadow-xl space-y-4 outline-none"
          >
            <h2
              id="leave-galaxy-title"
              className="font-display text-sm text-cyan uppercase tracking-[0.14em]"
            >
              Unsaved changes
            </h2>
            <p className="text-xs text-muted leading-relaxed">
              Save{" "}
              <span className="text-star">{campaign.name}</span> before
              leaving this galaxy? A JSON file will download to your computer.
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                className="hud-btn w-full hud-btn-active"
                onClick={() => {
                  const action = leaveAction;
                  setLeaveAction(null);
                  saveGalaxy();
                  // Allow download to start, then leave
                  window.setTimeout(() => runLeaveAction(action), 50);
                }}
              >
                Save and continue
              </button>
              <button
                type="button"
                className="hud-btn w-full"
                onClick={() => {
                  const action = leaveAction;
                  setLeaveAction(null);
                  runLeaveAction(action);
                }}
              >
                Don&apos;t save
              </button>
              <button
                type="button"
                className="hud-btn w-full"
                onClick={() => setLeaveAction(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
