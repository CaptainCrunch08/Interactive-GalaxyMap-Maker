import { useMemo, useState } from "react";
import type { Planet } from "../../types/campaign";
import { STRUCTURE_KIND_LABELS } from "../../types/campaign";
import { armyTileIndex } from "../../lib/armyActions";
import { buildHexSphere } from "../../lib/hexSphere";
import {
  featureAtTileIndex,
  SETTLEMENT_HEX_FREQUENCY,
  tileOwnerMap,
} from "../../lib/settlements";
import {
  normalizeTerrainKind,
  sampleTerrainAtDirection,
  TERRAIN_KIND_LABELS,
} from "../../lib/planetTerrain";
import { getFactionById } from "../../lib/territory";
import { useCampaignStore } from "../../store/useCampaignStore";
import { CollapsibleHudPanel } from "./CollapsibleHudPanel";
import { StationMazeNavigator } from "./StationMazeNavigator";

type TileRow = {
  index: number;
  label: string;
  owner: string;
  terrain: string;
  occupied: boolean;
};

function pointerLeftList(current: HTMLElement, next: EventTarget | null) {
  if (!(next instanceof Node)) return true;
  return !current.closest("ul")?.contains(next);
}

export function HexTileNavigator({
  planet,
  collapsible = false,
  selectedTileIndex,
  onHoverTile,
  onSelectedTileChange,
}: {
  planet: Planet;
  collapsible?: boolean;
  /** When set, the parent owns which hex is selected. */
  selectedTileIndex?: number | null;
  onHoverTile?: (tileIndex: number | null) => void;
  onSelectedTileChange?: (tileIndex: number) => void;
}) {
  const campaign = useCampaignStore((s) => s.campaign);
  const selectedArmyId = useCampaignStore((s) => s.selectedArmyId);
  const selectSettlement = useCampaignStore((s) => s.selectSettlement);
  const selectStructure = useCampaignStore((s) => s.selectStructure);
  const selectArmy = useCampaignStore((s) => s.selectArmy);
  const moveArmy = useCampaignStore((s) => s.moveArmy);
  const playBuildMode = useCampaignStore((s) => s.playBuildMode);
  const buildManufactorumAtTile = useCampaignStore((s) => s.buildManufactorumAtTile);
  const buildBastionAtTile = useCampaignStore((s) => s.buildBastionAtTile);
  const buildOutpostAtTile = useCampaignStore((s) => s.buildOutpostAtTile);
  const buildSpireAtTile = useCampaignStore((s) => s.buildSpireAtTile);
  const buildUnderhiveAtTile = useCampaignStore((s) => s.buildUnderhiveAtTile);
  const buildDomedHabitatAtTile = useCampaignStore((s) => s.buildDomedHabitatAtTile);
  const buildOreMineAtTile = useCampaignStore((s) => s.buildOreMineAtTile);
  const demolishSurfaceAtTile = useCampaignStore((s) => s.demolishSurfaceAtTile);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [localSelectedTile, setLocalSelectedTile] = useState<number | null>(null);
  const selectedTile =
    selectedTileIndex !== undefined ? selectedTileIndex : localSelectedTile;

  const sphere = useMemo(() => buildHexSphere(SETTLEMENT_HEX_FREQUENCY), []);
  const rows = useMemo(() => {
    const owners = tileOwnerMap(
      planet.cities ?? [],
      planet.tileClaims,
      planet.structures ?? [],
      planet.independentDistricts ?? [],
    );
    return sphere.tiles.map((tile, index) => {
      const feature = featureAtTileIndex(
        index,
        planet.cities ?? [],
        planet.structures ?? [],
        planet.independentDistricts ?? [],
      );
      const armies = (planet.armies ?? []).filter(
        (army) => armyTileIndex(planet, army) === index,
      );
      const ownerId = owners.get(index);
      const owner = ownerId
        ? (getFactionById(campaign, ownerId)?.name ?? "Unknown faction")
        : "Unclaimed";
      const override = normalizeTerrainKind(planet.tileTerrain?.[String(index)]);
      const terrain = sampleTerrainAtDirection(
        tile.center.x,
        tile.center.y,
        tile.center.z,
        planet.id,
        planet.classification,
        planet.type,
        override,
      ).kind;
      let label = `Hex ${index}`;
      if (feature?.kind === "city") {
        const city = (planet.cities ?? []).find((c) => c.id === feature.cityId);
        label = city?.name ?? "City";
      } else if (feature?.kind === "district") {
        const district =
          (planet.cities ?? [])
            .flatMap((c) => c.districts)
            .find((d) => d.id === feature.districtId) ??
          (planet.independentDistricts ?? []).find((d) => d.id === feature.districtId);
        label = district?.name ?? "District";
      } else if (feature?.kind === "structure") {
        const structure = (planet.structures ?? []).find(
          (s) => s.id === feature.structureId,
        );
        label = structure
          ? `${STRUCTURE_KIND_LABELS[structure.kind] ?? structure.kind}`
          : "Structure";
      }
      if (armies.length > 0) {
        label = `${label} · ${armies.map((a) => a.name).join(", ")}`;
      }
      return {
        index,
        label,
        owner,
        terrain: TERRAIN_KIND_LABELS[terrain] ?? terrain,
        occupied: Boolean(feature) || armies.length > 0,
      } satisfies TileRow;
    });
  }, [campaign, planet, sphere]);

  const q = query.trim().toLowerCase();
  const visible = rows.filter((row) => {
    if (!showAll && !row.occupied && row.index !== selectedTile) return false;
    if (!q) return true;
    return `${row.index} ${row.label} ${row.owner} ${row.terrain}`
      .toLowerCase()
      .includes(q);
  });
  const neighbors =
    selectedTile == null ? [] : (sphere.neighbors[selectedTile] ?? []);
  const selectedArmy = (planet.armies ?? []).find((a) => a.id === selectedArmyId);

  const chooseTile = (index: number) => {
    if (selectedTileIndex === undefined) setLocalSelectedTile(index);
    onSelectedTileChange?.(index);
    const feature = featureAtTileIndex(
      index,
      planet.cities ?? [],
      planet.structures ?? [],
      planet.independentDistricts ?? [],
    );
    const army = (planet.armies ?? []).find((a) => armyTileIndex(planet, a) === index);
    if (army) selectArmy(army.id);
    else if (feature?.kind === "city") selectSettlement(feature.cityId, null);
    else if (feature?.kind === "district") {
      selectSettlement(feature.cityId, feature.districtId);
    } else if (feature?.kind === "structure") selectStructure(feature.structureId);
  };

  if (planet.type === "warp_gate") {
    return <StationMazeNavigator planet={planet} collapsible={collapsible} />;
  }

  const body = (
    <>
      <p className="text-[11px] text-muted">
        Select a hex by number, owner, terrain, or occupant. Adjacent hexes are
        listed after a selection.
      </p>
      <label className="block">
        <span className="sr-only">Search hexes</span>
        <input
          type="search"
          className="hud-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search hex, owner, terrain, or unit"
        />
      </label>
      <label className="flex items-center gap-2 text-[11px] text-muted">
        <input
          type="checkbox"
          checked={showAll}
          onChange={(e) => setShowAll(e.target.checked)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            setShowAll((shown) => !shown);
          }}
        />
        Show empty hexes
      </label>
      {selectedTile != null && (
        <p className="text-[11px] text-star" aria-live="polite">
          Selected hex {selectedTile}. Adjacent:{" "}
          {neighbors.length > 0 ? neighbors.join(", ") : "none"}
        </p>
      )}
      {selectedArmy && selectedTile != null && neighbors.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {neighbors.map((index) => {
            const occupied = (planet.armies ?? []).some(
              (army) =>
                army.id !== selectedArmy.id && armyTileIndex(planet, army) === index,
            );
            return (
              <button
                key={index}
                type="button"
                className="hud-btn"
                disabled={occupied}
                onClick={() => {
                  const tile = sphere.tiles[index];
                  if (!tile) return;
                  moveArmy(planet.id, selectedArmy.id, tile.center);
                  chooseTile(index);
                }}
              >
                {occupied
                  ? `Hex ${index} occupied — detachments cannot stack`
                  : `Move ${selectedArmy.name} to hex ${index}`}
              </button>
            );
          })}
        </div>
      )}
      {playBuildMode && playBuildMode.planetId === planet.id && selectedTile != null && (
        <button
          type="button"
          className="hud-btn hud-btn-active"
          onClick={() => {
            const mode = playBuildMode;
            if (mode.kind === "manufactorum") {
              buildManufactorumAtTile(mode.planetId, mode.cityId, selectedTile);
            } else if (mode.kind === "bastion") {
              buildBastionAtTile(mode.planetId, mode.cityId, selectedTile);
            } else if (mode.kind === "outpost") {
              buildOutpostAtTile(mode.planetId, "", selectedTile);
            } else if (mode.kind === "spire") {
              buildSpireAtTile(mode.planetId, mode.cityId, selectedTile);
            } else if (mode.kind === "underhive") {
              buildUnderhiveAtTile(mode.planetId, mode.cityId, selectedTile);
            } else if (mode.kind === "domed_habitat") {
              buildDomedHabitatAtTile(mode.planetId, mode.cityId, selectedTile);
            } else if (mode.kind === "ore_mine") {
              buildOreMineAtTile(mode.planetId, selectedTile);
            } else if (mode.kind === "demolish") {
              demolishSurfaceAtTile(mode.planetId, selectedTile);
            }
          }}
        >
          {playBuildMode.kind === "demolish"
            ? `Demolish on hex ${selectedTile}`
            : `Build on hex ${selectedTile}`}
        </button>
      )}
      <ul className="space-y-1">
        {visible.map((row) => (
          <li key={row.index}>
            <button
              type="button"
              className={`outliner-item ${
                selectedTile === row.index ? "outliner-item-active" : ""
              }`}
              onMouseEnter={() => onHoverTile?.(row.index)}
              onMouseLeave={(e) => {
                if (pointerLeftList(e.currentTarget, e.relatedTarget)) {
                  onHoverTile?.(null);
                }
              }}
              onFocus={() => onHoverTile?.(row.index)}
              onBlur={(e) => {
                if (pointerLeftList(e.currentTarget, e.relatedTarget)) {
                  onHoverTile?.(null);
                }
              }}
              onClick={() => chooseTile(row.index)}
            >
              <span className="block text-star">
                Hex {row.index}: {row.label}
              </span>
              <span className="block text-[10px] text-muted">
                {row.owner} · {row.terrain}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );

  if (!collapsible) {
    return (
      <section className="hud-panel pointer-events-auto p-3 space-y-2 max-h-[42vh] overflow-y-auto">
        <h2 className="font-display text-[10px] text-cyan uppercase tracking-[0.16em]">
          Hex list
        </h2>
        {body}
      </section>
    );
  }

  return (
    <CollapsibleHudPanel
      title="Hex list"
      fill
      className="overflow-hidden flex flex-col"
      bodyClassName="px-3 pb-3 space-y-2 overflow-y-auto min-h-0 flex-1"
    >
      {body}
    </CollapsibleHudPanel>
  );
}
