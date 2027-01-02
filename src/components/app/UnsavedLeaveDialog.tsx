import { useDialogFocus } from "../../lib/useDialogFocus";

export function UnsavedLeaveDialog({
  galaxyName,
  onSave,
  onDiscard,
  onCancel,
}: {
  galaxyName: string;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}) {
  const panel = useDialogFocus(true, onCancel);
  return (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center p-4 bg-void/75"
      role="dialog"
      aria-modal="true"
      aria-labelledby="leave-galaxy-title"
    >
      <div
        ref={panel}
        tabIndex={-1}
        className="hud-panel w-full max-w-sm p-4 space-y-4 outline-none"
      >
        <h2
          id="leave-galaxy-title"
          className="font-display text-sm text-cyan uppercase tracking-[0.14em]"
        >
          Unsaved changes
        </h2>
        <p className="text-sm text-muted leading-relaxed">
          Save <span className="text-star">{galaxyName}</span> before leaving
          this galaxy? A JSON file will download to your computer.
        </p>
        <div className="flex flex-col gap-2">
          <button type="button" className="hud-btn w-full hud-btn-active" onClick={onSave}>
            Save and continue
          </button>
          <button type="button" className="hud-btn w-full" onClick={onDiscard}>
            Don&apos;t save
          </button>
          <button type="button" className="hud-btn w-full" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
