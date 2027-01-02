import { useEffect } from "react";
import { AppShell } from "../AppShell";
import { workspacePath } from "../../lib/appRoutes";
import { useCampaignStore } from "../../store/useCampaignStore";

export function GalaxyWorkspace({
  onOpen,
}: {
  onOpen: (path: string) => void;
}) {
  const goBack = useCampaignStore((s) => s.goBack);
  const viewLevel = useCampaignStore((s) => s.viewLevel);
  const galaxyEditorOpen = useCampaignStore((s) => s.galaxyEditorOpen);
  const galaxyEditorTab = useCampaignStore((s) => s.galaxyEditorTab);
  const closeGalaxyEditor = useCampaignStore((s) => s.closeGalaxyEditor);
  const galaxyOverviewOpen = useCampaignStore((s) => s.galaxyOverviewOpen);
  const closeGalaxyOverview = useCampaignStore((s) => s.closeGalaxyOverview);
  const battleResolve = useCampaignStore((s) => s.battleResolve);
  const closeBattleResolve = useCampaignStore((s) => s.closeBattleResolve);
  const undoContentsEdit = useCampaignStore((s) => s.undoContentsEdit);
  const mapFocus = useCampaignStore((s) => s.mapFocus);
  const setMapFocus = useCampaignStore((s) => s.setMapFocus);
  const sideMenuOpen = useCampaignStore((s) => s.sideMenuOpen);
  const inspectorOpen = useCampaignStore((s) => s.inspectorOpen);
  const setSideMenuOpen = useCampaignStore((s) => s.setSideMenuOpen);
  const setInspectorOpen = useCampaignStore((s) => s.setInspectorOpen);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inField =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement;

      const isUndo =
        (e.key === "z" || e.key === "Z") &&
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        galaxyEditorOpen &&
        galaxyEditorTab === "contents";

      if (isUndo) {
        e.preventDefault();
        undoContentsEdit();
        return;
      }

      if (e.key === "Escape") {
        if (battleResolve) {
          closeBattleResolve();
          return;
        }
      }

      if (inField) return;

      if (e.key === "Escape") {
        if (
          galaxyEditorOpen &&
          galaxyEditorTab === "contents" &&
          viewLevel !== "galaxy"
        ) {
          goBack();
          return;
        }
        if (galaxyEditorOpen) {
          closeGalaxyEditor();
          return;
        }
        if (galaxyOverviewOpen) {
          closeGalaxyOverview();
          return;
        }
        const narrow = window.matchMedia("(max-width: 799px)").matches;
        if (narrow && (sideMenuOpen || inspectorOpen) && !mapFocus) {
          setSideMenuOpen(false);
          setInspectorOpen(false);
          return;
        }
        if (mapFocus) {
          setMapFocus(false);
          return;
        }
        goBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    goBack,
    viewLevel,
    galaxyEditorOpen,
    galaxyEditorTab,
    closeGalaxyEditor,
    galaxyOverviewOpen,
    closeGalaxyOverview,
    battleResolve,
    closeBattleResolve,
    undoContentsEdit,
    mapFocus,
    setMapFocus,
    sideMenuOpen,
    inspectorOpen,
    setSideMenuOpen,
    setInspectorOpen,
  ]);

  return (
    <AppShell
      onOpenLibrary={() => onOpen("/")}
      onOpenSettings={onOpen}
      onOpenMap={(mapId) => onOpen(workspacePath(mapId))}
    />
  );
}
