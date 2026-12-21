import { Dialog } from "./AccountDialogs";

export function ConfirmDialog({
  title = "Confirm",
  message,
  confirmLabel = "Confirm",
  onConfirm,
  onClose,
}: {
  title?: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p className="text-xs text-muted leading-relaxed">{message}</p>
      <div className="flex gap-2">
        <button type="button" className="hud-btn flex-1" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="hud-btn hud-btn-active flex-1"
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
