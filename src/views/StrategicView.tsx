import { useEffect, useMemo, useState } from "react";
import {
  DISTRICT_KIND_LABELS,
  PLANET_CLASSIFICATION_LABELS,
  STRUCTURE_KIND_LABELS,
  planetTypeDisplayLabel,
  STRUCTURE_KIND_ORDER,
} from "../types/campaign";
import type { District } from "../types/campaign";
import {
  activeTerrainLegend,
  legendSwatch,
  TERRAIN_KIND_ERASE,
  TERRAIN_KIND_LABELS,
  TERRAIN_KIND_ORDER,
  type TerrainKind,
} from "../lib/planetTerrain";
import {
  HexPlanet,
  TERRAIN_PAINT_ERASE,
} from "../components/strategic/HexPlanet";
import { RegenerateTilesDialog } from "../components/strategic/RegenerateTilesDialog";
import { SelectAllTilesDialog } from "../components/strategic/SelectAllTilesDialog";
import { useCampaignStore } from "../store/useCampaignStore";
import { playMoveBlockReason } from "../lib/play";
import { districtRuleViolations } from "../lib/activation";
import { keysSortedByLabel, sortedByName } from "../lib/sortOptions";
import {
  getFactionById,
  getPlanetOwnership,
  planetOwnershipLabel,
} from "../lib/territory";
import { normalizeCampaignPlay } from "../types/campaign";
import { VICTORY_KIND_LABELS } from "../lib/battleResolve";
import { StationMapView } from "./StationMapView";
import { supportsStrategicSurface } from "../lib/planetClass";
import { settlementTileSet } from "../lib/settlements";
import { HexTileNavigator } from "../components/strategic/HexTileNavigator";
import { CollapsibleHudPanel } from "../components/strategic/CollapsibleHudPanel";
import { terrainPercentsOnPlanet } from "../lib/terrainGenerate";
import { moduleEnabled } from "../lib/projectConfig";
import { planetControllerContribution } from "../lib/districtBuffs";
import {
  STRATEGIC_HINT_ID,
  dismissHint,
  isHintDismissed,
  strategicHintPlayerKey,
} from "../lib/dismissedHints";

export function StrategicView() {
  const campaign = useCampaignStore((s) => s.campaign);
  const focusedPlanetId = useCampaignStore((s) => s.focusedPlanetId);
  const selectedPlanetId = useCampaignStore((s) => s.selectedPlanetId);
  const focusedSystemId = useCampaignStore((s) => s.focusedSystemId);
  const selectedCityId = useCampaignStore((s) => s.selectedCityId);
  const selectedDistrictId = useCampaignStore((s) => s.selectedDistrictId);
  const selectedStructureId = useCampaignStore((s) => s.selectedStructureId);
  const selectedArmyId = useCampaignStore((s) => s.selectedArmyId);
  const placingArmyId = useCampaignStore((s) => s.placingArmyId);
  const orbitLandingArmyId = useCampaignStore((s) => s.orbitLandingArmyId);
  const terrainPaintFactionId = useCampaignStore(
    (s) => s.terrainPaintFactionId,
  );
  const terrainPaintKind = useCampaignStore((s) => s.terrainPaintKind);
  const surfacePlaceMode = useCampaignStore((s) => s.surfacePlaceMode);
  const playBuildMode = useCampaignStore((s) => s.playBuildMode);
  const playMoveHint = useCampaignStore((s) => s.playMoveHint);
  const cloudUserEmail = useCampaignStore((s) => s.cloudUserEmail);
  const activeMapId = useCampaignStore((s) => s.activeMapId);
  const galaxyEditorOpen = useCampaignStore((s) => s.galaxyEditorOpen);
  const galaxyEditorTab = useCampaignStore((s) => s.galaxyEditorTab);
  const selectSettlement = useCampaignStore((s) => s.selectSettlement);
  const selectStructure = useCampaignStore((s) => s.selectStructure);
  const selectArmy = useCampaignStore((s) => s.selectArmy);
  const moveArmy = useCampaignStore((s) => s.moveArmy);
  const landArmyAtAim = useCampaignStore((s) => s.landArmyAtAim);
  const openBattleResolve = useCampaignStore((s) => s.openBattleResolve);
  const setPlacingArmy = useCampaignStore((s) => s.setPlacingArmy);
  const setTileClaims = useCampaignStore((s) => s.setTileClaims);
  const setTileTerrain = useCampaignStore((s) => s.setTileTerrain);
  const replaceTileTerrain = useCampaignStore((s) => s.replaceTileTerrain);
  const clearTileTerrain = useCampaignStore((s) => s.clearTileTerrain);
  const setTerrainPaintKind = useCampaignStore((s) => s.setTerrainPaintKind);
  const setTerrainPaintFaction = useCampaignStore(
    (s) => s.setTerrainPaintFaction,
  );
  const setSurfacePlaceMode = useCampaignStore((s) => s.setSurfacePlaceMode);
  const addCityAtTile = useCampaignStore((s) => s.addCityAtTile);
  const addDistrictAtTile = useCampaignStore((s) => s.addDistrictAtTile);
  const addStructureAtTile = useCampaignStore((s) => s.addStructureAtTile);
  const removeSurfaceAtTile = useCampaignStore((s) => s.removeSurfaceAtTile);
  const buildManufactorumAtTile = useCampaignStore(
    (s) => s.buildManufactorumAtTile,
  );
  const buildBastionAtTile = useCampaignStore((s) => s.buildBastionAtTile);
  const buildOutpostAtTile = useCampaignStore((s) => s.buildOutpostAtTile);
  const buildSpireAtTile = useCampaignStore((s) => s.buildSpireAtTile);
  const buildUnderhiveAtTile = useCampaignStore((s) => s.buildUnderhiveAtTile);
  const buildDomedHabitatAtTile = useCampaignStore(
    (s) => s.buildDomedHabitatAtTile,
  );
  const buildOreMineAtTile = useCampaignStore((s) => s.buildOreMineAtTile);
  const demolishSurfaceAtTile = useCampaignStore((s) => s.demolishSurfaceAtTile);
  const enterSystem = useCampaignStore((s) => s.enterSystem);
  const enterPlanet = useCampaignStore((s) => s.enterPlanet);
  const setViewLevel = useCampaignStore((s) => s.setViewLevel);
  const [selectedFamousBattleId, setSelectedFamousBattleId] = useState<
    string | null
  >(null);
  const [hoveredHex, setHoveredHex] = useState<number | null>(null);
  const [selectedHex, setSelectedHex] = useState<number | null>(null);
  const [regenTilesOpen, setRegenTilesOpen] = useState(false);
  const [selectAllTilesOpen, setSelectAllTilesOpen] = useState(false);

  const editTerrain =
    galaxyEditorOpen && galaxyEditorTab === "contents";

  const planetId = focusedPlanetId ?? selectedPlanetId;
  const planet = planetId
    ? campaign.planets.find((p) => p.id === planetId)
    : undefined;
  const system = planet
    ? campaign.systems.find((s) => s.id === planet.systemId)
    : undefined;
  const planetOwnership = planet
    ? getPlanetOwnership(campaign, planet)
    : undefined;
  const faction =
    planetOwnership?.status === "owned"
      ? planetOwnership.factions[0]
      : undefined;
  const controlLabel = planetOwnership
    ? planetOwnershipLabel(planetOwnership)
    : "Unclaimed";
  const cities = planet?.cities ?? [];
  const structures = planet?.structures ?? [];
  const independentDistricts = planet?.independentDistricts ?? [];
  const tileTerrain = planet?.tileTerrain ?? {};
  const settlementReservedTiles = useMemo(
    () => [...settlementTileSet(cities, structures, independentDistricts)],
    [cities, structures, independentDistricts],
  );
  const cityHubTiles = useMemo(
    () => cities.map((c) => c.tileIndex),
    [cities],
  );
  const legend = useMemo(
    () =>
      planet
        ? activeTerrainLegend(
            planet.id,
            planet.classification,
            planet.type,
            tileTerrain,
          )
        : [],
    [planet, tileTerrain],
  );
  const currentTerrainPercents = useMemo(
    () =>
      regenTilesOpen && planet
        ? terrainPercentsOnPlanet(planet)
        : null,
    // Recompute when the dialog opens so sliders match the live map.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional open gate
    [regenTilesOpen, planet?.id, planet?.classification, planet?.type, tileTerrain],
  );

  useEffect(() => {
    setSelectedFamousBattleId(null);
    setHoveredHex(null);
    setSelectedHex(null);
  }, [planet?.id]);

  useEffect(() => {
    if (planet) return;
    if (focusedSystemId && campaign.systems.some((s) => s.id === focusedSystemId)) {
      enterSystem(focusedSystemId);
    } else {
      setViewLevel("galaxy");
    }
  }, [
    planet,
    focusedSystemId,
    campaign.systems,
    enterSystem,
    setViewLevel,
  ]);

  useEffect(() => {
    if (!planet) return;
    if (planet.type === "warp_gate") return;
    if (!supportsStrategicSurface(planet)) {
      enterPlanet(planet.id);
    }
  }, [planet, enterPlanet]);

  const hintPlay = normalizeCampaignPlay(campaign.play);
  const hintPlayerKey = strategicHintPlayerKey({
    cloudPlayerId: cloudUserEmail,
    mapId: activeMapId,
    factionId: hintPlay.active ? hintPlay.activeFactionId : null,
  });
  const [hintDismissed, setHintDismissed] = useState(() =>
    isHintDismissed(hintPlayerKey, STRATEGIC_HINT_ID),
  );
  useEffect(() => {
    setHintDismissed(isHintDismissed(hintPlayerKey, STRATEGIC_HINT_ID));
  }, [hintPlayerKey]);

  if (!planet) {
    return (
      <div className="h-full flex items-center justify-center text-muted">
        Returning to map…
      </div>
    );
  }

  if (planet.type !== "warp_gate" && !supportsStrategicSurface(planet)) {
    return (
      <div className="h-full flex items-center justify-center text-muted">
        Returning to planet…
      </div>
    );
  }

  if (planet.type === "warp_gate") {
    return <StationMapView />;
  }

  const accent = faction?.color ?? "#4fd2ff";
  const play = normalizeCampaignPlay(campaign.play);
  const turnFactionId = play.active ? play.activeFactionId : null;
  const turnFaction = turnFactionId
    ? getFactionById(campaign, turnFactionId)
    : undefined;
  const turnContribution =
    turnFactionId != null
      ? planetControllerContribution(campaign, planet, turnFactionId)
      : null;
  const tileClaims = planet.tileClaims ?? {};
  const armies = moduleEnabled(campaign, "military")
    ? (planet.armies ?? [])
    : [];
  const famousBattleSites = moduleEnabled(campaign, "warfare")
    ? (planet.famousBattleSites ?? [])
    : [];
  const selectedFamousBattle =
    famousBattleSites.find((s) => s.id === selectedFamousBattleId) ?? null;
  const engageArmyId = (() => {
    if (!normalizeCampaignPlay(campaign.play).active || !selectedArmyId) {
      return null;
    }
    const army = armies.find((a) => a.id === selectedArmyId);
    if (!army) return null;
    if (playMoveBlockReason(campaign, army.factionId, army.id, "army")) {
      return null;
    }
    return army.id;
  })();
  const showDistrictRuleWarnings = !normalizeCampaignPlay(campaign.play).active;
  let selectedDistrict: District | null = null;
  let selectedDistrictCityId: string | null = null;
  if (selectedDistrictId) {
    for (const city of cities) {
      const d = (city.districts ?? []).find((x) => x.id === selectedDistrictId);
      if (d) {
        selectedDistrict = d;
        selectedDistrictCityId = city.id;
        break;
      }
    }
    if (!selectedDistrict) {
      selectedDistrict =
        (planet.independentDistricts ?? []).find(
          (d) => d.id === selectedDistrictId,
        ) ?? null;
    }
  }
  const selectedDistrictWarnings =
    showDistrictRuleWarnings && selectedDistrict
      ? districtRuleViolations(
          planet,
          selectedDistrict,
          selectedDistrictCityId,
        )
      : [];
  const districtCount =
    cities.reduce((n, c) => n + (c.districts?.length ?? 0), 0) +
    (planet.independentDistricts?.length ?? 0);
  const paintFaction =
    terrainPaintFactionId && terrainPaintFactionId !== TERRAIN_PAINT_ERASE
      ? campaign.factions.find((f) => f.id === terrainPaintFactionId)
      : undefined;

  const districtParentId =
    surfacePlaceMode?.kind === "district"
      ? (surfacePlaceMode.cityId ?? selectedCityId)
      : selectedCityId;
  const districtParent = districtParentId
    ? cities.find((c) => c.id === districtParentId)
    : undefined;

  let hint =
    "Drag to rotate · right-click drag armies · click cities, districts, or structures";
  if (playMoveHint) hint = playMoveHint;
  else if (selectedDistrictWarnings.length > 0)
    hint = selectedDistrictWarnings.join(" · ");
  else if (playBuildMode?.kind === "manufactorum")
    hint =
      "Click a free wasteland, crater, agri, iron-rich, urban, or chem-spill hex within 2 of the city (any hex on foundry worlds)";
  else if (playBuildMode?.kind === "bastion")
    hint = "Click a free hex within 2 of the city to build a bastion (+10% STR on hex)";
  else if (playBuildMode?.kind === "outpost")
    hint = "Click a free hex to build an outpost (+1% STR on/adjacent when owned)";
  else if (playBuildMode?.kind === "spire")
    hint =
      "Click a free hex within 2 of the city to build an Arcology (+2 AP; not next to another arcology)";
  else if (playBuildMode?.kind === "underhive")
    hint =
      "Click a free hex within 2 of the city, adjacent to an Arcology, to build an Undercity (+1 AP)";
  else if (playBuildMode?.kind === "domed_habitat")
    hint =
      "Click a free hex within 2 of the city to build a Domed Habitat (+1 AP)";
  else if (playBuildMode?.kind === "ore_mine")
    hint =
      "Click a free crater or iron-rich hex to build an ore mine (+5 BP when linked to a factory)";
  else if (playBuildMode?.kind === "demolish")
    hint = "Click an owned district/structure to demolish it for half its build cost";
  else if (placingArmyId && orbitLandingArmyId === placingArmyId)
    hint =
      "Click a controlled Space Port to land exactly, or any hex to scatter within 4";
  else if (placingArmyId) hint = "Click a hex to place the army";
  else if (engageArmyId) {
    hint =
      "Red hexes are valid fights — click a highlighted hex or rival to open the battle report · Detachments move up to 3 hexes per turn";
  }   else if (surfacePlaceMode?.kind === "city")
    hint = "Click a free hex to place a city";
  else if (surfacePlaceMode?.kind === "erase")
    hint = "Click a city, district, or structure hex to delete it";
  else if (surfacePlaceMode?.kind === "district") {
    const kindLabel = DISTRICT_KIND_LABELS[surfacePlaceMode.districtKind];
    if (surfacePlaceMode.districtKind === "ruins") {
      hint = districtParent
        ? `Click a free hex for Ruins (within 2 of ${districtParent.name} to attach, or anywhere as independent)`
        : "Click a free hex to place independent Ruins";
    } else {
      const rule =
        surfacePlaceMode.districtKind === "spire"
          ? " (not adjacent to another Arcology)"
          : surfacePlaceMode.districtKind === "underhive"
            ? " (must be adjacent to an Arcology)"
            : "";
      hint = districtParent
        ? `Click a free hex within 2 of ${districtParent.name} to place ${kindLabel}${rule}`
        : "Select a parent city, then click a free hex";
    }
  } else if (surfacePlaceMode?.kind === "structure")
    hint = `Click a free hex to place ${STRUCTURE_KIND_LABELS[surfacePlaceMode.structureKind]}`;
  else if (terrainPaintKind === TERRAIN_KIND_ERASE)
    hint = "Paint hexes to restore procedural terrain";
  else if (terrainPaintKind)
    hint = `Paint hexes as ${TERRAIN_KIND_LABELS[terrainPaintKind as TerrainKind] ?? terrainPaintKind}`;
  else if (terrainPaintFactionId === TERRAIN_PAINT_ERASE)
    hint = "Paint open hexes to clear claims";
  else if (terrainPaintFactionId)
    hint = `Paint hexes for ${paintFaction?.name ?? "faction"}`;

  const placeCityActive = surfacePlaceMode?.kind === "city";
  const placeDistrictKind =
    surfacePlaceMode?.kind === "district"
      ? surfacePlaceMode.districtKind
      : null;
  const placeStructureKind =
    surfacePlaceMode?.kind === "structure"
      ? surfacePlaceMode.structureKind
      : null;

  return (
    <div className="@container/strategic relative h-full w-full galaxy-bg overflow-hidden flex flex-col">
      <div className="galaxy-nebula pointer-events-none absolute inset-0 opacity-50" />

      <div className="relative z-[1] shrink-0 px-4 pt-3 pb-1 text-center">
        <p className="text-[10px] font-display uppercase tracking-[0.2em] text-muted">
          High orbit survey
          {system ? ` · ${system.name}` : ""}
          {editTerrain ? " · Edit tiles" : ""}
        </p>
        <h1
          className="font-display text-xl text-star"
          style={{ color: accent }}
        >
          {planet.name}
        </h1>
        <p className="text-xs text-brass mt-0.5">
          {planetTypeDisplayLabel(planet)} ·{" "}
          {PLANET_CLASSIFICATION_LABELS[planet.classification] ??
            PLANET_CLASSIFICATION_LABELS.earthlike}
          {` · ${controlLabel}`}
          {` · ${cities.length} cities · ${districtCount} districts · ${structures.length} structures · ${armies.length} armies`}
        </p>
      </div>

      <div className="relative z-[1] flex-1 min-h-0 px-2 pb-2 flex flex-col @min-[56rem]/strategic:block">
        <div className="w-full @min-[56rem]/strategic:absolute @min-[56rem]/strategic:top-0 @min-[56rem]/strategic:left-2 @min-[56rem]/strategic:z-[3] @min-[56rem]/strategic:w-64 shrink-0 overflow-hidden flex flex-col min-h-0 max-h-[min(32cqh,14rem)] @min-[56rem]/strategic:max-h-[calc(100%-0.5rem)]">
          <HexTileNavigator
            planet={planet}
            collapsible
            selectedTileIndex={selectedHex}
            onHoverTile={setHoveredHex}
            onSelectedTileChange={setSelectedHex}
          />
        </div>
        <div className="relative flex-1 min-w-0 min-h-[16rem] @min-[56rem]/strategic:min-h-0 @min-[56rem]/strategic:absolute @min-[56rem]/strategic:inset-0">
        <HexPlanet
          planetId={planet.id}
          planetType={planet.type}
          classification={planet.classification}
          accentColor={accent}
          cities={cities}
          independentDistricts={planet.independentDistricts ?? []}
          structures={structures}
          tileClaims={tileClaims}
          tileTerrain={tileTerrain}
          armies={armies}
          famousBattleSites={famousBattleSites}
          symbols={campaign.symbols ?? []}
          factions={campaign.factions}
          selectedCityId={selectedCityId}
          selectedDistrictId={selectedDistrictId}
          selectedStructureId={selectedStructureId}
          selectedArmyId={selectedArmyId}
          selectedFamousBattleId={selectedFamousBattleId}
          placingArmyId={placingArmyId}
          engageArmyId={engageArmyId}
          showDistrictRuleWarnings={showDistrictRuleWarnings}
          terrainPaintFactionId={terrainPaintFactionId}
          terrainPaintKind={terrainPaintKind}
          surfacePlaceActive={
            surfacePlaceMode != null || playBuildMode != null
          }
          surfaceEraseActive={surfacePlaceMode?.kind === "erase"}
          hoveredTileIndex={hoveredHex}
          selectedTileIndex={selectedHex}
          onSelectTile={setSelectedHex}
          onSelectSettlement={(cityId, districtId) => {
            setSelectedFamousBattleId(null);
            selectSettlement(cityId, districtId);
          }}
          onSelectStructure={(structureId) => {
            setSelectedFamousBattleId(null);
            selectStructure(structureId);
          }}
          onSelectArmy={(armyId) => {
            setSelectedFamousBattleId(null);
            selectArmy(armyId);
          }}
          onSelectFamousBattle={(siteId) => setSelectedFamousBattleId(siteId)}
          onPlaceArmy={(dir) => {
            if (!placingArmyId) return;
            if (orbitLandingArmyId === placingArmyId) {
              landArmyAtAim(planet.id, placingArmyId, dir);
              return;
            }
            moveArmy(planet.id, placingArmyId, dir);
            setPlacingArmy(null);
          }}
          onMoveArmy={(armyId, dir) => {
            return moveArmy(planet.id, armyId, dir);
          }}
          onEngageArmy={(attackerArmyId, defenderArmyId) => {
            setSelectedFamousBattleId(null);
            openBattleResolve(planet.id, attackerArmyId, defenderArmyId);
          }}
          onClaimTiles={(claims) => {
            setTileClaims(planet.id, claims);
          }}
          onPaintTerrain={(patches) => {
            setTileTerrain(planet.id, patches);
          }}
          onPlaceAtTile={(tileIndex) => {
            if (playBuildMode?.kind === "manufactorum") {
              buildManufactorumAtTile(
                playBuildMode.planetId,
                playBuildMode.cityId,
                tileIndex,
              );
              return;
            }
            if (playBuildMode?.kind === "bastion") {
              buildBastionAtTile(
                playBuildMode.planetId,
                playBuildMode.cityId,
                tileIndex,
              );
              return;
            }
            if (playBuildMode?.kind === "outpost") {
              buildOutpostAtTile(playBuildMode.planetId, "", tileIndex);
              return;
            }
            if (playBuildMode?.kind === "spire") {
              buildSpireAtTile(
                playBuildMode.planetId,
                playBuildMode.cityId,
                tileIndex,
              );
              return;
            }
            if (playBuildMode?.kind === "underhive") {
              buildUnderhiveAtTile(
                playBuildMode.planetId,
                playBuildMode.cityId,
                tileIndex,
              );
              return;
            }
            if (playBuildMode?.kind === "domed_habitat") {
              buildDomedHabitatAtTile(
                playBuildMode.planetId,
                playBuildMode.cityId,
                tileIndex,
              );
              return;
            }
            if (playBuildMode?.kind === "ore_mine") {
              buildOreMineAtTile(playBuildMode.planetId, tileIndex);
              return;
            }
            if (playBuildMode?.kind === "demolish") {
              demolishSurfaceAtTile(playBuildMode.planetId, tileIndex);
              return;
            }
            if (!surfacePlaceMode) return;
            if (surfacePlaceMode.kind === "erase") {
              removeSurfaceAtTile(planet.id, tileIndex);
              return;
            }
            if (surfacePlaceMode.kind === "city") {
              addCityAtTile(planet.id, tileIndex);
              return;
            }
            if (surfacePlaceMode.kind === "district") {
              const cityId =
                surfacePlaceMode.cityId ??
                selectedCityId ??
                (surfacePlaceMode.districtKind === "ruins"
                  ? null
                  : cities[0]?.id) ??
                null;
              if (!cityId && surfacePlaceMode.districtKind !== "ruins") return;
              addDistrictAtTile(
                planet.id,
                cityId ?? "",
                tileIndex,
                surfacePlaceMode.districtKind,
              );
              return;
            }
            addStructureAtTile(
              planet.id,
              tileIndex,
              surfacePlaceMode.structureKind,
            );
          }}
        />

      {play.active && turnContribution && turnFaction && (
        <div className="absolute top-2 left-2 z-[3] pointer-events-none @min-[56rem]/strategic:left-[17.5rem]">
          <CollapsibleHudPanel
            title="Your yield"
            subtitle={`${turnFaction.name} · ${planet.name}`}
            className="w-[min(15.5rem,calc(100%-1rem))] border border-panel-border/80"
            bodyClassName="px-3 pb-2.5 space-y-2"
            leading={
              <span
                className="inline-block w-2.5 h-2.5 rounded-full shrink-0 border border-white/25"
                style={{ background: turnFaction.color }}
                aria-hidden
              />
            }
          >
            <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[11px]">
              <dt className="text-muted">Activation</dt>
              <dd className="text-star text-right tabular-nums">
                {turnContribution.apUsed}/{turnContribution.apPool} AP
                {turnContribution.apGenerated > 0 && (
                  <span className="text-muted">
                    {" "}
                    (+{turnContribution.apGenerated} gen)
                  </span>
                )}
              </dd>
              <dt className="text-muted">BP bank</dt>
              <dd className="text-cyan text-right tabular-nums">
                {turnContribution.bpBank}
                {turnContribution.bpIncome > 0 && (
                  <span className="text-brass">
                    {" "}
                    · +{turnContribution.bpIncome}/turn
                  </span>
                )}
              </dd>
            </dl>
            <div className="flex flex-wrap gap-1.5 pt-0.5 border-t border-panel-border/60">
              {turnContribution.generators > 0 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-brass/10 text-brass">
                  {turnContribution.generators} AP booster
                  {turnContribution.generators === 1 ? "" : "s"}
                </span>
              )}
              {turnContribution.manufactorums > 0 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan/10 text-cyan">
                  {turnContribution.manufactorums} factor
                  {turnContribution.manufactorums === 1 ? "y" : "ies"}
                </span>
              )}
              {turnContribution.oreBoost > 0 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-brass/10 text-brass">
                  {turnContribution.oreBoost} ore link
                  {turnContribution.oreBoost === 1 ? "" : "s"}
                </span>
              )}
              {turnContribution.camps > 0 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-panel-border/40 text-fog">
                  {turnContribution.camps} war camp
                  {turnContribution.camps === 1 ? "" : "s"}
                </span>
              )}
              {turnContribution.docks > 0 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-panel-border/40 text-fog">
                  {turnContribution.docks} space port
                  {turnContribution.docks === 1 ? "" : "s"}
                </span>
              )}
              {turnContribution.bastions > 0 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-panel-border/40 text-fog">
                  {turnContribution.bastions} bastion
                  {turnContribution.bastions === 1 ? "" : "s"}
                </span>
              )}
              {turnContribution.generators === 0 &&
                turnContribution.manufactorums === 0 &&
                turnContribution.camps === 0 &&
                turnContribution.docks === 0 &&
                turnContribution.bastions === 0 && (
                  <span className="text-[10px] text-muted">
                    No active sites for you here
                  </span>
                )}
            </div>
          </CollapsibleHudPanel>
        </div>
      )}

      {selectedFamousBattle && (
        <div className="absolute left-1/2 top-2 z-[3] w-[min(22rem,calc(100%-2rem))] -translate-x-1/2 pointer-events-auto">
          <CollapsibleHudPanel
            title="Site of a Famous Battle"
            subtitle={VICTORY_KIND_LABELS[selectedFamousBattle.tier]}
            className="border border-brass/40 bg-void/95 shadow-lg shadow-black/40"
            bodyClassName="px-4 pb-3"

            headerRight={
              <button
                type="button"
                className="hud-btn shrink-0 text-[10px]"
                onClick={() => setSelectedFamousBattleId(null)}
                aria-label="Close battle plaque"
              >
                Close
              </button>
            }
          >
            <h3 className="font-display mb-2 text-sm uppercase tracking-wider text-cyan">
              {VICTORY_KIND_LABELS[selectedFamousBattle.tier]}
            </h3>
            <dl className="space-y-1.5 text-[11px] text-fog/90">
              <div className="flex justify-between gap-3">
                <dt className="text-brass/80">Date</dt>
                <dd className="text-right text-fog">
                  {selectedFamousBattle.date}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-brass/80">Victor</dt>
                <dd className="text-right text-fog">
                  {selectedFamousBattle.victorLabel}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-brass/80">Commanders</dt>
                <dd className="text-right text-fog">
                  {selectedFamousBattle.attackerCommander} vs{" "}
                  {selectedFamousBattle.defenderCommander}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-brass/80">Forces deployed</dt>
                <dd className="text-right text-fog">
                  STR {selectedFamousBattle.attackerForceStrength} vs{" "}
                  {selectedFamousBattle.defenderForceStrength}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-brass/80">Victory points</dt>
                <dd className="text-right text-fog">
                  {selectedFamousBattle.attackerVp} –{" "}
                  {selectedFamousBattle.defenderVp}
                </dd>
              </div>
            </dl>
            <p className="mt-3 border-t border-brass/20 pt-2 text-[10px] leading-relaxed text-brass/70">
              A lasting monument to a battle won against the odds on{" "}
              {planet.name}.
            </p>
          </CollapsibleHudPanel>
        </div>
      )}

      {/* Right rail: place / paint / legend stacked so they never overlap. */}
      <div className="absolute top-2 bottom-2 right-2 z-[2] flex w-[min(18rem,calc(100%-1rem))] flex-col gap-2 pointer-events-none">
        {editTerrain && (
          <CollapsibleHudPanel
            title="Place on surface"
            grow
            className="overflow-hidden flex flex-col text-[10px]"
            bodyClassName="px-3 pb-2 space-y-2 overflow-y-auto min-h-0 flex-1"
          >
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                className={`hud-btn ${surfacePlaceMode == null ? "hud-btn-active" : ""}`}
                onClick={() => setSurfacePlaceMode(null)}
              >
                Off
              </button>
              <button
                type="button"
                className={`hud-btn ${
                  surfacePlaceMode?.kind === "erase" ? "hud-btn-active" : ""
                }`}
                onClick={() => setSurfacePlaceMode({ kind: "erase" })}
                title="Click cities, districts, or structures to delete them"
              >
                Erase
              </button>
              <button
                type="button"
                className={`hud-btn ${placeCityActive ? "hud-btn-active" : ""}`}
                onClick={() => setSurfacePlaceMode({ kind: "city" })}
              >
                City
              </button>
            </div>

            <div className="space-y-1.5 pt-1 border-t border-white/10">
              <p className="uppercase tracking-wider text-muted">District</p>
              {cities.length === 0 ? (
                <p className="text-muted">Place a city first</p>
              ) : (
                <>
                  <label className="flex flex-col gap-0.5 text-muted">
                    Parent city
                    <select
                      className="hud-btn w-full text-left"
                      value={districtParentId ?? ""}
                      onChange={(e) => {
                        const cityId = e.target.value || null;
                        const kind =
                          placeDistrictKind ??
                          keysSortedByLabel(DISTRICT_KIND_LABELS)[0]!;
                        setSurfacePlaceMode({
                          kind: "district",
                          districtKind: kind,
                          cityId,
                        });
                      }}
                    >
                      {sortedByName(cities).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {keysSortedByLabel(DISTRICT_KIND_LABELS).map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        className={`hud-btn ${
                          placeDistrictKind === kind ? "hud-btn-active" : ""
                        }`}
                        onClick={() =>
                          setSurfacePlaceMode({
                            kind: "district",
                            districtKind: kind,
                            cityId:
                              districtParentId ??
                              selectedCityId ??
                              cities[0]?.id ??
                              null,
                          })
                        }
                        title={DISTRICT_KIND_LABELS[kind]}
                      >
                        {DISTRICT_KIND_LABELS[kind]}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="space-y-1.5 pt-1 border-t border-white/10">
              <p className="uppercase tracking-wider text-muted">Structure</p>
              <div className="flex flex-wrap gap-1">
                {STRUCTURE_KIND_ORDER.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    className={`hud-btn ${
                      placeStructureKind === kind ? "hud-btn-active" : ""
                    }`}
                    onClick={() =>
                      setSurfacePlaceMode({
                        kind: "structure",
                        structureKind: kind,
                      })
                    }
                    title={STRUCTURE_KIND_LABELS[kind]}
                  >
                    {STRUCTURE_KIND_LABELS[kind]}
                  </button>
                ))}
              </div>
            </div>
          </CollapsibleHudPanel>
        )}

        {editTerrain && (
          <CollapsibleHudPanel
            title="Paint tile type"
            className="max-h-[38%] overflow-hidden flex flex-col text-[10px]"
            bodyClassName="px-3 pb-2 space-y-2 overflow-y-auto min-h-0 flex-1"
          >
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                className={`hud-btn ${terrainPaintKind == null && surfacePlaceMode == null ? "hud-btn-active" : ""}`}
                onClick={() => {
                  setTerrainPaintKind(null);
                  setSurfacePlaceMode(null);
                }}
              >
                Off
              </button>
              <button
                type="button"
                className={`hud-btn ${terrainPaintKind === TERRAIN_KIND_ERASE ? "hud-btn-active" : ""}`}
                onClick={() => {
                  setTerrainPaintFaction(null);
                  setTerrainPaintKind(TERRAIN_KIND_ERASE);
                }}
              >
                Erase
              </button>
              <button
                type="button"
                className="hud-btn"
                onClick={() => {
                  setTerrainPaintKind(null);
                  setSurfacePlaceMode(null);
                  setRegenTilesOpen(true);
                }}
              >
                Regenerate tiles
              </button>
              <button
                type="button"
                className="hud-btn"
                onClick={() => {
                  setSurfacePlaceMode(null);
                  setSelectAllTilesOpen(true);
                }}
              >
                Select all
              </button>
              {Object.keys(tileTerrain).length > 0 && (
                <button
                  type="button"
                  className="hud-btn text-danger"
                  onClick={() => clearTileTerrain(planet.id)}
                >
                  Clear all
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1">
              {keysSortedByLabel(TERRAIN_KIND_LABELS).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={`hud-btn flex items-center gap-1.5 ${
                    terrainPaintKind === kind ? "hud-btn-active" : ""
                  }`}
                  onClick={() => {
                    setTerrainPaintFaction(null);
                    setTerrainPaintKind(kind);
                  }}
                  title={TERRAIN_KIND_LABELS[kind]}
                >
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-sm border border-white/20"
                    style={{
                      background: legendSwatch(kind, planet.classification),
                    }}
                  />
                  {TERRAIN_KIND_LABELS[kind]}
                </button>
              ))}
            </div>
          </CollapsibleHudPanel>
        )}

        <CollapsibleHudPanel
          title="Terrain"
          className="min-w-[9rem] self-end text-[10px]"
          bodyClassName="px-3 pb-2 space-y-1"
        >
          {legend.length === 0 ? (
            <p className="text-muted">No terrain sampled.</p>
          ) : (
            legend.map((item) => (
              <div key={item.kind} className="flex items-center gap-2">
                <span
                  className="inline-block w-2.5 h-2.5 rounded-sm border border-white/20 shrink-0"
                  style={{ background: item.color }}
                />
                <span style={{ color: item.color }}>{item.label}</span>
              </div>
            ))
          )}
        </CollapsibleHudPanel>
      </div>

      {!hintDismissed && (
      <div className="absolute bottom-2 left-2 right-2 z-[2] pointer-events-none @min-[56rem]/strategic:left-[17.5rem] @min-[56rem]/strategic:right-[min(19.5rem,calc(100%-1rem))]">
        <CollapsibleHudPanel
          title="Hint"
          className="max-w-[min(28rem,100%)]"
          bodyClassName="px-3 pb-1.5 text-[11px] text-muted"
          headerRight={
            <button
              type="button"
              className="icon-btn text-muted hover:text-cyan"
              aria-label="Dismiss hint"
              onClick={() => {
                dismissHint(hintPlayerKey, STRATEGIC_HINT_ID);
                setHintDismissed(true);
              }}
            >
              ×
            </button>
          }
        >
          {hint}
        </CollapsibleHudPanel>
      </div>
      )}
        </div>
      </div>

      <RegenerateTilesDialog
        open={regenTilesOpen}
        classification={planet.classification}
        planetType={planet.type}
        planetId={planet.id}
        currentPercents={currentTerrainPercents}
        reservedTiles={settlementReservedTiles}
        cityHubTiles={cityHubTiles}
        onCancel={() => setRegenTilesOpen(false)}
        onConfirm={(next) => {
          replaceTileTerrain(planet.id, next);
          setRegenTilesOpen(false);
        }}
      />
      <SelectAllTilesDialog
        open={selectAllTilesOpen}
        classification={planet.classification}
        planetType={planet.type}
        reservedTiles={settlementReservedTiles}
        cityHubTiles={cityHubTiles}
        initialKind={
          terrainPaintKind &&
          (TERRAIN_KIND_ORDER as string[]).includes(terrainPaintKind)
            ? (terrainPaintKind as TerrainKind)
            : null
        }
        onCancel={() => setSelectAllTilesOpen(false)}
        onConfirm={(next) => {
          replaceTileTerrain(planet.id, next);
          setSelectAllTilesOpen(false);
        }}
      />
    </div>
  );
}
