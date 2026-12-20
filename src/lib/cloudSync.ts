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
import { createDemoCampaign } from "./seed";

const SAVE_DEBOUNCE_MS = 800;
const POLL_MS = 4_000;
const SYNC_KEY_PREFIX = "galaxy-campaign-map:sync:";
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let syncEnabled = false;
let lastSerialized = new Map<string, string>();
let revisions = new Map<string, number>();
let roles = new Map<string, MapRole>();
let userId: string | null = null;
let syncHint: string | null = null;

/**
 * What this browser last synced for each map of the signed-in account, kept
 * next to the account's cached campaigns so a reload can tell unsynced local
 * edits apart from a stale cache. `rev: 0` marks the starter galaxy of a new
 * workspace, which is only published once the user changes it. `pending` is
 * set when the map is edited in this browser and cleared once the cloud has
 * it; the fingerprint alone is not enough because loading a cached campaign
 * can normalize it.
 */
type SyncRecord = { rev: number; hash: string; own: boolean; pending?: boolean };
let records: Record<string, SyncRecord> = {};
let trackingEdits = false;
let applyingSyncState = false;

/** Store writes made by sync itself are not local edits. */
function applySyncState(partial: Partial<ReturnType<typeof useCampaignStore.getState>>) {
  applyingSyncState = true;
  try {
    useCampaignStore.setState(partial);
  } finally {
    applyingSyncState = false;
  }
}

useCampaignStore.subscribe((state, prev) => {
  if (!trackingEdits || applyingSyncState) return;
  if (state.activeMapId !== prev.activeMapId || state.campaign === prev.campaign) return;
  const record = records[state.activeMapId];
  if (record && !record.pending) {
    records[state.activeMapId] = { ...record, pending: true };
    saveRecords();
  }
});

function isEdited(record: SyncRecord | undefined, campaign: Campaign): boolean {
  return Boolean(record?.pending) && fingerprint(serializeCampaign(campaign)) !== record!.hash;
}

function serializeCampaign(campaign: Campaign): string {
  return JSON.stringify(campaign);
}

/** Cheap content fingerprint (FNV-1a); equality check only, not security. */
function fingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${text.length}:${(h >>> 0).toString(36)}`;
}

function loadRecords(id: string | null): Record<string, SyncRecord> {
  if (!id) return {};
  try {
    const raw = localStorage.getItem(SYNC_KEY_PREFIX + id);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, SyncRecord>) : {};
  } catch {
    return {};
  }
}

function saveRecords(): void {
  if (!userId) return;
  try {
    localStorage.setItem(SYNC_KEY_PREFIX + userId, JSON.stringify(records));
  } catch {
    // Storage full: the next sync rewrites the record.
  }
}

/** Remove an account's sync records (when its cache is removed). */
export function removeSyncRecords(id: string): void {
  try {
    localStorage.removeItem(SYNC_KEY_PREFIX + id);
  } catch {
    // ignore
  }
}

function setSyncHint(message: string | null) {
  syncHint = message;
  applySyncState({ cloudSyncHint: message });
}

export function getCloudUserId(): string | null {
  return userId;
}

/** The signed-in account; also the Play actor identity for turn checks. */
export function setCloudUserId(id: string | null) {
  userId = id?.trim().toLowerCase() || null;
  trackingEdits = false;
  records = loadRecords(userId);
  lastSerialized = new Map();
  revisions = new Map();
  roles = new Map();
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
}

/** Record that `serialized` is exactly what the cloud holds at `revision`. */
function markSynced(mapId: string, revision: number, serialized: string) {
  lastSerialized.set(mapId, serialized);
  revisions.set(mapId, revision);
  records[mapId] = {
    rev: revision,
    hash: fingerprint(serialized),
    own: (roles.get(mapId) ?? "owner") === "owner",
  };
  saveRecords();
}

function forgetMap(mapId: string) {
  lastSerialized.delete(mapId);
  revisions.delete(mapId);
  roles.delete(mapId);
  delete records[mapId];
  saveRecords();
}

function currentMaps(): Record<string, Campaign> {
  const s = useCampaignStore.getState();
  return { ...s.maps, [s.activeMapId]: s.campaign };
}

/** A new, unpublished map holding local changes that could not be saved in place. */
function unsyncedCopy(campaign: Campaign): { id: string; campaign: Campaign } {
  return {
    id: crypto.randomUUID(),
    campaign: { ...campaign, name: `${campaign.name} (unsynced copy)`.slice(0, 120) },
  };
}

function addLocalMap(id: string, campaign: Campaign) {
  const s = useCampaignStore.getState();
  applySyncState({
    maps: { ...s.maps, [s.activeMapId]: s.campaign, [id]: campaign },
    mapOrder: s.mapOrder.includes(id) ? s.mapOrder : [...s.mapOrder, id],
  });
}

/** Remove a map from this browser (the workspace always keeps one galaxy). */
function dropLocalMap(mapId: string) {
  forgetMap(mapId);
  const s = useCampaignStore.getState();
  if (!s.maps[mapId] && s.activeMapId !== mapId) return;
  if (s.mapOrder.length <= 1) {
    const id = crypto.randomUUID();
    const starter = createDemoCampaign();
    addLocalMap(id, starter);
    markStarter(id, starter);
  }
  useCampaignStore.getState().deleteMap(mapId);
}

function markStarter(mapId: string, campaign: Campaign) {
  const serialized = serializeCampaign(campaign);
  lastSerialized.set(mapId, serialized);
  records[mapId] = { rev: 0, hash: fingerprint(serialized), own: true };
  saveRecords();
}

export type HydrateResult = {
  metas: CloudMapMeta[];
  empty: boolean;
  /** Names of galaxies whose unsynced local changes were kept as copies. */
  conflicts: string[];
};

/**
 * Merge the account's cloud maps with the campaigns cached in this browser.
 * Cached changes that never reached the cloud are kept: uploaded when the
 * cloud has not moved on, otherwise kept as an "(unsynced copy)" next to the
 * newer cloud version. Maps that left the cloud (deleted, access removed)
 * are dropped from this browser.
 */
export async function hydrateMapsFromCloud(opts?: {
  preferMapId?: string;
  /** The workspace was just created for this account (starter galaxy only). */
  freshWorkspace?: boolean;
}): Promise<HydrateResult> {
  if (opts?.freshWorkspace) {
    for (const [id, campaign] of Object.entries(currentMaps())) markStarter(id, campaign);
  }
  // Track edits from here on, including while the cloud is unreachable.
  trackingEdits = true;
  const metas = await listCloudMaps();
  const state = useCampaignStore.getState();
  const cached = currentMaps();

  const maps: Record<string, Campaign> = {};
  const extraOrder: string[] = [];
  const conflicts: string[] = [];
  const cloudIds = new Set(metas.map((m) => m.id));

  for (const meta of metas) {
    rememberMeta(meta);
    const local = cached[meta.id];
    const record = records[meta.id];
    const editedLocally = local != null && record != null && record.rev > 0 && isEdited(record, local);

    if (editedLocally && meta.revision === record.rev && meta.role !== "viewer") {
      // Unsynced edits on top of the current cloud revision: keep and upload.
      maps[meta.id] = local!;
      revisions.set(meta.id, record.rev);
      lastSerialized.delete(meta.id);
      continue;
    }
    const detail = await getCloudMap(meta.id);
    rememberMeta(detail);
    maps[meta.id] = detail.campaign;
    markSynced(meta.id, detail.revision, serializeCampaign(detail.campaign));
    if (editedLocally && meta.role !== "viewer") {
      const copy = unsyncedCopy(local!);
      maps[copy.id] = copy.campaign;
      extraOrder.push(copy.id);
      conflicts.push(local!.name);
    }
  }

  for (const [id, campaign] of Object.entries(cached)) {
    if (cloudIds.has(id)) continue;
    const record = records[id];
    const serialized = serializeCampaign(campaign);
    const edited = isEdited(record, campaign);
    if (!record) {
      // Created in this account's workspace but never published: keep (and publish).
      maps[id] = campaign;
    } else if (record.rev === 0) {
      // Starter galaxy: keep while it is the whole workspace or once edited.
      if (edited || metas.length === 0) {
        maps[id] = campaign;
        if (!edited) lastSerialized.set(id, serialized);
      } else {
        forgetMap(id);
      }
    } else {
      // Synced before, now gone from the cloud. Keep own unsynced edits as a copy;
      // never keep another owner's galaxy after access ends.
      forgetMap(id);
      if (edited && record.own) {
        const copy = unsyncedCopy(campaign);
        maps[copy.id] = copy.campaign;
        extraOrder.push(copy.id);
        conflicts.push(campaign.name);
      }
    }
  }

  if (Object.keys(maps).length === 0) {
    const id = crypto.randomUUID();
    maps[id] = createDemoCampaign();
    markStarter(id, maps[id]);
  }

  const order = [
    ...state.mapOrder.filter((id) => maps[id]),
    ...metas.map((m) => m.id).filter((id) => !state.mapOrder.includes(id)),
    ...Object.keys(maps).filter((id) => !state.mapOrder.includes(id) && !cloudIds.has(id) && !extraOrder.includes(id)),
    ...extraOrder,
  ];
  const preferred = opts?.preferMapId;
  const mapOrder =
    preferred && maps[preferred] ? [preferred, ...order.filter((id) => id !== preferred)] : order;
  const activeMapId =
    preferred && maps[preferred]
      ? preferred
      : maps[state.activeMapId]
        ? state.activeMapId
        : mapOrder[0]!;
  applySyncState({
    maps,
    mapOrder,
    activeMapId,
    campaign: maps[activeMapId]!,
    isDirty: false,
    mapRoles: Object.fromEntries(roles),
  });
  saveRecords();

  return { metas, empty: metas.length === 0, conflicts };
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
  markSynced(mapId, detail.revision, serializeCampaign(detail.campaign));
  const state = useCampaignStore.getState();
  const maps = { ...state.maps, [mapId]: detail.campaign };
  const mapOrder = state.mapOrder.includes(mapId)
    ? state.mapOrder
    : [mapId, ...state.mapOrder];
  applySyncState({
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
  markSynced(mapId, detail.revision, serializeCampaign(detail.campaign));
  const state = useCampaignStore.getState();
  const maps = { ...state.maps, [mapId]: detail.campaign };
  applySyncState({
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
  forgetMap(fromId);
  applySyncState({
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
  markSynced(newId, meta.revision, serializeCampaign(campaign));
  remapLocalMapId(mapId, newId, campaign);
  return newId;
}

/**
 * Make sure a map exists in the cloud under the current account.
 * Returns the cloud map id to use for share links.
 */
export async function ensureMapOnCloud(mapId: string): Promise<string> {
  const campaign = currentMaps()[mapId];
  if (!campaign) {
    throw new Error("No local galaxy loaded to share");
  }
  if (revisions.has(mapId)) return mapId;
  return publishUnsyncedMap(mapId, campaign);
}

/** The map is gone from the cloud or this account lost access to it. */
function handleMapGone(mapId: string, campaign: Campaign, edited: boolean) {
  const role = roles.get(mapId);
  const own = role ? role === "owner" : (records[mapId]?.own ?? false);
  dropLocalMap(mapId);
  if (own && edited) {
    const copy = unsyncedCopy(campaign);
    addLocalMap(copy.id, copy.campaign);
    setSyncHint(`"${campaign.name}" was deleted elsewhere. Your changes were kept as a copy.`);
  } else {
    setSyncHint(`"${campaign.name}" is no longer shared with you and was removed from this browser.`);
  }
}

async function flushDirtyMaps(): Promise<void> {
  if (!syncEnabled) return;
  const nextMaps = currentMaps();
  const { mapOrder } = useCampaignStore.getState();

  for (const id of mapOrder) {
    const c = nextMaps[id];
    if (!c) continue;
    const role = roles.get(id) ?? "owner";
    if (role === "viewer") continue;
    const serialized = serializeCampaign(c);
    if (lastSerialized.get(id) === serialized) {
      const record = records[id];
      if (record?.pending) {
        records[id] = { ...record, pending: false };
        saveRecords();
      }
      continue;
    }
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
      markSynced(id, meta.revision, serialized);
      setSyncHint(null);
    } catch (err) {
      if (err instanceof CloudApiError && (err.status === 404 || err.code === "access_revoked")) {
        handleMapGone(id, c, true);
        continue;
      }
      if (err instanceof CloudApiError && err.status === 409 && err.code === "revision_conflict") {
        const copy = unsyncedCopy(c);
        addLocalMap(copy.id, copy.campaign);
        await reloadMapFromCloud(id);
        setSyncHint(
          `"${c.name}" changed on another device. Loaded the newer version; your changes were kept as "${copy.campaign.name}".`,
        );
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
  applySyncState({ mapRoles: Object.fromEntries(roles) });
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

/** Pull the active map if the server revision moved ahead (multi-device play). */
export async function pollActiveMapFromCloud(): Promise<void> {
  if (!syncEnabled) return;
  const { activeMapId, campaign } = useCampaignStore.getState();
  if (!activeMapId || !revisions.has(activeMapId)) return;
  try {
    const detail = await getCloudMap(activeMapId);
    const localRev = revisions.get(activeMapId) ?? 1;
    if (detail.revision <= localRev) {
      rememberMeta({ ...detail, revision: localRev });
      return;
    }
    const current = useCampaignStore.getState();
    if (current.activeMapId !== activeMapId) return;
    if (lastSerialized.get(activeMapId) !== serializeCampaign(current.campaign)) {
      // Local edits are pending; the next save reports the conflict and keeps a copy.
      return;
    }
    rememberMeta(detail);
    markSynced(activeMapId, detail.revision, serializeCampaign(detail.campaign));
    applySyncState({
      maps: { ...current.maps, [activeMapId]: detail.campaign },
      campaign: detail.campaign,
      isDirty: false,
      mapRoles: Object.fromEntries(roles),
      cloudSyncHint: "Synced from another device",
    });
  } catch (err) {
    if (err instanceof CloudApiError && err.status === 404) {
      handleMapGone(activeMapId, campaign, lastSerialized.get(activeMapId) !== serializeCampaign(campaign));
      return;
    }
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
  markSynced(activeMapId, meta.revision, serializeCampaign(campaign));
  applySyncState({ mapRoles: Object.fromEntries(roles) });
}

/** Delete a map in the cloud (owner only, when signed in), then locally. */
export async function deleteMapOnCloud(mapId: string): Promise<void> {
  if (syncEnabled && revisions.has(mapId)) {
    try {
      await deleteCloudMap(mapId);
    } catch (err) {
      if (!(err instanceof CloudApiError) || err.status !== 404) throw err;
    }
  }
  forgetMap(mapId);
  useCampaignStore.getState().deleteMap(mapId);
}

export function getCloudSyncHint(): string | null {
  return syncHint;
}
