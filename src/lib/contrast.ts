/** sRGB relative luminance and contrast, used so custom faction colours stay distinguishable. */

function channel(hex: string, start: number): number {
  const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
  if (!Number.isFinite(value)) return 0;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

export function normalizeHex(color: string | undefined, fallback = "#6a8296"): string {
  const raw = (color ?? "").trim();
  const match = raw.match(/^#?([0-9a-fA-F]{6})$/);
  return match ? `#${match[1]!.toLowerCase()}` : fallback;
}

export function relativeLuminance(color: string): number {
  const hex = normalizeHex(color).slice(1);
  const r = channel(hex, 0);
  const g = channel(hex, 2);
  const b = channel(hex, 4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

/** Ink that stays readable on a user-chosen swatch. Does not change the swatch colour. */
export function contrastingInk(color: string | undefined): "#060b12" | "#e8f0f8" {
  return relativeLuminance(normalizeHex(color)) > 0.35 ? "#060b12" : "#e8f0f8";
}
