/** "" = all factions, "none" = no faction, otherwise a faction id. */
export type FactionFilter = string;

export function matchesFactionFilter(
  filter: FactionFilter,
  factionIds: readonly (string | undefined | null)[],
): boolean {
  if (!filter) return true;
  const ids = factionIds.filter(Boolean);
  return filter === "none" ? ids.length === 0 : ids.includes(filter);
}
