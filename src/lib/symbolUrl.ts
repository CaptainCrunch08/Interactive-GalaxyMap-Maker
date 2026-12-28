const MAX_SYMBOL_CHARS = 1_500_000;
const SAFE_DATA =
  /^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml)(;charset=utf-8)?(;base64)?,/i;

/** True for catalog SVGs and imported raster/SVG data URLs. Remote and script URLs are rejected. */
export function isSafeSymbolUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const url = value.trim();
  if (!url || url.length > MAX_SYMBOL_CHARS) return false;
  for (let i = 0; i < url.length; i++) {
    if (url.charCodeAt(i) < 32) return false;
  }
  return SAFE_DATA.test(url);
}

/** Render a stored symbol, or nothing when the value is not a safe image data URL. */
export function safeSymbolSrc(value: unknown): string | undefined {
  return isSafeSymbolUrl(value) ? value.trim() : undefined;
}

/** Cloud writes reject unexpected image references. Stored campaigns are left unchanged. */
export function assertSafeCampaignImages(campaign: unknown): void {
  if (!campaign || typeof campaign !== "object") return;
  const symbols = (campaign as { symbols?: unknown }).symbols;
  if (!Array.isArray(symbols)) return;
  for (const symbol of symbols) {
    if (!symbol || typeof symbol !== "object") continue;
    const url = (symbol as { imageDataUrl?: unknown }).imageDataUrl;
    if (url == null || url === "") continue;
    if (!isSafeSymbolUrl(url)) {
      throw new Error("Symbol images must be PNG, JPEG, WebP, GIF, or SVG data URLs");
    }
  }
}
