import { useMemo, useState } from "react";
import type { Planet } from "../../types/campaign";
import { normalizeCampaignPlay } from "../../types/campaign";
import { describeStationTile, stationTileRole } from "../../lib/stationAccess";
import {
  nearestStationTile,
  stationAdjacentTiles,
  stationTilesInRange,
} from "../../lib/stationHex";
import { buildStationMaze } from "../../lib/stationMaze";
import {
  isStationTileVisible,
  stationVisibleWalkableTiles,
} from "../../lib/stationVision";
import {
  armyMovementRemaining,
  ARMY_MOVE_RANGE,
  playMoveBlockReason,
} from "../../lib/play";
import {
  findRelayCrown,
  placeArmyOnStationTile,
} from "../../lib/warpGates";
import { getFactionById } from "../../lib/territory";
import { engageTargetsForStationArmy } from "../../lib/battleResolve";
import { useCampaignStore } from "../../store/useCampaignStore";
import { CollapsibleHudPanel } from "./CollapsibleHudPanel";

/** Keyboard and screen-reader alternative for the warp-gate station maze. */
export function StationMazeNavigator({
  planet,
  collapsible = false,
}: {
  planet: Planet;
  collapsible?: boolean;
}) {
  const campaign = useCampaignStore((s) => s.campaign);
  const selectedArmyId = useCampaignStore((s) => s.selectedArmyId);
  const selectArmy = useCampaignStore((s) => s.selectArmy);
  const selectStructure = useCampaignStore((s) => s.selectStructure);
  const moveArmy = useCampaignStore((s) => s.moveArmy);
  const openBattleResolve = useCampaignStore((s) => s.openBattleResolve);
  const seizeRelayCrown = useCampaignStore((s) => s.seizeRelayCrown);
  const boardWarpGate = useCampaignStore((s) => s.boardWarpGate);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [selectedTile, setSelectedTile] = useState<number | null>(null);

  const maze = useMemo(
    () => buildStationMaze(planet.id, planet.stationMazeId),
    [planet.id, planet.stationMazeId],
  );
  const play = normalizeCampaignPlay(campaign.play);
  const galaxyEditorOpen = useCampaignStore((s) => s.galaxyEditorOpen);
  const galaxyEditorTab = useCampaignStore((s) => s.galaxyEditorTab);
  const revealAll = galaxyEditorOpen && galaxyEditorTab === "contents";
  const visible = useMemo(
    () =>
      stationVisibleWalkableTiles({
        maze,
        planet,
        playActive: play.active,
        viewerFactionId: play.activeFactionId,
        armies: planet.armies,
        revealAll,
      }),
    [maze, planet, play.active, play.activeFactionId, revealAll],
  );

  const armies = planet.armies ?? [];
  const tileOf = (army: (typeof armies)[number]) =>
    nearestStationTile(army.dir, undefined, maze.walkable);
  const selectedArmy = armies.find((army) => army.id === selectedArmyId);
  const armyTile = selectedArmy ? tileOf(selectedArmy) : null;
  const moveBlock = selectedArmy
    ? playMoveBlockReason(campaign, selectedArmy.factionId, selectedArmy.id, "army")
    : null;
  const remaining =
    selectedArmy && play.active && !moveBlock
      ? armyMovementRemaining(play, selectedArmy.id)
      : selectedArmy && !play.active
        ? ARMY_MOVE_RANGE
        : 0;
  const reach =
    armyTile != null && remaining > 0
      ? stationTilesInRange(armyTile, remaining, undefined, maze.walkable)
      : new Set<number>();
  const engageArmyId =
    play.active && selectedArmy && !moveBlock ? selectedArmy.id : null;
  const engageTargets = engageArmyId
    ? engageTargetsForStationArmy(
        armies,
        engageArmyId,
        planet.id,
        campaign.factions,
        planet.stationMazeId,
      )
    : new Map<number, string[]>();

  const rows = useMemo(() => {
    const structures = new Map(
      (planet.structures ?? []).map((structure) => [structure.tileIndex, structure]),
    );
    const list = planet.armies ?? [];
    return [...maze.walkable]
      .filter((tile) => isStationTileVisible(tile, visible))
      .sort((a, b) => a - b)
      .map((tile) => {
        const occupants = list
          .filter(
            (army) =>
              nearestStationTile(army.dir, undefined, maze.walkable) === tile,
          )
          .map((army) => ({
            name: army.name,
            faction: getFactionById(campaign, army.factionId)?.name ?? "Unknown faction",
          }));
        const structure = structures.get(tile);
        const special =
          tile === maze.entranceA ||
          tile === maze.entranceB ||
          tile === maze.crownTile ||
          occupants.length > 0 ||
          Boolean(structure);
        return {
          tile,
          special,
          summary: describeStationTile({ maze, tile, structure, occupants }),
        };
      });
  }, [campaign, maze, planet.armies, planet.structures, visible]);

  const q = query.trim().toLowerCase();
  const listed = rows.filter((row) => {
    if (!showAll && !row.special && row.tile !== selectedTile && row.tile !== armyTile) {
      return false;
    }
    if (!q) return true;
    return row.summary.toLowerCase().includes(q) || String(row.tile).includes(q);
  });

  const chooseTile = (tile: number) => {
    setSelectedTile(tile);
    const army = armies.find((item) => tileOf(item) === tile);
    const structure = (planet.structures ?? []).find((item) => item.tileIndex === tile);
    if (army) selectArmy(army.id);
    else if (structure) selectStructure(structure.id);
  };

  const crown = findRelayCrown(planet);
  const canSeize =
    !!selectedArmy &&
    !!crown &&
    armyTile === crown.tileIndex &&
    isStationTileVisible(crown.tileIndex, visible) &&
    crown.controllingFactionId !== selectedArmy.factionId;

  const neighbors =
    selectedTile == null
      ? []
      : [...stationAdjacentTiles(selectedTile, maze.walkable)].filter(
          (tile) => tile !== selectedTile && isStationTileVisible(tile, visible),
        );

  const body = (
    <>
      <p className="text-[11px] text-muted">
        {visible == null
          ? "Every open corridor is listed. Sealed bulkheads stay off this list."
          : "Review visible rooms, connections, occupants, and actions. Hidden corridors stay off this list until a detachment reveals them. Sealed bulkheads are not listed."}
      </p>
      <label className="block">
        <span className="sr-only">Search station squares</span>
        <input
          type="search"
          className="hud-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search room, occupant, or square"
        />
      </label>
      <label className="flex items-center gap-2 text-[11px] text-muted">
        <input
          type="checkbox"
          checked={showAll}
          onChange={(event) => setShowAll(event.target.checked)}
        />
        Show every visible corridor
      </label>
      <button
        type="button"
        className="hud-btn"
        onClick={() => boardWarpGate(planet.id)}
      >
        Land from escort
      </button>
      {selectedTile != null && (
        <p className="text-[11px] text-star">
          Selected {stationTileRole(maze, selectedTile)}. Connected visible
          squares: {neighbors.length > 0 ? neighbors.join(", ") : "none"}.
        </p>
      )}
      {selectedArmy && (
        <div className="flex flex-wrap gap-1">
          {[...reach]
            .filter((tile) => tile !== armyTile && isStationTileVisible(tile, visible))
            .sort((a, b) => a - b)
            .map((tile) => (
              <button
                key={tile}
                type="button"
                className="hud-btn"
                onClick={() => {
                  moveArmy(planet.id, selectedArmy.id, placeArmyOnStationTile(tile));
                  chooseTile(tile);
                }}
              >
                Move {selectedArmy.name} to {stationTileRole(maze, tile)} {tile}
              </button>
            ))}
          {[...engageTargets.entries()].flatMap(([tile, ids]) =>
            ids.map((id) => {
              const rival = armies.find((army) => army.id === id);
              if (!rival) return null;
              return (
                <button
                  key={`${tile}-${id}`}
                  type="button"
                  className="hud-btn"
                  onClick={() => openBattleResolve(planet.id, selectedArmy.id, id)}
                >
                  Engage {rival.name} on square {tile}
                </button>
              );
            }),
          )}
          {canSeize && (
            <button
              type="button"
              className="hud-btn hud-btn-active"
              onClick={() => seizeRelayCrown(planet.id, selectedArmy.id)}
            >
              Seize Relay Crown
            </button>
          )}
        </div>
      )}
      {moveBlock && selectedArmy && (
        <p className="text-[11px] text-brass">{moveBlock}</p>
      )}
      <ul className="space-y-1">
        {listed.map((row) => (
          <li key={row.tile}>
            <button
              type="button"
              className={`outliner-item ${
                selectedTile === row.tile ? "outliner-item-active" : ""
              }`}
              onClick={() => chooseTile(row.tile)}
            >
              <span className="block text-star">Square {row.tile}</span>
              <span className="block text-[10px] text-muted">{row.summary}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );

  if (!collapsible) {
    return (
      <section className="hud-panel pointer-events-auto p-3 space-y-2 max-h-[42vh] lg:max-h-full overflow-y-auto">
        <h2 className="font-display text-[10px] text-cyan uppercase tracking-[0.16em]">
          Station corridors
        </h2>
        {body}
      </section>
    );
  }

  return (
    <CollapsibleHudPanel
      title="Station corridors"
      fill
      className="max-w-[18rem] overflow-hidden flex flex-col"
      bodyClassName="px-3 pb-3 space-y-2 overflow-y-auto min-h-0 flex-1"
    >
      {body}
    </CollapsibleHudPanel>
  );
}
