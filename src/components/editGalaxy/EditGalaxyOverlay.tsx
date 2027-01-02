import { useCampaignStore } from "../../store/useCampaignStore";
import { EditGalaxyFactionsPanel } from "./EditGalaxyFactionsPanel";
import { EditGalaxyContentsPanel } from "./EditGalaxyContentsPanel";
import { EditGalaxyEventsPanel } from "./EditGalaxyEventsPanel";
import { EditGalaxyProjectPanel } from "./EditGalaxyProjectPanel";
import { moduleEnabled } from "../../lib/projectConfig";
import { trapTabKey } from "../../lib/focusTrap";
import { useEffect, useRef } from "react";

const TABS = [
  { id: "project" as const, label: "Project" },
  { id: "factions" as const, label: "Factions" },
  { id: "contents" as const, label: "Galaxy Contents" },
  { id: "events" as const, label: "Galactic Events" },
];

export function EditGalaxyOverlay() {
  const open = useCampaignStore((s) => s.galaxyEditorOpen);
  const tab = useCampaignStore((s) => s.galaxyEditorTab);
  const campaign = useCampaignStore((s) => s.campaign);
  const campaignName = campaign.name;
  const tabs = TABS.filter(
    (t) => t.id !== "events" || moduleEnabled(campaign, "chronicle"),
  );
  const setGalaxyEditorTab = useCampaignStore((s) => s.setGalaxyEditorTab);
  const closeGalaxyEditor = useCampaignStore((s) => s.closeGalaxyEditor);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (panel.current) trapTabKey(e, panel.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      ref={panel}
      className="fixed inset-0 z-[90] flex bg-void/95 text-star outline-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-galaxy-title"
      tabIndex={-1}
    >
      <aside className="w-52 shrink-0 flex flex-col border-r border-panel-border bg-[#070d14]">
        <div className="px-4 py-4 border-b border-panel-border">
          <h2
            id="edit-galaxy-title"
            className="font-display text-[10px] text-cyan uppercase tracking-[0.18em]"
          >
            Edit Galaxy
          </h2>
          <p className="text-[11px] text-muted mt-1 truncate" title={campaignName}>
            {campaignName}
          </p>
        </div>
        <nav className="flex-1 p-2 space-y-0.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`outliner-item w-full text-left ${
                tab === t.id ? "outliner-item-active" : ""
              }`}
              onClick={() => setGalaxyEditorTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <div className="p-3 border-t border-panel-border">
          <button
            type="button"
            className="hud-btn w-full"
            onClick={() => closeGalaxyEditor()}
          >
            Close
          </button>
        </div>
      </aside>

      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {tab === "project" && <EditGalaxyProjectPanel />}
        {tab === "factions" && <EditGalaxyFactionsPanel />}
        {tab === "contents" && <EditGalaxyContentsPanel />}
        {tab === "events" && moduleEnabled(campaign, "chronicle") && (
          <EditGalaxyEventsPanel />
        )}
      </div>
    </div>
  );
}
