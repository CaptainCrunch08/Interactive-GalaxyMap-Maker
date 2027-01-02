import type { Campaign, TerritoryMode } from "../types/campaign";
import type { GalaxySize } from "./generateGalaxy";
import {
  CloudApiError,
  createCloudMap,
  deleteCloudMap,
  getCloudMap,
  getCloudMapIfChanged,
  getCloudMapLive,
  listCloudMaps,
  type CloudMapLive,
  type CloudMapMembersResponse,
  postPlayAction,
  putCloudMap,
  type CloudMapMeta,
  type MapRole,
  canRunCampaign,
} from "./cloudMapsApi";
import { useCampaignStore, type CampaignState } from "../store/useCampaignStore";
import { playersMayControlUnassigned, setPlayActorMayControlUnassigned } from "./play";
import { normalizeCampaignPlay } from "../types/campaign";
import { createDemoCampaign } from "./seed";
import type { ProjectConfig } from "./projectConfig";
import {
  PLAY_ACTION_LABELS,
  PLAY_ACTION_TYPES,
  parsePlayAction,
  type PlayAction,
  type PlayActionType,
} from "./playActions";

const SAVE_DEBOUNCE_MS = 1_200;
/** Poll interval while the tab is visible. Hidden tabs do not poll. */
const POLL_ACTIVE_MS = 2_000;
const IDLE_AFTER_MS = 2 * 60_000;
/** Network retry backoff (saves and polls). */
const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 60_000;
const SYNC_KEY_PREFIX = "galaxy-campaign-map:sync:";
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let syncEnabled = false;
let lastSerialized = new Map<string, string>();
let revisions = new Map<string, number>();
let roles = new Map<string, MapRole>();
let playerIds = new Map<string, string>();
let userId: string | null = null;
let actorId: string | null = null;
let syncHint: string | null = null;

/** In-flight flush; later requests wait for it and then run once more. */
let flushing: Promise<void> | null = null;
let flushAgain = false;
let saveFailures = 0;
let pollFailures = 0;
let lastActivity = Date.now();
const liveEtags = new Map<string, string>();
/** Maps whose play state was applied and still need the full campaign. */
const catchUpMaps = new Set<string>();
const liveListeners = new Set<(mapId: string, live: CloudMapMembersResponse) => void>();

export function subscribeMapLive(
  listener: (mapId: string, live: CloudMapMembersResponse) => void,
): () => void {
  liveListeners.add(listener);
  return () => liveListeners.delete(listener);
}

function publishLive(mapId: string, live: CloudMapLive) {
  const members: CloudMapMembersResponse = {
    you: live.you,
    role: live.role,
    owner: live.owner,
    members: live.members,
    ...(live.blocked ? { blocked: live.blocked } : {}),
  };
  for (const listener of liveListeners) listener(mapId, members);
}

/**
 * One id per save attempt, reused while retrying the same content against the
 * same revision, so the server can recognise a retry whose first attempt
 * committed. Publishing a never-synced map likewise reuses its chosen cloud id.
 */
const pendingSaves = new Map<string, { serialized: string; revision: number; saveId: string }>();
const pendingPublishIds = new Map<string, string>();

export type SyncStatus = "local" | "saved" | "saving" | "offline" | "reconnecting" | "conflict" | "error";
let status: SyncStatus = "local";
const statusListeners = new Set<() => void>();

function setStatus(next: SyncStatus) {
  if (status === next) return;
  status = next;
  for (const listener of statusListeners) listener();
}

export function getSyncStatus(): SyncStatus {
  return status;
}

export function subscribeSyncStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/**
 * What this browser last synced for each map of the signed-in account, kept
 * next to the account's cached campaigns so a reload can tell unsynced local
 * edits apart from a stale cache. `rev: 0` marks the starter galaxy of a new
 * workspace, which is only published once the user changes it. `pending` is
 * set when the map is edited in this browser and cleared once the cloud has
 * it; the fingerprint alone is not enough because loading a cached campaign
 * can normalize it. `localOnly` maps (kept copies of other owners' galaxies)
 * are never uploaded automatically.
 */
type SyncRecord = { rev: number; hash: string; own: boolean; pending?: boolean; localOnly?: boolean };
let records: Record<string, SyncRecord> = {};

/**
 * Players' gameplay actions waiting for the server, in order. `base` is the
 * revision the first one was taken against; each success moves it forward.
 * Kept in this browser so closing the tab does not lose a move.
 */
type ActionQueue = {
  base: number;
  items: { actionId: string; action: PlayAction }[];
  /** Set after a revision conflict: actions stay queued until the player retries or discards. */
  held?: { revision: number; reason: string };
};
const ACTIONS_KEY_PREFIX = "galaxy-campaign-map:actions:";
let actionQueues: Record<string, ActionQueue> = {};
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
  if (state.activeMapId !== prev.activeMapId || state.campaign !== prev.campaign) updateActor();
  if (!trackingEdits || applyingSyncState) return;
  if (state.activeMapId !== prev.activeMapId || state.campaign === prev.campaign) return;
  const record = records[state.activeMapId];
  if (record && !record.pending) {
    records[state.activeMapId] = { ...record, pending: true };
    saveRecords();
  }
});

/** Seats and turns use the campaign-specific player id of the active map. */
function updateActor() {
  const state = useCampaignStore.getState();
  const { activeMapId } = state;
  const next = userId ? (playerIds.get(activeMapId) ?? null) : null;
  const role = roles.get(activeMapId);
  const play = normalizeCampaignPlay(state.campaign.play);
  const mayUnassigned =
    !userId ||
    canRunCampaign(role) ||
    (role === "player" && playersMayControlUnassigned(play));
  setPlayActorMayControlUnassigned(mayUnassigned);
  if (next === actorId) return;
  actorId = next;
  state.setCloudUserEmail(next);
}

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
    reportStorageQuota();
  }
}

function loadActionQueues(id: string | null): Record<string, ActionQueue> {
  if (!id) return {};
  try {
    const raw = localStorage.getItem(ACTIONS_KEY_PREFIX + id);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, ActionQueue>) : {};
  } catch {
    return {};
  }
}

function saveActionQueues(): void {
  if (!userId) return;
  try {
    const live = Object.fromEntries(Object.entries(actionQueues).filter(([, q]) => q.items.length > 0));
    if (Object.keys(live).length > 0) {
      localStorage.setItem(ACTIONS_KEY_PREFIX + userId, JSON.stringify(live));
    } else {
      localStorage.removeItem(ACTIONS_KEY_PREFIX + userId);
    }
  } catch {
    reportStorageQuota();
  }
}

function reportStorageQuota() {
  setSyncHint(
    "This browser's storage is full. Unsaved work is kept in memory; download the galaxy to keep a copy.",
  );
}

/** Remove an account's sync records (when its cache is removed). */
export function removeSyncRecords(id: string): void {
  try {
    localStorage.removeItem(SYNC_KEY_PREFIX + id);
    localStorage.removeItem(ACTIONS_KEY_PREFIX + id);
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

/** The signed-in account (sync records); play identity follows the active map. */
export function setCloudUserId(id: string | null) {
  userId = id?.trim().toLowerCase() || null;
  trackingEdits = false;
  records = loadRecords(userId);
  actionQueues = loadActionQueues(userId);
  lastSerialized = new Map();
  revisions = new Map();
  roles = new Map();
  playerIds = new Map();
  liveEtags.clear();
  catchUpMaps.clear();
  pendingSaves.clear();
  pendingPublishIds.clear();
  saveFailures = 0;
  pollFailures = 0;
  actorId = null;
  useCampaignStore.getState().setCloudUserEmail(null);
  setStatus(userId ? "saved" : "local");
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
  if (meta.playerId) playerIds.set(meta.id, meta.playerId);
  updateActor();
}

/** Record that `serialized` is exactly what the cloud holds at `revision`. */
function markSynced(mapId: string, revision: number, serialized: string) {
  lastSerialized.set(mapId, serialized);
  revisions.set(mapId, revision);
  pendingSaves.delete(mapId);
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
  playerIds.delete(mapId);
  liveEtags.delete(mapId);
  catchUpMaps.delete(mapId);
  pendingSaves.delete(mapId);
  delete records[mapId];
  saveRecords();
  if (actionQueues[mapId]) {
    delete actionQueues[mapId];
    saveActionQueues();
  }
}

function currentMaps(): Record<string, Campaign> {
  const s = useCampaignStore.getState();
  return { ...s.maps, [s.activeMapId]: s.campaign };
}

/**
 * A new map holding local changes that could not be saved in place. Copies
 * of another owner's galaxy stay in this browser: uploading them would put
 * that owner's campaign into this account without their say.
 */
function unsyncedCopy(campaign: Campaign, own: boolean): { id: string; campaign: Campaign } {
  const id = crypto.randomUUID();
  if (!own) {
    records[id] = { rev: -1, hash: "", own: false, localOnly: true };
    saveRecords();
  }
  return {
    id,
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
    // Players' changes live in the action queue, never in a whole-campaign upload.
    const uploads = meta.role === "owner" || meta.role === "gm";
    const editedLocally =
      uploads && local != null && record != null && record.rev > 0 && isEdited(record, local);

    if (editedLocally && meta.revision === record.rev) {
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
    if (editedLocally) {
      const copy = unsyncedCopy(local!, meta.role === "owner");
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
    if (!record || record.localOnly) {
      // Never published (kept and published) or a local-only copy (kept).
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
        const copy = unsyncedCopy(campaign, true);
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
  updateActor();
  setStatus("saved");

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
  updateActor();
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

export async function reloadMapFromCloud(mapId: string): Promise<void> {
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

/**
 * Publish a never-synced map under a fresh id (local ids may collide with
 * legacy rows). The id is kept across retries: the server treats a repeated
 * create of the same id by the same owner as the original.
 */
async function publishUnsyncedMap(mapId: string, campaign: Campaign): Promise<string> {
  const newId = pendingPublishIds.get(mapId) ?? crypto.randomUUID();
  pendingPublishIds.set(mapId, newId);
  const meta = await createCloudMap({ id: newId, name: campaign.name, campaign });
  pendingPublishIds.delete(mapId);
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
    const copy = unsyncedCopy(campaign, true);
    addLocalMap(copy.id, copy.campaign);
    setSyncHint(`"${campaign.name}" was deleted elsewhere. Your changes were kept as a copy.`);
  } else {
    setSyncHint(`"${campaign.name}" is no longer shared with you and was removed from this browser.`);
  }
}

/** Worth retrying later: no response, server trouble, or rate limiting. */
function isTransient(err: unknown): boolean {
  if (err instanceof CloudApiError) {
    return err.status >= 500 || err.status === 429 || err.code === "save_uncertain";
  }
  return err instanceof TypeError || (err instanceof DOMException && err.name !== "AbortError");
}

function backoff(failures: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.max(0, failures - 1));
}

function saveIdFor(mapId: string, serialized: string, revision: number): string {
  const pending = pendingSaves.get(mapId);
  if (pending && pending.serialized === serialized && pending.revision === revision) {
    return pending.saveId;
  }
  const saveId = crypto.randomUUID();
  pendingSaves.set(mapId, { serialized, revision, saveId });
  return saveId;
}

/** Saves one map. Returns false when it is waiting on a conflict or turn. */
async function saveMap(id: string, c: Campaign, serialized: string): Promise<boolean> {
  if (!revisions.has(id)) {
    await publishUnsyncedMap(id, c);
    return true;
  }
  const expectedRevision = revisions.get(id)!;
  try {
    const meta = await putCloudMap(id, {
      name: c.name,
      campaign: c,
      expectedRevision,
      saveId: saveIdFor(id, serialized, expectedRevision),
    });
    rememberMeta(meta);
    markSynced(id, meta.revision, serialized);
    return true;
  } catch (err) {
    if (err instanceof CloudApiError && (err.status === 404 || err.code === "access_revoked")) {
      handleMapGone(id, c, true);
      return true;
    }
    if (err instanceof CloudApiError && err.status === 409 && err.code === "revision_conflict") {
      const copy = unsyncedCopy(c, roles.get(id) === "owner");
      addLocalMap(copy.id, copy.campaign);
      await reloadMapFromCloud(id);
      setSyncHint(
        `"${c.name}" changed on another device. Loaded the newer version; your changes were kept as "${copy.campaign.name}".`,
      );
      setStatus("conflict");
      return false;
    }
    if (err instanceof CloudApiError && err.code === "not_your_turn") {
      setSyncHint(err.message);
      await reloadMapFromCloud(id);
      return false;
    }
    if (err instanceof CloudApiError && err.code === "viewer_readonly") {
      roles.set(id, "viewer");
      setSyncHint("Spectator access: edits are not saved");
      return false;
    }
    throw err;
  }
}

/** Replace a map's local campaign with the server's result. */
function applyServerCampaign(mapId: string, revision: number, campaign: Campaign) {
  markSynced(mapId, revision, serializeCampaign(campaign));
  const s = useCampaignStore.getState();
  applySyncState({
    maps: { ...s.maps, [mapId]: campaign },
    campaign: s.activeMapId === mapId ? campaign : s.campaign,
    isDirty: s.activeMapId === mapId ? false : s.isDirty,
  });
}

function actionRejectionHint(err: CloudApiError, action: PlayAction, dropped: number): string {
  const what = PLAY_ACTION_LABELS[action.type];
  const more = dropped > 1 ? ` and ${dropped - 1} later action${dropped > 2 ? "s" : ""}` : "";
  const verb = dropped > 1 ? "were" : "was";
  return `Your ${what}${more} ${verb} not applied: ${err.message}. The latest version is loaded.`;
}

function conflictHoldHint(action: PlayAction, count: number): string {
  const what = PLAY_ACTION_LABELS[action.type];
  const more = count > 1 ? ` and ${count - 1} later action${count > 2 ? "s" : ""}` : "";
  return `Your ${what}${more} ${count > 1 ? "were" : "was"} not applied because the campaign changed first. The latest version is loaded. Retry or discard the held actions.`;
}

export function heldPlayActions(mapId: string): { count: number; reason: string } | null {
  const queue = actionQueues[mapId];
  if (!queue?.held || queue.items.length === 0) return null;
  return { count: queue.items.length, reason: queue.held.reason };
}

export async function retryHeldPlayActions(mapId: string): Promise<void> {
  const queue = actionQueues[mapId];
  if (!queue?.held) return;
  queue.base = revisions.get(mapId) ?? queue.held.revision;
  delete queue.held;
  saveActionQueues();
  setSyncHint(null);
  await flushDirtyMaps();
}

export function discardHeldPlayActions(mapId: string): void {
  const queue = actionQueues[mapId];
  if (!queue?.held) return;
  delete actionQueues[mapId];
  saveActionQueues();
  setSyncHint("Held actions were discarded. The latest campaign is loaded.");
}

/**
 * Send a map's queued gameplay actions in order. Each keeps its id across
 * retries. A rejection drops it and everything queued after it (they were
 * planned on top of it), reloads the server's campaign and says why.
 * Returns false when actions were rejected.
 */
async function sendQueuedActions(mapId: string): Promise<boolean> {
  const queue = actionQueues[mapId];
  if (!queue || queue.items.length === 0) return true;
  if (queue.held) {
    setStatus("conflict");
    setSyncHint(queue.held.reason);
    return false;
  }
  setStatus("saving");
  while (queue.items.length > 0) {
    const next = queue.items[0]!;
    try {
      const reply = await postPlayAction(mapId, {
        actionId: next.actionId,
        baseRevision: queue.base,
        action: next.action,
      });
      queue.items.shift();
      queue.base = reply.revision;
      saveActionQueues();
      if (queue.items.length > 0) continue;
      if (reply.campaign) applyServerCampaign(mapId, reply.revision, reply.campaign);
      else await reloadMapFromCloud(mapId);
    } catch (err) {
      if (!(err instanceof CloudApiError) || isTransient(err)) throw err;
      if (err.status === 404 || err.code === "access_revoked") {
        handleMapGone(mapId, currentMaps()[mapId] ?? createDemoCampaign(), false);
        return true;
      }
      if (err.status === 409 || err.code === "revision_conflict") {
        await reloadMapFromCloud(mapId);
        const reason = conflictHoldHint(next.action, queue.items.length);
        queue.held = { revision: revisions.get(mapId) ?? queue.base, reason };
        saveActionQueues();
        setSyncHint(reason);
        setStatus("conflict");
        return false;
      }
      const dropped = queue.items.splice(0);
      saveActionQueues();
      if (err.code === "viewer_readonly") roles.set(mapId, "viewer");
      await reloadMapFromCloud(mapId);
      setSyncHint(actionRejectionHint(err, next.action, dropped.length));
      setStatus("saved");
      return false;
    }
  }
  return true;
}

async function flushOnce(): Promise<void> {
  const nextMaps = currentMaps();
  const { mapOrder } = useCampaignStore.getState();
  let settled = true;
  for (const id of mapOrder) {
    const c = nextMaps[id];
    if (!c) continue;
    if (actionQueues[id]?.items.length && revisions.has(id)) {
      if (!(await sendQueuedActions(id))) settled = false;
    }
    const role = roles.get(id) ?? "owner";
    if (role === "viewer" || role === "player" || records[id]?.localOnly) continue;
    // Play was applied from the live poll; wait for the full campaign before saving.
    if (catchUpMaps.has(id)) continue;
    const serialized = serializeCampaign(c);
    if (lastSerialized.get(id) === serialized) {
      const record = records[id];
      if (record?.pending) {
        records[id] = { ...record, pending: false };
        saveRecords();
      }
      continue;
    }
    setStatus("saving");
    if (!(await saveMap(id, c, serialized))) settled = false;
  }
  applySyncState({ mapRoles: Object.fromEntries(roles) });
  // A conflict stays visible until the next real save.
  if (settled && status !== "conflict") setStatus("saved");
  if (saveFailures > 0) setSyncHint(null);
  saveFailures = 0;
}

async function flushDirtyMaps(): Promise<void> {
  if (!syncEnabled) return;
  if (flushing) {
    flushAgain = true;
    return flushing;
  }
  flushing = (async () => {
    try {
      do {
        flushAgain = false;
        await flushOnce();
      } while (flushAgain && syncEnabled);
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

function retrySaveLater(err: unknown) {
  saveFailures += 1;
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  setStatus(offline ? "offline" : "reconnecting");
  const delay = backoff(saveFailures);
  setSyncHint(
    offline
      ? "Offline: changes are kept in this browser and will upload when you reconnect"
      : `Cloud save failed; retrying in ${Math.round(delay / 1000)}s. Your changes are kept in this browser.`,
  );
  console.warn("[cloudSync] save failed", err);
  scheduleCloudSave(delay);
}

export function scheduleCloudSave(delay = SAVE_DEBOUNCE_MS): void {
  if (!syncEnabled) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flushDirtyMaps().catch((err) => {
      if (isTransient(err)) {
        retrySaveLater(err);
        return;
      }
      console.warn("[cloudSync] save failed", err);
      setStatus("error");
      setSyncHint(err instanceof Error ? err.message : "Cloud save failed");
    });
  }, delay);
}

/** Pull the active map if the server revision moved ahead (multi-device play). */
export async function pollActiveMapFromCloud(): Promise<void> {
  if (!syncEnabled) return;
  const { activeMapId, campaign } = useCampaignStore.getState();
  if (!activeMapId || !revisions.has(activeMapId)) return;
  const localRev = revisions.get(activeMapId) ?? 1;
  try {
    const live = await getCloudMapLive(activeMapId, liveEtags.get(activeMapId));
    if (pollFailures > 0) {
      pollFailures = 0;
      if (status === "offline" || status === "reconnecting") {
        setStatus("saved");
        setSyncHint(null);
        scheduleCloudSave(0);
      }
    }
    if (live) {
      liveEtags.set(activeMapId, live.etag);
      roles.set(activeMapId, live.role);
      if (live.playerId) playerIds.set(activeMapId, live.playerId);
      updateActor();
      publishLive(activeMapId, live);
      applySyncState({ mapRoles: Object.fromEntries(roles) });
    }

    const remoteRev = live?.revision ?? localRev;
    const current = useCampaignStore.getState();
    if (current.activeMapId !== activeMapId) return;
    const busy =
      Boolean(actionQueues[activeMapId]?.items.length) ||
      ((roles.get(activeMapId) ?? "owner") !== "player" &&
        (roles.get(activeMapId) ?? "owner") !== "viewer" &&
        lastSerialized.get(activeMapId) !== serializeCampaign(current.campaign) &&
        !catchUpMaps.has(activeMapId));
    if (busy) return;

    if (live?.play !== undefined && remoteRev > localRev) {
      const play = normalizeCampaignPlay(live.play ?? undefined);
      const nextCampaign = { ...current.campaign, play };
      catchUpMaps.add(activeMapId);
      applySyncState({
        maps: { ...current.maps, [activeMapId]: nextCampaign },
        campaign: nextCampaign,
        mapRoles: Object.fromEntries(roles),
      });
    }

    if (remoteRev <= localRev && !catchUpMaps.has(activeMapId)) return;

    const detail = await getCloudMapIfChanged(activeMapId, {
      revision: localRev,
      role: roles.get(activeMapId) ?? "owner",
    });
    if (!detail) {
      if (catchUpMaps.has(activeMapId) && remoteRev <= localRev) catchUpMaps.delete(activeMapId);
      return;
    }
    if (detail.revision <= localRev) {
      rememberMeta({ ...detail, revision: localRev });
      applySyncState({ mapRoles: Object.fromEntries(roles) });
      return;
    }
    const latest = useCampaignStore.getState();
    if (latest.activeMapId !== activeMapId) return;
    rememberMeta(detail);
    markSynced(activeMapId, detail.revision, serializeCampaign(detail.campaign));
    catchUpMaps.delete(activeMapId);
    applySyncState({
      maps: { ...latest.maps, [activeMapId]: detail.campaign },
      campaign: detail.campaign,
      isDirty: false,
      mapRoles: Object.fromEntries(roles),
      cloudSyncHint:
        latest.cloudSyncHint === "Synced from another device"
          ? latest.cloudSyncHint
          : "Synced from another device",
    });
  } catch (err) {
    if (err instanceof CloudApiError && err.status === 404) {
      handleMapGone(activeMapId, campaign, lastSerialized.get(activeMapId) !== serializeCampaign(campaign));
      return;
    }
    if (isTransient(err)) {
      pollFailures += 1;
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      setStatus(offline ? "offline" : "reconnecting");
      if (err instanceof CloudApiError && err.status === 429) {
        setSyncHint("Too many campaign reads. Retrying shortly.");
      }
    }
    console.warn("[cloudSync] poll failed", err);
  }
}

/** Next poll delay: a visible tab stays quick so the other account sees seats and turns. */
export function nextPollDelay(now: number, lastInput: number, failures: number): number {
  if (failures > 0) return backoff(failures);
  void now;
  void lastInput;
  return POLL_ACTIVE_MS;
}

function schedulePoll(delay: number) {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  if (!syncEnabled || document.visibilityState === "hidden") return;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    void pollActiveMapFromCloud().finally(() => {
      schedulePoll(nextPollDelay(Date.now(), lastActivity, pollFailures));
    });
  }, delay);
}

export function enableCloudSync(): () => void {
  syncEnabled = true;
  lastActivity = Date.now();
  const unsub = useCampaignStore.subscribe(() => {
    scheduleCloudSave();
  });
  // Catch dirty state from before subscribe (e.g. join roster write).
  scheduleCloudSave();
  const pollSoon = () => schedulePoll(0);
  const onActivity = () => {
    const wasIdle = Date.now() - lastActivity >= IDLE_AFTER_MS;
    lastActivity = Date.now();
    if (wasIdle) pollSoon();
  };
  const onHide = () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    void flushDirtyMaps().catch(() => undefined);
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") {
      onHide();
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = null;
    } else {
      lastActivity = Date.now();
      pollSoon();
    }
  };
  const onOnline = () => {
    pollFailures = 0;
    saveFailures = 0;
    setStatus("reconnecting");
    scheduleCloudSave(0);
    pollSoon();
  };
  const onOffline = () => setStatus("offline");
  const activityEvents = ["pointerdown", "keydown", "wheel"] as const;
  for (const e of activityEvents) window.addEventListener(e, onActivity, { passive: true });
  window.addEventListener("pagehide", onHide);
  window.addEventListener("focus", onActivity);
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  document.addEventListener("visibilitychange", onVisibility);
  schedulePoll(POLL_ACTIVE_MS);

  return () => {
    syncEnabled = false;
    unsub();
    for (const e of activityEvents) window.removeEventListener(e, onActivity);
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("focus", onActivity);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
    document.removeEventListener("visibilitychange", onVisibility);
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    setStatus("local");
  };
}

/** Create a map locally, then mirror it to the cloud when signed in. */
export async function createMapOnCloud(options?: {
  kind: "empty" | "generated";
  size?: GalaxySize;
  territoryMode?: TerritoryMode;
  name?: string;
  project?: ProjectConfig;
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

/** Drop a shared map from this browser after leaving it (no copy is kept). */
export function forgetLeftMap(mapId: string): void {
  dropLocalMap(mapId);
}

export function getCloudSyncHint(): string | null {
  return syncHint;
}

/*
 * On a campaign where you are a Player, gameplay store actions still run
 * locally for instant feedback and are queued for the server, which applies
 * them with the same rules. Other campaign edits are reserved to the Owner
 * and Game Masters; Spectators only watch.
 */

type ActionMode = "direct" | "player" | "viewer";

/** Store actions that edit the campaign outside of gameplay. */
const ADMIN_ACTIONS = [
  "setCampaignName", "setTerritoryMode", "openGalaxyEditor", "addHyperlane", "removeHyperlane",
  "resetHyperlanesToAuto", "addSystem", "massGenerateSystemsInRect", "updateSystem", "moveSystem",
  "deleteSystem", "deleteSystems", "setSystemOwner", "addPlanet", "updatePlanet", "deletePlanet",
  "linkWarpGates", "unlinkWarpGate", "setCityOwner", "setDistrictOwner", "setStructureOwner",
  "setTileClaims", "clearOpenTileClaims", "setTileTerrain", "replaceTileTerrain", "clearTileTerrain",
  "addCityAtTile", "addStructureAtTile", "removeSurfaceAtTile", "regenerateSettlements",
  "shufflePlanetSurface", "addStructure", "updateStructure", "deleteStructure", "addCity",
  "updateCity", "deleteCity", "addDistrict", "updateDistrict", "deleteDistrict", "addSymbol",
  "updateSymbol", "deleteSymbol", "assignFactionSymbol", "unassignFactionSymbol",
  "setFactionPrimarySymbol", "addArmy", "addArmiesToCitiesAndBastions", "deleteArmy",
  "addFleet", "deleteFleet", "addShip", "updateShip", "deleteShip",
  "spawnArmyOntoEscort", "captureTimelineFrame", "clearTimelineFrames",
  "addFaction", "updateFaction", "deleteFaction",
  "addBattle", "updateBattle", "deleteBattle",
  "deleteBattleLogEntry", "startPlayCampaign",
  "stopPlayCampaign", "syncPlayerRoster", "setPlayerEmailForFaction", "setFactionCoPlayers",
  "setUnassignedFactionControl",
] as const satisfies readonly (keyof CampaignState)[];

const BLOCKED_HINTS: Record<Exclude<ActionMode, "direct">, string> = {
  player: "Only the Owner or a Game Master can edit the campaign",
  viewer: "Spectators can watch but not change the campaign",
};

/** How store actions on `mapId` are handled for this browser's account. */
export function actionModeFor(mapId: string): ActionMode {
  if (!userId || !revisions.has(mapId)) return "direct";
  const role = roles.get(mapId);
  return role === "player" ? "player" : role === "viewer" ? "viewer" : "direct";
}

function enqueuePlayAction(mapId: string, action: PlayAction) {
  const queue = actionQueues[mapId] ?? { base: revisions.get(mapId) ?? 1, items: [] };
  if (queue.items.length === 0) queue.base = revisions.get(mapId) ?? queue.base;
  queue.items.push({ actionId: crypto.randomUUID(), action });
  actionQueues[mapId] = queue;
  saveActionQueues();
  scheduleCloudSave(0);
}

export function pendingPlayActionCount(mapId: string): number {
  return actionQueues[mapId]?.items.length ?? 0;
}

const UNIT_CUSTOM_KEYS = new Set(["name", "notes", "symbolId"]);

function unitCustomPatch(patch: unknown): Record<string, unknown> | null {
  if (!patch || typeof patch !== "object") return null;
  const entries = Object.entries(patch as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length === 0 || entries.some(([k]) => !UNIT_CUSTOM_KEYS.has(k))) return null;
  return Object.fromEntries(entries);
}

function playActionFor(type: PlayActionType, args: unknown[], state: CampaignState): unknown {
  if (type === "resolveBattle") {
    const p = state.battleResolve;
    return p && { type, args: [p.planetId, p.attackerArmyId, p.defenderArmyId, args[0]] };
  }
  if (type === "resolveSpaceBattle") {
    const p = state.spaceBattleResolve;
    return p && { type, args: [p.attackerFleetId, p.defenderFleetId, args[0]] };
  }
  const trimmed = [...args];
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === undefined) trimmed.pop();
  // Drop undefined object fields the same way JSON would.
  return JSON.parse(JSON.stringify({ type, args: trimmed }));
}

const accepted = (result: unknown) => result !== false && result !== null && result !== 0;

let routingDepth = 0;

function blocked(mode: Exclude<ActionMode, "direct">) {
  useCampaignStore.setState({ playMoveHint: BLOCKED_HINTS[mode] });
  return undefined;
}

function installPlayActionRouting() {
  const state = useCampaignStore.getState() as unknown as Record<string, (...args: unknown[]) => unknown>;
  const patch: Record<string, (...args: unknown[]) => unknown> = {};

  for (const type of PLAY_ACTION_TYPES) {
    if (type === "preparePlanet") continue;
    const original = state[type]!;
    patch[type] = (...args) => {
      const s = useCampaignStore.getState();
      const mapId = s.activeMapId;
      const mode = actionModeFor(mapId);
      if (mode === "direct" || routingDepth > 0) return original(...args);
      if (mode === "viewer") return blocked(mode);
      const parsed = parsePlayAction(playActionFor(type, args, s));
      if (!parsed.ok) {
        useCampaignStore.setState({ playMoveHint: `This ${PLAY_ACTION_LABELS[type]} cannot be sent: ${parsed.error}` });
        return undefined;
      }
      const before = s.campaign;
      routingDepth++;
      let result: unknown;
      try {
        result = original(...args);
      } finally {
        routingDepth--;
      }
      const after = useCampaignStore.getState();
      if (after.activeMapId === mapId && after.campaign !== before && accepted(result)) {
        enqueuePlayAction(mapId, parsed.action);
      }
      return result;
    };
  }

  const wrapPlayerAction = (
    storeName: string,
    toAction: (args: unknown[], state: CampaignState) => unknown,
    run: (original: (...args: unknown[]) => unknown, args: unknown[]) => unknown,
  ) => {
    const original = state[storeName]!;
    patch[storeName] = (...args) => {
      const s = useCampaignStore.getState();
      const mapId = s.activeMapId;
      const mode = actionModeFor(mapId);
      if (mode === "direct" || routingDepth > 0) return original(...args);
      if (mode === "viewer") return blocked(mode);
      if (storeName === "addCharacter") {
        const seed = { ...((args[0] as object) ?? {}) } as { id?: string };
        seed.id ??= crypto.randomUUID();
        args[0] = seed;
      } else if (storeName === "addTimelineEvent") {
        args[0] = (typeof args[0] === "string" && args[0]) || crypto.randomUUID();
      } else if (storeName === "addBattleLogEntry") {
        const seed = { ...((args[1] as object) ?? {}) } as { id?: string };
        seed.id ??= crypto.randomUUID();
        args[1] = seed;
      }
      const parsed = parsePlayAction(toAction(args, s));
      if (!parsed.ok) {
        useCampaignStore.setState({
          playMoveHint: `This change cannot be sent: ${parsed.error}`,
        });
        return undefined;
      }
      const before = s.campaign;
      routingDepth++;
      let result: unknown;
      try {
        result = run(original, args);
      } finally {
        routingDepth--;
      }
      const after = useCampaignStore.getState();
      if (after.activeMapId === mapId && after.campaign !== before && accepted(result ?? true)) {
        enqueuePlayAction(mapId, parsed.action);
      }
      return result;
    };
  };

  wrapPlayerAction(
    "updateFleet",
    (args) => {
      const patch = unitCustomPatch(args[1]);
      return patch ? { type: "renameFleet", args: [args[0], patch] } : { type: "renameFleet", args: [] };
    },
    (original, args) => {
      if (!unitCustomPatch(args[1])) {
        useCampaignStore.setState({ playMoveHint: BLOCKED_HINTS.player });
        return undefined;
      }
      return original(...args);
    },
  );
  wrapPlayerAction(
    "updateArmy",
    (args) => {
      const patch = unitCustomPatch(args[2]);
      return patch
        ? { type: "renameArmy", args: [args[0], args[1], patch] }
        : { type: "renameArmy", args: [] };
    },
    (original, args) => {
      if (!unitCustomPatch(args[2])) {
        useCampaignStore.setState({ playMoveHint: BLOCKED_HINTS.player });
        return undefined;
      }
      return original(...args);
    },
  );
  wrapPlayerAction(
    "addCharacter",
    (args) => ({ type: "addCharacter", args: [args[0] ?? {}] }),
    (original, args) => original(args[0]),
  );
  wrapPlayerAction(
    "updateCharacter",
    (args) => ({ type: "updateCharacter", args }),
    (original, args) => original(...args),
  );
  wrapPlayerAction(
    "deleteCharacter",
    (args) => ({ type: "deleteCharacter", args }),
    (original, args) => original(...args),
  );
  wrapPlayerAction(
    "addTimelineEvent",
    (args) => ({ type: "addTimelineEvent", args: [args[0]] }),
    (original, args) => original(args[0]),
  );
  wrapPlayerAction(
    "updateTimelineEvent",
    (args) => ({ type: "updateTimelineEvent", args }),
    (original, args) => original(...args),
  );
  wrapPlayerAction(
    "deleteTimelineEvent",
    (args) => ({ type: "deleteTimelineEvent", args }),
    (original, args) => original(...args),
  );
  wrapPlayerAction(
    "addBattleLogEntry",
    (args) => ({ type: "addBattleLogEntry", args: [args[0], args[1] ?? {}] }),
    (original, args) => original(args[0], args[1]),
  );
  wrapPlayerAction(
    "updateBattleLogEntry",
    (args) => {
      const patch = args[1] && typeof args[1] === "object" ? args[1] : {};
      const allowed = ["name", "summary", "favorite", "date", "locationLabel", "planetId", "systemId"];
      const narrative = Object.fromEntries(
        Object.entries(patch as Record<string, unknown>).filter(([k, v]) => allowed.includes(k) && v !== undefined),
      );
      return { type: "updateBattleLogEntry", args: [args[0], narrative] };
    },
    (original, args) => original(...args),
  );

  for (const name of ADMIN_ACTIONS) {
    const original = state[name]!;
    patch[name] = (...args) => {
      const mode = actionModeFor(useCampaignStore.getState().activeMapId);
      if (mode === "direct" || routingDepth > 0) return original(...args);
      return blocked(mode);
    };
  }

  // Opening a planet from an older save generates its surface. Spectators and
  // players who cannot write right now must not persist that generation.
  for (const name of ["enterPlanet", "enterStrategic"] as const) {
    const original = state[name]!;
    patch[name] = (...args) => {
      const s = useCampaignStore.getState();
      const planetId = args[0] as string;
      const planet = s.campaign.planets.find((p) => p.id === planetId);
      const unprepared =
        planet && !planet.surfaceReady && planet.type !== "asteroid_belt";
      const mode = actionModeFor(s.activeMapId);
      if (unprepared && mode === "viewer") {
        useCampaignStore.setState({
          playMoveHint: "This planet has not been prepared yet. A spectator cannot open it.",
        });
        return undefined;
      }
      if (unprepared && mode === "player") {
        const play = normalizeCampaignPlay(s.campaign.play);
        const holders = play.activeFactionId
          ? [
              play.playerEmailsByFactionId?.[play.activeFactionId],
              ...(play.coPlayersByFactionId?.[play.activeFactionId] ?? []),
            ].filter(Boolean)
          : [];
        const actor = playerIds.get(s.activeMapId);
        const canWrite =
          play.active &&
          !play.roundBreak &&
          (holders.length === 0
            ? play.unassignedFactionControl === "anyPlayer"
            : Boolean(actor && holders.includes(actor)));
        if (!canWrite) {
          useCampaignStore.setState({
            playMoveHint:
              "This planet has not been prepared yet. Only the player whose turn it is, or the Owner or a Game Master, can open it.",
          });
          return undefined;
        }
      }
      const result = original(...args);
      if (unprepared && mode === "player") {
        enqueuePlayAction(s.activeMapId, { type: "preparePlanet", args: [planetId] });
      }
      return result;
    };
  }

  useCampaignStore.setState(patch as unknown as Partial<CampaignState>);
}

installPlayActionRouting();
