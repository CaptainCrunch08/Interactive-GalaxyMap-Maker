import { contrastingInk, normalizeHex } from "../lib/contrast";

/** Colour chip with a contrasting rim so dark or pale faction colours stay visible. */
export function FactionSwatch({ color }: { color?: string }) {
  const fill = normalizeHex(color);
  return (
    <span
      className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
      style={{
        background: fill,
        boxShadow: `0 0 0 1px ${contrastingInk(fill)}`,
      }}
      aria-hidden
    />
  );
}
