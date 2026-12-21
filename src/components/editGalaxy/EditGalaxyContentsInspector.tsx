import {
  DISTRICT_KIND_LABELS,
  PLANET_CLASSIFICATION_LABELS,
  PLANET_TYPE_LABELS,
  STAR_CLASS_LABELS,
  STRUCTURE_KIND_LABELS,
  STRUCTURE_KIND_ORDER,
  planetTypeDisplayLabel,
  type DistrictKind,
  type PlanetClassification,
  type PlanetType,
  type StarClass,
  type StructureKind,
} from "../../types/campaign";
import { useCampaignStore } from "../../store/useCampaignStore";
import { promptCustomLabel } from "../../lib/customLabel";
import { megastructureName } from "../../lib/stars";
import { supportsStrategicSurface } from "../../lib/planetClass";
import { keysSortedByLabel, sortedByName } from "../../lib/sortOptions";
import { factionsSortedByName } from "../../lib/territory";
import {
  linkedWarpGate,
  warpGateLinkCandidates,
} from "../../lib/warpGates";
import { AutoGrowTextarea } from "../AutoGrowTextarea";
import { useConfirm } from "../../lib/useConfirm";

const inputClass = "hud-input";

type Props = {
  selectedSystemId: string | null;
  selectedPlanetId: string | null;
};

export function EditGalaxyContentsInspector({
  selectedSystemId,
  selectedPlanetId,
}: Props) {
  const { ask, dialog } = useConfirm();
  const campaign = useCampaignStore((s) => s.campaign);
  const selectSystem = useCampaignStore((s) => s.selectSystem);
  const selectPlanet = useCampaignStore((s) => s.selectPlanet);
  const enterSystem = useCampaignStore((s) => s.enterSystem);
  const enterPlanet = useCampaignStore((s) => s.enterPlanet);
  const enterStrategic = useCampaignStore((s) => s.enterStrategic);
  const updateSystem = useCampaignStore((s) => s.updateSystem);
  const deleteSystem = useCampaignStore((s) => s.deleteSystem);
  const updatePlanet = useCampaignStore((s) => s.updatePlanet);
  const linkWarpGates = useCampaignStore((s) => s.linkWarpGates);
  const unlinkWarpGate = useCampaignStore((s) => s.unlinkWarpGate);
  const deletePlanet = useCampaignStore((s) => s.deletePlanet);
  const setPlanetOwner = useCampaignStore((s) => s.setPlanetOwner);
  const setCityOwner = useCampaignStore((s) => s.setCityOwner);
  const setDistrictOwner = useCampaignStore((s) => s.setDistrictOwner);
  const setStructureOwner = useCampaignStore((s) => s.setStructureOwner);
  const regenerateSettlements = useCampaignStore((s) => s.regenerateSettlements);
  const shufflePlanetSurface = useCampaignStore((s) => s.shufflePlanetSurface);
  const clearOpenTileClaims = useCampaignStore((s) => s.clearOpenTileClaims);
  const addStructure = useCampaignStore((s) => s.addStructure);
  const addCity = useCampaignStore((s) => s.addCity);
  const deleteCity = useCampaignStore((s) => s.deleteCity);
  const addDistrict = useCampaignStore((s) => s.addDistrict);
  const deleteDistrict = useCampaignStore((s) => s.deleteDistrict);
  const updateCity = useCampaignStore((s) => s.updateCity);
  const updateDistrict = useCampaignStore((s) => s.updateDistrict);
  const updateStructure = useCampaignStore((s) => s.updateStructure);
  const deleteStructure = useCampaignStore((s) => s.deleteStructure);

  const system = campaign.systems.find((s) => s.id === selectedSystemId);
  const planet = campaign.planets.find((p) => p.id === selectedPlanetId);
  const systemPlanets = campaign.planets
    .filter((p) => p.systemId === selectedSystemId)
    .sort((a, b) => a.orbitIndex - b.orbitIndex);

  return (
    <aside className="absolute inset-y-0 right-0 z-20 w-full max-w-80 sm:static sm:w-80 sm:max-w-none shrink-0 border-l border-panel-border bg-[#070d14] flex flex-col min-h-0">
      <div className="px-3 py-3 border-b border-panel-border">
        <h3 className="font-display text-[10px] text-cyan uppercase tracking-[0.16em]">
          Contents
        </h3>
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-4 text-sm">
        {!system && !planet && (
          <div className="space-y-3">
            <p className="text-xs text-muted leading-relaxed">
              Select a star on the map to edit the system, planets, structures,
              and open-hex claims. Connect lanes to draw or delete links. Placing
              a star keeps existing lanes and only adds links to the new system.
              Reset lanes rebuilds the network from current star positions.
            </p>
            <p className="text-[10px] uppercase tracking-wider text-muted">
              Systems ({campaign.systems.length})
            </p>
            <ul className="space-y-1 max-h-64 overflow-y-auto">
              {campaign.systems.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className="outliner-item w-full text-left"
                    onClick={() => {
                      selectSystem(s.id);
                      selectPlanet(null);
                    }}
                  >
                    {s.name}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {system && !planet && (
          <div className="space-y-3">
            <button
              type="button"
              className="text-[11px] text-muted hover:text-cyan"
              onClick={() => selectSystem(null)}
            >
              ← All systems
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                className="hud-btn flex-1"
                onClick={() => enterSystem(system.id)}
              >
                Enter system
              </button>
            </div>
            <label className="block text-[10px] uppercase tracking-wider text-muted">
              System name
              <input
                className={inputClass + " mt-1"}
                value={system.name}
                onChange={(e) =>
                  updateSystem(system.id, { name: e.target.value })
                }
              />
            </label>
            <label className="block text-[10px] uppercase tracking-wider text-muted">
              Star class (core)
              <select
                className={inputClass + " mt-1"}
                value={system.starClass}
                onChange={(e) =>
                  updateSystem(system.id, {
                    starClass: e.target.value as StarClass,
                  })
                }
              >
                {keysSortedByLabel(STAR_CLASS_LABELS).map((c) => (
                  <option key={c} value={c}>
                    {STAR_CLASS_LABELS[c]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-muted cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(system.dysonSphere)}
                onChange={(e) =>
                  updateSystem(system.id, {
                    dysonSphere: e.target.checked,
                  })
                }
              />
              {megastructureName(system)} megastructure
            </label>
            {system.dysonSphere && system.starClass === "black_hole" && (
              <p className="text-[10px] text-brass leading-snug -mt-1 mb-1">
                Superradiant mirror cavity — extracts spin energy, not starlight.
              </p>
            )}
            <label className="block text-[10px] uppercase tracking-wider text-muted">
              Notes
              <AutoGrowTextarea
                className={inputClass + " mt-1 min-h-[4rem]"}
                value={system.notes}
                onChange={(e) =>
                  updateSystem(system.id, { notes: e.target.value })
                }
              />
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                className="hud-btn flex-1"
                onClick={() => {
                  const id = useCampaignStore.getState().addPlanet(system.id);
                  useCampaignStore.getState().selectPlanet(id);
                }}
              >
                + Planet
              </button>
              <button
                type="button"
                className="hud-btn text-danger"
                onClick={() => {
                  void ask(`Delete system “${system.name}”?`, {
                    title: "Delete system",
                    confirmLabel: "Delete",
                  }).then((ok) => {
                    if (!ok) return;
                    deleteSystem(system.id);
                    selectPlanet(null);
                  });
                }}
              >
                Delete
              </button>
            </div>
            <p className="text-[10px] uppercase tracking-wider text-muted pt-2">
              Planets
            </p>
            <ul className="space-y-1">
              {systemPlanets.length === 0 && (
                <li className="text-xs text-muted">No planets.</li>
              )}
              {systemPlanets.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="outliner-item w-full text-left"
                    onClick={() => selectPlanet(p.id)}
                  >
                    {p.name}
                    <span className="block text-[10px] text-muted">
                      {planetTypeDisplayLabel(p)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {planet && (
          <div className="space-y-3">
            <button
              type="button"
              className="text-[11px] text-muted hover:text-cyan"
              onClick={() => selectPlanet(null)}
            >
              ← {system?.name ?? "System"}
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                className="hud-btn flex-1"
                onClick={() => enterPlanet(planet.id)}
              >
                Enter planet
              </button>
              {supportsStrategicSurface(planet) && (
                <button
                  type="button"
                  className="hud-btn flex-1"
                  onClick={() => enterStrategic(planet.id)}
                >
                  Edit tiles
                </button>
              )}
            </div>
            <label className="block text-[10px] uppercase tracking-wider text-muted">
              Planet name
              <input
                className={inputClass + " mt-1"}
                value={planet.name}
                onChange={(e) =>
                  updatePlanet(planet.id, { name: e.target.value })
                }
              />
            </label>
            <label className="block text-[10px] uppercase tracking-wider text-muted">
              Type
              <select
                className={inputClass + " mt-1"}
                value={planet.type}
                onChange={(e) => {
                  const next = e.target.value as PlanetType;
                  if (next === "custom") {
                    const label = promptCustomLabel(
                      "world type",
                      planet.customTypeLabel,
                    );
                    if (!label) return;
                    updatePlanet(planet.id, {
                      type: "custom",
                      customTypeLabel: label,
                    });
                    return;
                  }
                  updatePlanet(planet.id, {
                    type: next,
                    customTypeLabel: undefined,
                  });
                }}
              >
                {keysSortedByLabel(PLANET_TYPE_LABELS).map((t) => (
                  <option key={t} value={t}>
                    {PLANET_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </label>
            {planet.type === "custom" && (
              <label className="block text-[10px] uppercase tracking-wider text-muted">
                Custom type name
                <input
                  className={inputClass + " mt-1"}
                  value={planet.customTypeLabel ?? ""}
                  placeholder="e.g. Forge-Agri Hybrid"
                  onChange={(e) =>
                    updatePlanet(planet.id, {
                      customTypeLabel: e.target.value,
                    })
                  }
                />
              </label>
            )}
            {planet.type === "warp_gate" && (
              <div className="rounded border border-panel-border/60 p-2 space-y-1.5">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  Gate link
                </p>
                {(() => {
                  const linked = linkedWarpGate(campaign, planet);
                  const candidates = warpGateLinkCandidates(
                    campaign,
                    planet.id,
                  );
                  const linkedSystem = linked
                    ? campaign.systems.find((s) => s.id === linked.systemId)
                    : undefined;
                  return (
                    <>
                      <p className="text-[11px] text-star leading-snug">
                        {linked
                          ? `Linked to ${linked.name}${linkedSystem ? ` (${linkedSystem.name})` : ""}`
                          : "Unlinked — transit picks a random system"}
                      </p>
                      {candidates.length === 0 ? (
                        <p className="text-[10px] text-brass leading-snug">
                          No other gates ≥8 hyperlane hops away
                        </p>
                      ) : (
                        <label className="flex flex-col gap-0.5 text-[10px] text-muted">
                          Connect to
                          <select
                            className={inputClass + " mt-0.5"}
                            defaultValue=""
                            key={planet.linkedGateId ?? "unlinked"}
                            onChange={(e) => {
                              const targetId = e.target.value;
                              if (!targetId) return;
                              linkWarpGates(planet.id, targetId);
                            }}
                          >
                            <option value="">
                              {linked ? "Change partner…" : "Select gate…"}
                            </option>
                            {sortedByName(candidates).map((g) => {
                              const sys = campaign.systems.find(
                                (s) => s.id === g.systemId,
                              );
                              return (
                                <option key={g.id} value={g.id}>
                                  {g.name}
                                  {sys ? ` · ${sys.name}` : ""}
                                  {g.linkedGateId &&
                                  g.linkedGateId !== planet.id
                                    ? " (relink)"
                                    : ""}
                                </option>
                              );
                            })}
                          </select>
                        </label>
                      )}
                      {linked && (
                        <button
                          type="button"
                          className="hud-btn w-full"
                          onClick={() => unlinkWarpGate(planet.id)}
                        >
                          Disconnect
                        </button>
                      )}
                    </>
                  );
                })()}
              </div>
            )}
            {planet.type !== "asteroid_belt" &&
              planet.type !== "warp_gate" && (
              <label className="block text-[10px] uppercase tracking-wider text-muted">
                Classification
                <select
                  className={inputClass + " mt-1"}
                  value={planet.classification}
                  onChange={(e) =>
                    updatePlanet(planet.id, {
                      classification: e.target.value as PlanetClassification,
                    })
                  }
                >
                  {keysSortedByLabel(PLANET_CLASSIFICATION_LABELS).map((c) => (
                    <option key={c} value={c}>
                      {PLANET_CLASSIFICATION_LABELS[c]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block text-[10px] uppercase tracking-wider text-muted">
              Owner
              <select
                className={inputClass + " mt-1"}
                value={planet.controllingFactionId ?? ""}
                onChange={(e) =>
                  setPlanetOwner(planet.id, e.target.value || null)
                }
              >
                <option value="">Unowned</option>
                {factionsSortedByName(campaign.factions).map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[10px] uppercase tracking-wider text-muted">
              Notes
              <AutoGrowTextarea
                className={inputClass + " mt-1 min-h-[3rem]"}
                value={planet.notes}
                onChange={(e) =>
                  updatePlanet(planet.id, { notes: e.target.value })
                }
              />
            </label>
            <div className="flex flex-wrap gap-2">
              {supportsStrategicSurface(planet) && (
                <>
                  <button
                    type="button"
                    className="hud-btn"
                    onClick={() => regenerateSettlements(planet.id)}
                  >
                    Regenerate surface
                  </button>
                  <button
                    type="button"
                    className="hud-btn"
                    title="Reposition cities and districts; reshuffle biomes. Keeps the same districts on each city."
                    onClick={() => {
                      if (!shufflePlanetSurface(planet.id)) {
                        alert("Could not shuffle this world’s surface.");
                      }
                    }}
                  >
                    Shuffle surface
                  </button>
                  <button
                    type="button"
                    className="hud-btn"
                    onClick={() => clearOpenTileClaims(planet.id)}
                  >
                    Clear open tiles
                  </button>
                </>
              )}
              <button
                type="button"
                className="hud-btn text-danger"
                onClick={() => {
                  void ask(`Delete planet “${planet.name}”?`, {
                    title: "Delete planet",
                    confirmLabel: "Delete",
                  }).then((ok) => {
                    if (!ok) return;
                    deletePlanet(planet.id);
                    selectPlanet(null);
                  });
                }}
              >
                Delete planet
              </button>
            </div>

            {supportsStrategicSurface(planet) && (
              <>
            <section className="space-y-2 pt-2 border-t border-panel-border">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  Cities / districts
                </p>
                <button
                  type="button"
                  className="hud-btn text-[10px] px-2 py-0.5"
                  onClick={() => {
                    if (!addCity(planet.id)) {
                      alert("No free hexes left for a new city.");
                    }
                  }}
                >
                  + City
                </button>
              </div>
              {(planet.cities ?? []).length === 0 &&
              (planet.independentDistricts ?? []).length === 0 ? (
                <p className="text-xs text-muted">No cities.</p>
              ) : (
                <ul className="space-y-2">
                  {(planet.cities ?? []).map((city) => (
                    <li
                      key={city.id}
                      className="rounded border border-panel-border/60 p-2 space-y-1"
                    >
                      <div className="flex items-center gap-2">
                        <input
                          className={inputClass + " flex-1 min-w-0"}
                          style={{ fontSize: "0.75rem" }}
                          value={city.name}
                          onChange={(e) =>
                            updateCity(planet.id, city.id, {
                              name: e.target.value,
                            })
                          }
                          aria-label="City name"
                        />
                        <select
                          className={inputClass}
                          style={{ fontSize: "0.7rem", width: "7rem" }}
                          value={city.controllingFactionId ?? ""}
                          onChange={(e) =>
                            setCityOwner(
                              planet.id,
                              city.id,
                              e.target.value || null,
                            )
                          }
                        >
                          <option value="">—</option>
                          {factionsSortedByName(campaign.factions).map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="icon-btn text-danger text-xs px-1"
                          title="Delete city and its districts"
                          aria-label={`Delete city ${city.name}`}
                          onClick={() => {
                            void ask(
                              `Delete city “${city.name}” and its districts?`,
                              { title: "Delete city", confirmLabel: "Delete" },
                            ).then((ok) => {
                              if (ok) deleteCity(planet.id, city.id);
                            });
                          }}
                        >
                          ×
                        </button>
                      </div>
                      {city.districts.map((d) => (
                        <div
                          key={d.id}
                          className="flex items-center gap-2 pl-2"
                        >
                          <input
                            className={inputClass + " flex-1 min-w-0"}
                            style={{ fontSize: "0.7rem" }}
                            value={d.name}
                            onChange={(e) =>
                              updateDistrict(planet.id, city.id, d.id, {
                                name: e.target.value,
                              })
                            }
                            aria-label="District name"
                          />
                          <select
                            className={inputClass}
                            style={{ fontSize: "0.65rem", width: "6.5rem" }}
                            value={d.controllingFactionId ?? ""}
                            onChange={(e) =>
                              setDistrictOwner(
                                planet.id,
                                city.id,
                                d.id,
                                e.target.value || null,
                              )
                            }
                          >
                            <option value="">—</option>
                            {factionsSortedByName(campaign.factions).map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="text-danger text-xs px-1"
                            title="Delete district"
                            onClick={() =>
                              deleteDistrict(planet.id, city.id, d.id)
                            }
                          >
                            ×
                          </button>
                        </div>
                      ))}
                      <select
                        className={inputClass + " ml-2"}
                        style={{ fontSize: "0.65rem", width: "calc(100% - 0.5rem)" }}
                        defaultValue=""
                        onChange={(e) => {
                          const kind = e.target.value as DistrictKind;
                          if (!kind) return;
                          if (!addDistrict(planet.id, city.id, kind)) {
                            alert("No free hexes left for a new district.");
                          }
                          e.target.value = "";
                        }}
                      >
                        <option value="">+ District…</option>
                        {keysSortedByLabel(DISTRICT_KIND_LABELS).map((k) => (
                          <option key={k} value={k}>
                            {DISTRICT_KIND_LABELS[k]}
                          </option>
                        ))}
                      </select>
                    </li>
                  ))}
                  {(planet.independentDistricts ?? []).length > 0 && (
                    <li className="rounded border border-panel-border/60 p-2 space-y-1">
                      <p className="text-[10px] uppercase tracking-wider text-muted">
                        Independent
                      </p>
                      {(planet.independentDistricts ?? []).map((d) => (
                        <div
                          key={d.id}
                          className="flex items-center gap-2 pl-2"
                        >
                          <input
                            className={inputClass + " flex-1 min-w-0"}
                            style={{ fontSize: "0.7rem" }}
                            value={d.name}
                            onChange={(e) =>
                              updateDistrict(planet.id, null, d.id, {
                                name: e.target.value,
                              })
                            }
                            aria-label="District name"
                          />
                          <select
                            className={inputClass}
                            style={{ fontSize: "0.65rem", width: "6.5rem" }}
                            value={d.controllingFactionId ?? ""}
                            onChange={(e) =>
                              setDistrictOwner(
                                planet.id,
                                null,
                                d.id,
                                e.target.value || null,
                              )
                            }
                          >
                            <option value="">—</option>
                            {factionsSortedByName(campaign.factions).map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="text-danger text-xs px-1"
                            title="Delete district"
                            onClick={() =>
                              deleteDistrict(planet.id, null, d.id)
                            }
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </li>
                  )}
                </ul>
              )}
            </section>

            <section className="space-y-2 pt-2 border-t border-panel-border">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] uppercase tracking-wider text-muted">
                  Structures
                </p>
                <select
                  className={inputClass}
                  style={{ fontSize: "0.7rem", width: "9rem" }}
                  defaultValue=""
                  onChange={(e) => {
                    const kind = e.target.value as StructureKind;
                    if (!kind) return;
                    addStructure(planet.id, kind);
                    e.target.value = "";
                  }}
                >
                  <option value="">+ Add…</option>
                  {keysSortedByLabel(
                    STRUCTURE_KIND_LABELS,
                    STRUCTURE_KIND_ORDER,
                  ).map((k) => (
                    <option key={k} value={k}>
                      {STRUCTURE_KIND_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
              {(planet.structures ?? []).length === 0 ? (
                <p className="text-xs text-muted">No structures.</p>
              ) : (
                <ul className="space-y-2">
                  {(planet.structures ?? []).map((st) => (
                    <li
                      key={st.id}
                      className="rounded border border-panel-border/60 p-2 space-y-1"
                    >
                      <input
                        className={inputClass}
                        style={{ fontSize: "0.75rem" }}
                        value={st.name}
                        onChange={(e) =>
                          updateStructure(planet.id, st.id, {
                            name: e.target.value,
                          })
                        }
                      />
                      <div className="flex gap-1">
                        <select
                          className={inputClass + " flex-1"}
                          style={{ fontSize: "0.7rem" }}
                          value={st.kind}
                          onChange={(e) =>
                            updateStructure(planet.id, st.id, {
                              kind: e.target.value as StructureKind,
                            })
                          }
                        >
                          {keysSortedByLabel(STRUCTURE_KIND_LABELS)
                            .filter((k) => k !== "relay_crown")
                            .map((k) => (
                            <option key={k} value={k}>
                              {STRUCTURE_KIND_LABELS[k]}
                            </option>
                          ))}
                        </select>
                        <select
                          className={inputClass}
                          style={{ fontSize: "0.7rem", width: "6rem" }}
                          value={st.controllingFactionId ?? ""}
                          onChange={(e) =>
                            setStructureOwner(
                              planet.id,
                              st.id,
                              e.target.value || null,
                            )
                          }
                        >
                          <option value="">—</option>
                          {factionsSortedByName(campaign.factions).map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="text-danger text-xs px-1"
                          onClick={() => deleteStructure(planet.id, st.id)}
                        >
                          ×
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
              </>
            )}
          </div>
        )}
      </div>
      {dialog}
    </aside>
  );
}
