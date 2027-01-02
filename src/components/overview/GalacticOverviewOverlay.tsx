import { useCampaignStore } from "../../store/useCampaignStore";
import type { GalaxyOverviewTab } from "../../types/campaign";
import { StrategicOverviewPanel } from "./StrategicOverviewPanel";
import { FactionsOverviewPanel } from "./FactionsOverviewPanel";
import { PlanetsOverviewPanel } from "./PlanetsOverviewPanel";
import { CharactersOverviewPanel } from "./CharactersOverviewPanel";
import { FleetsOverviewPanel } from "./FleetsOverviewPanel";
import { BattlesOverviewPanel } from "./BattlesOverviewPanel";
import { SystemsOverviewPanel } from "./SystemsOverviewPanel";
import { trapTabKey } from "../../lib/focusTrap";
import { useEffect, useRef } from "react";
import { moduleEnabled } from "../../lib/projectConfig";

const TABS: { id: GalaxyOverviewTab; label: string }[] = [
  { id: "strategic", label: "Strategic Overview" },
  { id: "systems", label: "Systems" },
  { id: "factions", label: "Factions" },
  { id: "planets", label: "Planets" },
  { id: "characters", label: "Characters" },
  { id: "fleets", label: "Fleets" },
  { id: "battles", label: "Battles" },
];

export function GalacticOverviewOverlay() {
  const open = useCampaignStore((s) => s.galaxyOverviewOpen);
  const tab = useCampaignStore((s) => s.galaxyOverviewTab);
  const campaign = useCampaignStore((s) => s.campaign);
  const tabs = TABS.filter((t) => {
    if (t.id === "characters") return moduleEnabled(campaign, "worldbuilding");
    if (t.id === "fleets" || t.id === "strategic")
      return moduleEnabled(campaign, "military");
    if (t.id === "battles") return moduleEnabled(campaign, "warfare");
    return true;
  });
  const visibleTab = tabs.some((t) => t.id === tab) ? tab : (tabs[0]?.id ?? "systems");
  const setGalaxyOverviewTab = useCampaignStore((s) => s.setGalaxyOverviewTab);
  const closeGalaxyOverview = useCampaignStore((s) => s.closeGalaxyOverview);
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
      aria-labelledby="galactic-overview-title"
      tabIndex={-1}
    >
      <aside className="w-52 shrink-0 flex flex-col border-r border-panel-border bg-[#070d14]">
        <div className="px-4 py-4 border-b border-panel-border">
          <h2
            id="galactic-overview-title"
            className="font-display text-[10px] text-brass uppercase tracking-[0.18em]"
          >
            Galactic Overview
          </h2>
          <p
            className="text-[11px] text-muted mt-1 truncate"
            title={campaign.name}
          >
            {campaign.name}
          </p>
        </div>
        <nav className="flex-1 p-2 space-y-0.5" aria-label="Overview sections">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`outliner-item w-full text-left ${
                visibleTab === t.id ? "outliner-item-active" : ""
              }`}
              aria-current={visibleTab === t.id ? "page" : undefined}
              onClick={() => setGalaxyOverviewTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <div className="p-3 border-t border-panel-border">
          <button
            type="button"
            className="hud-btn w-full"
            onClick={() => closeGalaxyOverview()}
          >
            Close
          </button>
        </div>
      </aside>

      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {visibleTab === "strategic" && <StrategicOverviewPanel />}
        {visibleTab === "systems" && <SystemsOverviewPanel />}
        {visibleTab === "factions" && <FactionsOverviewPanel />}
        {visibleTab === "planets" && <PlanetsOverviewPanel />}
        {visibleTab === "characters" && <CharactersOverviewPanel />}
        {visibleTab === "fleets" && <FleetsOverviewPanel />}
        {visibleTab === "battles" && <BattlesOverviewPanel />}
      </div>
    </div>
  );
}
