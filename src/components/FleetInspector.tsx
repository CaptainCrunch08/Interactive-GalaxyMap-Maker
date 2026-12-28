import type { Fleet, ShipRole } from "../types/campaign";
import { FactionSwatch } from "./FactionSwatch";
import { SHIP_ROLE_LABELS, SHIP_ROLE_ORDER } from "../types/campaign";
import {
  adjacentSystemIds,
  chassisSummary,
  fleetSystemId,
  isActiveFleet,
  isValidFleetMove,
  locationLabel,
  shipsSortedByRole,
} from "../lib/fleets";
import { getCampaignHyperlanes } from "../lib/hyperlanes";
import {
  canLoadTransportCargo,
  canUnloadTransportCargo,
  fleetCargoBp,
  fleetCargoCapacity,
  shipCargoBp,
} from "../lib/buildingPoints";
import { TRANSPORT_BP_CAPACITY } from "../lib/fleets";
import {
  fleetPower,
  fleetPowerCap,
  hasFlagship,
  isStandaloneEscortFleet,
  isStandaloneTransportFleet,
  shipRole,
} from "../lib/fleetPower";
import {
  fleetMovementRemaining,
  FLEET_MOVE_POINTS,
  playMoveBlockReason,
} from "../lib/play";
import { fleetsShareOrbit } from "../lib/fleets";
import { factionSymbolIds } from "../lib/factionSymbols";
import { charactersOnFleet } from "../lib/characterLocation";
import { sortedByName } from "../lib/sortOptions";
import { factionsSortedByName, getFactionById } from "../lib/territory";
import { areFederated } from "../lib/federation";
import { isArmyOnStationEntrance } from "../lib/warpGates";
import { normalizeCampaignPlay } from "../types/campaign";
import { useCampaignStore } from "../store/useCampaignStore";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { useConfirm } from "../lib/useConfirm";

const inputClass = "hud-input";

function characterNameColor(status: string): string | undefined {
  if (status === "deceased") return "#e85a4f";
  if (status === "lost") return "#e8a045";
  return undefined;
}


type FleetInspectorProps = {
  fleet: Fleet;
  onClose: () => void;
};

export function FleetInspector({ fleet, onClose }: FleetInspectorProps) {
  const { ask, dialog } = useConfirm();
  const campaign = useCampaignStore((s) => s.campaign);
  const fleetMoveModeId = useCampaignStore((s) => s.fleetMoveModeId);
  const viewLevel = useCampaignStore((s) => s.viewLevel);
  const updateFleet = useCampaignStore((s) => s.updateFleet);
  const deleteFleet = useCampaignStore((s) => s.deleteFleet);
  const addShip = useCampaignStore((s) => s.addShip);
  const updateShip = useCampaignStore((s) => s.updateShip);
  const deleteShip = useCampaignStore((s) => s.deleteShip);
  const setFleetMoveMode = useCampaignStore((s) => s.setFleetMoveMode);
  const travelThroughWarpGate = useCampaignStore((s) => s.travelThroughWarpGate);
  const moveFleet = useCampaignStore((s) => s.moveFleet);
  const loadTransportCargo = useCampaignStore((s) => s.loadTransportCargo);
  const unloadTransportCargo = useCampaignStore((s) => s.unloadTransportCargo);
  const transferFleetPower = useCampaignStore((s) => s.transferFleetPower);
  const embarkArmyOnEscort = useCampaignStore((s) => s.embarkArmyOnEscort);
  const disembarkArmyFromEscort = useCampaignStore(
    (s) => s.disembarkArmyFromEscort,
  );
  const spawnArmyOntoEscort = useCampaignStore((s) => s.spawnArmyOntoEscort);
  const seizeTransportFleet = useCampaignStore((s) => s.seizeTransportFleet);
  const destroyEscortFleet = useCampaignStore((s) => s.destroyEscortFleet);
  const openSpaceBattleResolve = useCampaignStore(
    (s) => s.openSpaceBattleResolve,
  );
  const enterSystem = useCampaignStore((s) => s.enterSystem);
  const goBack = useCampaignStore((s) => s.goBack);
  const toggleInspector = useCampaignStore((s) => s.toggleInspector);

  const fac = getFactionById(campaign, fleet.factionId);
  const moving = fleetMoveModeId === fleet.id;
  const moveBlock = playMoveBlockReason(
    campaign,
    fleet.factionId,
    fleet.id,
    "fleet",
  );
  const play = normalizeCampaignPlay(campaign.play);
  const mpLeft = fleetMovementRemaining(play, fleet.id);
  const fleetLocation = fleet.location;
  const orbitPlanet =
    fleetLocation.kind === "orbit"
      ? campaign.planets.find((p) => p.id === fleetLocation.planetId)
      : undefined;
  const cargo = fleetCargoBp(fleet);
  const cargoCap = fleetCargoCapacity(fleet);
  const power = fleetPower(fleet);
  const powerCap = fleetPowerCap(fleet);
  const loadCheck =
    orbitPlanet && play.active
      ? canLoadTransportCargo(campaign, fleet, orbitPlanet)
      : null;
  const unloadCheck =
    orbitPlanet && play.active
      ? canUnloadTransportCargo(campaign, fleet, orbitPlanet)
      : null;
  const sameSystemFriends = (campaign.fleets ?? []).filter(
    (f) =>
      isActiveFleet(f) &&
      f.id !== fleet.id &&
      f.factionId === fleet.factionId &&
      fleetSystemId(f) === fleetSystemId(fleet),
  );
  const opposingSameOrbit = (campaign.fleets ?? []).filter(
    (f) =>
      isActiveFleet(f) &&
      f.id !== fleet.id &&
      f.factionId !== fleet.factionId &&
      !areFederated(campaign.factions, f.factionId, fleet.factionId) &&
      fleetsShareOrbit(f, fleet),
  );

  return (
    <>
      <div className="p-4 border-b border-panel-border space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-[10px] text-cyan uppercase tracking-[0.18em]">
            Fleet
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="text-[10px] text-muted hover:text-cyan"
              onClick={onClose}
            >
              ← Back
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
        <p className="font-display text-sm text-star truncate flex items-center gap-2">
          <FactionSwatch color={fac?.color} />
          {fleet.name}
        </p>
        <p className="text-[10px] text-muted">
          {locationLabel(campaign, fleet.location)} · {power}/{powerCap} FP
        </p>
        {(() => {
          const aboard = charactersOnFleet(campaign.characters, fleet.id);
          if (aboard.length === 0) return null;
          return (
            <p className="text-[10px] text-muted leading-snug">
              Characters:{" "}
              {aboard.map((c, i) => {
                const color = characterNameColor(c.status);
                return (
                  <span key={c.id}>
                    {i > 0 ? ", " : ""}
                    <span style={color ? { color } : undefined} className={color ? undefined : "text-star"}>
                      {c.name}
                    </span>
                    {c.title.trim() ? (
                      <span className="text-muted"> ({c.title.trim()})</span>
                    ) : null}
                  </span>
                );
              })}
            </p>
          );
        })()}
        {viewLevel === "galaxy" && (
          <button
            type="button"
            className="hud-btn w-full"
            onClick={() => enterSystem(fleet.location.systemId)}
          >
            Enter system
          </button>
        )}
        {viewLevel !== "galaxy" && viewLevel !== "system" && (
          <button
            type="button"
            className="text-[10px] text-muted hover:text-cyan"
            onClick={goBack}
          >
            ← Up
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-6">
        <section>
          <label className="block text-xs text-muted mb-1">Name</label>
          <input
            className={inputClass + " mb-2"}
            value={fleet.name}
            onChange={(e) => updateFleet(fleet.id, { name: e.target.value })}
          />
          <label className="block text-xs text-muted mb-1">Faction</label>
          <div className="flex items-center gap-2 mb-2">
            <FactionSwatch color={fac?.color} />
            <select
              className={inputClass + " flex-1"}
              value={fleet.factionId}
              onChange={(e) =>
                updateFleet(fleet.id, {
                  factionId: e.target.value,
                  symbolId: undefined,
                })
              }
            >
              {factionsSortedByName(campaign.factions).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
          <label className="block text-xs text-muted mb-1">Symbol</label>
          <select
            className={inputClass + " mb-2"}
            value={fleet.symbolId ?? ""}
            onChange={(e) =>
              updateFleet(fleet.id, {
                symbolId: e.target.value || undefined,
              })
            }
          >
            <option value="">
              Faction primary
              {fac?.defaultSymbolId
                ? ` (${
                    campaign.symbols?.find((s) => s.id === fac.defaultSymbolId)
                      ?.name ?? "default"
                  })`
                : ""}
            </option>
            {sortedByName(
              (fac ? factionSymbolIds(fac) : [])
                .map((id) => (campaign.symbols ?? []).find((s) => s.id === id))
                .filter((s): s is NonNullable<typeof s> => s != null),
            ).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.id === fac?.defaultSymbolId ? " (primary)" : ""}
                </option>
              ))}
          </select>
          <label className="block text-xs text-muted mb-1">Notes</label>
          <AutoGrowTextarea
            className={inputClass + " min-h-20 mb-2"}
            value={fleet.notes}
            onChange={(e) => updateFleet(fleet.id, { notes: e.target.value })}
            placeholder="Orders, composition notes…"
          />
          <p className="text-xs text-star mb-1">
            Fleet power{" "}
            <span className="text-cyan font-medium">
              {power}/{powerCap}
            </span>
            {hasFlagship(fleet) ? " · Flagship" : ""}
            {play.active ? (
              <span className="text-muted">
                {" "}
                · {mpLeft}/{FLEET_MOVE_POINTS} MP
              </span>
            ) : null}
          </p>
          <p className="text-[10px] text-muted mb-2">
            {chassisSummary(fleet) || "No ships"}
          </p>
          <button
            type="button"
            className={`hud-btn w-full ${moving ? "hud-btn-active" : ""}`}
            title={moveBlock ?? undefined}
            onClick={() => setFleetMoveMode(moving ? null : fleet.id)}
          >
            {moving
              ? viewLevel === "galaxy"
                ? "Click adjacent star…"
                : "Click star or planet…"
              : "Move fleet"}
          </button>
          {fleetLocation.kind === "orbit" &&
            (() => {
              const gate = campaign.planets.find(
                (p) =>
                  p.id === fleetLocation.planetId && p.type === "warp_gate",
              );
              if (!gate) return null;
              return (
                <button
                  type="button"
                  className="hud-btn w-full mt-2"
                  disabled={!!moveBlock}
                  title={moveBlock ?? undefined}
                  onClick={() => travelThroughWarpGate(fleet.id)}
                >
                  Travel through warp gate
                </button>
              );
            })()}
          {moveBlock && !moving && (
            <p className="text-[10px] text-brass mt-1.5 leading-snug">
              {moveBlock}
            </p>
          )}
          {moving && (
            <p className="text-[10px] text-cyan mt-1.5 leading-snug">
              {viewLevel === "galaxy"
                ? "On the galaxy map, click a hyperlane-linked system, or choose a destination below."
                : "In this system, click the star or a planet orbit, or choose a destination below. Leave the system to jump via hyperlanes from the galaxy map."}
            </p>
          )}
          {!moveBlock && (
            <div className="mt-2 space-y-1">
              <p className="text-[10px] uppercase tracking-wide text-muted">
                Destinations
              </p>
              {(() => {
                const fromId = fleetSystemId(fleet);
                const destinations: { label: string; location: typeof fleet.location }[] = [];
                if (viewLevel === "galaxy" || fleet.location.kind === "system") {
                  for (const id of adjacentSystemIds(
                    campaign.systems,
                    fromId,
                    getCampaignHyperlanes(campaign),
                  )) {
                    const location = { kind: "system" as const, systemId: id };
                    if (!isValidFleetMove(campaign, fleet, location)) continue;
                    const name = campaign.systems.find((s) => s.id === id)?.name ?? id;
                    destinations.push({ label: `Jump to ${name}`, location });
                  }
                }
                if (viewLevel !== "galaxy") {
                  const star = { kind: "system" as const, systemId: fromId };
                  if (isValidFleetMove(campaign, fleet, star)) {
                    destinations.push({ label: "Move to star", location: star });
                  }
                  for (const planet of campaign.planets.filter((p) => p.systemId === fromId)) {
                    const location = {
                      kind: "orbit" as const,
                      systemId: fromId,
                      planetId: planet.id,
                    };
                    if (!isValidFleetMove(campaign, fleet, location)) continue;
                    destinations.push({ label: `Orbit ${planet.name}`, location });
                  }
                }
                if (destinations.length === 0) {
                  return (
                    <p className="text-[10px] text-muted">
                      No legal destinations from this location.
                    </p>
                  );
                }
                return destinations.map((dest) => (
                  <button
                    key={dest.label}
                    type="button"
                    className="hud-btn w-full"
                    onClick={() => moveFleet(fleet.id, dest.location)}
                  >
                    {dest.label}
                  </button>
                ));
              })()}
            </div>
          )}
        </section>

        <section>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs uppercase text-muted tracking-wide">
              Ships
            </h3>
            {!normalizeCampaignPlay(campaign.play).active && (
              <select
                className={inputClass}
                style={{ fontSize: "0.7rem", width: "auto" }}
                value=""
                onChange={(e) => {
                  const role = e.target.value as ShipRole;
                  if (!role) return;
                  addShip(fleet.id, role);
                  e.target.value = "";
                }}
              >
                <option value="">+ Add ship…</option>
                {SHIP_ROLE_ORDER.map((c) => (
                  <option key={c} value={c}>
                    {SHIP_ROLE_LABELS[c]}
                  </option>
                ))}
              </select>
            )}
          </div>
          {normalizeCampaignPlay(campaign.play).active && (
            <p className="text-[10px] text-muted mb-2">
              Build ships with building points at an owned Space Port.
            </p>
          )}
          {fleet.ships.length === 0 ? (
            <p className="text-xs text-muted">No ships in this fleet.</p>
          ) : (
            <ul className="space-y-2">
              {shipsSortedByRole(fleet.ships).map((ship) => {
                const role = shipRole(ship);
                const surfaceArmies =
                  orbitPlanet?.armies?.filter((a) => {
                    if (a.factionId !== fleet.factionId) return false;
                    // Warp stations: only entrance squares can be extracted.
                    if (orbitPlanet.type === "warp_gate") {
                      return isArmyOnStationEntrance(
                        a.dir,
                        orbitPlanet.id,
                        orbitPlanet.stationMazeId,
                      );
                    }
                    return true;
                  }) ?? [];
                return (
                  <li
                    key={ship.id}
                    className="rounded border border-panel-border/80 p-2 space-y-1.5"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        className={inputClass + " flex-1"}
                        style={{ fontSize: "0.75rem" }}
                        value={ship.name}
                        onChange={(e) =>
                          updateShip(fleet.id, ship.id, {
                            name: e.target.value,
                          })
                        }
                      />
                      <button
                        type="button"
                        className="text-xs text-danger shrink-0"
                        onClick={() => deleteShip(fleet.id, ship.id)}
                      >
                        ×
                      </button>
                    </div>
                    <select
                      className={inputClass}
                      style={{ fontSize: "0.7rem" }}
                      value={role}
                      onChange={(e) =>
                        updateShip(fleet.id, ship.id, {
                          role: e.target.value as ShipRole,
                        })
                      }
                    >
                      {SHIP_ROLE_ORDER.map((c) => (
                        <option key={c} value={c}>
                          {SHIP_ROLE_LABELS[c]}
                        </option>
                      ))}
                    </select>
                    {role === "transport" && (
                      <p className="text-[10px] text-muted">
                        Hold {shipCargoBp(ship)}/{TRANSPORT_BP_CAPACITY} BP
                      </p>
                    )}
                    {role === "escort" && (
                      <div className="space-y-1">
                        {(ship.embarkedArmies ?? []).map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            className="hud-btn w-full text-[10px]"
                            onClick={() =>
                              disembarkArmyFromEscort(fleet.id, ship.id, a.id)
                            }
                          >
                            Disembark {a.name}
                          </button>
                        ))}
                        {(ship.embarkedArmies?.length ?? 0) === 0 &&
                          surfaceArmies.length > 0 && (
                            <select
                              className={inputClass}
                              style={{ fontSize: "0.7rem" }}
                              value=""
                              onChange={(e) => {
                                const armyId = e.target.value;
                                if (!armyId) return;
                                embarkArmyOnEscort(fleet.id, ship.id, armyId);
                                e.target.value = "";
                              }}
                            >
                              <option value="">Embark detachment…</option>
                              {surfaceArmies.map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.name}
                                </option>
                              ))}
                            </select>
                          )}
                        {!play.active &&
                          (ship.embarkedArmies?.length ?? 0) === 0 && (
                            <button
                              type="button"
                              className="hud-btn w-full text-[10px]"
                              onClick={() =>
                                spawnArmyOntoEscort(fleet.id, ship.id)
                              }
                            >
                              Spawn detachment aboard
                            </button>
                          )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {sameSystemFriends.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-xs uppercase text-muted tracking-wide">
              Transfer
            </h3>
            <p className="text-[10px] text-muted leading-snug">
              Move 100 FP (one fleet detachment) to another friendly fleet in
              this system.
            </p>
            <select
              className={inputClass}
              value=""
              onChange={(e) => {
                const toId = e.target.value;
                if (!toId) return;
                transferFleetPower(fleet.id, toId);
                e.target.value = "";
              }}
            >
              <option value="">Transfer 100 FP to…</option>
              {sameSystemFriends.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({fleetPower(f)}/{fleetPowerCap(f)})
                </option>
              ))}
            </select>
          </section>
        )}

        {opposingSameOrbit.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-xs uppercase text-muted tracking-wide">
              Engagements
            </h3>
            {opposingSameOrbit.map((enemy) => (
              <div key={enemy.id} className="space-y-1">
                <p className="text-[11px] text-star truncate">{enemy.name}</p>
                <button
                  type="button"
                  className="hud-btn w-full text-[11px]"
                  onClick={() => openSpaceBattleResolve(fleet.id, enemy.id)}
                >
                  Resolve space battle
                </button>
                {isStandaloneTransportFleet(enemy) && (
                  <button
                    type="button"
                    className="hud-btn w-full text-[11px]"
                    onClick={() => seizeTransportFleet(fleet.id, enemy.id)}
                  >
                    Seize transport (1 MP)
                  </button>
                )}
                {isStandaloneEscortFleet(enemy) && (
                  <button
                    type="button"
                    className="hud-btn w-full text-[11px]"
                    onClick={() => destroyEscortFleet(fleet.id, enemy.id)}
                  >
                    Destroy escort (1 MP)
                  </button>
                )}
              </div>
            ))}
          </section>
        )}

        {cargoCap > 0 && (
          <section className="space-y-2">
            <h3 className="text-xs uppercase text-muted tracking-wide">
              Transport cargo
            </h3>
            <p className="text-xs text-star">
              <span className="text-cyan font-medium">{cargo}</span>
              <span className="text-muted"> / {cargoCap} BP in holds</span>
            </p>
            <p className="text-[10px] text-muted leading-snug">
              Load or unload BP while in orbit (1 MP each in Play). Escorts
              embark or disembark detachments while in orbit.
            </p>
            {play.active && orbitPlanet ? (
              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  className="hud-btn w-full"
                  disabled={!loadCheck?.ok}
                  title={
                    loadCheck && !loadCheck.ok ? loadCheck.message : undefined
                  }
                  onClick={() => loadTransportCargo(fleet.id)}
                >
                  Load BP from {orbitPlanet.name}
                </button>
                {!loadCheck?.ok && loadCheck && (
                  <p className="text-[10px] text-brass leading-snug">
                    {loadCheck.message}
                  </p>
                )}
                <button
                  type="button"
                  className="hud-btn w-full"
                  disabled={!unloadCheck?.ok}
                  title={
                    unloadCheck && !unloadCheck.ok
                      ? unloadCheck.message
                      : undefined
                  }
                  onClick={() => unloadTransportCargo(fleet.id)}
                >
                  Unload BP onto {orbitPlanet.name}
                </button>
                {!unloadCheck?.ok && unloadCheck && (
                  <p className="text-[10px] text-brass leading-snug">
                    {unloadCheck.message}
                  </p>
                )}
              </div>
            ) : cargoCap > 0 ? (
              <p className="text-[10px] text-brass leading-snug">
                {play.active
                  ? "Move into orbit to load or unload cargo BP"
                  : "Start Play to move BP with transport holds"}
              </p>
            ) : null}
          </section>
        )}

        <section>
          <button
            type="button"
            className="text-xs px-2 py-1 rounded border border-crimson/50 text-danger"
            onClick={() => {
              void ask(`Delete fleet ${fleet.name}?`, {
                title: "Delete fleet",
                confirmLabel: "Delete",
              }).then((ok) => {
                if (!ok) return;
                deleteFleet(fleet.id);
                onClose();
              });
            }}
          >
            Delete fleet
          </button>
        </section>
      </div>
      {dialog}
    </>
  );
}

type FleetListProps = {
  systemId?: string;
  title?: string;
};

/** Compact fleet list for galaxy overview or system panel. */
export function FleetListSection({
  systemId,
  title = "Fleets",
}: FleetListProps) {
  const campaign = useCampaignStore((s) => s.campaign);
  const selectedFleetId = useCampaignStore((s) => s.selectedFleetId);
  const selectFleet = useCampaignStore((s) => s.selectFleet);
  const addFleet = useCampaignStore((s) => s.addFleet);

  const fleets = (campaign.fleets ?? []).filter(
    (f) =>
      isActiveFleet(f) &&
      (systemId ? f.location.systemId === systemId : true),
  );

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-xs uppercase text-muted tracking-wide">{title}</h3>
        {systemId &&
          campaign.factions.length > 0 &&
          !normalizeCampaignPlay(campaign.play).active && (
          <select
            className={inputClass}
            style={{ fontSize: "0.7rem", width: "auto" }}
            value=""
            onChange={(e) => {
              const fid = e.target.value;
              if (!fid) return;
              addFleet(systemId, fid);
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
        )}
      </div>
      {fleets.length === 0 ? (
        <p className="text-xs text-muted">
          {systemId
            ? normalizeCampaignPlay(campaign.play).active
              ? "No fleets here. Recruit at a Space Port on a planet."
              : "No fleets in this system."
            : "No fleets yet. Open a system to deploy one."}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {fleets.map((fleet) => {
            const fac = getFactionById(campaign, fleet.factionId);
            const active = selectedFleetId === fleet.id;
            return (
              <li key={fleet.id}>
                <button
                  type="button"
                  className={`w-full text-left px-2 py-1.5 rounded border text-xs flex items-center gap-2 ${
                    active
                      ? "border-cyan/40 bg-cyan/5 text-text"
                      : "border-transparent hover:bg-panel-border/30 text-muted hover:text-text"
                  }`}
                  onClick={() => selectFleet(fleet.id)}
                >
                  <FactionSwatch color={fac?.color} />
                  <span className="truncate flex-1">{fleet.name}</span>
                  <span className="text-[10px] text-muted shrink-0">
                    {fleetPower(fleet)} FP
                  </span>
                </button>
                <p className="text-[10px] text-muted pl-6 truncate">
                  {locationLabel(campaign, fleet.location)}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
