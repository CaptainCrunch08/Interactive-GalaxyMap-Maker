import { useEffect, useRef, useState, type ReactNode } from "react";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { FactionSwatch } from "./FactionSwatch";
import { useDialogFocus } from "../lib/useDialogFocus";
import { useConfirm } from "../lib/useConfirm";
import {
  PLANET_CLASSIFICATION_LABELS,
  PLANET_TYPE_LABELS,
  STAR_CLASS_LABELS,
} from "../types/campaign";
import type {
  PlanetClassification,
  PlanetType,
  StarClass,
} from "../types/campaign";
import { safeSymbolSrc } from "../lib/symbolUrl";
import { useCampaignStore } from "../store/useCampaignStore";
import { promptCustomLabel } from "../lib/customLabel";
import { downloadCampaign } from "../lib/io";
import { moduleEnabled } from "../lib/projectConfig";
import { megastructureName } from "../lib/stars";
import { supportsStrategicSurface } from "../lib/planetClass";
import { keysSortedByLabel, sortedByName } from "../lib/sortOptions";
import {
  factionsSortedByName,
  getFactionById,
  getPlanetOwnership,
  getSystemOwnership,
  ownershipLabel,
  planetOwnershipLabel,
  systemOwnerSelectValue,
} from "../lib/territory";
import { federationMemberIds } from "../lib/federation";
import { countDistrictsByFaction } from "../lib/settlements";
import {
  BASTION_BP_COST,
  canBuildBastion,
  canBuildDomedHabitat,
  canBuildManufactorum,
  canBuildOreMine,
  canBuildOutpost,
  canBuildSpire,
  canBuildTrenchLine,
  canBuildUnderhive,
  canRecruitDetachment,
  canRecruitShip,
  canUseSpacePort,
  canLoadTransportCargo,
  canUnloadTransportCargo,
  DETACHMENT_BP_COST,
  demolishBpCost,
  DOMED_HABITAT_BP_COST,
  getBuildingPoints,
  incomeForFaction,
  MANUFACTORUM_BP_COST,
  MANUFACTORUM_BP_INCOME,
  manufactorumIncomeBreakdown,
  ORE_MINE_BP_BONUS,
  ORE_MINE_BP_COST,
  OUTPOST_BP_COST,
  ownedCitiesForController,
  shipBpCost,
  fleetCargoBp,
  fleetCargoCapacity,
  SPIRE_BP_COST,
  TRENCH_LINE_BP_COST,
  UNDERHIVE_BP_COST,
} from "../lib/buildingPoints";
import { computeActivation } from "../lib/activation";
import {
  districtBuffDetail,
  structureBuffDetail,
} from "../lib/districtBuffs";
import { fleetsInOrbit } from "../lib/fleets";
import {
  connectedSupplyStations,
  networksLinkedToNetwork,
  networksLinkedToStation,
  stationsInNetworkComponent,
  stationsLinkedToNetwork,
  SUPPLY_LINK_RANGE,
} from "../lib/supplyNetwork";
import {
  linkedWarpGate,
  warpGateLinkCandidates,
} from "../lib/warpGates";
import {
  campHealEnteredRound,
  isOnFriendlyWarCamp,
  mergeTargetsForArmy,
} from "../lib/armyActions";
import {
  ARMY_MOVE_RANGE,
  armyMovementRemaining,
  playMoveBlockReason,
} from "../lib/play";
import { claimCheckForArmy } from "../lib/cityClaim";
import { armyStrength, VICTORY_KIND_LABELS } from "../lib/battleResolve";
import { charactersOnArmy } from "../lib/characterLocation";
import { factionSymbolIds } from "../lib/factionSymbols";
import {
  normalizeCampaignPlay,
  SHIP_ROLE_LABELS,
  SHIP_ROLE_ORDER,
} from "../types/campaign";
import type { ShipRole } from "../types/campaign";
import { fleetPower, fleetPowerCap } from "../lib/fleetPower";
import { TERRAIN_PAINT_ERASE } from "./strategic/HexPlanet";
import { FleetInspector, FleetListSection } from "./FleetInspector";
import { formatTime, parseTimeInput } from "../views/TimelineView";

const inputClass = "hud-input";


type PlanetInspectorSection =
  | "settlements"
  | "structures"
  | "territory"
  | "armies";

/** Collapsed-by-default planet inspector block; header toggles body. */
function PlanetDisclosure({
  id,
  title,
  open,
  onToggle,
  count,
  headerRight,
  belowHeader,
  children,
}: {
  id: string;
  title: string;
  open: boolean;
  onToggle: () => void;
  count?: number;
  headerRight?: ReactNode;
  /** Always visible under the title row (e.g. Deploy). */
  belowHeader?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded border border-panel-border/70 overflow-hidden">
      <div className="bg-void/30">
        <div className="flex items-center gap-2 px-2 py-1.5">
          <button
            type="button"
            id={`${id}-trigger`}
            className="flex-1 min-w-0 flex items-center gap-2 bg-transparent border-0 p-0 text-left cursor-pointer"
            aria-expanded={open}
            aria-controls={`${id}-panel`}
            onClick={onToggle}
          >
            <span
              className="text-muted text-[10px] shrink-0 transition-transform"
              style={{ transform: open ? "rotate(90deg)" : "rotate(0deg)" }}
              aria-hidden
            >
              ▸
            </span>
            <h3 className="text-xs uppercase text-muted tracking-wide truncate">
              {title}
            </h3>
            {count != null && (
              <span className="text-[10px] text-brass shrink-0">{count}</span>
            )}
          </button>
          {headerRight ? (
            <div
              className="flex items-center gap-2 shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              {headerRight}
            </div>
          ) : null}
        </div>
        {belowHeader ? (
          <div
            className="px-2 pb-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            {belowHeader}
          </div>
        ) : null}
      </div>
      {open ? (
        <div id={`${id}-panel`} className="px-2 pb-3 pt-2 space-y-2">
          {children}
        </div>
      ) : null}
    </section>
  );
}

export function InspectorPanel() {
  const { ask, dialog } = useConfirm();
  const fileRef = useRef<HTMLInputElement>(null);
  const campaign = useCampaignStore((s) => s.campaign);
  const isDirty = useCampaignStore((s) => s.isDirty);
  const saveGalaxy = useCampaignStore((s) => s.saveGalaxy);
  const viewLevel = useCampaignStore((s) => s.viewLevel);
  const selectedSystemId = useCampaignStore((s) => s.selectedSystemId);
  const focusedSystemId = useCampaignStore((s) => s.focusedSystemId);
  const focusedPlanetId = useCampaignStore((s) => s.focusedPlanetId);

  const setCampaignName = useCampaignStore((s) => s.setCampaignName);
  const importCampaign = useCampaignStore((s) => s.importCampaign);
  const resetToDemo = useCampaignStore((s) => s.resetToDemo);
  const updateSystem = useCampaignStore((s) => s.updateSystem);
  const deleteSystem = useCampaignStore((s) => s.deleteSystem);
  const addPlanet = useCampaignStore((s) => s.addPlanet);
  const updatePlanet = useCampaignStore((s) => s.updatePlanet);
  const linkWarpGates = useCampaignStore((s) => s.linkWarpGates);
  const unlinkWarpGate = useCampaignStore((s) => s.unlinkWarpGate);
  const deletePlanet = useCampaignStore((s) => s.deletePlanet);
  const setSystemOwner = useCampaignStore((s) => s.setSystemOwner);
  const setPlanetOwner = useCampaignStore((s) => s.setPlanetOwner);
  const setCityOwner = useCampaignStore((s) => s.setCityOwner);
  const setDistrictOwner = useCampaignStore((s) => s.setDistrictOwner);
  const setStructureOwner = useCampaignStore((s) => s.setStructureOwner);
  const updateCity = useCampaignStore((s) => s.updateCity);
  const updateDistrict = useCampaignStore((s) => s.updateDistrict);
  const updateStructure = useCampaignStore((s) => s.updateStructure);
  const clearOpenTileClaims = useCampaignStore((s) => s.clearOpenTileClaims);
  const setTerrainPaintFaction = useCampaignStore(
    (s) => s.setTerrainPaintFaction,
  );
  const regenerateSettlements = useCampaignStore((s) => s.regenerateSettlements);
  const shufflePlanetSurface = useCampaignStore((s) => s.shufflePlanetSurface);
  const addArmy = useCampaignStore((s) => s.addArmy);
  const addArmiesToCitiesAndBastions = useCampaignStore(
    (s) => s.addArmiesToCitiesAndBastions,
  );
  const recruitDetachment = useCampaignStore((s) => s.recruitDetachment);
  const digTrenchWithArmy = useCampaignStore((s) => s.digTrenchWithArmy);
  const recruitShip = useCampaignStore((s) => s.recruitShip);
  const loadTransportCargo = useCampaignStore((s) => s.loadTransportCargo);
  const unloadTransportCargo = useCampaignStore((s) => s.unloadTransportCargo);
  const playBuildMode = useCampaignStore((s) => s.playBuildMode);
  const editMode = useCampaignStore((s) => s.editMode);
  const [shipDest, setShipDest] = useState<"new" | string>("new");
  const [planetOpen, setPlanetOpen] = useState<
    Record<PlanetInspectorSection, boolean>
  >({
    settlements: false,
    structures: false,
    territory: false,
    armies: false,
  });
  const togglePlanetSection = (key: PlanetInspectorSection) => {
    setPlanetOpen((prev) => ({ ...prev, [key]: !prev[key] }));
  };
  const setPlayBuildMode = useCampaignStore((s) => s.setPlayBuildMode);
  const updateArmy = useCampaignStore((s) => s.updateArmy);
  const deleteArmy = useCampaignStore((s) => s.deleteArmy);
  const mergeArmies = useCampaignStore((s) => s.mergeArmies);
  const selectArmy = useCampaignStore((s) => s.selectArmy);
  const setPlacingArmy = useCampaignStore((s) => s.setPlacingArmy);
  const claimWithArmy = useCampaignStore((s) => s.claimWithArmy);
  const selectSystem = useCampaignStore((s) => s.selectSystem);
  const enterSystem = useCampaignStore((s) => s.enterSystem);
  const enterPlanet = useCampaignStore((s) => s.enterPlanet);
  const goBack = useCampaignStore((s) => s.goBack);
  const toggleInspector = useCampaignStore((s) => s.toggleInspector);
  const addBattle = useCampaignStore((s) => s.addBattle);
  const updateBattle = useCampaignStore((s) => s.updateBattle);
  const deleteBattle = useCampaignStore((s) => s.deleteBattle);
  const selectedCityId = useCampaignStore((s) => s.selectedCityId);
  const selectedDistrictId = useCampaignStore((s) => s.selectedDistrictId);
  const selectedStructureId = useCampaignStore((s) => s.selectedStructureId);
  const selectedArmyId = useCampaignStore((s) => s.selectedArmyId);
  const placingArmyId = useCampaignStore((s) => s.placingArmyId);
  const selectedFleetId = useCampaignStore((s) => s.selectedFleetId);
  const selectFleet = useCampaignStore((s) => s.selectFleet);
  const terrainPaintFactionId = useCampaignStore(
    (s) => s.terrainPaintFactionId,
  );
  const selectSettlement = useCampaignStore((s) => s.selectSettlement);
  const selectStructure = useCampaignStore((s) => s.selectStructure);
  const enterTimeline = useCampaignStore((s) => s.enterTimeline);
  const captureTimelineFrame = useCampaignStore((s) => s.captureTimelineFrame);
  const clearTimelineFrames = useCampaignStore((s) => s.clearTimelineFrames);
  const addTimelineEvent = useCampaignStore((s) => s.addTimelineEvent);
  const updateTimelineEvent = useCampaignStore((s) => s.updateTimelineEvent);
  const deleteTimelineEvent = useCampaignStore((s) => s.deleteTimelineEvent);
  const [captureLabel, setCaptureLabel] = useState("");
  const [pendingArmyDelete, setPendingArmyDelete] = useState<{
    planetId: string;
    armyId: string;
    name: string;
  } | null>(null);
  const armyDeletePanel = useDialogFocus(
    pendingArmyDelete != null,
    () => setPendingArmyDelete(null),
  );

  const selectedFleet =
    selectedFleetId && moduleEnabled(campaign, "military")
      ? (campaign.fleets ?? []).find((f) => f.id === selectedFleetId)
      : undefined;

  const systemId =
    viewLevel === "galaxy"
      ? selectedSystemId
      : focusedSystemId ?? selectedSystemId;

  const system = systemId
    ? campaign.systems.find((s) => s.id === systemId)
    : undefined;
  const planet =
    (viewLevel === "planet" || viewLevel === "strategic") && focusedPlanetId
      ? campaign.planets.find((p) => p.id === focusedPlanetId)
      : undefined;

  const systemPlanets = system
    ? campaign.planets
        .filter((p) => p.systemId === system.id)
        .sort((a, b) => a.orbitIndex - b.orbitIndex)
    : [];

  const systemOwnership = system
    ? getSystemOwnership(campaign, system.id)
    : null;
  const planetOwnership = planet
    ? getPlanetOwnership(campaign, planet)
    : null;

  /** Galaxy chrome: no system selected and still on the galaxy map. */
  const showGalaxyOverview =
    (viewLevel === "galaxy" || viewLevel === "timeline") && !system;
  const showPlanetDetails =
    (viewLevel === "planet" || viewLevel === "strategic") && !!planet;
  const showTimelineEditor =
    moduleEnabled(campaign, "chronicle") &&
    (viewLevel === "timeline" || showGalaxyOverview);

  const planetScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showPlanetDetails) return;
    let section: PlanetInspectorSection | null = null;
    let targetId: string | null = null;
    if (selectedArmyId) {
      section = "armies";
      targetId = `army-${selectedArmyId}`;
    } else if (selectedStructureId) {
      section = "structures";
      targetId = `structure-${selectedStructureId}`;
    } else if (selectedDistrictId || selectedCityId) {
      section = "settlements";
      targetId = selectedDistrictId
        ? `district-${selectedDistrictId}`
        : `city-${selectedCityId}`;
    } else if (terrainPaintFactionId != null) {
      section = "territory";
    }
    if (section) {
      setPlanetOpen((prev) =>
        prev[section!] ? prev : { ...prev, [section!]: true },
      );
    }
    if (!targetId) return;
    const root = planetScrollRef.current;
    // Wait for disclosure body to mount after open state commits.
    const timer = window.setTimeout(() => {
      const el = root?.querySelector(`#${CSS.escape(targetId!)}`);
      el?.scrollIntoView({
        behavior: "smooth",
        block: selectedArmyId ? "center" : "nearest",
      });
    }, 40);
    return () => window.clearTimeout(timer);
  }, [
    showPlanetDetails,
    selectedArmyId,
    selectedCityId,
    selectedDistrictId,
    selectedStructureId,
    terrainPaintFactionId,
  ]);

  const handleImport = async (file: File) => {
    const { readCampaignFile } = await import("../lib/io");
    try {
      const data = await readCampaignFile(file);
      importCampaign(data);
    } catch {
      alert("Invalid campaign file. Check JSON format.");
    }
  };

  return (
    <>
    <aside
      className="absolute inset-y-0 right-0 z-20 w-full max-w-80 sm:static sm:w-80 sm:max-w-none shrink-0 border-l hud-side flex flex-col overflow-hidden"
      aria-label="Details"
    >
      {selectedFleet ? (
        <FleetInspector
          fleet={selectedFleet}
          onClose={() => selectFleet(null)}
        />
      ) : showGalaxyOverview ? (
        <>
          <div className="p-4 border-b border-panel-border space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-[10px] text-cyan uppercase tracking-[0.18em]">
                Details
              </h2>
              <button
                type="button"
                className="icon-btn text-muted hover:text-cyan text-lg leading-none px-1"
                onClick={toggleInspector}
                title="Hide panel"
                aria-label="Hide details panel"
              >
                ×
              </button>
            </div>
            <label className="block text-xs text-muted">
              Galaxy map name
              <input
                className={inputClass}
                value={campaign.name}
                onChange={(e) => setCampaignName(e.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={`hud-btn ${isDirty ? "hud-btn-active" : ""}`}
                onClick={() => saveGalaxy()}
                title="Download this galaxy as JSON"
              >
                Save
              </button>
              <button
                type="button"
                className="hud-btn"
                onClick={() => downloadCampaign(campaign)}
              >
                Export
              </button>
              <button
                type="button"
                className="hud-btn"
                onClick={() => fileRef.current?.click()}
              >
                Import
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleImport(file);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className="hud-btn"
                onClick={() => {
                  void ask("Reset to demo campaign? Unsaved changes are lost.", {
                    title: "Reset demo",
                    confirmLabel: "Reset",
                  }).then((ok) => {
                    if (ok) resetToDemo();
                  });
                }}
              >
                Demo data
              </button>
              {moduleEnabled(campaign, "chronicle") && (
              <button
                type="button"
                className={`hud-btn ${viewLevel === "timeline" ? "hud-btn-active" : ""}`}
                onClick={() => enterTimeline()}
                title="Open galactic chronicle timeline"
              >
                Timeline
              </button>
              )}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-6">
            {showTimelineEditor && (
              <section>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs uppercase text-muted tracking-wide">
                    Chronicle
                  </h3>
                  {viewLevel !== "timeline" && (
                    <button
                      type="button"
                      className="text-xs text-brass"
                      onClick={() => enterTimeline()}
                    >
                      Open →
                    </button>
                  )}
                </div>
                <p className="text-[10px] text-muted mb-2 leading-snug">
                  Territory and fleet changes are recorded automatically. Capture
                  labeled beats anytime.
                </p>
                <p className="text-[11px] text-muted mb-2">
                  {(campaign.timeline?.frames ?? []).length} frame
                  {(campaign.timeline?.frames ?? []).length === 1 ? "" : "s"}{" "}
                  recorded
                </p>
                <input
                  className={inputClass + " mb-2"}
                  aria-label="Moment label (optional)"
                  placeholder="Moment label (optional)"
                  value={captureLabel}
                  onChange={(e) => setCaptureLabel(e.target.value)}
                />
                <div className="flex flex-wrap gap-2 mb-3">
                  <button
                    type="button"
                    className="hud-btn text-xs"
                    onClick={() => {
                      captureTimelineFrame(captureLabel || undefined);
                      setCaptureLabel("");
                    }}
                  >
                    Capture moment
                  </button>
                  {(campaign.timeline?.frames ?? []).length > 0 && (
                    <button
                      type="button"
                      className="hud-btn text-xs text-danger"
                      onClick={() => {
                        void ask("Clear all chronicle frames? Events are kept.", {
                          title: "Clear history",
                          confirmLabel: "Clear",
                        }).then((ok) => {
                          if (ok) clearTimelineFrames();
                        });
                      }}
                    >
                      Clear history
                    </button>
                  )}
                </div>
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-[11px] uppercase text-muted tracking-wide">
                    Events
                  </h4>
                  <button
                    type="button"
                    className="text-xs text-brass"
                    onClick={() => addTimelineEvent()}
                  >
                    + Add
                  </button>
                </div>
                {(campaign.timeline?.events ?? []).length === 0 ? (
                  <p className="text-xs text-muted">
                    No events yet. Markers seek the timelapse to that moment.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {[...(campaign.timeline?.events ?? [])]
                      .sort((a, b) => a.timeSec - b.timeSec)
                      .map((ev) => (
                        <li
                          key={ev.id}
                          className="rounded border border-panel-border/80 p-2 space-y-1.5"
                        >
                          <div className="flex gap-2 items-center">
                            <input
                              className={inputClass + " w-16 shrink-0"}
                              style={{ fontSize: "0.75rem" }}
                              aria-label="Event time"
                              title="Time (m:ss or seconds)"
                              defaultValue={formatTime(ev.timeSec)}
                              key={`${ev.id}-t-${ev.timeSec}`}
                              onBlur={(e) => {
                                const parsed = parseTimeInput(e.target.value);
                                if (parsed == null) {
                                  e.target.value = formatTime(ev.timeSec);
                                  return;
                                }
                                updateTimelineEvent(ev.id, {
                                  timeSec: parsed,
                                });
                              }}
                            />
                            <input
                              className={inputClass + " flex-1"}
                              style={{ fontSize: "0.75rem" }}
                              aria-label="Event title"
                              value={ev.title}
                              onChange={(e) =>
                                updateTimelineEvent(ev.id, {
                                  title: e.target.value,
                                })
                              }
                            />
                            <button
                              type="button"
                              className="icon-btn text-xs text-danger shrink-0"
                              aria-label={`Delete event ${ev.title || "untitled"}`}
                              onClick={() => deleteTimelineEvent(ev.id)}
                            >
                              ×
                            </button>
                          </div>
                          <textarea
                            className={
                              inputClass + " w-full min-h-[2.5rem] resize-y"
                            }
                            style={{ fontSize: "0.75rem" }}
                            aria-label="Event summary"
                            placeholder="Summary…"
                            value={ev.summary ?? ""}
                            onChange={(e) =>
                              updateTimelineEvent(ev.id, {
                                summary: e.target.value,
                              })
                            }
                          />
                        </li>
                      ))}
                  </ul>
                )}
              </section>
            )}

            <section>
              <p className="text-xs text-muted leading-relaxed">
                Manage factions and symbols in{" "}
                <span className="text-cyan">Maps → Edit Galaxy</span>.
              </p>
            </section>

            <section>
              <h3 className="text-xs uppercase text-muted tracking-wide mb-2">
                Ownership
              </h3>
              {campaign.systems.length === 0 ? (
                <p className="text-xs text-muted">No systems yet.</p>
              ) : (
                <ul className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                  {campaign.systems.map((sys) => {
                    const own = getSystemOwnership(campaign, sys.id);
                    return (
                      <li key={sys.id}>
                        <button
                          type="button"
                          className="w-full text-left px-2 py-1.5 rounded border border-transparent hover:bg-panel-border/30 text-xs flex items-center gap-2 text-muted hover:text-text"
                          onClick={() => selectSystem(sys.id)}
                        >
                          <span className="flex gap-0.5 shrink-0">
                            {own.status === "unowned" && <FactionSwatch />}
                            {own.factions.map((f) => (
                              <FactionSwatch key={f.id} color={f.color} />
                            ))}
                          </span>
                          <span className="truncate flex-1">{sys.name}</span>
                          <span
                            className={`truncate max-w-[40%] text-right ${
                              own.status === "contested"
                                ? "text-brass"
                                : "text-muted"
                            }`}
                          >
                            {ownershipLabel(own)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {moduleEnabled(campaign, "military") && (
              <FleetListSection title="Fleets" />
            )}

            <section>
              <p className="text-xs text-muted leading-relaxed">
                Add or arrange systems in{" "}
                <span className="text-cyan">Maps → Edit Galaxy</span>.
              </p>
            </section>
          </div>
        </>
      ) : showPlanetDetails && planet ? (
        <>
          <div className="p-4 border-b border-panel-border space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-[10px] text-cyan uppercase tracking-[0.18em]">
                {planet.type === "asteroid_belt" ? "Asteroid belt" : "Planet"}
              </h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="text-[10px] text-muted hover:text-cyan"
                  onClick={goBack}
                >
                  {viewLevel === "strategic" ? "← Planet" : "← System"}
                </button>
                <button
                  type="button"
                  className="icon-btn text-muted hover:text-cyan text-lg leading-none px-1"
                  onClick={toggleInspector}
                  title="Hide panel"
                  aria-label="Hide details panel"
                >
                  ×
                </button>
              </div>
            </div>
            <p className="font-display text-sm text-star truncate">{planet.name}</p>
            {system && (
              <p className="text-[10px] text-muted truncate">{system.name}</p>
            )}
          </div>

          <div
            ref={planetScrollRef}
            className="flex-1 overflow-y-auto p-4 space-y-6"
          >
            <section>
              <label className="block text-xs text-muted mb-1">
                Name
              <input
                className={inputClass + " mb-2"}
                value={planet.name}
                onChange={(e) =>
                  updatePlanet(planet.id, { name: e.target.value })
                }
              />
              </label>
              <label className="block text-xs text-muted mb-1">
                Type
              <select
                className={inputClass + " mb-2"}
                value={planet.type}
                disabled={!editMode}
                title={
                  editMode
                    ? undefined
                    : "Open Edit Galaxy → Contents to change world type"
                }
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
                <label className="block text-xs text-muted mb-2">
                  Custom type name
                  <input
                    className={inputClass + " mt-1"}
                    value={planet.customTypeLabel ?? ""}
                    placeholder="e.g. Forge-Agri Hybrid"
                    disabled={!editMode}
                    onChange={(e) =>
                      updatePlanet(planet.id, {
                        customTypeLabel: e.target.value,
                      })
                    }
                  />
                </label>
              )}
              {planet.type === "warp_gate" && (
                <div className="mb-2 space-y-1.5">
                  <p className="text-[10px] text-brass leading-snug">
                    Requires a power megastructure in this system (Dyson Sphere, or
                    a Black Hole Bomb around a black hole). Enabled automatically.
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
                      <div className="rounded border border-panel-border/60 p-2 space-y-1.5">
                        <p className="text-[10px] uppercase tracking-wider text-muted">
                          Gate link
                        </p>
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
                              className="hud-btn w-full text-left"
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
                                    {g.linkedGateId && g.linkedGateId !== planet.id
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
                      </div>
                    );
                  })()}
                </div>
              )}
              {planet.type !== "asteroid_belt" &&
                planet.type !== "warp_gate" && (
                <>
                  <label className="block text-xs text-muted mb-1">
                    Classification
                  <select
                    className={inputClass + " mb-2"}
                    value={planet.classification ?? "earthlike"}
                    disabled={!editMode}
                    title={
                      editMode
                        ? undefined
                        : "Open Edit Galaxy → Contents to change classification"
                    }
                    onChange={(e) =>
                      updatePlanet(planet.id, {
                        classification: e.target
                          .value as PlanetClassification,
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
                </>
              )}
              <label className="block text-xs text-muted mb-1" htmlFor="planet-owner">
                Controlling faction
              </label>
              <div className="flex items-center gap-2 mb-1">
                {planetOwnership?.status === "owned" && (
                  <FactionSwatch color={planetOwnership.factions[0].color} />
                )}
                {planetOwnership?.status === "contested" &&
                  planetOwnership.factions.map((f) => (
                    <FactionSwatch key={f.id} color={f.color} />
                  ))}
                <select
                  id="planet-owner"
                  className={inputClass + " flex-1"}
                  value={
                    planetOwnership?.status === "owned"
                      ? planetOwnership.factions[0].id
                      : planetOwnership?.status === "contested"
                        ? "__contested__"
                        : ""
                  }
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === "__contested__") return;
                    setPlanetOwner(planet.id, v || null);
                  }}
                >
                  <option value="">Unclaimed</option>
                  {planetOwnership?.status === "contested" && (
                    <option value="__contested__" disabled>
                      Contested — {planetOwnershipLabel(planetOwnership)}
                    </option>
                  )}
                  {factionsSortedByName(campaign.factions).map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-[10px] text-muted mb-2 leading-snug">
                Derived from city majority. A tie leaves the world contested.
              </p>
              <label className="block text-xs text-muted mb-1">
                Notes
                <AutoGrowTextarea
                  className={inputClass + " min-h-24 mb-2"}
                  value={planet.notes}
                  onChange={(e) =>
                    updatePlanet(planet.id, { notes: e.target.value })
                  }
                  placeholder="Campaign narrative, objectives, special rules..."
                />
              </label>
            </section>

            {planet.type !== "asteroid_belt" &&
              supportsStrategicSurface(planet) && (
            <>
            {(() => {
              const cities = planet.cities ?? [];
              const independentDistricts = planet.independentDistricts ?? [];
              const structures = planet.structures ?? [];
              const counts = countDistrictsByFaction(
                cities,
                independentDistricts,
              );
              const activation = computeActivation(planet);
              const settlementCount =
                cities.length + independentDistricts.length;
              return (
                <>
            <PlanetDisclosure
              id="planet-settlements"
              title="Cities & districts"
              open={planetOpen.settlements}
              onToggle={() => togglePlanetSection("settlements")}
              count={settlementCount}
              headerRight={
                <>
                  <button
                    type="button"
                    className="text-[10px] text-brass"
                    title="Reposition cities and districts; reshuffle biomes. Same districts stay on the same cities."
                    onClick={() => {
                      if (!shufflePlanetSurface(planet.id)) {
                        alert("Could not shuffle this world’s surface.");
                      }
                    }}
                  >
                    Shuffle
                  </button>
                  <button
                    type="button"
                    className="text-[10px] text-brass"
                    onClick={() => {
                      void ask(
                        "Regenerate cities, districts, and structures for this world class?",
                        { title: "Regenerate settlements", confirmLabel: "Regenerate" },
                      ).then((ok) => {
                        if (ok) regenerateSettlements(planet.id);
                      });
                    }}
                  >
                    Regenerate
                  </button>
                </>
              }
            >
              <p className="text-[10px] text-muted leading-snug">
                Cities and districts sit on hexes. Empire color outlines owned
                hexes.
              </p>
              {settlementCount === 0 ? (
                <p className="text-xs text-muted">
                  No settlements yet. Open strategic view or regenerate.
                </p>
              ) : (
                <>
                    {activation.warnings.length > 0 && (
                      <div className="mb-1 rounded border border-brass/40 bg-brass/5 px-2 py-1.5 space-y-0.5">
                        <p className="text-[10px] uppercase tracking-wider text-brass">
                          Activation warnings
                        </p>
                        {activation.warnings.slice(0, 8).map((w, i) => (
                          <p
                            key={`${i}-${w.slice(0, 24)}`}
                            className="text-[10px] text-brass leading-snug"
                          >
                            {w}
                          </p>
                        ))}
                        {activation.warnings.length > 8 && (
                          <p className="text-[10px] text-muted">
                            +{activation.warnings.length - 8} more
                          </p>
                        )}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {[...counts.entries()].map(([fid, n]) => {
                        const fac =
                          fid === "__none__"
                            ? null
                            : getFactionById(campaign, fid);
                        return (
                          <span
                            key={fid}
                            className="text-[10px] text-muted flex items-center gap-1"
                          >
                            <FactionSwatch color={fac?.color} />
                            {fac?.name ?? "Unclaimed"} · {n}
                          </span>
                        );
                      })}
                    </div>
                    <ul className="space-y-3">
                      {cities.map((city) => {
                        const cityActive = selectedCityId === city.id;
                        return (
                          <li
                            key={city.id}
                            id={`city-${city.id}`}
                            className={`rounded border p-2 space-y-2 ${
                              cityActive
                                ? "border-cyan/40 bg-cyan/5"
                                : "border-panel-border/80"
                            }`}
                          >
                            <div className="space-y-1">
                              <input
                                className={inputClass}
                                style={{ fontSize: "0.8rem" }}
                                value={city.name}
                                onFocus={() => selectSettlement(city.id, null)}
                                onChange={(e) =>
                                  updateCity(planet.id, city.id, {
                                    name: e.target.value,
                                  })
                                }
                                aria-label="City name"
                              />
                              <button
                                type="button"
                                className="w-full text-left bg-transparent border-0 p-0 cursor-pointer"
                                onClick={() => selectSettlement(city.id, null)}
                              >
                                <span className="text-[10px] text-muted">
                                  {city.districts.length} districts
                                </span>
                                <span className="block text-[10px] text-cyan mt-0.5">
                                  Activation{" "}
                                  {activation.groupUsed.get(city.id) ?? 0}/
                                  {activation.groupAp.get(city.id) ?? 0}
                                  {(activation.cityAp.get(city.id) ?? 0) !==
                                    (activation.groupAp.get(city.id) ?? 0) && (
                                    <span className="text-muted">
                                      {" "}
                                      (local{" "}
                                      {activation.cityAp.get(city.id) ?? 0},
                                      shared via supply)
                                    </span>
                                  )}
                                </span>
                              </button>
                            </div>
                            <select
                              className={inputClass}
                              style={{ fontSize: "0.75rem" }}
                              value=""
                              onChange={(e) => {
                                const v = e.target.value;
                                if (!v) return;
                                setCityOwner(
                                  planet.id,
                                  city.id,
                                  v === "__none__" ? null : v,
                                );
                                e.target.value = "";
                              }}
                            >
                              <option value="">Assign all districts…</option>
                              <option value="__none__">Unclaimed</option>
                              {factionsSortedByName(campaign.factions).map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.name}
                                </option>
                              ))}
                            </select>
                            <ul className="space-y-1.5 pl-1">
                              {city.districts.map((d) => {
                                const fac = getFactionById(
                                  campaign,
                                  d.controllingFactionId,
                                );
                                const active = selectedDistrictId === d.id;
                                return (
                                  <li
                                    key={d.id}
                                    id={`district-${d.id}`}
                                    className={`rounded px-1.5 py-1.5 space-y-1 ${
                                      active ? "bg-cyan/10" : ""
                                    }`}
                                  >
                                    <div className="flex items-start gap-2">
                                      <button
                                        type="button"
                                        className="mt-1.5 bg-transparent border-0 p-0 cursor-pointer shrink-0"
                                        onClick={() =>
                                          selectSettlement(city.id, d.id)
                                        }
                                        aria-label={`Select ${d.name}`}
                                      >
                                        <FactionSwatch color={fac?.color} />
                                      </button>
                                      <div className="min-w-0 flex-1 space-y-0.5">
                                        <input
                                          className={inputClass}
                                          style={{ fontSize: "0.7rem" }}
                                          value={d.name}
                                          onFocus={() =>
                                            selectSettlement(city.id, d.id)
                                          }
                                          onChange={(e) =>
                                            updateDistrict(
                                              planet.id,
                                              city.id,
                                              d.id,
                                              { name: e.target.value },
                                            )
                                          }
                                          aria-label="District name"
                                        />
                                        <span className="block text-[10px] text-brass truncate">
                                          {districtBuffDetail(
                                            planet,
                                            city.id,
                                            d,
                                            activation,
                                          )}
                                        </span>
                                      </div>
                                    </div>
                                    <select
                                      className={inputClass}
                                      style={{ fontSize: "0.7rem" }}
                                      value={d.controllingFactionId ?? ""}
                                      onChange={(e) => {
                                        selectSettlement(city.id, d.id);
                                        setDistrictOwner(
                                          planet.id,
                                          city.id,
                                          d.id,
                                          e.target.value || null,
                                        );
                                      }}
                                    >
                                      <option value="">Unclaimed</option>
                                      {factionsSortedByName(campaign.factions).map((f) => (
                                        <option key={f.id} value={f.id}>
                                          {f.name}
                                        </option>
                                      ))}
                                    </select>
                                    {d.kind === "supply_station" && (
                                      <p className="text-[10px] text-muted leading-snug pl-0.5">
                                        {(() => {
                                          const nets = networksLinkedToStation(
                                            planet,
                                            d.id,
                                          );
                                          const peers = connectedSupplyStations(
                                            planet,
                                            d.id,
                                          );
                                          if (
                                            nets.length === 0 &&
                                            peers.length === 0
                                          ) {
                                            return `No supply link within ${SUPPLY_LINK_RANGE} hexes`;
                                          }
                                          return `${peers.length} other station${peers.length === 1 ? "" : "s"} in chain · ${nets.length} network${nets.length === 1 ? "" : "s"} nearby`;
                                        })()}
                                      </p>
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          </li>
                        );
                      })}
                    </ul>
                    {independentDistricts.length > 0 && (
                      <div className="mt-3">
                        <h4 className="text-[10px] uppercase tracking-wide text-muted mb-2">
                          Independent districts
                        </h4>
                        <p className="text-[10px] text-muted mb-2 leading-snug">
                          More than 2 hexes from the nearest city. Independent
                          generators provide no activation points.
                        </p>
                        <ul className="space-y-1.5">
                          {independentDistricts.map((d) => {
                            const fac = getFactionById(
                              campaign,
                              d.controllingFactionId,
                            );
                            const active = selectedDistrictId === d.id;
                            return (
                              <li
                                key={d.id}
                                id={`district-${d.id}`}
                                className={`rounded px-1.5 py-1.5 space-y-1 border ${
                                  active
                                    ? "border-cyan/40 bg-cyan/10"
                                    : "border-panel-border/60"
                                }`}
                              >
                                <div className="flex items-start gap-2">
                                  <button
                                    type="button"
                                    className="mt-1.5 bg-transparent border-0 p-0 cursor-pointer shrink-0"
                                    onClick={() => selectSettlement(null, d.id)}
                                    aria-label={`Select ${d.name}`}
                                  >
                                    <FactionSwatch color={fac?.color} />
                                  </button>
                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <input
                                      className={inputClass}
                                      style={{ fontSize: "0.7rem" }}
                                      value={d.name}
                                      onFocus={() =>
                                        selectSettlement(null, d.id)
                                      }
                                      onChange={(e) =>
                                        updateDistrict(planet.id, null, d.id, {
                                          name: e.target.value,
                                        })
                                      }
                                      aria-label="District name"
                                    />
                                    <span className="block text-[10px] text-brass truncate">
                                      {districtBuffDetail(
                                        planet,
                                        null,
                                        d,
                                        activation,
                                      )}
                                    </span>
                                  </div>
                                </div>
                                <select
                                  className={inputClass}
                                  style={{ fontSize: "0.7rem" }}
                                  value={d.controllingFactionId ?? ""}
                                  onChange={(e) => {
                                    selectSettlement(null, d.id);
                                    setDistrictOwner(
                                      planet.id,
                                      null,
                                      d.id,
                                      e.target.value || null,
                                    );
                                  }}
                                >
                                  <option value="">Unclaimed</option>
                                  {factionsSortedByName(campaign.factions).map((f) => (
                                    <option key={f.id} value={f.id}>
                                      {f.name}
                                    </option>
                                  ))}
                                </select>
                                {d.kind === "supply_station" && (
                                  <p className="text-[10px] text-muted leading-snug pl-0.5">
                                    {(() => {
                                      const nets = networksLinkedToStation(
                                        planet,
                                        d.id,
                                      );
                                      const peers = connectedSupplyStations(
                                        planet,
                                        d.id,
                                      );
                                      if (
                                        nets.length === 0 &&
                                        peers.length === 0
                                      ) {
                                        return `No supply link within ${SUPPLY_LINK_RANGE} hexes`;
                                      }
                                      return `${peers.length} other station${peers.length === 1 ? "" : "s"} in chain · ${nets.length} network${nets.length === 1 ? "" : "s"} nearby`;
                                    })()}
                                  </p>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                </>
              )}
            </PlanetDisclosure>

            <PlanetDisclosure
              id="planet-structures"
              title="Structures"
              open={planetOpen.structures}
              onToggle={() => togglePlanetSection("structures")}
              count={structures.length}
            >
              <p className="text-[10px] text-muted leading-snug">
                World-type structures (mines, docks, forts, …) occupy their own
                tiles.
              </p>
              {structures.length === 0 ? (
                <p className="text-xs text-muted">No structures on this world.</p>
              ) : (
                        <ul className="space-y-2">
                          {structures.map((st) => {
                            const fac = getFactionById(
                              campaign,
                              st.controllingFactionId,
                            );
                            const active = selectedStructureId === st.id;
                            return (
                              <li
                                key={st.id}
                                id={`structure-${st.id}`}
                                className={`rounded px-2 py-1.5 space-y-1.5 border ${
                                  active
                                    ? "border-cyan/40 bg-cyan/5"
                                    : "border-panel-border/60"
                                }`}
                              >
                                <div className="flex items-start gap-2">
                                  <button
                                    type="button"
                                    className="mt-1.5 bg-transparent border-0 p-0 cursor-pointer shrink-0"
                                    onClick={() => selectStructure(st.id)}
                                    aria-label={`Select ${st.name}`}
                                  >
                                    <FactionSwatch color={fac?.color} />
                                  </button>
                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <input
                                      className={inputClass}
                                      style={{ fontSize: "0.7rem" }}
                                      value={st.name}
                                      onFocus={() => selectStructure(st.id)}
                                      onChange={(e) =>
                                        updateStructure(planet.id, st.id, {
                                          name: e.target.value,
                                        })
                                      }
                                      aria-label="Structure name"
                                    />
                                    <span className="block text-[10px] text-brass truncate">
                                      {structureBuffDetail(planet, st)}
                                    </span>
                                  </div>
                                </div>
                                <select
                                  className={inputClass}
                                  style={{ fontSize: "0.7rem" }}
                                  value={st.controllingFactionId ?? ""}
                                  onChange={(e) => {
                                    selectStructure(st.id);
                                    setStructureOwner(
                                      planet.id,
                                      st.id,
                                      e.target.value || null,
                                    );
                                  }}
                                >
                                  <option value="">Unclaimed</option>
                                  {factionsSortedByName(campaign.factions).map((f) => (
                                    <option key={f.id} value={f.id}>
                                      {f.name}
                                    </option>
                                  ))}
                                </select>
                                {st.kind === "supply_network" && (
                                  <p className="text-[10px] text-muted leading-snug">
                                    {(() => {
                                      const linked = stationsLinkedToNetwork(
                                        planet,
                                        st.id,
                                      );
                                      const peers = networksLinkedToNetwork(
                                        planet,
                                        st.id,
                                      );
                                      const chain = stationsInNetworkComponent(
                                        planet,
                                        st.id,
                                      );
                                      if (
                                        linked.length === 0 &&
                                        peers.length === 0
                                      ) {
                                        return `No station or network within ${SUPPLY_LINK_RANGE} hexes`;
                                      }
                                      const bits: string[] = [];
                                      if (linked.length > 0) {
                                        bits.push(
                                          `${linked.length} station${linked.length === 1 ? "" : "s"} nearby`,
                                        );
                                      }
                                      if (peers.length > 0) {
                                        bits.push(
                                          `${peers.length} network bridge${peers.length === 1 ? "" : "s"}`,
                                        );
                                      }
                                      bits.push(
                                        `${chain.length} station${chain.length === 1 ? "" : "s"} in chain`,
                                      );
                                      return bits.join(" · ");
                                    })()}
                                  </p>
                                )}
                              </li>
                            );
                          })}
                        </ul>
              )}
            </PlanetDisclosure>
                </>
              );
            })()}

            <PlanetDisclosure
              id="planet-territory"
              title="Open territory"
              open={planetOpen.territory}
              onToggle={() => togglePlanetSection("territory")}
              count={Object.keys(planet.tileClaims ?? {}).length || undefined}
              headerRight={
                <button
                  type="button"
                  className="text-[10px] text-brass"
                  onClick={() => {
                    void ask("Clear all open-hex claims on this world?", {
                      title: "Clear claims",
                      confirmLabel: "Clear",
                    }).then((ok) => {
                      if (ok) clearOpenTileClaims(planet.id);
                    });
                  }}
                >
                  Clear open
                </button>
              }
            >
              <p className="text-[10px] text-muted leading-snug">
                Paint hexes with an empire color. Empty hexes become open
                territory; cities, districts, and structures take that owner.
                Use Erase to clear.
              </p>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className={`hud-btn text-[10px] ${
                    terrainPaintFactionId == null ? "hud-btn-active" : ""
                  }`}
                  onClick={() => setTerrainPaintFaction(null)}
                >
                  Off
                </button>
                <button
                  type="button"
                  className={`hud-btn text-[10px] ${
                    terrainPaintFactionId === TERRAIN_PAINT_ERASE
                      ? "hud-btn-active"
                      : ""
                  }`}
                  onClick={() => setTerrainPaintFaction(TERRAIN_PAINT_ERASE)}
                >
                  Erase
                </button>
                {factionsSortedByName(campaign.factions).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`hud-btn text-[10px] inline-flex items-center gap-1 ${
                      terrainPaintFactionId === f.id ? "hud-btn-active" : ""
                    }`}
                    onClick={() => setTerrainPaintFaction(f.id)}
                  >
                    <FactionSwatch color={f.color} />
                    {f.name}
                  </button>
                ))}
              </div>
              {terrainPaintFactionId != null && (
                <p className="text-[10px] text-cyan">
                  {viewLevel === "strategic"
                    ? "Click and drag hexes on the globe to paint."
                    : "Open the strategic hex map to paint territory."}
                </p>
              )}
              {Object.keys(planet.tileClaims ?? {}).length > 0 && (
                <p className="text-[10px] text-muted">
                  {Object.keys(planet.tileClaims ?? {}).length} open hex
                  {Object.keys(planet.tileClaims ?? {}).length === 1
                    ? ""
                    : "es"}{" "}
                  claimed
                </p>
              )}
            </PlanetDisclosure>

            {(() => {
              const play = normalizeCampaignPlay(campaign.play);
              if (!play.active || !play.activeFactionId || !planet) return null;
              if (!moduleEnabled(campaign, "economy")) return null;
              const factionId = play.activeFactionId;
              const memberIds = federationMemberIds(
                campaign.factions,
                factionId,
              );
              const bp = memberIds.reduce(
                (sum, id) => sum + getBuildingPoints(planet, id),
                0,
              );
              const income = memberIds.reduce(
                (sum, id) => sum + incomeForFaction(planet, id),
                0,
              );
              const incomeParts = manufactorumIncomeBreakdown(
                planet,
                factionId,
              );
              const detCheck = canRecruitDetachment(
                campaign,
                planet,
                factionId,
              );
              const portCheck = canUseSpacePort(campaign, planet, factionId);
              const citiesOwned = ownedCitiesForController(
                campaign,
                planet,
                factionId,
              );
              const buildCityId =
                (playBuildMode?.kind === "manufactorum" ||
                  playBuildMode?.kind === "bastion" ||
                  playBuildMode?.kind === "spire" ||
                  playBuildMode?.kind === "underhive" ||
                  playBuildMode?.kind === "domed_habitat") &&
                playBuildMode.planetId === planet.id
                  ? playBuildMode.cityId
                  : (selectedCityId &&
                      citiesOwned.some((c) => c.id === selectedCityId)
                    ? selectedCityId
                    : citiesOwned[0]?.id ?? null);
              const manufCheck = canBuildManufactorum(
                campaign,
                planet,
                factionId,
                buildCityId,
              );
              const bastionCheck = canBuildBastion(
                campaign,
                planet,
                factionId,
                buildCityId,
              );
              const outpostCheck = canBuildOutpost(
                campaign,
                planet,
                factionId,
                buildCityId,
              );
              const spireCheck = canBuildSpire(
                campaign,
                planet,
                factionId,
                buildCityId,
              );
              const underhiveCheck = canBuildUnderhive(
                campaign,
                planet,
                factionId,
                buildCityId,
              );
              const domeCheck = canBuildDomedHabitat(
                campaign,
                planet,
                factionId,
                buildCityId,
              );
              const trenchCheck = canBuildTrenchLine(
                campaign,
                planet,
                factionId,
                selectedArmyId,
              );
              const oreMineCheck = canBuildOreMine(
                campaign,
                planet,
                factionId,
              );
              const fac = getFactionById(campaign, factionId);
              const cityActivation = computeActivation(planet);
              return (
                <section>
                  <h3 className="text-xs uppercase text-muted tracking-wide mb-2">
                    Building points
                  </h3>
                  <p className="text-xs text-muted mb-2 flex items-center gap-2">
                    <FactionSwatch color={fac?.color} />
                    <span>
                      <span className="text-cyan font-medium">{bp} BP</span>
                      {memberIds.length > 1
                        ? " federation total on this world"
                        : " on this world"}
                      {income > 0 ? (
                        <span className="text-muted">
                          {" "}
                          · +{income}/turn
                          {incomeParts.oreBonus > 0
                            ? ` (${incomeParts.manufactorums}×${MANUFACTORUM_BP_INCOME} factory + ${incomeParts.oreMinesLinked}×${ORE_MINE_BP_BONUS} ore)`
                            : " from factories"}
                        </span>
                      ) : null}
                    </span>
                  </p>
                  {buildCityId && (
                    <p className="text-[10px] text-cyan mb-2">
                      Selected city activation{" "}
                      {cityActivation.groupUsed.get(buildCityId) ?? 0}/
                      {cityActivation.groupAp.get(buildCityId) ?? 0}
                      {(cityActivation.groupAp.get(buildCityId) ?? 0) >
                        (cityActivation.cityAp.get(buildCityId) ?? 0) && (
                        <span className="text-muted">
                          {" "}
                          (shared supply pool)
                        </span>
                      )}
                    </p>
                  )}
                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      className="hud-btn w-full"
                      disabled={!detCheck.ok}
                      title={detCheck.ok ? undefined : detCheck.message}
                      onClick={() => recruitDetachment(planet.id)}
                    >
                      Recruit detachment ({DETACHMENT_BP_COST} BP)
                    </button>
                    {!detCheck.ok && (
                      <p className="text-[10px] text-brass leading-snug">
                        {detCheck.message}
                      </p>
                    )}

                    {(() => {
                      const orbitFleets = fleetsInOrbit(
                        campaign.fleets ?? [],
                        planet.systemId,
                        planet.id,
                      ).filter((f) => memberIds.includes(f.factionId));
                      const withCargo = orbitFleets.filter(
                        (f) => fleetCargoCapacity(f) > 0,
                      );
                      if (withCargo.length === 0) return null;
                      return (
                        <div className="pt-1 space-y-1.5">
                          <p className="text-[10px] uppercase tracking-wider text-muted">
                            Transport holds
                          </p>
                          {withCargo.map((f) => {
                            const loadCheck = canLoadTransportCargo(
                              campaign,
                              f,
                              planet,
                            );
                            const unloadCheck = canUnloadTransportCargo(
                              campaign,
                              f,
                              planet,
                            );
                            return (
                              <div
                                key={f.id}
                                className="rounded border border-panel-border/60 p-2 space-y-1"
                              >
                                <p className="text-[10px] text-star truncate">
                                  {f.name}{" "}
                                  <span className="text-cyan">
                                    {fleetCargoBp(f)}/{fleetCargoCapacity(f)} BP
                                  </span>
                                </p>
                                <div className="flex flex-wrap gap-1">
                                  <button
                                    type="button"
                                    className="hud-btn"
                                    disabled={!loadCheck.ok}
                                    title={
                                      loadCheck.ok
                                        ? undefined
                                        : loadCheck.message
                                    }
                                    onClick={() => {
                                      selectFleet(f.id);
                                      loadTransportCargo(f.id);
                                    }}
                                  >
                                    Load BP
                                  </button>
                                  <button
                                    type="button"
                                    className="hud-btn"
                                    disabled={!unloadCheck.ok}
                                    title={
                                      unloadCheck.ok
                                        ? undefined
                                        : unloadCheck.message
                                    }
                                    onClick={() => {
                                      selectFleet(f.id);
                                      unloadTransportCargo(f.id);
                                    }}
                                  >
                                    Unload BP
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}

                    <p className="text-[10px] uppercase tracking-wider text-muted pt-1">
                      Build on surface
                    </p>
                    {citiesOwned.length > 0 && (
                      <label className="flex flex-col gap-0.5 text-[10px] text-muted">
                        Around city
                        <select
                          className="hud-btn w-full text-left"
                          value={buildCityId ?? ""}
                          onChange={(e) => {
                            const cityId = e.target.value;
                            if (
                              (playBuildMode?.kind === "manufactorum" ||
                                playBuildMode?.kind === "bastion" ||
                                playBuildMode?.kind === "spire" ||
                                playBuildMode?.kind === "underhive" ||
                                playBuildMode?.kind === "domed_habitat") &&
                              cityId
                            ) {
                              setPlayBuildMode({
                                kind: playBuildMode.kind,
                                planetId: planet.id,
                                cityId,
                              });
                            }
                            selectSettlement(cityId, null);
                          }}
                        >
                          {sortedByName(citiesOwned).map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {(
                      [
                        {
                          kind: "manufactorum" as const,
                          check: manufCheck,
                          cost: MANUFACTORUM_BP_COST,
                          label: "Factory",
                        },
                        {
                          kind: "bastion" as const,
                          check: bastionCheck,
                          cost: BASTION_BP_COST,
                          label: "Bastion (+10% STR on hex)",
                        },
                        {
                          kind: "spire" as const,
                          check: spireCheck,
                          cost: SPIRE_BP_COST,
                          label: "Arcology (+2 AP)",
                        },
                        {
                          kind: "underhive" as const,
                          check: underhiveCheck,
                          cost: UNDERHIVE_BP_COST,
                          label: "Undercity (+1 AP)",
                        },
                        {
                          kind: "domed_habitat" as const,
                          check: domeCheck,
                          cost: DOMED_HABITAT_BP_COST,
                          label: "Domed Habitat (+1 AP)",
                        },
                      ] as const
                    ).map((row) => (
                      <div key={row.kind} className="space-y-0.5">
                        <button
                          type="button"
                          className={`hud-btn w-full ${
                            playBuildMode?.kind === row.kind
                              ? "hud-btn-active"
                              : ""
                          }`}
                          disabled={!row.check.ok && playBuildMode == null}
                          title={
                            row.check.ok
                              ? "Then click a free hex next to the city"
                              : row.check.message
                          }
                          onClick={() => {
                            if (playBuildMode?.kind === row.kind) {
                              setPlayBuildMode(null);
                              return;
                            }
                            if (!row.check.ok) return;
                            setPlayBuildMode({
                              kind: row.kind,
                              planetId: planet.id,
                              cityId: row.check.city.id,
                            });
                            if (viewLevel !== "strategic") {
                              enterPlanet(planet.id);
                            }
                          }}
                        >
                          {playBuildMode?.kind === row.kind
                            ? `Click hex… (cancel)`
                            : `Build ${row.label} (${row.cost} BP)`}
                        </button>
                        {!row.check.ok && playBuildMode == null && (
                          <p className="text-[10px] text-brass leading-snug">
                            {row.check.message}
                          </p>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      className={`hud-btn w-full ${
                        playBuildMode?.kind === "outpost"
                          ? "hud-btn-active"
                          : ""
                      }`}
                      disabled={!outpostCheck.ok && playBuildMode == null}
                      title={
                        outpostCheck.ok
                          ? "Then click any free hex"
                          : outpostCheck.message
                      }
                      onClick={() => {
                        if (playBuildMode?.kind === "outpost") {
                          setPlayBuildMode(null);
                          return;
                        }
                        if (!outpostCheck.ok) return;
                        setPlayBuildMode({
                          kind: "outpost",
                          planetId: planet.id,
                        });
                        if (viewLevel !== "strategic") {
                          enterPlanet(planet.id);
                        }
                      }}
                    >
                      {playBuildMode?.kind === "outpost"
                        ? "Click free hex… (cancel)"
                        : `Build outpost (+1% STR on/adj.) (${OUTPOST_BP_COST} BP)`}
                    </button>
                    {!outpostCheck.ok && playBuildMode == null && (
                      <p className="text-[10px] text-brass leading-snug">
                        {outpostCheck.message}
                      </p>
                    )}
                    <button
                      type="button"
                      className="hud-btn w-full"
                      disabled={!trenchCheck.ok}
                      title={
                        trenchCheck.ok
                          ? "Digs a trench on the selected detachment’s hex"
                          : trenchCheck.message
                      }
                      onClick={() => {
                        if (!trenchCheck.ok || !selectedArmyId) return;
                        digTrenchWithArmy(planet.id, selectedArmyId);
                        if (viewLevel !== "strategic") {
                          enterPlanet(planet.id);
                        }
                      }}
                    >
                      Dig trench here (+1–3% on hex) ({TRENCH_LINE_BP_COST} BP)
                    </button>
                    {!trenchCheck.ok && (
                      <p className="text-[10px] text-brass leading-snug">
                        {trenchCheck.message}
                      </p>
                    )}
                    <button
                      type="button"
                      className={`hud-btn w-full ${
                        playBuildMode?.kind === "ore_mine"
                          ? "hud-btn-active"
                          : ""
                      }`}
                      disabled={!oreMineCheck.ok && playBuildMode == null}
                      title={
                        oreMineCheck.ok
                          ? "Then click a free crater or iron-rich hex"
                          : oreMineCheck.message
                      }
                      onClick={() => {
                        if (playBuildMode?.kind === "ore_mine") {
                          setPlayBuildMode(null);
                          return;
                        }
                        if (!oreMineCheck.ok) return;
                        setPlayBuildMode({
                          kind: "ore_mine",
                          planetId: planet.id,
                        });
                        if (viewLevel !== "strategic") {
                          enterPlanet(planet.id);
                        }
                      }}
                    >
                      {playBuildMode?.kind === "ore_mine"
                        ? "Click crater/iron-rich hex… (cancel)"
                        : `Build ore mine (+${ORE_MINE_BP_BONUS} BP linked) (${ORE_MINE_BP_COST} BP)`}
                    </button>
                    {!oreMineCheck.ok && playBuildMode == null && (
                      <p className="text-[10px] text-brass leading-snug">
                        {oreMineCheck.message}
                      </p>
                    )}
                    <button
                      type="button"
                      className={`hud-btn w-full ${
                        playBuildMode?.kind === "demolish"
                          ? "hud-btn-active"
                          : ""
                      }`}
                      onClick={() => {
                        if (playBuildMode?.kind === "demolish") {
                          setPlayBuildMode(null);
                          return;
                        }
                        setPlayBuildMode({
                          kind: "demolish",
                          planetId: planet.id,
                        });
                        if (viewLevel !== "strategic") {
                          enterPlanet(planet.id);
                        }
                      }}
                    >
                      {playBuildMode?.kind === "demolish"
                        ? "Click feature to demolish… (cancel)"
                        : "Demolish (½ build cost BP)"}
                    </button>
                    <p className="text-[10px] text-muted leading-snug">
                      Demolish factories (
                      {demolishBpCost("manufactorum")} BP), bastions (
                      {demolishBpCost("bastion")} BP), outposts (
                      {demolishBpCost("outpost")} BP), spires (
                      {demolishBpCost("spire")} BP), undercities (
                      {demolishBpCost("underhive")} BP), domed habitats (
                      {demolishBpCost("domed_habitat")} BP), trench lines (
                      {demolishBpCost("trench_line")} BP), or ore mines (
                      {demolishBpCost("ore_mine")} BP) you own. Demolishing a
                      arcology disables undercities that no longer touch any arcology.
                    </p>

                    <p className="text-[10px] uppercase tracking-wider text-muted pt-1">
                      Build ship at Space Port
                    </p>
                    {!portCheck.ok ? (
                      <p className="text-[10px] text-brass leading-snug">
                        {portCheck.message}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        <label className="block text-[10px] text-muted">
                          Destination fleet
                          <select
                            className="hud-input mt-1 w-full text-xs"
                            value={shipDest}
                            onChange={(e) =>
                              setShipDest(
                                e.target.value === "new"
                                  ? "new"
                                  : e.target.value,
                              )
                            }
                          >
                            <option value="new">New fleet in orbit</option>
                            {fleetsInOrbit(
                              campaign.fleets ?? [],
                              planet.systemId,
                              planet.id,
                            )
                              .filter((f) => memberIds.includes(f.factionId))
                              .map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.name} ({fleetPower(f)}/
                                  {fleetPowerCap(f)} FP)
                                </option>
                              ))}
                          </select>
                        </label>
                        <div className="flex flex-wrap gap-1 max-h-36 overflow-y-auto">
                          {SHIP_ROLE_ORDER.map((role) => {
                            const shipCheck = canRecruitShip(
                              campaign,
                              planet,
                              factionId,
                              role as ShipRole,
                              shipDest,
                            );
                            const cost = shipBpCost(role as ShipRole);
                            return (
                              <button
                                key={role}
                                type="button"
                                className="hud-btn"
                                disabled={!shipCheck.ok}
                                title={
                                  shipCheck.ok
                                    ? `${SHIP_ROLE_LABELS[role as ShipRole]} · ${cost} BP`
                                    : shipCheck.message
                                }
                                onClick={() =>
                                  recruitShip(planet.id, role as ShipRole, shipDest)
                                }
                              >
                                {SHIP_ROLE_LABELS[role as ShipRole]} ({cost})
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              );
            })()}

            {moduleEnabled(campaign, "military") && (
            <PlanetDisclosure
              id="planet-armies"
              title="Armies"
              open={planetOpen.armies}
              onToggle={() => togglePlanetSection("armies")}
              count={(planet.armies ?? []).length}
              belowHeader={
                campaign.factions.length > 0 &&
                !normalizeCampaignPlay(campaign.play).active ? (
                  <div className="space-y-1.5">
                    <select
                      className={inputClass + " w-full"}
                      style={{ fontSize: "0.7rem" }}
                      value=""
                      onChange={(e) => {
                        const fid = e.target.value;
                        if (!fid || !planet) return;
                        addArmy(planet.id, fid);
                        e.target.value = "";
                      }}
                    >
                      <option value="">+ Deploy…</option>
                      {factionsSortedByName(campaign.factions).map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="hud-btn w-full"
                      style={{ fontSize: "0.7rem" }}
                      onClick={() => {
                        if (!planet) return;
                        addArmiesToCitiesAndBastions(planet.id);
                      }}
                    >
                      Add armies
                    </button>
                  </div>
                ) : null
              }
            >
              {(planet.armies ?? []).length === 0 ? (
                <p className="text-xs text-muted">
                  {normalizeCampaignPlay(campaign.play).active
                    ? "Recruit a detachment with building points at a War Camp."
                    : "Deploy an army, assign a symbol, then place it on the globe."}
                </p>
              ) : (
                <ul className="space-y-3">
                  {(planet.armies ?? []).map((army) => {
                    const fac = getFactionById(campaign, army.factionId);
                    const active = selectedArmyId === army.id;
                    const placing = placingArmyId === army.id;
                    const armyMoveBlock = playMoveBlockReason(
                      campaign,
                      army.factionId,
                      army.id,
                      "army",
                    );
                    const play = normalizeCampaignPlay(campaign.play);
                    const movesLeft = play.active
                      ? armyMovementRemaining(play, army.id)
                      : null;
                    const claimCheck = play.active
                      ? claimCheckForArmy(campaign, planet, army)
                      : null;
                    const str = armyStrength(army);
                    const aboard = charactersOnArmy(
                      campaign.characters,
                      planet.id,
                      army.id,
                    );
                    return (
                      <li
                        key={army.id}
                        id={`army-${army.id}`}
                        className={`rounded border p-2 space-y-2 cursor-pointer ${
                          active
                            ? "border-cyan/40 bg-cyan/5"
                            : "border-panel-border/80"
                        }`}
                        onClick={() => selectArmy(army.id)}
                      >
                        <div className="flex items-center gap-2">
                          {safeSymbolSrc(
                            campaign.symbols?.find(
                              (s) =>
                                s.id ===
                                (army.symbolId ?? fac?.defaultSymbolId),
                            )?.imageDataUrl,
                          ) ? (
                            <img
                              src={safeSymbolSrc(
                                campaign.symbols?.find(
                                  (s) =>
                                    s.id ===
                                    (army.symbolId ?? fac?.defaultSymbolId),
                                )?.imageDataUrl,
                              )}
                              alt=""
                              className="w-8 h-8 object-contain rounded bg-void/50 border border-panel-border"
                            />
                          ) : (
                            <FactionSwatch color={fac?.color} />
                          )}
                          <input
                            className={inputClass + " flex-1"}
                            style={{ fontSize: "0.8rem" }}
                            value={army.name}
                            onChange={(e) =>
                              updateArmy(planet.id, army.id, {
                                name: e.target.value,
                              })
                            }
                            onFocus={() => selectArmy(army.id)}
                            placeholder="Army name (shown under symbol)"
                          />
                          <button
                            type="button"
                            className="text-xs text-danger shrink-0"
                            onClick={() =>
                              setPendingArmyDelete({
                                planetId: planet.id,
                                armyId: army.id,
                                name: army.name,
                              })
                            }
                          >
                            ×
                          </button>
                        </div>
                        {moduleEnabled(campaign, "worldbuilding") && aboard.length > 0 && (
                          <p className="text-[10px] text-muted leading-snug pl-0.5">
                            Characters:{" "}
                            {aboard.map((c, i) => {
                              const color =
                                c.status === "deceased"
                                  ? "#e85a4f"
                                  : c.status === "lost"
                                    ? "#e8a045"
                                    : undefined;
                              return (
                                <span key={c.id}>
                                  {i > 0 ? ", " : ""}
                                  <span
                                    style={color ? { color } : undefined}
                                    className={color ? undefined : "text-star"}
                                  >
                                    {c.name}
                                  </span>
                                  {c.title.trim() ? (
                                    <span className="text-muted">
                                      {" "}
                                      ({c.title.trim()})
                                    </span>
                                  ) : null}
                                </span>
                              );
                            })}
                          </p>
                        )}
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] uppercase tracking-wider text-muted shrink-0">
                            STR
                          </span>
                          <div className="flex-1 h-1.5 rounded-sm bg-void/80 overflow-hidden border border-panel-border/60">
                            <div
                              className="h-full rounded-sm"
                              style={{
                                width: `${Math.max(2, str)}%`,
                                background: fac?.color ?? "#c9a227",
                              }}
                            />
                          </div>
                          <span className="text-[10px] tabular-nums text-muted w-10 text-right">
                            {str}%
                          </span>
                        </div>
                        <select
                          className={inputClass}
                          style={{ fontSize: "0.75rem" }}
                          value={army.factionId}
                          onChange={(e) =>
                            updateArmy(planet.id, army.id, {
                              factionId: e.target.value,
                            })
                          }
                        >
                          {factionsSortedByName(campaign.factions).map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                        <select
                          className={inputClass}
                          style={{ fontSize: "0.75rem" }}
                          value={army.symbolId ?? ""}
                          onChange={(e) =>
                            updateArmy(planet.id, army.id, {
                              symbolId: e.target.value || undefined,
                            })
                          }
                        >
                          <option value="">
                            Faction primary
                            {fac?.defaultSymbolId
                              ? ` (${
                                  campaign.symbols?.find(
                                    (s) => s.id === fac.defaultSymbolId,
                                  )?.name ?? "default"
                                })`
                              : ""}
                          </option>
                          {sortedByName(
                            (fac ? factionSymbolIds(fac) : [])
                              .map((id) =>
                                (campaign.symbols ?? []).find((s) => s.id === id),
                              )
                              .filter(
                                (s): s is NonNullable<typeof s> => s != null,
                              ),
                          ).map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                                {s.id === fac?.defaultSymbolId
                                  ? " (primary)"
                                  : ""}
                              </option>
                            ))}
                        </select>
                        <button
                          type="button"
                          className={`hud-btn w-full ${placing ? "hud-btn-active" : ""}`}
                          title={armyMoveBlock ?? undefined}
                          onClick={() => {
                            selectArmy(army.id);
                            setPlacingArmy(placing ? null : army.id);
                          }}
                        >
                          {placing ? "Click map to place…" : "Place on planet"}
                        </button>
                        {claimCheck?.ok && (
                          <button
                            type="button"
                            className="hud-btn w-full"
                            onClick={(e) => {
                              e.stopPropagation();
                              selectArmy(army.id);
                              claimWithArmy(planet.id, army.id);
                            }}
                          >
                            Claim {claimCheck.target.label}
                            {claimCheck.target.kind === "city"
                              ? " (city)"
                              : claimCheck.target.kind === "independent_district"
                                ? " (district)"
                                : " (structure)"}
                          </button>
                        )}
                        {claimCheck &&
                          !claimCheck.ok &&
                          play.active &&
                          !armyMoveBlock &&
                          claimCheck.reason !==
                            "Stand on a city, independent district, or structure to claim it" && (
                            <p className="text-[10px] text-brass leading-snug">
                              {claimCheck.reason}
                            </p>
                          )}
                        {movesLeft != null && !armyMoveBlock && (
                          <p className="text-[10px] text-muted leading-snug">
                            Movement {movesLeft}/{ARMY_MOVE_RANGE} hexes left
                          </p>
                        )}
                        {!placing && armyMoveBlock && (
                          <p className="text-[10px] text-brass leading-snug">
                            {armyMoveBlock}
                          </p>
                        )}
                        {play.active &&
                          isOnFriendlyWarCamp(planet, army) &&
                          str < 100 && (
                            <p className="text-[10px] text-cyan leading-snug">
                              {(() => {
                                const entered = campHealEnteredRound(
                                  play,
                                  army.id,
                                );
                                if (entered == null) {
                                  return "On War Camp — rest here a full round to restore to 100%";
                                }
                                if (entered >= play.round) {
                                  return `Resting at War Camp · restores next round (R${entered + 1})`;
                                }
                                return "War Camp rest complete next turn advance";
                              })()}
                            </p>
                          )}
                        {play.active &&
                          isOnFriendlyWarCamp(planet, army) &&
                          str >= 100 && (
                            <p className="text-[10px] text-muted leading-snug">
                              At War Camp · full strength
                            </p>
                          )}
                        {(() => {
                          const targets = mergeTargetsForArmy(
                            campaign,
                            planet,
                            army.id,
                          );
                          if (targets.length === 0) return null;
                          return (
                            <select
                              className={inputClass}
                              style={{ fontSize: "0.7rem" }}
                              value=""
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                const tid = e.target.value;
                                e.target.value = "";
                                if (!tid) return;
                                mergeArmies(planet.id, army.id, tid);
                              }}
                            >
                              <option value="">
                                Merge into… (1 movement)
                              </option>
                              {sortedByName(targets).map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name} ({armyStrength(t)}%) →{" "}
                                  {armyStrength(army) + armyStrength(t)}%
                                </option>
                              ))}
                            </select>
                          );
                        })()}
                      </li>
                    );
                  })}
                </ul>
              )}
            </PlanetDisclosure>
            )}
            </>
            )}

            {moduleEnabled(campaign, "warfare") && (
            <section>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs uppercase text-muted tracking-wide">
                  Battle log
                </h3>
                <button
                  type="button"
                  className="text-xs text-brass"
                  onClick={() => addBattle(planet.id)}
                >
                  + Entry
                </button>
              </div>
              {planet.battles.length === 0 ? (
                <p className="text-xs text-muted">No battles recorded yet.</p>
              ) : (
                <ul className="space-y-3">
                  {planet.battles.map((battle) => (
                    <li
                      key={battle.id}
                      className="rounded border border-panel-border/80 p-2 space-y-1.5"
                    >
                      <div className="flex gap-2">
                        <input
                          className={inputClass + " flex-1"}
                          style={{ fontSize: "0.75rem" }}
                          aria-label="Battle date"
                          placeholder="Date (e.g. 05.07.2026)"
                          value={battle.date}
                          onChange={(e) =>
                            updateBattle(planet.id, battle.id, {
                              date: e.target.value,
                            })
                          }
                        />
                        <button
                          type="button"
                          className="icon-btn text-xs text-danger shrink-0"
                          aria-label="Delete battle entry"
                          onClick={() => deleteBattle(planet.id, battle.id)}
                        >
                          ×
                        </button>
                      </div>
                      {battle.victoryKind && (
                        <p className="text-[10px] text-brass uppercase tracking-wider">
                          {VICTORY_KIND_LABELS[battle.victoryKind]}
                          {battle.attackerVp != null &&
                          battle.defenderVp != null
                            ? ` · ${battle.attackerVp}–${battle.defenderVp} VP`
                            : ""}
                          {(battle.attackerCasualties != null ||
                            battle.defenderCasualties != null ||
                            battle.attackerCasualtyBreakdown ||
                            battle.defenderCasualtyBreakdown) &&
                          (battle.attackerCasualties ?? 0) +
                            (battle.defenderCasualties ?? 0) >
                            0
                            ? ` · Lore KIA ${((battle.attackerCasualties ?? 0) + (battle.defenderCasualties ?? 0)).toLocaleString("en-US")}`
                            : ""}
                        </p>
                      )}
                      <input
                        className={inputClass}
                        style={{ fontSize: "0.75rem" }}
                        aria-label="Battle summary"
                        placeholder="Summary"
                        value={battle.summary}
                        onChange={(e) =>
                          updateBattle(planet.id, battle.id, {
                            summary: e.target.value,
                          })
                        }
                      />
                      <input
                        className={inputClass}
                        style={{ fontSize: "0.75rem" }}
                        aria-label="Battle outcome"
                        placeholder="Outcome"
                        value={battle.outcome}
                        onChange={(e) =>
                          updateBattle(planet.id, battle.id, {
                            outcome: e.target.value,
                          })
                        }
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>
            )}

            <section>
              <button
                type="button"
                className="text-xs px-2 py-1 rounded border border-crimson/50 text-danger"
                onClick={() => {
                  void ask(`Delete ${planet.name}?`, {
                    title: "Delete planet",
                    confirmLabel: "Delete",
                  }).then((ok) => {
                    if (ok) deletePlanet(planet.id);
                  });
                }}
              >
                Delete planet
              </button>
            </section>
          </div>
        </>
      ) : system && systemOwnership ? (
        <>
          <div className="p-4 border-b border-panel-border space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-[10px] text-cyan uppercase tracking-[0.18em]">
                System
              </h2>
              <div className="flex items-center gap-2">
                {viewLevel === "galaxy" && (
                  <button
                    type="button"
                    className="text-[10px] text-muted hover:text-cyan"
                    onClick={() => selectSystem(null)}
                  >
                    ← Galaxy
                  </button>
                )}
                <button
                  type="button"
                  className="icon-btn text-muted hover:text-cyan text-lg leading-none px-1"
                  onClick={toggleInspector}
                  title="Hide panel"
                  aria-label="Hide details panel"
                >
                  ×
                </button>
              </div>
            </div>
            <p className="font-display text-sm text-star truncate">{system.name}</p>
            {viewLevel === "galaxy" && (
              <button
                type="button"
                className="hud-btn w-full"
                onClick={() => enterSystem(system.id)}
              >
                Enter system
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-6">
            <section>
              <label className="block text-xs text-muted mb-1">
                Name
                <input
                  className={inputClass + " mb-2"}
                  value={system.name}
                  onChange={(e) =>
                    updateSystem(system.id, { name: e.target.value })
                  }
                />
              </label>

              <label className="block text-xs text-muted mb-1">
                Star class (core)
              <select
                className={inputClass + " mb-2"}
                value={system.starClass ?? "G"}
                disabled={!editMode}
                title={
                  editMode
                    ? undefined
                    : "Open Edit Galaxy → Contents to change star class"
                }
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

              <label className="flex items-center gap-2 text-xs text-muted mb-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(system.dysonSphere)}
                  onChange={(e) =>
                    updateSystem(system.id, {
                      dysonSphere: e.target.checked,
                    })
                  }
                />
                <span>
                  {megastructureName(system)} megastructure
                  {system.dysonSphere
                    ? system.starClass === "black_hole"
                      ? " (superradiant mirrors)"
                      : " (wraps the core star)"
                    : ""}
                </span>
              </label>
              {system.dysonSphere && (
                <p className="text-[10px] text-brass mb-2 leading-snug">
                  {system.starClass === "black_hole"
                    ? "Black Hole Bomb: nested mirrors amplify waves via superradiance and feed warp gates through power tethers."
                    : "Required to host a warp gate. Feeds the gate through a power tether in system view."}
                </p>
              )}

              <label className="block text-xs text-muted mb-1" htmlFor="system-owner">
                System owner
              </label>
              <div className="flex items-center gap-2 mb-1">
                {systemOwnership.status === "owned" && (
                  <FactionSwatch color={systemOwnership.factions[0].color} />
                )}
                {systemOwnership.status === "contested" &&
                  systemOwnership.factions.map((f) => (
                    <FactionSwatch key={f.id} color={f.color} />
                  ))}
                <select
                  id="system-owner"
                  className={inputClass + " flex-1"}
                  value={systemOwnerSelectValue(system, systemOwnership)}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === "__contested__") return;
                    setSystemOwner(system.id, v || null);
                  }}
                >
                  <option value="">Unclaimed</option>
                  {systemOwnership.status === "contested" && (
                    <option value="__contested__" disabled>
                      Contested — {ownershipLabel(systemOwnership)}
                    </option>
                  )}
                  {factionsSortedByName(campaign.factions).map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-[10px] text-muted mb-2 leading-snug">
                Setting a system owner assigns every planet in it. System control
                follows clearly owned worlds only — contested planets are ignored.
                Split owned planets make the system contested.
              </p>

              <label className="block text-xs text-muted mb-1">
                Notes
              <AutoGrowTextarea
                className={inputClass + " min-h-16 mb-2"}
                value={system.notes}
                onChange={(e) =>
                  updateSystem(system.id, { notes: e.target.value })
                }
              />
              </label>
            </section>

            <section>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs text-muted uppercase tracking-wide">
                  Planets
                </span>
                <button
                  type="button"
                  className="text-xs text-brass"
                  onClick={() => addPlanet(system.id)}
                >
                  + Planet
                </button>
              </div>
              {systemPlanets.length === 0 ? (
                <p className="text-xs text-muted">No planets.</p>
              ) : (
                <ul className="space-y-1">
                  {systemPlanets.map((p) => {
                    const own = getPlanetOwnership(campaign, p);
                    const fac =
                      own.status === "owned"
                        ? own.factions[0]
                        : own.status === "contested"
                          ? own.factions[0]
                          : undefined;
                    return (
                      <li key={p.id}>
                        <button
                          type="button"
                          className="w-full text-left px-2 py-1.5 rounded border border-transparent hover:bg-panel-border/30 text-xs flex items-center gap-2 text-muted hover:text-text"
                          onClick={() => enterPlanet(p.id)}
                        >
                          <FactionSwatch color={fac?.color} />
                          <span className="truncate flex-1 text-star">
                            {p.name}
                          </span>
                          <span className="text-muted truncate max-w-[40%]">
                            {own.status === "contested"
                              ? "Contested"
                              : p.type === "asteroid_belt"
                                ? PLANET_TYPE_LABELS[p.type]
                                : PLANET_CLASSIFICATION_LABELS[
                                    p.classification
                                  ] ?? PLANET_TYPE_LABELS[p.type]}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {moduleEnabled(campaign, "military") && (
              <FleetListSection systemId={system.id} title="Fleets" />
            )}

            <section>
              <button
                type="button"
                className="text-xs px-2 py-1 rounded border border-crimson/50 text-danger"
                onClick={() => {
                  void ask(`Delete ${system.name} and all its planets?`, {
                    title: "Delete system",
                    confirmLabel: "Delete",
                  }).then((ok) => {
                    if (ok) deleteSystem(system.id);
                  });
                }}
              >
                Delete system
              </button>
            </section>
          </div>
        </>
      ) : (
        <div className="p-4 text-xs text-muted">Select a star system.</div>
      )}

      {pendingArmyDelete && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-void/75"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-army-title"
        >
          <div
            ref={armyDeletePanel}
            tabIndex={-1}
            className="hud-panel w-full max-w-sm p-4 shadow-xl space-y-4 outline-none"
          >
            <h2
              id="delete-army-title"
              className="font-display text-sm text-cyan uppercase tracking-[0.14em]"
            >
              Delete detachment
            </h2>
            <p className="text-xs text-muted leading-relaxed">
              Are you sure you want to delete{" "}
              <span className="text-star">{pendingArmyDelete.name}</span>? This
              cannot be undone.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                className="hud-btn flex-1"
                onClick={() => setPendingArmyDelete(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="hud-btn flex-1 text-danger border-crimson/40"
                onClick={() => {
                  deleteArmy(
                    pendingArmyDelete.planetId,
                    pendingArmyDelete.armyId,
                  );
                  setPendingArmyDelete(null);
                }}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
    {dialog}
    </>
  );
}
