import { useCallback, useRef, useState, type ReactNode } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";

type PendingConfirm = {
  message: string;
  title: string;
  confirmLabel: string;
  resolve: (ok: boolean) => void;
};

/** Shared confirmation dialog that restores focus and traps Tab. */
export function useConfirm(): {
  ask: (
    message: string,
    options?: { title?: string; confirmLabel?: string },
  ) => Promise<boolean>;
  dialog: ReactNode;
} {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const pendingRef = useRef<PendingConfirm | null>(null);
  pendingRef.current = pending;

  const finish = useCallback((ok: boolean) => {
    pendingRef.current?.resolve(ok);
    pendingRef.current = null;
    setPending(null);
  }, []);

  const ask = useCallback(
    (
      message: string,
      options?: { title?: string; confirmLabel?: string },
    ) =>
      new Promise<boolean>((resolve) => {
        pendingRef.current?.resolve(false);
        const next = {
          message,
          title: options?.title ?? "Confirm",
          confirmLabel: options?.confirmLabel ?? "Confirm",
          resolve,
        };
        pendingRef.current = next;
        setPending(next);
      }),
    [],
  );

  return {
    ask,
    dialog: pending ? (
      <ConfirmDialog
        title={pending.title}
        message={pending.message}
        confirmLabel={pending.confirmLabel}
        onConfirm={() => finish(true)}
        onClose={() => finish(false)}
      />
    ) : null,
  };
}
