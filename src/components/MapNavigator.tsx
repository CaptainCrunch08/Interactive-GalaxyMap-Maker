import { useMemo, useState } from "react";
import { useCampaignStore } from "../store/useCampaignStore";
import { fleetsInSystem, locationLabel } from "../lib/fleets";
import { getPlanetOwnership, getSystemOwnership, ownershipLabel, planetOwnershipLabel } from "../lib/territory";
import { sortedByName } from "../lib/sortOptions";
import { HexTileNavigator } from "./strategic/HexTileNavigator";
import { StationMazeNavigator } from "./strategic/StationMazeNavigator";
import { trapTabKey } from "../lib/focusTrap";
import { moduleEnabled } from "../lib/projectConfig";
import { useEffect, useRef } from "react";

export function MapNavigator({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const campaign = useCampaignStore((s) => s.campaign);
  const viewLevel = useCampaignStore((s) => s.viewLevel);
  const focusedSystemId = useCampaignStore((s) => s.focusedSystemId);
  const focusedPlanetId = useCampaignStore((s) => s.focusedPlanetId);
  const enterSystem = useCampaignStore((s) => s.enterSystem);
  const enterPlanet = useCampaignStore((s) => s.enterPlanet);
  const enterStrategic = useCampaignStore((s) => s.enterStrategic);
  const selectFleet = useCampaignStore((s) => s.selectFleet);
  const selectSystem = useCampaignStore((s) => s.selectSystem);
  const [query, setQuery] = useState("");
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (panel.current) trapTabKey(e, panel.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [open, onClose]);

  const q = query.trim().toLowerCase();
  const systems = useMemo(
    () =>
      sortedByName(campaign.systems).filter((system) =>
        system.name.toLowerCase().includes(q),
      ),
    [campaign.systems, q],
  );
  const system = campaign.systems.find((s) => s.id === focusedSystemId);
  const planet = campaign.planets.find((p) => p.id === focusedPlanetId);
  const planets = sortedByName(
    campaign.planets.filter((p) => p.systemId === focusedSystemId),
  );
  const militaryOn = moduleEnabled(campaign, "military");
  const fleets = !militaryOn
    ? []
    : focusedSystemId
      ? fleetsInSystem(campaign.fleets ?? [], focusedSystemId)
      : (campaign.fleets ?? []);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[95] flex items-stretch justify-end bg-void/70 p-3">
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="map-navigator-title"
        tabIndex={-1}
        className="hud-panel w-full max-w-md overflow-y-auto p-4 space-y-3 outline-none"
      >
        <div className="flex items-center justify-between gap-2">
          <h2
            id="map-navigator-title"
            className="font-display text-sm text-cyan uppercase tracking-[0.16em]"
          >
            Map navigator
          </h2>
          <button type="button" className="hud-btn" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="text-[11px] text-muted">
          Search and select systems, worlds
          {militaryOn ? ", fleets," : ""} and hexes. Actions use the same
          campaign rules as the visual maps.
        </p>
        {viewLevel !== "strategic" && (
          <label className="block">
            <span className="sr-only">Search map objects</span>
            <input
              type="search"
              className="hud-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                militaryOn
                  ? "Search systems, worlds, or fleets"
                  : "Search systems or worlds"
              }
            />
          </label>
        )}

        {(viewLevel === "galaxy" || viewLevel === "timeline") && (
          <section className="space-y-2">
            <h3 className="text-xs uppercase tracking-wide text-muted">Systems</h3>
            <ul className="space-y-1">
              {systems.map((item) => (
                <li key={item.id} className="flex gap-1">
                  <button
                    type="button"
                    className="outliner-item flex-1"
                    onClick={() => {
                      selectSystem(item.id);
                      onClose();
                    }}
                  >
                    {item.name} · {ownershipLabel(getSystemOwnership(campaign, item.id))}
                  </button>
                  <button
                    type="button"
                    className="hud-btn"
                    onClick={() => {
                      enterSystem(item.id);
                      onClose();
                    }}
                  >
                    Enter
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {viewLevel === "system" && system && (
          <section className="space-y-2">
            <h3 className="text-xs uppercase tracking-wide text-muted">
              Worlds in {system.name}
            </h3>
            <ul className="space-y-1">
              {planets.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="outliner-item"
                    onClick={() => {
                      enterPlanet(item.id);
                      onClose();
                    }}
                  >
                    {item.name} ·{" "}
                    {planetOwnershipLabel(getPlanetOwnership(campaign, item))}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {militaryOn && viewLevel !== "strategic" && (
          <section className="space-y-2">
            <h3 className="text-xs uppercase tracking-wide text-muted">Fleets</h3>
            <ul className="space-y-1">
              {fleets
                .filter((fleet) => fleet.name.toLowerCase().includes(q) || !q)
                .map((fleet) => (
                  <li key={fleet.id}>
                    <button
                      type="button"
                      className="outliner-item"
                      onClick={() => {
                        selectFleet(fleet.id);
                        onClose();
                      }}
                    >
                      {fleet.name} · {locationLabel(campaign, fleet.location)}
                    </button>
                  </li>
                ))}
            </ul>
          </section>
        )}

        {viewLevel === "planet" && planet && (
          <button
            type="button"
            className="hud-btn w-full"
            onClick={() => {
              enterStrategic(planet.id);
              onClose();
            }}
          >
            Open strategic map for {planet.name}
          </button>
        )}

        {viewLevel === "strategic" && planet && planet.type === "warp_gate" && (
          <StationMazeNavigator planet={planet} />
        )}
        {viewLevel === "strategic" && planet && planet.type !== "warp_gate" && (
          <HexTileNavigator planet={planet} />
        )}
      </div>
    </div>
  );
}
