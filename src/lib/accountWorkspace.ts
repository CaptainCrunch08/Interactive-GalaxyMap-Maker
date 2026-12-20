import type { Campaign } from "../types/campaign";
import { createDemoCampaign } from "./seed";
import { useCampaignStore } from "../store/useCampaignStore";

/**
 * Browser storage is split per account: the signed-out ("local") workspace
 * keeps the original key, and each account caches its campaigns under its own
 * key, so one account never loads another's cached data.
 */
const LOCAL_KEY = "galaxy-campaign-map";
/** Store persist version whose map shape this module reads directly. */
const PERSIST_VERSION = 3;

export function accountStorageKey(userId: string): string {
  return `${LOCAL_KEY}:account:${userId}`;
}

function flushPendingWrites(): void {
  const storage = useCampaignStore.persist.getOptions().storage as
    | { flush?: () => void }
    | undefined;
  storage?.flush?.();
}

/**
 * Point the store at this account's cache, loading it (or a starter workspace).
 * Returns true when the workspace was newly created.
 */
export async function enterAccountWorkspace(userId: string): Promise<boolean> {
  const persist = useCampaignStore.persist;
  flushPendingWrites();
  const key = accountStorageKey(userId);
  const hasCache = localStorage.getItem(key) != null;
  persist.setOptions({ name: key });
  if (hasCache) {
    await persist.rehydrate();
    return false;
  }
  // Same starting point as a first visit (see createInitialMaps in the store).
  const id = crypto.randomUUID();
  const campaign = createDemoCampaign();
  useCampaignStore.setState({
    maps: { [id]: campaign },
    mapOrder: [id],
    activeMapId: id,
    campaign,
    isDirty: false,
    mapRoles: {},
  });
  return true;
}

const DETACHED_STORAGE = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

/**
 * Remove this account's cache from the browser. Persistence stays detached
 * for the rest of the page's life so a late write cannot recreate it; the
 * caller reloads afterwards.
 */
export function removeAccountCache(userId: string): void {
  flushPendingWrites();
  useCampaignStore.persist.setOptions({ storage: DETACHED_STORAGE });
  localStorage.removeItem(accountStorageKey(userId));
}

/** Persist any debounced local writes (before reloading the page). */
export function flushWorkspace(): void {
  flushPendingWrites();
}

export type LocalCampaignSummary = { id: string; campaign: Campaign };

/** Campaigns in the signed-out workspace of this browser, in sidebar order. */
export function readLocalWorkspaceCampaigns(): LocalCampaignSummary[] {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as {
      version?: number;
      state?: { maps?: Record<string, Campaign>; mapOrder?: string[] };
    };
    if (parsed.version !== PERSIST_VERSION) return [];
    const maps = parsed.state?.maps ?? {};
    const order = parsed.state?.mapOrder ?? Object.keys(maps);
    return order
      .filter((id) => maps[id])
      .map((id) => ({ id, campaign: maps[id]! }));
  } catch {
    return [];
  }
}
