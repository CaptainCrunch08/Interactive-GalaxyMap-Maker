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
/** Maps that disappeared from the cloud (deleted or access removed); never re-uploaded. */
let detached = new Set<string>();
let userId: string | null = null;
let syncHint: string | null = null;

function serializeCampaign(campaign: Campaign): string {
  return JSON.stringify(campaign);
}

function setSyncHint(message: string | null) {
  syncHint = message;
  useCampaignStore.setState({ cloudSyncHint: message });
}

export function getCloudUserId(): string | null {
  return userId;
}

/** The signed-in account; also the Play actor identity for turn checks. */
export function setCloudUserId(id: string | null) {
  userId = id?.trim().toLowerCase() || null;
  setPlayActorIdentity(userId);
  useCampaignStore.getState().setCloudUserEmail(userId);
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
  detached.delete(meta.id);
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

/**
 * Copy chosen campaigns from this browser's local workspace into the account.
 * Each copy gets a new id; the local originals are left untouched.
 */
export async function uploadLocalCampaigns(
  campaigns: Campaign[],
): Promise<{ uploaded: number; failed: { name: string; reason: string }[] }> {
  const failed: { name: string; reason: string }[] = [];
  let uploaded = 0;
  for (const campaign of campaigns) {
    try {
      const meta = await createCloudMap({
        id: crypto.randomUUID(),
        name: campaign.name,
        campaign,
      });
      rememberMeta(meta);
      uploaded++;
    } catch (err) {
      failed.push({
        name: campaign.name,
        reason: err instanceof Error ? err.message : "Upload failed",
      });
    }
  }
  if (uploaded > 0) await hydrateMapsFromCloud();
  return { uploaded, failed };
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

function remapLocalMapId(fromId: string, toId: string, campaign: Campaign) {
  const s = useCampaignStore.getState();
  const maps = { ...s.maps, [toId]: campaign };
  delete maps[fromId];
  const mapOrder = s.mapOrder.map((id) => (id === fromId ? toId : id));
  if (!mapOrder.includes(toId)) mapOrder.unshift(toId);
  lastSerialized.delete(fromId);
  revisions.delete(fromId);
  roles.delete(fromId);
  useCampaignStore.setState({
    maps,
    mapOrder,
    activeMapId: s.activeMapId === fromId ? toId : s.activeMapId,
    campaign: s.activeMapId === fromId ? campaign : s.campaign,
    mapRoles: Object.fromEntries(roles),
    isDirty: false,
  });
}

/** Publish a never-synced map under a fresh id (local ids may collide with legacy rows). */
async function publishUnsyncedMap(mapId: string, campaign: Campaign): Promise<string> {
  const newId = crypto.randomUUID();
  const meta = await createCloudMap({ id: newId, name: campaign.name, campaign });
  rememberMeta(meta);
  lastSerialized.set(newId, serializeCampaign(campaign));
  remapLocalMapId(mapId, newId, campaign);
  return newId;
}

/**
 * Make sure a map exists in the cloud under the current account.
 * Returns the cloud map id to use for share links.
 */
export async function ensureMapOnCloud(mapId: string): Promise<string> {
  const state = useCampaignStore.getState();
  const campaign =
    state.activeMapId === mapId ? state.campaign : state.maps[mapId];
  if (!campaign) {
    throw new Error("No local galaxy loaded to share");
  }
  if (revisions.has(mapId)) return mapId;
  if (detached.has(mapId)) {
    throw new Error("This galaxy is no longer available in the cloud");
  }
  return publishUnsyncedMap(mapId, campaign);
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
    if (!c || detached.has(id)) continue;
    const role = roles.get(id) ?? "owner";
    if (role === "viewer") continue;
    const serialized = serializeCampaign(c);
    if (lastSerialized.get(id) === serialized) continue;
    if (!revisions.has(id)) {
      await publishUnsyncedMap(id, c);
      setSyncHint(null);
      continue;
    }
    try {
      const meta = await putCloudMap(id, {
        name: c.name,
        campaign: c,
        expectedRevision: revisions.get(id)!,
      });
      rememberMeta(meta);
      lastSerialized.set(id, serialized);
      setSyncHint(null);
    } catch (err) {
      if (err instanceof CloudApiError && err.status === 404) {
        detached.add(id);
        setSyncHint(
          `"${c.name}" was deleted or your access was removed. Your copy stays in this browser.`,
        );
        continue;
      }
      if (err instanceof CloudApiError && err.code === "access_revoked") {
        detached.add(id);
        setSyncHint(`Your edit access to "${c.name}" was removed.`);
        continue;
      }
      if (err instanceof CloudApiError && err.status === 409 && err.code === "revision_conflict") {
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
  if (!activeMapId || !revisions.has(activeMapId) || detached.has(activeMapId)) return;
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
  const onVisibility = () => {
    if (document.visibilityState === "hidden") onHide();
    else void pollActiveMapFromCloud();
  };
  window.addEventListener("pagehide", onHide);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibility);
  pollTimer = setInterval(() => {
    void pollActiveMapFromCloud();
  }, POLL_MS);

  return () => {
    syncEnabled = false;
    unsub();
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisibility);
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  };
}

/** Create a map locally, then mirror it to the cloud when signed in. */
export async function createMapOnCloud(options?: {
  kind: "empty" | "generated";
  size?: GalaxySize;
  territoryMode?: TerritoryMode;
}): Promise<void> {
  useCampaignStore.getState().createMap(options);
  if (!syncEnabled) return;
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

/** Delete a map in the cloud (owner only, when signed in), then locally. */
export async function deleteMapOnCloud(mapId: string): Promise<void> {
  if (syncEnabled && revisions.has(mapId) && !detached.has(mapId)) {
    try {
      await deleteCloudMap(mapId);
    } catch (err) {
      if (!(err instanceof CloudApiError) || err.status !== 404) throw err;
    }
  }
  lastSerialized.delete(mapId);
  revisions.delete(mapId);
  roles.delete(mapId);
  detached.delete(mapId);
  useCampaignStore.getState().deleteMap(mapId);
}

export function getCloudSyncHint(): string | null {
  return syncHint;
}
