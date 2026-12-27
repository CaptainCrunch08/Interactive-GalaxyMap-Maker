import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { trapTabKey } from "../lib/focusTrap";
import {
  CloudApiError,
  acceptTerms,
  checkRegistrationEligibility,
  completeGoogleSignIn,
  confirmAccountEligibility,
  fetchMe,
  reauthenticateAccount,
  startSignIn,
  type CloudAccount,
  type DeletionCampaign,
  type DeletionPreview,
} from "../lib/cloudMapsApi";
import type { LocalCampaignSummary } from "../lib/accountWorkspace";
import { EligibilityForm } from "./EligibilityForm";

type GoogleAccountsId = {
  initialize(config: {
    client_id: string;
    nonce: string;
    callback: (response: { credential?: string }) => void;
    auto_select?: boolean;
    ux_mode?: "popup";
    itp_support?: boolean;
  }): void;
  renderButton(parent: HTMLElement, options: Record<string, unknown>): void;
  disableAutoSelect(): void;
};

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleAccountsId } };
  }
}

let gisScript: Promise<GoogleAccountsId> | null = null;

/** Load Google Identity Services once, only when a sign-in button is shown. */
function loadGoogleIdentity(): Promise<GoogleAccountsId> {
  const ready = window.google?.accounts?.id;
  if (ready) return Promise.resolve(ready);
  gisScript ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => {
      const id = window.google?.accounts?.id;
      if (id) resolve(id);
      else reject(new Error("Google sign-in did not load."));
    };
    script.onerror = () => {
      gisScript = null;
      script.remove();
      reject(
        new Error(
          "Couldn't load Google sign-in. Check your connection or any content blockers.",
        ),
      );
    };
    document.head.appendChild(script);
  });
  return gisScript;
}

export function disableGoogleAutoSelect(): void {
  window.google?.accounts?.id?.disableAutoSelect();
}

function signInErrorMessage(err: unknown): string {
  if (err instanceof CloudApiError) {
    if (err.code === "nonce_missing" || err.code === "nonce_mismatch") {
      return "That sign-in attempt expired. Please try again.";
    }
    if (err.code === "account_mismatch") {
      return "Sign in with the same Google account to delete this account.";
    }
    if (err.code === "auth_unavailable" || err.code === "api_unavailable" || err.status >= 500) {
      return "Sign-in is unavailable right now. You can keep working locally.";
    }
    return err.message;
  }
  if (err instanceof TypeError) return "Can't reach the server. Check your connection.";
  return err instanceof Error ? err.message : "Sign-in failed";
}

/** Official Google button bound to a fresh server nonce. */
export function GoogleSignInButton({
  onSignedIn,
  onReauthenticated,
  onEligibilityRequired,
  purpose = "sign-in",
}: {
  onSignedIn?: (account: CloudAccount) => void;
  onReauthenticated?: () => void;
  /** No account exists for this Google identity and eligibility is not confirmed. */
  onEligibilityRequired?: () => void;
  purpose?: "sign-in" | "register" | "reauth";
}) {
  const container = useRef<HTMLDivElement>(null);
  const signedIn = useRef(onSignedIn);
  signedIn.current = onSignedIn;
  const reauthenticated = useRef(onReauthenticated);
  reauthenticated.current = onReauthenticated;
  const eligibilityRequired = useRef(onEligibilityRequired);
  eligibilityRequired.current = onEligibilityRequired;
  const reauth = purpose === "reauth";
  const [status, setStatus] = useState<"loading" | "ready" | "verifying">("loading");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    void (async () => {
      try {
        const [{ clientId, nonce }, gis] = await Promise.all([startSignIn(), loadGoogleIdentity()]);
        if (cancelled || !container.current) return;
        gis.initialize({
          client_id: clientId,
          nonce,
          auto_select: false,
          ux_mode: "popup",
          itp_support: true,
          callback: (response) => {
            if (!response.credential) return;
            setStatus("verifying");
            setError(null);
            const credential = response.credential;
            const finish = reauth
              ? reauthenticateAccount(credential).then(() => reauthenticated.current?.())
              : completeGoogleSignIn(credential).then((account) => signedIn.current?.(account));
            void finish.catch((err) => {
              if (
                err instanceof CloudApiError &&
                err.code === "eligibility_required" &&
                eligibilityRequired.current
              ) {
                eligibilityRequired.current();
                return;
              }
              setError(signInErrorMessage(err));
              setAttempt((n) => n + 1);
            });
          },
        });
        container.current.replaceChildren();
        gis.renderButton(container.current, {
          type: "standard",
          theme: "filled_black",
          size: "large",
          text: purpose === "register" ? "signup_with" : "signin_with",
          shape: "rectangular",
          logo_alignment: "left",
          width: 260,
        });
        setStatus("ready");
      } catch (err) {
        if (cancelled) return;
        setError(signInErrorMessage(err));
        setStatus("ready");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt, purpose, reauth]);

  return (
    <div className="space-y-2">
      <div ref={container} className="flex min-h-[44px] justify-center" />
      <p className="text-[11px] text-muted text-center" aria-live="polite">
        {status === "loading"
          ? reauth
            ? "Preparing Google confirmation…"
            : "Preparing Google sign-in…"
          : null}
        {status === "verifying"
          ? reauth
            ? "Confirming this Google account…"
            : "Signing you in…"
          : null}
      </p>
      {error && (
        <div className="space-y-1.5 text-center" role="alert">
          <p className="text-[11px] text-danger leading-relaxed">{error}</p>
          {status === "ready" && (
            <button type="button" className="hud-btn text-[11px]" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function PolicyLinks() {
  return (
    <p className="text-[10px] text-muted text-center">
      <a className="underline hover:text-cyan" href="/privacy" target="_blank" rel="noreferrer">
        Privacy
      </a>
      {" · "}
      <a className="underline hover:text-cyan" href="/terms" target="_blank" rel="noreferrer">
        Terms
      </a>
      {" · "}
      <a className="underline hover:text-cyan" href="/contact" target="_blank" rel="noreferrer">
        Contact
      </a>
      {" · "}
      <a className="underline hover:text-cyan" href="/accessibility" target="_blank" rel="noreferrer">
        Accessibility
      </a>
    </p>
  );
}

/** Modal shell matching the existing HUD panels. Escape closes when `onClose` is given. */
export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose?: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  // Kept in a ref so a parent re-render does not move focus back to the panel.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current?.();
      if (panel.current) trapTabKey(e, panel.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-void/90 p-3 sm:p-6">
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="hud-panel w-full max-w-md max-h-[min(90dvh,40rem)] overflow-y-auto p-4 sm:p-5 space-y-4 shadow-xl outline-none"
      >
        <h1 id={titleId} className="font-display text-sm text-cyan uppercase tracking-[0.16em]">
          {title}
        </h1>
        {children}
      </div>
    </div>
  );
}

type SignInStep = "choose" | "sign-in" | "questions" | "ineligible" | "register";

const SIGN_IN_TITLES: Record<SignInStep, string> = {
  choose: "Sign in",
  "sign-in": "Sign in",
  questions: "Create an account",
  ineligible: "Account not available",
  register: "Create an account",
};

/**
 * Sign-in and registration. Google is not contacted until the visitor says they
 * have an account or has answered the eligibility questions for a new one.
 */
export function SignInDialog({
  intro,
  returning = false,
  onSignedIn,
  onClose,
  closeLabel = "Continue without signing in",
}: {
  intro?: ReactNode;
  /** An account was signed in on this page, so go straight to Google. */
  returning?: boolean;
  onSignedIn: (account: CloudAccount) => void;
  onClose?: () => void;
  closeLabel?: string;
}) {
  const [step, setStep] = useState<SignInStep>(returning ? "sign-in" : "choose");
  const [noAccount, setNoAccount] = useState(false);
  const askQuestions = () => {
    setNoAccount(true);
    setStep("questions");
  };
  const existingAccount = (
    <button type="button" className="hud-btn w-full" onClick={() => setStep("sign-in")}>
      Sign in to an existing account
    </button>
  );
  return (
    // Remounting per step moves focus to the new panel and announces its title.
    <Dialog key={step} title={SIGN_IN_TITLES[step]} onClose={onClose}>
      {(step === "choose" || step === "sign-in") &&
        (intro ?? (
          <p className="text-xs text-muted leading-relaxed">
            Sign in with Google to save galaxies to the cloud and play galaxies you are invited to.
          </p>
        ))}
      {step === "choose" && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            className="hud-btn hud-btn-active w-full"
            onClick={() => setStep("sign-in")}
          >
            Sign in to an existing account
          </button>
          <button
            type="button"
            className="hud-btn w-full"
            onClick={() => {
              setNoAccount(false);
              setStep("questions");
            }}
          >
            Create an account
          </button>
        </div>
      )}
      {step === "sign-in" && (
        <GoogleSignInButton onSignedIn={onSignedIn} onEligibilityRequired={askQuestions} />
      )}
      {step === "questions" && (
        <>
          <p className="text-xs text-muted leading-relaxed">
            {noAccount
              ? "To create an account with that Google account, answer these two questions first, then continue with Google."
              : "Answer these two questions first, then continue with Google."}
          </p>
          <EligibilityForm
            onSubmit={checkRegistrationEligibility}
            onEligible={() => setStep("register")}
            onIneligible={() => setStep("ineligible")}
          />
          {existingAccount}
        </>
      )}
      {step === "ineligible" && (
        <>
          <p className="text-xs text-muted leading-relaxed">
            A cloud account isn&apos;t available based on the answers given. You can still use the
            editor without an account. Galaxies you make stay in this browser, and you can export
            them to a file.
          </p>
          {existingAccount}
        </>
      )}
      {step === "register" && (
        <>
          <p className="text-xs text-muted leading-relaxed">
            Continue with Google within 30 minutes to finish creating the account.
          </p>
          <GoogleSignInButton
            purpose="register"
            onSignedIn={onSignedIn}
            onEligibilityRequired={askQuestions}
          />
        </>
      )}
      <p className="text-[10px] text-muted leading-relaxed">
        Galaxy Map Maker receives your Google account ID, email address and name. It does not
        access Gmail, Drive, contacts or other Google services. Accounts are limited to approved
        testers during development.
      </p>
      {onClose && (
        <button type="button" className="hud-btn w-full" onClick={onClose}>
          {closeLabel}
        </button>
      )}
      <PolicyLinks />
    </Dialog>
  );
}

/** Eligibility questions for an account that already exists. */
export function AccountEligibilityDialog({
  onConfirmed,
  onAccountOptions,
  onClose,
  closeLabel = "Not now",
}: {
  onConfirmed: (account: CloudAccount) => void;
  onAccountOptions?: () => void;
  onClose: () => void;
  closeLabel?: string;
}) {
  const [ineligible, setIneligible] = useState(false);
  return (
    <Dialog
      key={ineligible ? "ineligible" : "questions"}
      title={ineligible ? "Cloud saving not available" : "Confirm eligibility"}
      onClose={onClose}
    >
      {ineligible ? (
        <p className="text-xs text-muted leading-relaxed">
          Cloud saving isn&apos;t available based on the answers given. You can still open your
          galaxies, export them, download your account data, hand over shared campaigns, or delete
          the account. The editor keeps working in this browser.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted leading-relaxed">
            Cloud accounts now need an age and country confirmation. Cloud saving is paused until
            you answer. Opening, exporting, and deleting your data still work.
          </p>
          <EligibilityForm
            onSubmit={confirmAccountEligibility}
            onEligible={async () => onConfirmed(await fetchMe())}
            onIneligible={() => setIneligible(true)}
          />
        </>
      )}
      <div className="flex flex-col gap-2">
        {onAccountOptions && (
          <button type="button" className="hud-btn w-full" onClick={onAccountOptions}>
            Download or delete account…
          </button>
        )}
        <button type="button" className="hud-btn w-full" onClick={onClose}>
          {ineligible ? "Close" : closeLabel}
        </button>
      </div>
      <PolicyLinks />
    </Dialog>
  );
}

export function TermsDialog({
  account,
  onAccepted,
  onClose,
  closeLabel = "Not now",
}: {
  account: CloudAccount;
  onAccepted: (account: CloudAccount) => void;
  onClose: () => void;
  closeLabel?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title="Accept terms" onClose={busy ? undefined : onClose}>
      <p className="text-xs text-muted leading-relaxed">
        Cloud accounts use the current{" "}
        <a className="underline" href="/terms" target="_blank" rel="noreferrer">
          terms of use
        </a>
        . Accepting the terms is not consent to unrelated data processing. The{" "}
        <a className="underline" href="/privacy" target="_blank" rel="noreferrer">
          privacy policy
        </a>{" "}
        describes what the site stores.
      </p>
      {error && (
        <p className="text-[11px] text-danger" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        className="hud-btn w-full hud-btn-active"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          void acceptTerms(account.currentTermsVersion ?? "")
            .then(() => fetchMe())
            .then(onAccepted)
            .catch((err) => {
              setBusy(false);
              setError(err instanceof Error ? err.message : "Could not save acceptance");
            });
        }}
      >
        Accept current terms
      </button>
      <button type="button" className="hud-btn w-full" disabled={busy} onClick={onClose}>
        {closeLabel}
      </button>
    </Dialog>
  );
}

export function AccountDialog({
  account,
  localCount,
  busy,
  error,
  onFinishSetup,
  onUploadLocal,
  onSignOut,
  onExport,
  onDelete,
  onClose,
}: {
  account: CloudAccount;
  localCount: number;
  busy: boolean;
  error: string | null;
  onFinishSetup: () => void;
  onUploadLocal: () => void;
  onSignOut: (opts: { everywhere: boolean; removeCache: boolean }) => void;
  onExport: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [removeCache, setRemoveCache] = useState(false);
  const setupPending = Boolean(account.needsEligibility || account.needsTerms);
  return (
    <Dialog title="Account" onClose={busy ? undefined : onClose}>
      <p className="text-xs text-muted leading-relaxed">
        Signed in as <span className="text-star">{account.displayName ?? account.email}</span>
        {account.displayName ? <> ({account.email})</> : null}.{" "}
        {setupPending
          ? "Cloud saving is paused until account setup is finished."
          : "Galaxies save to the cloud automatically."}
      </p>
      {setupPending && (
        <button type="button" className="hud-btn w-full" disabled={busy} onClick={onFinishSetup}>
          Finish account setup…
        </button>
      )}
      <p className="text-[10px] text-muted">
        Account ID (for support): <span className="select-all font-mono">{account.id}</span>
      </p>
      {localCount > 0 && !setupPending && (
        <button type="button" className="hud-btn w-full" disabled={busy} onClick={onUploadLocal}>
          Upload galaxies saved in this browser ({localCount})…
        </button>
      )}
      <label className="flex items-start gap-2 text-[11px] text-fog">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={removeCache}
          disabled={busy}
          onChange={(e) => setRemoveCache(e.target.checked)}
        />
        <span>Remove this account&apos;s galaxies cached in this browser when signing out</span>
      </label>
      {error && (
        <p className="text-[11px] text-danger leading-relaxed" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-col gap-2">
        <button
          type="button"
          className="hud-btn w-full hud-btn-active"
          disabled={busy}
          onClick={() => onSignOut({ everywhere: false, removeCache })}
        >
          {busy ? "Signing out…" : "Sign out"}
        </button>
        <button
          type="button"
          className="hud-btn w-full"
          disabled={busy}
          onClick={() => onSignOut({ everywhere: true, removeCache })}
        >
          Sign out of all devices
        </button>
        <button type="button" className="hud-btn w-full" disabled={busy} onClick={onExport}>
          Download account data
        </button>
        <button type="button" className="hud-btn w-full" disabled={busy} onClick={onDelete}>
          Delete account…
        </button>
        <button type="button" className="hud-btn w-full" disabled={busy} onClick={onClose}>
          Close
        </button>
      </div>
      <PolicyLinks />
    </Dialog>
  );
}

/** Choose which signed-out campaigns to copy into the account. Nothing is uploaded by default. */
export function UploadLocalDialog({
  campaigns,
  onUpload,
  onClose,
}: {
  campaigns: LocalCampaignSummary[];
  onUpload: (ids: string[]) => Promise<string | null>;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <Dialog title="Upload local galaxies" onClose={busy ? undefined : onClose}>
      <p className="text-xs text-muted leading-relaxed">
        These galaxies are saved only in this browser. Choose any to copy into your account. The
        local copies stay where they are.
      </p>
      <fieldset className="max-h-60 space-y-1 overflow-y-auto">
        <legend className="sr-only">Local galaxies</legend>
        {campaigns.map(({ id, campaign }) => (
          <label key={id} className="flex items-center gap-2 text-[11px] text-fog">
            <input
              type="checkbox"
              checked={selected.has(id)}
              disabled={busy}
              onChange={() => toggle(id)}
            />
            <span className="truncate">{campaign.name || "Untitled Galaxy"}</span>
          </label>
        ))}
      </fieldset>
      {result && (
        <p className="text-[11px] text-fog leading-relaxed" role="status">
          {result}
        </p>
      )}
      <div className="flex flex-col gap-2">
        <button
          type="button"
          className="hud-btn w-full hud-btn-active"
          disabled={busy || selected.size === 0}
          onClick={() => {
            setBusy(true);
            void onUpload([...selected]).then((message) => {
              setBusy(false);
              if (message) setResult(message);
              else onClose();
            });
          }}
        >
          {busy ? "Uploading…" : `Upload selected (${selected.size})`}
        </button>
        <button type="button" className="hud-btn w-full" disabled={busy} onClick={onClose}>
          Not now
        </button>
      </div>
    </Dialog>
  );
}

function memberLabel(member: DeletionCampaign["members"][number]): string {
  const name = member.displayName?.trim() || "Unnamed member";
  return `${name} (${member.role === "gm" ? "game master" : member.role})`;
}

/** Review owned campaigns, optionally transfer or export, then confirm deletion. */
export function DeleteAccountDialog({
  preview,
  loading,
  busy,
  error,
  reviewNotice,
  acknowledged,
  transferTargets,
  onAcknowledged,
  onTransferTarget,
  onTransfer,
  onExport,
  onReauthenticated,
  onDelete,
  onBack,
}: {
  preview: DeletionPreview | null;
  loading: boolean;
  busy: boolean;
  error: string | null;
  reviewNotice: string | null;
  acknowledged: boolean;
  transferTargets: Record<string, string>;
  onAcknowledged: (value: boolean) => void;
  onTransferTarget: (mapId: string, playerId: string) => void;
  onTransfer: (mapId: string) => void;
  onExport: () => void;
  onReauthenticated: () => void;
  onDelete: () => void;
  onBack: () => void;
}) {
  const campaigns = preview?.campaigns ?? [];
  const canDelete = Boolean(preview?.recentAuth) && acknowledged && !busy && !loading;
  return (
    <Dialog title="Delete account" onClose={busy ? undefined : onBack}>
      <p className="text-xs text-muted leading-relaxed">
        Deleting this account deletes every campaign it still owns. Other members lose cloud
        access to those shared campaigns. You can transfer a shared campaign first, or download
        account data. Neither step is required.
      </p>
      {loading && (
        <p className="text-[11px] text-muted" role="status">
          Loading campaigns owned by this account…
        </p>
      )}
      {preview && (
        <section aria-labelledby="delete-owned-campaigns">
          <h2 id="delete-owned-campaigns" className="text-[11px] uppercase tracking-[0.14em] text-cyan">
            Campaigns owned by this account
          </h2>
          {campaigns.length === 0 ? (
            <p className="mt-2 text-[11px] text-fog">This account owns no campaigns.</p>
          ) : (
            <ul className="mt-2 space-y-3">
              {campaigns.map((campaign) => {
                const shared = campaign.otherMembers > 0;
                const selected = transferTargets[campaign.id] ?? campaign.members[0]?.playerId ?? "";
                return (
                  <li key={campaign.id} className="rounded border border-white/10 p-2 space-y-2">
                    <p className="text-xs text-fog break-words">{campaign.name || "Untitled Galaxy"}</p>
                    <p className="text-[11px] text-muted">
                      {shared
                        ? `Shared with ${campaign.otherMembers} other ${
                            campaign.otherMembers === 1 ? "member" : "members"
                          }.`
                        : "No other members."}
                    </p>
                    {shared && (
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                        <label className="flex-1 text-[11px] text-fog" htmlFor={`transfer-${campaign.id}`}>
                          Transfer ownership
                          <select
                            id={`transfer-${campaign.id}`}
                            className="mt-1 w-full bg-void text-fog text-[11px] border border-white/15 p-1.5"
                            value={selected}
                            disabled={busy}
                            onChange={(event) => onTransferTarget(campaign.id, event.target.value)}
                          >
                            {campaign.members.map((member) => (
                              <option key={member.playerId} value={member.playerId}>
                                {memberLabel(member)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          className="hud-btn"
                          disabled={busy || !selected}
                          onClick={() => onTransfer(campaign.id)}
                        >
                          Transfer
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      <button type="button" className="hud-btn w-full" disabled={busy || loading} onClick={onExport}>
        Download account data
      </button>
      {preview && !preview.recentAuth && (
        <div className="space-y-2">
          <p className="text-xs text-muted leading-relaxed">
            Deletion needs a Google identity confirmation from the last 15 minutes. Confirm the
            same Google account that is signed in now. Google may use an existing Google session
            instead of asking for a password again.
          </p>
          <GoogleSignInButton purpose="reauth" onReauthenticated={onReauthenticated} />
        </div>
      )}
      {reviewNotice && (
        <p className="text-[11px] text-danger leading-relaxed" role="alert">
          {reviewNotice}
        </p>
      )}
      <label className="flex items-start gap-2 text-[11px] text-fog leading-relaxed" htmlFor="delete-account-confirm">
        <input
          id="delete-account-confirm"
          type="checkbox"
          className="mt-0.5"
          checked={acknowledged}
          disabled={busy || loading || !preview}
          onChange={(event) => onAcknowledged(event.target.checked)}
          aria-required="true"
        />
        <span>
          I understand that deleting this account permanently deletes the campaigns it still owns,
          removes other members&apos; cloud access to those shared campaigns, and that a saved
          file may not work in a future version or may be corrupted.
        </span>
      </label>
      {error && (
        <p className="text-[11px] text-danger" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="hud-btn w-full" disabled={!canDelete} onClick={onDelete}>
        Delete account permanently
      </button>
      <button type="button" className="hud-btn w-full" disabled={busy} onClick={onBack}>
        ← Back
      </button>
    </Dialog>
  );
}
