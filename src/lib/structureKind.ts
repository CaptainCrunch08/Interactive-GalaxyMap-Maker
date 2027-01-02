import type { StructureKind } from "../types/campaign";

/** Normalize legacy structure kinds from older saves. */
export function normalizeStructureKind(kind: string): StructureKind {
  switch (kind) {
    case "void_dock":
      return "space_port";
    case "slag_works":
    case "mining_claim":
    case "manufactorum_complex":
      return "ore_mine";
    case "reactor":
    case "underhive_gate":
    case "fortress_bastion":
    case "spire_cluster":
      return "outpost";
    case "kill_zone":
      return "trench_line";
    case "agri_dome":
    case "silo_complex":
    case "reservoir_works":
    case "cathedral_complex":
    case "reliquary_vault":
    case "pilgrim_station":
      return "ruins_site";
    case "space_port":
    case "ore_mine":
    case "trench_line":
    case "relay":
    case "relay_crown":
    case "outpost":
    case "ruins_site":
    case "supply_network":
      return kind;
    default:
      return "outpost";
  }
}
