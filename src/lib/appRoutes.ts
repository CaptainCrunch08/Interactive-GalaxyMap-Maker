export const SETTINGS_SECTIONS = [
  "general",
  "modules",
  "people",
  "appearance",
  "data",
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export type AppRoute =
  | { env: "library" }
  | { env: "workspace"; mapId: string }
  | { env: "settings"; mapId: string; section: SettingsSection };

export function isSettingsSection(value: string): value is SettingsSection {
  return (SETTINGS_SECTIONS as readonly string[]).includes(value);
}

export function parseAppPath(pathname: string): AppRoute | { env: "unknown" } {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { env: "library" };

  const workspace = path.match(/^\/g\/([^/]+)$/);
  if (workspace?.[1]) {
    return { env: "workspace", mapId: decodeURIComponent(workspace[1]) };
  }

  const settings = path.match(/^\/g\/([^/]+)\/settings(?:\/([^/]+))?$/);
  if (settings?.[1]) {
    const section = settings[2] ? decodeURIComponent(settings[2]) : "general";
    if (!isSettingsSection(section)) return { env: "unknown" };
    return {
      env: "settings",
      mapId: decodeURIComponent(settings[1]),
      section,
    };
  }

  return { env: "unknown" };
}

export function libraryPath(): string {
  return "/";
}

export function workspacePath(mapId: string): string {
  return `/g/${encodeURIComponent(mapId)}`;
}

export function settingsPath(
  mapId: string,
  section: SettingsSection = "general",
): string {
  return section === "general"
    ? `/g/${encodeURIComponent(mapId)}/settings`
    : `/g/${encodeURIComponent(mapId)}/settings/${section}`;
}

export function routeMapId(route: AppRoute | { env: "unknown" }): string | null {
  if (route.env === "workspace" || route.env === "settings") return route.mapId;
  return null;
}

export function withSearch(path: string, search: string): string {
  if (!search || search === "?") return path;
  return `${path}${search.startsWith("?") ? search : `?${search}`}`;
}
