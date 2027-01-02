import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GalaxyLibrary } from "../library/GalaxyLibrary";
import { GalaxySettings } from "../settings/GalaxySettings";
import { UnsavedLeaveDialog } from "./UnsavedLeaveDialog";
import {
  libraryPath,
  parseAppPath,
  routeMapId,
  withSearch,
} from "../../lib/appRoutes";
import { useAccountControls } from "../../lib/accountContext";
import { focusCloudMap } from "../../lib/cloudSync";
import { galaxyOpenErrorMessage } from "../../lib/galaxyAccess";
import {
  markGalaxyOpened,
  recentGalaxyScope,
} from "../../lib/recentGalaxies";
import { useCampaignStore } from "../../store/useCampaignStore";

const GalaxyWorkspace = lazy(() =>
  import("./GalaxyWorkspace").then((mod) => ({ default: mod.GalaxyWorkspace })),
);

type NavState = { gmmNav: true; idx: number };

function currentPath(): string {
  return window.location.pathname + window.location.search;
}

function readNavIndex(): number | null {
  const state = window.history.state as NavState | null;
  return state?.gmmNav === true && typeof state.idx === "number" ? state.idx : null;
}

function needsLeaveGuard(fromPath: string, nextPath: string): boolean {
  const state = useCampaignStore.getState();
  if (!state.isDirty) return false;
  const current = parseAppPath(fromPath.split("?")[0] ?? fromPath);
  const next = parseAppPath(nextPath.split("?")[0] ?? nextPath);
  const currentId = routeMapId(current);
  if (!currentId) return false;
  if (current.env !== "workspace" && current.env !== "settings") return false;
  const nextId = routeMapId(next);
  return nextId !== currentId;
}

export function AppRouter() {
  const maps = useCampaignStore((s) => s.maps);
  const activeMapId = useCampaignStore((s) => s.activeMapId);
  const switchMap = useCampaignStore((s) => s.switchMap);
  const saveGalaxy = useCampaignStore((s) => s.saveGalaxy);
  const campaignName = useCampaignStore((s) => s.campaign.name);
  const account = useAccountControls();
  const [path, setPath] = useState(currentPath);
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);
  const historyIdx = useRef(0);
  const restoringHistory = useRef(false);
  const pathRef = useRef(path);
  pathRef.current = path;

  const route = useMemo(() => parseAppPath(path.split("?")[0] ?? path), [path]);

  useEffect(() => {
    const existing = readNavIndex();
    if (existing == null) {
      window.history.replaceState({ gmmNav: true, idx: 0 } satisfies NavState, "", currentPath());
      historyIdx.current = 0;
      return;
    }
    historyIdx.current = existing;
  }, []);

  const commitPath = useCallback((next: string, replace = false) => {
    const url = withSearch(next.split("?")[0] ?? next, window.location.search);
    if (replace) {
      window.history.replaceState(
        { gmmNav: true, idx: historyIdx.current } satisfies NavState,
        "",
        url,
      );
    } else {
      historyIdx.current += 1;
      window.history.pushState(
        { gmmNav: true, idx: historyIdx.current } satisfies NavState,
        "",
        url,
      );
    }
    setPath(url);
  }, []);

  const navigate = useCallback(
    (next: string) => {
      const target = next.split("?")[0] ?? next;
      if (target === (path.split("?")[0] ?? path) && !next.includes("?")) return;
      if (needsLeaveGuard(path, target)) {
        setPendingPath(target);
        return;
      }
      commitPath(target);
    },
    [commitPath, path],
  );

  useEffect(() => {
    const onPop = () => {
      if (restoringHistory.current) {
        restoringHistory.current = false;
        const restoredIdx = readNavIndex();
        if (restoredIdx != null) historyIdx.current = restoredIdx;
        setPath(currentPath());
        return;
      }
      const next = currentPath();
      if (needsLeaveGuard(pathRef.current, next)) {
        const attemptedIdx = readNavIndex();
        const delta =
          attemptedIdx == null ? 1 : historyIdx.current - attemptedIdx;
        restoringHistory.current = true;
        window.history.go(delta === 0 ? 1 : delta);
        setPendingPath(next.split("?")[0] ?? next);
        return;
      }
      const nextIdx = readNavIndex();
      if (nextIdx != null) historyIdx.current = nextIdx;
      setPath(next);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!useCampaignStore.getState().isDirty) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  useEffect(() => {
    const mapId = routeMapId(route);
    if (!mapId) {
      setLoadError(null);
      setResolving(false);
      return;
    }
    if (maps[mapId]) {
      if (activeMapId !== mapId) switchMap(mapId);
      setLoadError(null);
      setResolving(false);
      return;
    }
    let cancelled = false;
    setResolving(true);
    void focusCloudMap(mapId)
      .then(() => {
        if (!cancelled) setLoadError(null);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(galaxyOpenErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [route, maps, activeMapId, switchMap]);

  const mapId = routeMapId(route);
  const mapReady = Boolean(mapId && maps[mapId] && activeMapId === mapId);

  useEffect(() => {
    if (!mapReady || !mapId) return;
    markGalaxyOpened(recentGalaxyScope(account?.account?.id), mapId);
  }, [mapReady, mapId, account?.account?.id]);

  const finishLeave = (save: boolean) => {
    const next = pendingPath;
    setPendingPath(null);
    if (!next) return;
    if (save) saveGalaxy();
    window.setTimeout(() => commitPath(next), save ? 50 : 0);
  };

  if (route.env === "unknown" || loadError) {
    return (
      <div className="app-frame">
        <main className="library-page">
          <h1>Galaxy not found</h1>
          <p>{loadError ?? "That address is not a Galaxy Map Maker page."}</p>
          <button type="button" className="hud-btn" onClick={() => navigate(libraryPath())}>
            Back to library
          </button>
        </main>
      </div>
    );
  }

  return (
    <>
      {route.env === "library" && <GalaxyLibrary onOpen={navigate} />}
      {(route.env === "workspace" || route.env === "settings") &&
        (resolving || (Boolean(mapId && maps[mapId]) && !mapReady)) && (
          <div className="library-page" role="status">
            Opening galaxy…
          </div>
        )}
      {(route.env === "workspace" || route.env === "settings") &&
        !resolving &&
        mapId &&
        !maps[mapId] && (
          <div className="library-page">
            <h1>Galaxy not found</h1>
            <p>That galaxy is not available in this browser or account.</p>
            <button type="button" className="hud-btn" onClick={() => navigate(libraryPath())}>
              Back to library
            </button>
          </div>
        )}
      {route.env === "settings" && mapReady && (
        <GalaxySettings mapId={route.mapId} section={route.section} onOpen={navigate} />
      )}
      {route.env === "workspace" && mapReady && (
        <Suspense
          fallback={
            <div className="library-page" role="status">
              Loading the interactive galaxy…
            </div>
          }
        >
          <GalaxyWorkspace onOpen={navigate} />
        </Suspense>
      )}
      {pendingPath && (
        <UnsavedLeaveDialog
          galaxyName={campaignName}
          onSave={() => finishLeave(true)}
          onDiscard={() => finishLeave(false)}
          onCancel={() => setPendingPath(null)}
        />
      )}
    </>
  );
}
