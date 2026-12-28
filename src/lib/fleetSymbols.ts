import type { ArmySymbol, Faction, Fleet } from "../types/campaign";
import { safeSymbolSrc } from "./symbolUrl";

/** Fleet emblem: explicit pick, else faction primary. */
function resolveFleetSymbolId(
  fleet: Fleet,
  faction: Faction | undefined,
): string | undefined {
  return fleet.symbolId ?? faction?.defaultSymbolId;
}

export function resolveFleetSymbolUrl(
  fleet: Fleet,
  faction: Faction | undefined,
  symbols: ArmySymbol[] | undefined,
): string | undefined {
  const id = resolveFleetSymbolId(fleet, faction);
  if (!id) return undefined;
  return safeSymbolSrc(symbols?.find((s) => s.id === id)?.imageDataUrl);
}
