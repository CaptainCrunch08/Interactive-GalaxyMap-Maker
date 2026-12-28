import { useEffect, useRef } from "react";
import { trapTabKey } from "./focusTrap";

/**
 * Move focus into a dialog, keep Tab inside it, and restore the previous
 * focus when the dialog closes. `onClose` is optional so a required choice
 * can still trap focus without offering Escape.
 */
export function useDialogFocus(active: boolean, onClose?: () => void) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!active) return;
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && closeRef.current) closeRef.current();
      if (panel.current) trapTabKey(event, panel.current);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [active]);
  return panel;
}
