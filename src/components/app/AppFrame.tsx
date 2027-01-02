import type { ReactNode } from "react";
import { useAccountControls } from "../../lib/accountContext";
import { SyncStatusBadge } from "../SyncStatusBadge";

export function AppFrame({
  title,
  skipHref,
  skipLabel,
  actions,
  onHome,
  children,
}: {
  title: string;
  skipHref: string;
  skipLabel: string;
  actions?: ReactNode;
  onHome?: () => void;
  children: ReactNode;
}) {
  const account = useAccountControls();

  return (
    <div className="app-frame">
      <a className="skip-link" href={skipHref}>
        {skipLabel}
      </a>
      <header className="app-frame-header">
        <button type="button" className="app-brand" onClick={onHome}>
          Galaxy Map Maker
        </button>
        <p className="app-frame-title">{title}</p>
        <div className="app-frame-spacer" />
        {actions}
        <div className="app-account">
          {account?.account ? (
            <>
              <span className="app-account-meta">
                <SyncStatusBadge />
                <span className="truncate">
                  {account.account.displayName ?? account.account.email}
                </span>
              </span>
              <button type="button" className="hud-btn" onClick={account.openAccount}>
                Account
              </button>
            </>
          ) : (
            <>
              <span className="app-account-meta">Saved in this browser</span>
              <button
                type="button"
                className="hud-btn"
                onClick={() => account?.openSignIn()}
              >
                Sign in
              </button>
            </>
          )}
        </div>
      </header>
      <div className="app-frame-body">{children}</div>
    </div>
  );
}
