import { useMemo, useState } from "react";
import { useCampaignStore } from "../../store/useCampaignStore";
import { adjacentSystemIds, fleetsBySystemId } from "../../lib/fleets";
import { getCampaignHyperlanes } from "../../lib/hyperlanes";
import { getSystemOwnership, ownershipLabel } from "../../lib/territory";
import { sortedByName } from "../../lib/sortOptions";

export function SystemsOverviewPanel() {
  const campaign = useCampaignStore((s) => s.campaign);
  const enterSystem = useCampaignStore((s) => s.enterSystem);
  const selectSystem = useCampaignStore((s) => s.selectSystem);
  const closeGalaxyOverview = useCampaignStore((s) => s.closeGalaxyOverview);
  const [query, setQuery] = useState("");
  const fleets = useMemo(
    () => fleetsBySystemId(campaign.fleets ?? []),
    [campaign.fleets],
  );
  const lanes = useMemo(() => getCampaignHyperlanes(campaign), [campaign]);
  const q = query.trim().toLowerCase();
  const systems = useMemo(() => {
    const list = sortedByName(campaign.systems).filter((system) => {
      if (!q) return true;
      const owner = ownershipLabel(getSystemOwnership(campaign, system.id));
      return `${system.name} ${owner}`.toLowerCase().includes(q);
    });
    return list;
  }, [campaign, q]);

  return (
    <div className="flex-1 overflow-y-auto p-5 md:p-7 space-y-6">
      <div>
        <h3 className="font-display text-2xl md:text-3xl text-brass tracking-[0.08em] uppercase">
          Systems
        </h3>
        <p className="mt-1 text-[11px] font-display uppercase tracking-[0.2em] text-muted">
          Search and enter star systems without using the galaxy map.
        </p>
      </div>
      <label className="block">
        <span className="sr-only">Search systems</span>
        <input
          type="search"
          className="hud-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by system or faction"
        />
      </label>
      {systems.length === 0 ? (
        <p className="text-sm text-muted">No systems match that search.</p>
      ) : (
        <ul className="space-y-2">
          {systems.map((system) => {
            const owner = ownershipLabel(getSystemOwnership(campaign, system.id));
            const planets = campaign.planets.filter((p) => p.systemId === system.id);
            const fleetCount = fleets.get(system.id)?.length ?? 0;
            const links = [...adjacentSystemIds(campaign.systems, system.id, lanes)]
              .map((id) => campaign.systems.find((s) => s.id === id)?.name)
              .filter(Boolean);
            return (
              <li key={system.id} className="hud-panel p-3 space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-sm text-star">{system.name}</p>
                    <p className="text-[11px] text-muted">
                      {owner} · {planets.length} world{planets.length === 1 ? "" : "s"} ·{" "}
                      {fleetCount} fleet{fleetCount === 1 ? "" : "s"}
                    </p>
                    <p className="text-[11px] text-muted">
                      Hyperlanes: {links.length > 0 ? links.join(", ") : "none"}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="hud-btn"
                      onClick={() => {
                        selectSystem(system.id);
                        closeGalaxyOverview();
                      }}
                    >
                      Select {system.name}
                    </button>
                    <button
                      type="button"
                      className="hud-btn hud-btn-active"
                      onClick={() => {
                        closeGalaxyOverview();
                        enterSystem(system.id);
                      }}
                    >
                      Enter {system.name}
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
