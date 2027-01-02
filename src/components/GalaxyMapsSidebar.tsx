import { MapNavigator } from "./MapNavigator";
import { useCampaignStore } from "../store/useCampaignStore";
import { canRunCampaign } from "../lib/cloudMapsApi";
import { moduleEnabled } from "../lib/projectConfig";

export function GalaxyMapsSidebar() {
  const sideMenuOpen = useCampaignStore((s) => s.sideMenuOpen);
  const mapFocus = useCampaignStore((s) => s.mapFocus);
  const setSideMenuOpen = useCampaignStore((s) => s.setSideMenuOpen);
  const campaign = useCampaignStore((s) => s.campaign);
  const isDirty = useCampaignStore((s) => s.isDirty);
  const saveGalaxy = useCampaignStore((s) => s.saveGalaxy);
  const openGalaxyEditor = useCampaignStore((s) => s.openGalaxyEditor);
  const openGalaxyOverview = useCampaignStore((s) => s.openGalaxyOverview);
  const enterTimeline = useCampaignStore((s) => s.enterTimeline);
  const viewLevel = useCampaignStore((s) => s.viewLevel);
  const goBack = useCampaignStore((s) => s.goBack);
  const activeMapId = useCampaignStore((s) => s.activeMapId);
  const mapRoles = useCampaignStore((s) => s.mapRoles);
  const runsActiveCampaign = canRunCampaign(mapRoles[activeMapId] ?? "owner");
  const chronicleOn = moduleEnabled(campaign, "chronicle");

  if (!sideMenuOpen || mapFocus) return null;

  return (
    <aside className="chart-rail hud-side" aria-label="Galaxy navigation">
      <div className="chart-rail-header">
        <h2>Navigation</h2>
        <button
          type="button"
          className="icon-btn text-muted hover:text-cyan text-lg leading-none px-1"
          onClick={() => setSideMenuOpen(false)}
          title="Hide navigation"
          aria-label="Hide navigation"
        >
          ×
        </button>
      </div>

      <div className="chart-rail-tools">
        <button
          type="button"
          className="hud-btn w-full"
          onClick={() =>
            openGalaxyOverview(
              moduleEnabled(campaign, "military") ? "strategic" : "systems",
            )
          }
        >
          Galactic overview
        </button>
        {chronicleOn && (
          <button
            type="button"
            className={`hud-btn w-full ${viewLevel === "timeline" ? "hud-btn-active" : ""}`}
            onClick={() =>
              viewLevel === "timeline" ? goBack() : enterTimeline()
            }
          >
            {viewLevel === "timeline" ? "Leave chronicle" : "Open chronicle"}
          </button>
        )}
        {runsActiveCampaign && (
          <button
            type="button"
            className="hud-btn w-full"
            onClick={() => openGalaxyEditor("factions")}
          >
            Edit galaxy
          </button>
        )}
        {!runsActiveCampaign && (
          <p className="text-[11px] text-muted">
            Editing this galaxy is reserved to its owner and game masters.
          </p>
        )}
      </div>

      <div className="chart-rail-scroll">
        <MapNavigator
          open
          variant="rail"
          onClose={() => setSideMenuOpen(false)}
        />
      </div>

      <div className="chart-rail-footer">
        <button
          type="button"
          className={`hud-btn w-full ${isDirty ? "hud-btn-active" : ""}`}
          onClick={() => saveGalaxy()}
          title="Download this galaxy as a JSON backup"
        >
          {isDirty ? "Download backup…" : "Download backup"}
        </button>
      </div>
    </aside>
  );
}
