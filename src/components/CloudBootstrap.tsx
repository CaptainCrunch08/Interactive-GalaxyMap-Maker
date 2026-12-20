import { useEffect, useState, type ReactNode } from "react";
import {
  CloudApiError,
  fetchMe,
  joinShareLink,
  peekShareLink,
} from "../lib/cloudMapsApi";
import {
  enableCloudSync,
  focusCloudMap,
  hydrateMapsFromCloud,
  setCloudUserEmail,
  uploadLocalMapsToCloud,
} from "../lib/cloudSync";
import {
  formatPlayerLabel,
  getGuestDisplayName,
  guestIdentityEmail,
  setGuestDisplayName,
} from "../lib/guestIdentity";
import { useCampaignStore } from "../store/useCampaignStore";

type Phase =
  | { kind: "loading"; message: string }
  | {
      kind: "join";
      token: string;
      mapId: string;
      mapName: string;
      role: string;
    }
  | { kind: "migrate"; email: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; email: string; label: string };

function readJoinParams(): { token: string; mapId: string | null } | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("join")?.trim();
    if (!token) return null;
    const mapId = params.get("map")?.trim() || null;
    return { token, mapId };
  } catch {
    return null;
  }
}

function clearJoinParam(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("join") && !url.searchParams.has("map")) return;
    url.searchParams.delete("join");
    url.searchParams.delete("map");
    window.history.replaceState({}, "", url.pathname + url.search + url.hash);
  } catch {
    // ignore
  }
}

function waitForPersistHydration(): Promise<void> {
  const api = useCampaignStore.persist;
  if (api.hasHydrated()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsub = api.onFinishHydration(() => {
      unsub();
      resolve();
    });
  });
}

/** True when this browser already had zustand-persisted maps before cloud. */
function hasPersistedLocalMaps(): boolean {
  try {
    const raw = localStorage.getItem("galaxy-campaign-map");
    if (!raw) return false;
    const parsed = JSON.parse(raw) as {
      state?: { maps?: Record<string, unknown>; mapOrder?: string[] };
    };
    const order = parsed.state?.mapOrder;
    const maps = parsed.state?.maps;
    return Array.isArray(order) && order.length > 0 && !!maps && Object.keys(maps).length > 0;
  } catch {
    return false;
  }
}

function identityLabel(email: string, displayName?: string | null): string {
  return formatPlayerLabel(email, displayName ?? getGuestDisplayName());
}

export function CloudBootstrap({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>({
    kind: "loading",
    message: "Signing you in…",
  });
  const [joinName, setJoinName] = useState(getGuestDisplayName() ?? "");
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function boot() {
      try {
        setPhase({ kind: "loading", message: "Signing you in…" });
        await waitForPersistHydration();
        if (cancelled) return;

        const joinParams = readJoinParams();
        if (joinParams) {
          setPhase({ kind: "loading", message: "Checking invite…" });
          try {
            const peek = await peekShareLink(joinParams.token);
            if (cancelled) return;
            if (joinParams.mapId && joinParams.mapId !== peek.mapId) {
              throw new Error(
                "This invite link does not match the galaxy it points to. Ask the host to copy a fresh link from Maps → Multiplayer on the correct galaxy.",
              );
            }
            setPhase({
              kind: "join",
              token: joinParams.token,
              mapId: peek.mapId,
              mapName: peek.mapName,
              role: peek.role,
            });
            return;
          } catch (err) {
            clearJoinParam();
            throw err;
          }
        }

        setPhase({ kind: "loading", message: "Checking session…" });
        let me: {
          email: string;
          id?: string;
          displayName?: string | null;
        } | null = null;
        try {
          me = await fetchMe();
        } catch (authErr) {
          // Workers SPA-only deploys return HTML for /api — keep local maps usable.
          if (
            authErr instanceof CloudApiError &&
            authErr.code === "api_unavailable"
          ) {
            console.warn("[cloud] API not deployed; local maps only", authErr);
            setPhase({
              kind: "ready",
              email: "local@offline",
              label: "Local (cloud API offline)",
            });
            return;
          }
          throw authErr;
        }
        if (cancelled) return;
        setCloudUserEmail(me.email);
        useCampaignStore.getState().setCloudUserEmail(me.email);

        setPhase({ kind: "loading", message: "Loading cloud maps…" });
        try {
          const { empty } = await hydrateMapsFromCloud();
          if (cancelled) return;

          if (empty && hasPersistedLocalMaps()) {
            setPhase({ kind: "migrate", email: me.email });
            return;
          }

          if (empty) {
            await uploadLocalMapsToCloud();
            if (cancelled) return;
          }
        } catch (syncErr) {
          // Auth failures still block; map-store outages fall back to local saves.
          if (syncErr instanceof CloudApiError && syncErr.status === 401) {
            throw syncErr;
          }
          console.warn("[cloud] continuing with local maps", syncErr);
        }

        setPhase({
          kind: "ready",
          email: me.email,
          label: identityLabel(me.email, me.displayName),
        });
      } catch (err) {
        if (cancelled) return;
        let message = "Failed to start cloud sync";
        if (err instanceof CloudApiError) {
          message =
            err.status === 401
              ? "Sign-in required. Open this site through Cloudflare Access, or run local pages:dev (guest id is automatic)."
              : err.message;
        } else if (err instanceof TypeError) {
          message =
            "Cannot reach /api. Run `npm run pages:dev` (port 8788) alongside Vite, or open the Wrangler URL after building.";
        } else if (err instanceof Error) {
          message = err.message;
        }
        setPhase({ kind: "error", message });
      }
    }

    void boot();
    return () => {
      cancelled = true;
    };
  }, []);

  const syncReady = phase.kind === "ready" && phase.email !== "local@offline";
  useEffect(() => {
    if (!syncReady) return;
    return enableCloudSync();
  }, [syncReady]);

  const finishMigrate = async (upload: boolean) => {
    setPhase({
      kind: "loading",
      message: upload ? "Uploading local maps…" : "Starting…",
    });
    try {
      if (upload) {
        await uploadLocalMapsToCloud();
      }
      const me = await fetchMe();
      setPhase({
        kind: "ready",
        email: me.email,
        label: identityLabel(me.email, me.displayName),
      });
    } catch (err) {
      setPhase({
        kind: "error",
        message: err instanceof Error ? err.message : "Migration failed",
      });
    }
  };

  const finishJoin = async () => {
    if (phase.kind !== "join") return;
    const name = joinName.trim();
    if (!name) {
      setJoinError("Enter a display name");
      return;
    }
    setJoinBusy(true);
    setJoinError(null);
    setPhase({ kind: "loading", message: "Joining map…" });
    try {
      setGuestDisplayName(name);
      const joined = await joinShareLink(phase.token, name, phase.mapId);
      if (joined.mapId !== phase.mapId) {
        throw new Error(
          "Joined a different galaxy than this invite. Ask the host for a fresh link.",
        );
      }
      setCloudUserEmail(joined.identity);
      useCampaignStore.getState().setCloudUserEmail(joined.identity);

      // Load accessible maps with the invited galaxy selected.
      try {
        await hydrateMapsFromCloud({ preferMapId: joined.mapId });
      } catch {
        // Guest may only see the shared map; focus still works.
      }
      await focusCloudMap(joined.mapId);
      // Persist display name into the campaign so every device sees it.
      const play = useCampaignStore.getState().campaign.play;
      const order = [
        ...(play?.playerOrder ?? []),
        joined.identity,
      ];
      useCampaignStore.getState().syncPlayerRoster({
        playerOrder: order,
        displayNames: { [joined.identity]: name },
      });
      clearJoinParam();
      setPhase({
        kind: "ready",
        email: joined.identity,
        label: identityLabel(joined.identity, joined.displayName ?? name),
      });
    } catch (err) {
      setJoinBusy(false);
      setPhase({
        kind: "join",
        token: phase.token,
        mapId: phase.mapId,
        mapName: phase.mapName,
        role: phase.role,
      });
      setJoinError(
        err instanceof Error ? err.message : "Failed to join invite",
      );
    }
  };

  if (phase.kind === "ready") {
    return (
      <>
        <div className="pointer-events-none fixed bottom-2 right-3 z-[60] text-[9px] font-display uppercase tracking-wider text-muted/80">
          {phase.label}
        </div>
        {children}
      </>
    );
  }

  if (phase.kind === "join") {
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-void p-6">
        <div className="hud-panel w-full max-w-md p-5 space-y-4 shadow-xl">
          <h1 className="font-display text-sm text-cyan uppercase tracking-[0.16em]">
            Join multiplayer map
          </h1>
          <p className="text-xs text-muted leading-relaxed">
            You&apos;ve been invited to{" "}
            <span className="text-star">{phase.mapName}</span> as{" "}
            <span className="text-cyan">{phase.role}</span>. Pick a name for
            turn seats (stored only in this browser).
          </p>
          <label className="block space-y-1">
            <span className="text-[10px] font-display uppercase tracking-wider text-muted">
              Display name
            </span>
            <input
              className="hud-input w-full"
              value={joinName}
              onChange={(e) => setJoinName(e.target.value)}
              placeholder="e.g. Alex"
              maxLength={48}
              disabled={joinBusy}
              autoFocus
            />
          </label>
          {joinError && (
            <p className="text-[11px] text-crimson">{joinError}</p>
          )}
          <div className="flex flex-col gap-2">
            <button
              type="button"
              className="hud-btn w-full hud-btn-active"
              disabled={joinBusy || !joinName.trim()}
              onClick={() => void finishJoin()}
            >
              Join map
            </button>
            <button
              type="button"
              className="hud-btn w-full"
              disabled={joinBusy}
              onClick={() => {
                clearJoinParam();
                window.location.reload();
              }}
            >
              Cancel
            </button>
          </div>
          <p className="text-[10px] text-muted">
            Guest id: {guestIdentityEmail().slice(0, 18)}…
          </p>
        </div>
      </div>
    );
  }

  if (phase.kind === "migrate") {
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-void p-6">
        <div className="hud-panel w-full max-w-md p-5 space-y-4 shadow-xl">
          <h1 className="font-display text-sm text-cyan uppercase tracking-[0.16em]">
            Upload local maps?
          </h1>
          <p className="text-xs text-muted leading-relaxed">
            This browser has galaxy maps saved locally, and your cloud account (
            <span className="text-star">{phase.email}</span>) has none yet.
            Upload them so they sync across devices?
          </p>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              className="hud-btn w-full hud-btn-active"
              onClick={() => void finishMigrate(true)}
            >
              Upload local maps to cloud
            </button>
            <button
              type="button"
              className="hud-btn w-full"
              onClick={() => void finishMigrate(false)}
            >
              Keep browsing without uploading
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-void p-6">
      <div className="hud-panel w-full max-w-sm p-5 space-y-3 shadow-xl text-center">
        <h1 className="font-display text-sm text-cyan uppercase tracking-[0.16em]">
          Galaxy Map Maker
        </h1>
        {phase.kind === "loading" ? (
          <p className="text-xs text-muted">{phase.message}</p>
        ) : (
          <>
            <p className="text-xs text-crimson leading-relaxed">{phase.message}</p>
            <button
              type="button"
              className="hud-btn w-full"
              onClick={() => window.location.reload()}
            >
              Retry
            </button>
            {import.meta.env.DEV && (
              <button
                type="button"
                className="hud-btn w-full"
                onClick={() =>
                  setPhase({
                    kind: "ready",
                    email: "local@dev (offline)",
                    label: "local@dev (offline)",
                  })
                }
              >
                Continue with local maps only
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
