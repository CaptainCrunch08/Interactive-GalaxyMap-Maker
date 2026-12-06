import type { Campaign, TerritoryMode } from "../types/campaign";
import type { GalaxySize } from "./generateGalaxy";
import {
  CloudApiError,
  createCloudMap,
  deleteCloudMap,
  getCloudMap,
  listCloudMaps,
  putCloudMap,
  type CloudMapMeta,
  type MapRole,
} from "./cloudMapsApi";
import { useCampaignStore } from "../store/useCampaignStore";
import { setPlayActorIdentity } from "./play";

const SAVE_DEBOUNCE_MS = 800;
const POLL_MS = 4_000;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let syncEnabled = false;
let lastSerialized = new Map<string, string>();
let revisions = new Map<string, number>();
let roles = new Map<string, MapRole>();
let ownerEmails = new Map<string, string>();
let userEmail: string | null = null;
let syncHint: string | null = null;

function serializeCampaign(campaign: Campaign): string {
  return JSON.stringify(campaign);
}

function setSyncHint(message: string | null) {
  syncHint = message;
  useCampaignStore.setState({ cloudSyncHint: message });
}

export function getCloudUserEmail(): string | null {
  return userEmail;
}

export function setCloudUserEmail(email: string | null) {
  userEmail = email?.trim().toLowerCase() || null;
  setPlayActorIdentity(userEmail);
}

export function getMapRole(mapId: string): MapRole {
  return roles.get(mapId) ?? "owner";
}

export function getMapRevision(mapId: string): number {
  return revisions.get(mapId) ?? 1;
}

function rememberMeta(meta: CloudMapMeta) {
  revisions.set(meta.id, meta.revision);
  roles.set(meta.id, meta.role);
  ownerEmails.set(meta.id, meta.ownerEmail);
}

/** Load all cloud maps (owned + shared) into the zustand store. */
export async function hydrateMapsFromCloud(opts?: {
  preferMapId?: string;
}): Promise<{
  metas: CloudMapMeta[];
  empty: boolean;
}> {
  const metas = await listCloudMaps();
  if (metas.length === 0) {
    return { metas, empty: true };
  }

  const maps: Record<string, Campaign> = {};
  const mapOrder: string[] = [];
  for (const meta of metas) {
    rememberMeta(meta);
    const detail = await getCloudMap(meta.id);
    rememberMeta(detail);
    maps[meta.id] = detail.campaign;
    mapOrder.push(meta.id);
    lastSerialized.set(meta.id, serializeCampaign(detail.campaign));
  }

  const preferred = opts?.preferMapId;
  const activeMapId =
    preferred && maps[preferred] ? preferred : mapOrder[0]!;
  // Keep preferred map first in the outliner when joining via invite.
  const ordered =
    preferred && mapOrder.includes(preferred)
      ? [preferred, ...mapOrder.filter((id) => id !== preferred)]
      : mapOrder;
  useCampaignStore.setState({
    maps,
    mapOrder: ordered,
    activeMapId,
    campaign: maps[activeMapId]!,
    isDirty: false,
    mapRoles: Object.fromEntries(roles),
  });

  return { metas, empty: false };
}

/** Flush pending cloud saves immediately (e.g. before copying an invite). */
export async function flushCloudSavesNow(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  await flushDirtyMaps();
}

/** After joining a share link, ensure the map is loaded and focused. */
export async function focusCloudMap(mapId: string): Promise<void> {
  const detail = await getCloudMap(mapId);
  rememberMeta(detail);
  lastSerialized.set(mapId, serializeCampaign(detail.campaign));
  const state = useCampaignStore.getState();
  const maps = { ...state.maps, [mapId]: detail.campaign };
  const mapOrder = state.mapOrder.includes(mapId)
    ? state.mapOrder
    : [mapId, ...state.mapOrder];
  useCampaignStore.setState({
    maps,
    mapOrder,
    activeMapId: mapId,
    campaign: detail.campaign,
    isDirty: false,
    mapRoles: Object.fromEntries(roles),
  });
}

/** Upload current local maps to cloud (first-time migration). */
export async function uploadLocalMapsToCloud(): Promise<void> {
  const { maps, mapOrder, activeMapId } = useCampaignStore.getState();
  const order = mapOrder.length > 0 ? mapOrder : Object.keys(maps);
  for (const id of order) {
    const campaign = maps[id];
    if (!campaign) continue;
    const meta = await createCloudMap({ id, name: campaign.name, campaign });
    rememberMeta(meta);
    lastSerialized.set(id, serializeCampaign(campaign));
  }
  await hydrateMapsFromCloud();
  const state = useCampaignStore.getState();
  if (state.maps[activeMapId]) {
    useCampaignStore.getState().switchMap(activeMapId);
  }
}

async function reloadMapFromCloud(mapId: string): Promise<void> {
  const detail = await getCloudMap(mapId);
  rememberMeta(detail);
  lastSerialized.set(mapId, serializeCampaign(detail.campaign));
  const state = useCampaignStore.getState();
  const maps = { ...state.maps, [mapId]: detail.campaign };
  useCampaignStore.setState({
    maps,
    campaign: state.activeMapId === mapId ? detail.campaign : state.campaign,
    isDirty: state.activeMapId === mapId ? false : state.isDirty,
    mapRoles: Object.fromEntries(roles),
  });
}

async function flushDirtyMaps(): Promise<void> {
  if (!syncEnabled) return;
  const { maps, mapOrder, activeMapId, campaign } = useCampaignStore.getState();
  const nextMaps = {
    ...maps,
    [activeMapId]: campaign,
  };

  for (const id of mapOrder) {
    const c = nextMaps[id];
    if (!c) continue;
    const role = roles.get(id) ?? "owner";
    if (role === "viewer") continue;
    const serialized = serializeCampaign(c);
    if (lastSerialized.get(id) === serialized) continue;
    const expectedRevision = revisions.get(id) ?? 1;
    try {
      const meta = await putCloudMap(id, {
        name: c.name,
        campaign: c,
        expectedRevision,
      });
      rememberMeta(meta);
      lastSerialized.set(id, serialized);
      setSyncHint(null);
    } catch (err) {
      if (err instanceof CloudApiError && err.status === 409) {
        setSyncHint("Map updated on another device — reloading…");
        await reloadMapFromCloud(id);
        setSyncHint("Loaded newer copy from the cloud");
        continue;
      }
      if (err instanceof CloudApiError && err.code === "not_your_turn") {
        setSyncHint(err.message);
        await reloadMapFromCloud(id);
        continue;
      }
      if (err instanceof CloudApiError && err.code === "viewer_readonly") {
        setSyncHint("View-only access — edits are not saved");
        continue;
      }
      throw err;
    }
  }
  useCampaignStore.setState({ mapRoles: Object.fromEntries(roles) });
}

export function scheduleCloudSave(): void {
  if (!syncEnabled) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flushDirtyMaps().catch((err) => {
      console.warn("[cloudSync] save failed", err);
      setSyncHint(
        err instanceof Error ? err.message : "Cloud save failed",
      );
    });
  }, SAVE_DEBOUNCE_MS);
}

/** Pull active map if the server revision moved ahead (multi-device hotseat). */
export async function pollActiveMapFromCloud(): Promise<void> {
  if (!syncEnabled) return;
  const { activeMapId, campaign, isDirty } = useCampaignStore.getState();
  if (!activeMapId) return;
  try {
    const detail = await getCloudMap(activeMapId);
    const localRev = revisions.get(activeMapId) ?? 1;
    if (detail.revision <= localRev) {
      rememberMeta(detail);
      return;
    }
    // Remote is newer — take it unless we have unsaved local edits mid-save.
    if (isDirty) {
      const serialized = serializeCampaign(campaign);
      if (lastSerialized.get(activeMapId) !== serialized) {
        // Keep local; next flush will 409 and reload.
        rememberMeta({ ...detail, revision: localRev });
        return;
      }
    }
    rememberMeta(detail);
    lastSerialized.set(activeMapId, serializeCampaign(detail.campaign));
    useCampaignStore.setState({
      maps: {
        ...useCampaignStore.getState().maps,
        [activeMapId]: detail.campaign,
      },
      campaign: detail.campaign,
      isDirty: false,
      mapRoles: Object.fromEntries(roles),
      cloudSyncHint: "Synced from another device",
    });
  } catch (err) {
    console.warn("[cloudSync] poll failed", err);
  }
}

export function enableCloudSync(): () => void {
  syncEnabled = true;
  const unsub = useCampaignStore.subscribe(() => {
    scheduleCloudSave();
  });
  // Catch dirty state from before subscribe (e.g. join roster write).
  scheduleCloudSave();
  const onHide = () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    void flushDirtyMaps().catch(() => undefined);
  };
  const onFocus = () => {
    void pollActiveMapFromCloud();
  };
  window.addEventListener("pagehide", onHide);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") onHide();
    else void pollActiveMapFromCloud();
  });
  pollTimer = setInterval(() => {
    void pollActiveMapFromCloud();
  }, POLL_MS);

  return () => {
    syncEnabled = false;
    unsub();
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("focus", onFocus);
    if (saveTimer) clearTimeout(saveTimer);
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  };
}

/** Create map locally then mirror to cloud. */
export async function createMapOnCloud(options?: {
  kind: "empty" | "generated";
  size?: GalaxySize;
  territoryMode?: TerritoryMode;
}): Promise<void> {
  useCampaignStore.getState().createMap(options);
  const { activeMapId, campaign } = useCampaignStore.getState();
  const meta = await createCloudMap({
    id: activeMapId,
    name: campaign.name,
    campaign,
  });
  rememberMeta(meta);
  lastSerialized.set(activeMapId, serializeCampaign(campaign));
  useCampaignStore.setState({ mapRoles: Object.fromEntries(roles) });
}

/** Delete map on cloud then locally (owner only). */
export async function deleteMapOnCloud(mapId: string): Promise<void> {
  await deleteCloudMap(mapId);
  lastSerialized.delete(mapId);
  revisions.delete(mapId);
  roles.delete(mapId);
  ownerEmails.delete(mapId);
  useCampaignStore.getState().deleteMap(mapId);
}

export function getCloudSyncHint(): string | null {
  return syncHint;
}
