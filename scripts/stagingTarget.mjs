/** Origins that smoke and recovery scripts may write fixtures against. */
export const LOCAL_ORIGINS = new Set([
  "http://127.0.0.1:8788",
  "http://localhost:8788",
]);

export const STAGING_ORIGINS = new Set([
  "https://staging.galaxy-map-maker.pages.dev",
]);

export function originOf(base) {
  return new URL(base).origin;
}

export function assertSmokeTarget(target, base) {
  if (!base) throw new Error("A base URL is required");
  const origin = originOf(base);
  if (target === "local") {
    if (!LOCAL_ORIGINS.has(origin)) {
      throw new Error(`Local smoke tests only run against ${[...LOCAL_ORIGINS].join(" or ")}`);
    }
    return origin;
  }
  if (target === "staging") {
    if (!STAGING_ORIGINS.has(origin)) {
      throw new Error(
        "Staging smoke tests only run against https://staging.galaxy-map-maker.pages.dev",
      );
    }
    return origin;
  }
  throw new Error("Usage: node scripts/smoke-cloud.mjs <local|staging> <baseUrl>");
}
