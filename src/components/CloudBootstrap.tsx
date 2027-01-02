import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  AUTH_LOST_EVENT,
  CloudApiError,
  abortCloudRequests,
  deleteAccount,
  exportAccountData,
  fetchDeletionPreview,
  fetchMe,
  joinShareLink,
  peekShareLink,
  setApiAccount,
  signOutOfCloud,
  transferMapOwnership,
  type CloudAccount,
  type CloudSharePeek,
  type DeletionPreview,
} from "../lib/cloudMapsApi";
import {
  enableCloudSync,
  flushCloudSavesNow,
  focusCloudMap,
  hydrateMapsFromCloud,
  removeSyncRecords,
  setCloudUserId,
  uploadLocalCampaigns,
} from "../lib/cloudSync";
import {
  enterAccountWorkspace,
  flushWorkspace,
  readLocalWorkspaceCampaigns,
  removeAccountCache,
} from "../lib/accountWorkspace";
import { getGuestDisplayName, setGuestDisplayName } from "../lib/guestIdentity";
import { AccountContext } from "../lib/accountContext";
import { useCampaignStore } from "../store/useCampaignStore";
import {
  AccountDialog,
  AccountEligibilityDialog,
  DeleteAccountDialog,
  Dialog,
  PolicyLinks,
  SignInDialog,
  TermsDialog,
  UploadLocalDialog,
  disableGoogleAutoSelect,
} from "./AccountDialogs";

type Invite = CloudSharePeek & { token: string };

type Phase =
  | { kind: "loading"; message: string }
  | { kind: "join"; invite: Invite; account: CloudAccount | null }
  | { kind: "ready"; account: CloudAccount | null };

type Overlay = "signin" | "account" | "upload" | "eligibility" | "terms" | "delete" | null;

/** What a signed-in account still has to do before cloud writes are allowed. */
function setupStep(account: CloudAccount): "eligibility" | "terms" | null {
  if (account.needsEligibility) return "eligibility";
  return account.needsTerms ? "terms" : null;
}

function readJoinParams(): { token: string; mapId: string | null } | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("join")?.trim();
    if (!token) return null;
    return { token, mapId: params.get("map")?.trim() || null };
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

/** Reload into a fresh page: clears memory and cancels every request. */
function reloadPage(): void {
  abortCloudRequests();
  flushWorkspace();
  window.location.reload();
}

function cloudUnavailableNotice(err: unknown): string {
  if (err instanceof TypeError) {
    return "Can't reach the cloud right now. You're working locally in this browser.";
  }
  return "Cloud saving is unavailable right now. You're working locally in this browser.";
}

export function CloudBootstrap({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading", message: "Starting…" });
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [authLost, setAuthLost] = useState<"signed_out" | "account_changed" | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [deleteAcknowledged, setDeleteAcknowledged] = useState(false);
  const [deletionPreview, setDeletionPreview] = useState<DeletionPreview | null>(null);
  const [deletionLoading, setDeletionLoading] = useState(false);
  const [deletionReviewNotice, setDeletionReviewNotice] = useState<string | null>(null);
  const [transferTargets, setTransferTargets] = useState<Record<string, string>>({});
  const [joinName, setJoinName] = useState(getGuestDisplayName() ?? "");
  const [cloudLoaded, setCloudLoaded] = useState(false);

  /** Switch this page to the account's workspace and load its cloud galaxies. */
  const loadDeletionPreview = useCallback(async (notice: string | null = null) => {
    setDeletionLoading(true);
    setDialogError(null);
    try {
      const preview = await fetchDeletionPreview();
      setDeletionPreview(preview);
      setDeletionReviewNotice(notice);
      setTransferTargets(
        Object.fromEntries(
          preview.campaigns
            .filter((campaign) => campaign.members[0])
            .map((campaign) => [campaign.id, campaign.members[0]!.playerId]),
        ),
      );
    } catch (err) {
      setDeletionPreview(null);
      setDialogError(err instanceof Error ? err.message : "Could not load owned campaigns");
    } finally {
      setDeletionLoading(false);
    }
  }, []);

  const enterAccount = useCallback(async (account: CloudAccount, preferMapId?: string) => {
    setApiAccount(account.id);
    setCloudUserId(account.id);
    const freshWorkspace = await enterAccountWorkspace(account.id);
    try {
      const { empty, conflicts } = await hydrateMapsFromCloud({ preferMapId, freshWorkspace });
      setCloudLoaded(true);
      if (conflicts.length > 0) {
        setNotice(
          `Changes to ${conflicts.map((n) => `"${n}"`).join(", ")} were made here while another device saved newer versions. Your changes were kept as "(unsynced copy)" galaxies.`,
        );
      }
      const setup = setupStep(account);
      if (setup) setOverlay(setup);
      else if (empty && readLocalWorkspaceCampaigns().length > 0) setOverlay("upload");
    } catch (err) {
      if (err instanceof CloudApiError && err.code === "signed_out") throw err;
      console.warn("[cloud] showing cached galaxies", err);
      // Without the cloud's revisions, saving could duplicate or overwrite galaxies.
      setCloudLoaded(false);
      setNotice(
        "Couldn't load your cloud galaxies. Showing the copy cached in this browser; changes stay here until you reload while online.",
      );
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await waitForPersistHydration();
      let account: CloudAccount | null = null;
      try {
        account = await fetchMe();
      } catch (err) {
        if (!(err instanceof CloudApiError && err.status === 401)) {
          if (!cancelled) setNotice(cloudUnavailableNotice(err));
        }
      }
      if (cancelled) return;

      const joinParams = readJoinParams();
      if (joinParams) {
        try {
          const peek = await peekShareLink(joinParams.token);
          if (joinParams.mapId && joinParams.mapId !== peek.mapId) {
            throw new Error(
              "This invite link does not match the galaxy it points to. Ask the host for a fresh link.",
            );
          }
          if (cancelled) return;
          setPhase({ kind: "join", invite: { ...peek, token: joinParams.token }, account });
          return;
        } catch (err) {
          clearJoinParam();
          setNotice(
            err instanceof CloudApiError && err.status === 404
              ? "That invite link is no longer valid. Ask the host for a new one."
              : err instanceof Error
                ? err.message
                : "Couldn't open the invite link.",
          );
        }
      }

      if (account) {
        setPhase({ kind: "loading", message: "Loading your galaxies…" });
        try {
          await enterAccount(account);
        } catch {
          // Session ended between checks: stay signed out, local data untouched.
          reloadPage();
          return;
        }
      }
      if (!cancelled) setPhase({ kind: "ready", account });
    })();
    return () => {
      cancelled = true;
    };
  }, [enterAccount]);

  useEffect(() => {
    const onLost = (e: Event) => {
      const code = (e as CustomEvent<string>).detail;
      setAuthLost(code === "account_changed" ? "account_changed" : "signed_out");
    };
    window.addEventListener(AUTH_LOST_EVENT, onLost);
    return () => window.removeEventListener(AUTH_LOST_EVENT, onLost);
  }, []);

  const account = phase.kind === "ready" ? phase.account : null;
  const syncReady = account != null && authLost == null && cloudLoaded && setupStep(account) == null;
  useEffect(() => {
    if (!syncReady) return;
    return enableCloudSync();
  }, [syncReady]);

  /** Fresh sign-in: same account resumes in place, anything else reloads. */
  const onSignedIn = (signedIn: CloudAccount) => {
    setOverlay(null);
    if (account && signedIn.id === account.id) {
      setAuthLost(null);
      return;
    }
    reloadPage();
  };

  const signOut = async ({ everywhere, removeCache }: { everywhere: boolean; removeCache: boolean }) => {
    if (!account) return;
    setBusy(true);
    setDialogError(null);
    try {
      await flushCloudSavesNow();
    } catch {
      if (removeCache) {
        setBusy(false);
        setDialogError(
          "Some changes haven't reached the cloud yet. Sign out without removing the cached copy, or try again when you're online.",
        );
        return;
      }
    }
    try {
      await signOutOfCloud(everywhere);
    } catch (err) {
      if (!(err instanceof CloudApiError && err.status === 401)) {
        setBusy(false);
        setDialogError("Couldn't reach the server to sign out. Check your connection and try again.");
        return;
      }
    }
    disableGoogleAutoSelect();
    abortCloudRequests();
    if (removeCache) {
      removeAccountCache(account.id);
      removeSyncRecords(account.id);
    }
    reloadPage();
  };

  const uploadLocal = async (ids: string[]): Promise<string | null> => {
    const chosen = readLocalWorkspaceCampaigns().filter((c) => ids.includes(c.id));
    const { uploaded, failed } = await uploadLocalCampaigns(chosen.map((c) => c.campaign));
    if (failed.length === 0) return null;
    return `Uploaded ${uploaded}. Not uploaded: ${failed
      .map((f) => `${f.name} (${f.reason})`)
      .join("; ")}`;
  };

  const finishJoin = async () => {
    if (phase.kind !== "join" || !phase.account) return;
    const name = joinName.trim();
    if (!name) {
      setDialogError("Enter a display name");
      return;
    }
    const { invite, account: joiner } = phase;
    setBusy(true);
    setDialogError(null);
    try {
      setGuestDisplayName(name);
      const joined = await joinShareLink(invite.token, name, invite.mapId);
      if (joined.mapId !== invite.mapId) {
        throw new Error("Joined a different galaxy than this invite. Ask the host for a fresh link.");
      }
      setPhase({ kind: "loading", message: "Joining galaxy…" });
      await enterAccount(joiner, joined.mapId);
      // The display name is stored with the membership; hosts copy it into the campaign roster.
      await focusCloudMap(joined.mapId);
      clearJoinParam();
      window.history.replaceState({}, "", `/g/${encodeURIComponent(joined.mapId)}`);
      setBusy(false);
      setPhase({ kind: "ready", account: joiner });
    } catch (err) {
      setBusy(false);
      setPhase({ kind: "join", invite, account: joiner });
      setDialogError(err instanceof Error ? err.message : "Failed to join invite");
    }
  };

  if (phase.kind === "loading") {
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-void p-6">
        <div className="hud-panel w-full max-w-sm p-5 space-y-3 shadow-xl text-center">
          <h1 className="font-display text-sm text-cyan uppercase tracking-[0.16em]">
            Galaxy Map Maker
          </h1>
          <p className="text-xs text-muted" role="status">
            {phase.message}
          </p>
        </div>
      </div>
    );
  }

  if (phase.kind === "join") {
    const { invite } = phase;
    const cancelJoin = () => {
      clearJoinParam();
      reloadPage();
    };
    const intro = (
      <p className="text-xs text-muted leading-relaxed">
        You&apos;ve been invited to <span className="text-star">{invite.mapName}</span> as{" "}
        <span className="text-cyan">{invite.role}</span>. Sign in with Google to join.
      </p>
    );
    if (!phase.account) {
      return (
        <div className="fixed inset-0 bg-void">
          <SignInDialog intro={intro} onSignedIn={reloadPage} onClose={cancelJoin} closeLabel="Cancel" />
        </div>
      );
    }
    const setup = setupStep(phase.account);
    if (setup) {
      const resume = (next: CloudAccount) => setPhase({ kind: "join", invite, account: next });
      return (
        <div className="fixed inset-0 bg-void">
          {setup === "eligibility" ? (
            <AccountEligibilityDialog onConfirmed={resume} onClose={cancelJoin} closeLabel="Cancel" />
          ) : (
            <TermsDialog
              account={phase.account}
              onAccepted={resume}
              onClose={cancelJoin}
              closeLabel="Cancel"
            />
          )}
        </div>
      );
    }
    return (
      <div className="fixed inset-0 bg-void">
        <Dialog title="Join galaxy">
          <p className="text-xs text-muted leading-relaxed">
            You&apos;ve been invited to <span className="text-star">{invite.mapName}</span> as{" "}
            <span className="text-cyan">{invite.role}</span>. Choose the name other players see
            for your turn seats.
          </p>
          <label className="block space-y-1" htmlFor="join-display-name">
            <span className="text-[10px] font-display uppercase tracking-wider text-muted">
              Display name
            </span>
            <input
              id="join-display-name"
              className="hud-input w-full"
              value={joinName}
              onChange={(e) => setJoinName(e.target.value)}
              placeholder="e.g. Alex"
              maxLength={48}
              disabled={busy}
              autoFocus
              aria-required="true"
            />
          </label>
          {dialogError && (
            <p className="text-[11px] text-danger" role="alert">
              {dialogError}
            </p>
          )}
          <div className="flex flex-col gap-2">
            <button
              type="button"
              className="hud-btn w-full hud-btn-active"
              disabled={busy || !joinName.trim()}
              onClick={() => void finishJoin()}
            >
              Join galaxy
            </button>
            <button type="button" className="hud-btn w-full" disabled={busy} onClick={cancelJoin}>
              Cancel
            </button>
          </div>
          <PolicyLinks />
        </Dialog>
      </div>
    );
  }

  const localCampaigns = overlay === "upload" || overlay === "account" ? readLocalWorkspaceCampaigns() : [];

  const accountControls = {
    account,
    openSignIn: () => {
      setDialogError(null);
      setOverlay("signin");
    },
    openAccount: () => {
      setDialogError(null);
      setOverlay(account ? "account" : "signin");
    },
  };

  return (
    <AccountContext.Provider value={accountControls}>
      <div className="app-shell">
      {(notice || authLost) && (
        <div className="app-banner" role="status">
          {authLost === "account_changed" ? (
            <>
              <span>You signed in with a different account in another tab. Changes here are paused.</span>
              <button type="button" className="hud-btn text-[11px]" onClick={reloadPage}>
                Reload
              </button>
            </>
          ) : authLost === "signed_out" ? (
            <>
              <span>Your session ended. Changes stay in this browser until you sign in again.</span>
              <button type="button" className="hud-btn text-[11px]" onClick={() => setOverlay("signin")}>
                Sign in
              </button>
            </>
          ) : (
            <>
              <span>{notice}</span>
              <button
                type="button"
                className="text-muted hover:text-cyan px-1"
                aria-label="Dismiss"
                onClick={() => setNotice(null)}
              >
                ×
              </button>
            </>
          )}
        </div>
      )}
      <div className="app-shell-main">{children}</div>
      </div>
      {overlay === "signin" && (
        <SignInDialog
          returning={authLost != null}
          onSignedIn={onSignedIn}
          onClose={() => setOverlay(null)}
          closeLabel={authLost ? "Not now" : "Continue without signing in"}
        />
      )}
      {overlay === "account" && account && (
        <AccountDialog
          account={account}
          localCount={localCampaigns.length}
          busy={busy}
          error={dialogError}
          onFinishSetup={() => setOverlay(setupStep(account))}
          onUploadLocal={() => setOverlay("upload")}
          onSignOut={(opts) => void signOut(opts)}
          onExport={() => {
            void exportAccountData()
              .then((data) => {
                const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = "galaxy-map-maker-account.json";
                a.click();
                URL.revokeObjectURL(url);
              })
              .catch((err) => setDialogError(err instanceof Error ? err.message : "Export failed"));
          }}
          onDelete={() => {
            setDeleteAcknowledged(false);
            setDialogError(null);
            setDeletionReviewNotice(null);
            setDeletionPreview(null);
            setOverlay("delete");
            void loadDeletionPreview();
          }}
          onClose={() => setOverlay(null)}
        />
      )}
      {overlay === "eligibility" && account && (
        <AccountEligibilityDialog
          onConfirmed={(next) => {
            setPhase({ kind: "ready", account: next });
            setOverlay(setupStep(next));
          }}
          onAccountOptions={accountControls.openAccount}
          onClose={() => setOverlay(null)}
        />
      )}
      {overlay === "terms" && account && (
        <TermsDialog
          account={account}
          onAccepted={(next) => {
            setPhase({ kind: "ready", account: next });
            setOverlay(null);
          }}
          onClose={() => setOverlay(null)}
        />
      )}
      {overlay === "delete" && account && (
        <DeleteAccountDialog
          preview={deletionPreview}
          loading={deletionLoading}
          busy={busy}
          error={dialogError}
          reviewNotice={deletionReviewNotice}
          acknowledged={deleteAcknowledged}
          transferTargets={transferTargets}
          onAcknowledged={setDeleteAcknowledged}
          onTransferTarget={(mapId, playerId) =>
            setTransferTargets((current) => ({ ...current, [mapId]: playerId }))
          }
          onTransfer={(mapId) => {
            const playerId = transferTargets[mapId];
            if (!playerId) return;
            setBusy(true);
            setDialogError(null);
            void transferMapOwnership(mapId, playerId)
              .then(() => {
                setDeleteAcknowledged(false);
                return loadDeletionPreview();
              })
              .catch((err) =>
                setDialogError(err instanceof Error ? err.message : "Could not transfer ownership"),
              )
              .finally(() => setBusy(false));
          }}
          onExport={() => {
            void exportAccountData()
              .then((data) => {
                const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = "galaxy-map-maker-account.json";
                a.click();
                URL.revokeObjectURL(url);
              })
              .catch((err) => setDialogError(err instanceof Error ? err.message : "Export failed"));
          }}
          onReauthenticated={() => {
            setDeleteAcknowledged(false);
            void loadDeletionPreview();
          }}
          onDelete={() => {
            if (!deletionPreview) return;
            setBusy(true);
            setDialogError(null);
            void deleteAccount(
              deletionPreview.campaigns.map((campaign) => ({
                id: campaign.id,
                otherMembers: campaign.otherMembers,
              })),
            )
              .then(() => {
                abortCloudRequests();
                removeAccountCache(account.id);
                removeSyncRecords(account.id);
                reloadPage();
              })
              .catch((err) => {
                setBusy(false);
                if (err instanceof CloudApiError && err.code === "ownership_changed") {
                  const campaigns = Array.isArray(err.body?.campaigns)
                    ? (err.body.campaigns as DeletionPreview["campaigns"])
                    : null;
                  setDeleteAcknowledged(false);
                  if (campaigns) {
                    setDeletionPreview({
                      recentAuth: deletionPreview.recentAuth,
                      campaigns,
                    });
                    setDeletionReviewNotice(
                      "Campaign ownership changed. Review the updated list before deleting.",
                    );
                  } else {
                    void loadDeletionPreview(
                      "Campaign ownership changed. Review the updated list before deleting.",
                    );
                  }
                  return;
                }
                if (err instanceof CloudApiError && err.code === "reauth_required") {
                  setDeletionPreview((current) =>
                    current ? { ...current, recentAuth: false } : current,
                  );
                  setDialogError("Sign in with Google again before deleting this account.");
                  return;
                }
                setDialogError(err instanceof Error ? err.message : "Could not delete the account");
              });
          }}
          onBack={() => setOverlay("account")}
        />
      )}
      {overlay === "upload" && account && (
        <UploadLocalDialog
          campaigns={localCampaigns}
          onUpload={uploadLocal}
          onClose={() => setOverlay(null)}
        />
      )}
    </AccountContext.Provider>
  );
}
