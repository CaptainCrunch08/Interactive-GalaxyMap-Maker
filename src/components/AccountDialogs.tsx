import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { trapTabKey } from "../lib/focusTrap";
import {
  CloudApiError,
  completeGoogleSignIn,
  startSignIn,
  type CloudAccount,
} from "../lib/cloudMapsApi";
import type { LocalCampaignSummary } from "../lib/accountWorkspace";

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
}: {
  onSignedIn: (account: CloudAccount) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const callback = useRef(onSignedIn);
  callback.current = onSignedIn;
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
            completeGoogleSignIn(response.credential)
              .then((account) => callback.current(account))
              .catch((err) => {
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
          text: "signin_with",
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
  }, [attempt]);

  return (
    <div className="space-y-2">
      <div ref={container} className="flex min-h-[44px] justify-center" />
      <p className="text-[11px] text-muted text-center" aria-live="polite">
        {status === "loading" ? "Preparing Google sign-in…" : null}
        {status === "verifying" ? "Signing you in…" : null}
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
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && onClose) onClose();
      if (panel.current) trapTabKey(e, panel.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-void/90 p-6">
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="hud-panel w-full max-w-md p-5 space-y-4 shadow-xl outline-none"
      >
        <h1 id={titleId} className="font-display text-sm text-cyan uppercase tracking-[0.16em]">
          {title}
        </h1>
        {children}
      </div>
    </div>
  );
}

export function SignInDialog({
  intro,
  onSignedIn,
  onClose,
  closeLabel = "Continue without signing in",
}: {
  intro?: ReactNode;
  onSignedIn: (account: CloudAccount) => void;
  onClose?: () => void;
  closeLabel?: string;
}) {
  return (
    <Dialog title="Sign in" onClose={onClose}>
      {intro ?? (
        <p className="text-xs text-muted leading-relaxed">
          Sign in with Google to save galaxies to the cloud and play galaxies you are invited to.
        </p>
      )}
      <GoogleSignInButton onSignedIn={onSignedIn} />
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

export function AccountDialog({
  account,
  localCount,
  busy,
  error,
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
  onUploadLocal: () => void;
  onSignOut: (opts: { everywhere: boolean; removeCache: boolean }) => void;
  onExport: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [removeCache, setRemoveCache] = useState(false);
  return (
    <Dialog title="Account" onClose={busy ? undefined : onClose}>
      <p className="text-xs text-muted leading-relaxed">
        Signed in as <span className="text-star">{account.displayName ?? account.email}</span>
        {account.displayName ? <> ({account.email})</> : null}. Galaxies save to the cloud
        automatically.
      </p>
      <p className="text-[10px] text-muted">
        Account ID (for support): <span className="select-all font-mono">{account.id}</span>
      </p>
      {localCount > 0 && (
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
