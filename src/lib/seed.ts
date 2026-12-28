import type {
  Campaign,
  Fleet,
  GalaxyHistoryFrame,
  Planet,
  PlanetClassification,
  StarClass,
} from "../types/campaign";
import { GALAXY_HEIGHT, GALAXY_SIZE, GALAXY_WIDTH } from "../types/campaign";
import { createShip } from "./fleets";
import {
  generatePlanetSurface,
  planetOwnerFromCities,
  settlementTileSet,
} from "./settlements";
import {
  generateWorldTileTerrain,
} from "./terrainGenerate";
import { snapshotGalaxyFrame } from "./galaxyHistory";

function withCities(
  planet: Omit<Planet, "cities" | "armies" | "structures">,
  opts?: {
    defaultFactionId?: string;
    rivalFactionId?: string;
    contestedRate?: number;
  },
): Planet {
  const { cities, structures, independentDistricts } = generatePlanetSurface(
    planet.id,
    planet.type,
    {
      defaultFactionId: opts?.defaultFactionId ?? planet.controllingFactionId,
      rivalFactionId: opts?.rivalFactionId,
      contestedRate: opts?.contestedRate,
      classification: planet.classification,
    },
  );
  const reservedTiles = [
    ...settlementTileSet(cities, structures, independentDistricts),
  ];
  const tileTerrain = generateWorldTileTerrain(
    planet.classification,
    planet.type,
    {
      planetId: planet.id,
      rng: Math.random,
      settlement: {
        reservedTiles,
        cityHubTiles: cities.map((c) => c.tileIndex),
      },
    },
  );
  return {
    ...planet,
    cities,
    independentDistricts,
    structures,
    surfaceReady: true,
    tileTerrain,
    controllingFactionId:
      planetOwnerFromCities(
        cities,
        undefined,
        structures,
        independentDistricts,
      ) ?? planet.controllingFactionId,
    armies: [],
  };
}

export function createDemoCampaign(): Campaign {
  const concordId = crypto.randomUUID();
  const dominionId = crypto.randomUUID();
  const gateSystemId = crypto.randomUUID();
  const korvaneSystemId = crypto.randomUUID();
  const rimefallSystemId = crypto.randomUUID();
  const cinderSystemId = crypto.randomUUID();
  const halcyonId = crypto.randomUUID();
  const sableId = crypto.randomUUID();
  const korvanePrimeId = crypto.randomUUID();
  const rimefallId = crypto.randomUUID();
  const cinderholdId = crypto.randomUUID();
  const gatewatchId = crypto.randomUUID();
  const raidersId = crypto.randomUUID();

  const cx = GALAXY_WIDTH / 2;
  const cy = GALAXY_HEIGHT / 2;

  const fleets: Fleet[] = [
    {
      id: gatewatchId,
      name: "Gatewatch Squadron",
      factionId: concordId,
      ships: [
        createShip("flagship", 1),
        createShip("line", 1),
        createShip("line", 2),
        createShip("line", 3),
        createShip("line", 4),
        createShip("escort", 1),
        createShip("escort", 2),
        createShip("transport", 1),
      ],
      location: { kind: "orbit", systemId: gateSystemId, planetId: halcyonId },
      notes: "Gate patrol squadron.",
    },
    {
      id: raidersId,
      name: "Ashen Raider Host",
      factionId: dominionId,
      ships: [
        createShip("flagship", 1),
        createShip("line", 1),
        createShip("line", 2),
        createShip("escort", 1),
        createShip("transport", 1),
      ],
      location: { kind: "system", systemId: cinderSystemId },
      notes: "Raiding from the Cinder Reach.",
    },
  ];

  const base: Campaign = {
    version: 1,
    name: "Veyra Expanse",
    factions: [
      { id: concordId, name: "Solar Concord", color: "#c9a227" },
      { id: dominionId, name: "Ashen Dominion", color: "#8b1538" },
    ],
    symbols: [],
    systems: [
      {
        id: gateSystemId,
        name: "Halcyon Gate",
        x: cx - 80,
        y: cy - 40,
        notes: "Chokepoint between the core worlds and the rim — contested front.",
        starClass: "G" as StarClass,
      },
      {
        id: korvaneSystemId,
        name: "Korvane System",
        x: cx + 280,
        y: cy + 40,
        notes: "Industrial war zone.",
        starClass: "K" as StarClass,
        controllingFactionId: concordId,
      },
      {
        id: rimefallSystemId,
        name: "Rimefall System",
        x: cx + 80,
        y: cy + 300,
        notes: "Frozen frontier held by veteran garrisons.",
        starClass: "M" as StarClass,
        controllingFactionId: concordId,
      },
      {
        id: cinderSystemId,
        name: "Cinder Reach",
        x: cx - 340,
        y: cy - 60,
        notes: "Dominion stronghold on the galactic rim.",
        starClass: "B" as StarClass,
        controllingFactionId: dominionId,
      },
    ],
    planets: [
      withCities(
        {
          id: halcyonId,
          systemId: gateSystemId,
          name: "Halcyon",
          orbitIndex: 0,
          type: "hive",
          classification: "arid" as PlanetClassification,
          controllingFactionId: concordId,
          notes: "Fortified megacity guarding the Gate.",
          battles: [
            {
              id: crypto.randomUUID(),
              date: "05.07.2026",
              summary: "Dominion assault on the gate fortifications.",
              outcome: "Costly Concord victory",
            },
          ],
        },
        {
          defaultFactionId: concordId,
          rivalFactionId: dominionId,
          contestedRate: 0.45,
        },
      ),
      withCities({
        id: sableId,
        systemId: gateSystemId,
        name: "Fort Sable",
        orbitIndex: 1,
        type: "death",
        classification: "barren" as PlanetClassification,
        controllingFactionId: dominionId,
        notes: "Fallen fortress world under Dominion occupation.",
        battles: [],
      }),
      withCities(
        {
          id: korvanePrimeId,
          systemId: korvaneSystemId,
          name: "Korvane Prime",
          orbitIndex: 0,
          type: "forge",
          classification: "volcanic" as PlanetClassification,
          controllingFactionId: concordId,
          notes: "Foundry cities under constant siege.",
          battles: [],
        },
        {
          defaultFactionId: concordId,
          rivalFactionId: dominionId,
          contestedRate: 0.25,
        },
      ),
      withCities({
        id: rimefallId,
        systemId: rimefallSystemId,
        name: "Rimefall",
        orbitIndex: 0,
        type: "death",
        classification: "ice" as PlanetClassification,
        controllingFactionId: concordId,
        notes: "Ice world of nomad clans and a mountain citadel.",
        battles: [],
      }),
      withCities({
        id: cinderholdId,
        systemId: cinderSystemId,
        name: "Cinderhold",
        orbitIndex: 0,
        type: "forge",
        classification: "magma" as PlanetClassification,
        controllingFactionId: dominionId,
        notes: "Dominion arsenal world.",
        battles: [],
      }),
    ],
    fleets,
    characters: [],
    mapSize: GALAXY_SIZE,
    territoryMode: "voronoi_shaky",
  };

  // Frame 0 — opening dispositions (Halcyon contested, raiders in the Reach)
  const frame0 = snapshotGalaxyFrame(
    { ...base, fleets },
    { timeSec: 0, label: "Opening dispositions" },
  );

  // Frame 1 — raiders move on the Gate
  const fleetsAtGate: Fleet[] = fleets.map((f) =>
    f.id === raidersId
      ? {
          ...f,
          location: {
            kind: "system",
            systemId: gateSystemId,
          },
        }
      : f,
  );
  const frame1 = snapshotGalaxyFrame(
    { ...base, fleets: fleetsAtGate },
    { timeSec: 4, label: "Raiders arrive at the Gate" },
  );

  // Frame 2 — the Gate falls; the Gatewatch withdraws to Korvane
  const fallen: Campaign = {
    ...base,
    systems: base.systems.map((s) =>
      s.id === gateSystemId
        ? { ...s, controllingFactionId: dominionId }
        : s,
    ),
    planets: base.planets.map((p) =>
      p.systemId === gateSystemId
        ? { ...p, controllingFactionId: dominionId }
        : p,
    ),
    fleets: fleetsAtGate.map((f) =>
      f.id === gatewatchId
        ? {
            ...f,
            location: {
              kind: "system",
              systemId: korvaneSystemId,
            },
          }
        : f,
    ),
  };
  const frame2 = snapshotGalaxyFrame(fallen, {
    timeSec: 9,
    label: "Halcyon Gate falls",
  });

  const frames: GalaxyHistoryFrame[] = [frame0, frame1, frame2];

  return {
    ...base,
    fleets: fallen.fleets,
    systems: fallen.systems,
    planets: fallen.planets,
    timeline: {
      frames,
      events: [
        {
          id: crypto.randomUUID(),
          title: "Opening salvo",
          timeSec: 0,
          summary: "Concord pickets detect jump signatures near the Gate.",
          significance: "notable",
        },
        {
          id: crypto.randomUUID(),
          title: "The Gate holds",
          timeSec: 4,
          summary: "The Gatewatch Squadron engages the first Dominion wave.",
          significance: "normal",
        },
        {
          id: crypto.randomUUID(),
          title: "The Gate breaks",
          timeSec: 9,
          summary: "Halcyon falls — the Gatewatch withdraws to Korvane.",
          significance: "important",
        },
      ],
    },
  };
}

export function createEmptyCampaign(): Campaign {
  return {
    version: 1,
    name: "New Campaign",
    factions: [],
    symbols: [],
    systems: [],
    planets: [],
    fleets: [],
    characters: [],
    timeline: { frames: [], events: [] },
    battleLog: [],
    mapSize: GALAXY_SIZE,
    territoryMode: "voronoi_shaky",
  };
}
