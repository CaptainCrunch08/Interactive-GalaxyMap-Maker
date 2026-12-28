import type { Faction } from "../../types/campaign";
import type { FactionFilter } from "../../lib/factionFilter";
import { factionsSortedByName } from "../../lib/territory";

export function FactionFilterSelect({
  factions,
  value,
  onChange,
  noneLabel,
}: {
  factions: Faction[];
  value: FactionFilter;
  onChange: (value: FactionFilter) => void;
  noneLabel: string;
}) {
  return (
    <label className="block">
      <span className="sr-only">Filter by faction</span>
      <select
        className="hud-input w-full"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">All Factions</option>
        {factionsSortedByName(factions).map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
        <option value="none">{noneLabel}</option>
      </select>
    </label>
  );
}
