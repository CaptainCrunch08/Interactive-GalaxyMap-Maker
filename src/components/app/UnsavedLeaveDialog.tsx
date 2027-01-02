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
          className="text-base text-star"
        >
          Leave {galaxyName}?
        </h2>
        <p className="text-sm text-muted leading-relaxed">
          Changes stay in this browser. Cloud galaxies also save to your
          account when you are signed in. Download a JSON backup if you want a
          file copy before leaving.
        </p>
        <div className="flex flex-col gap-2">
          <button type="button" className="hud-btn w-full hud-btn-active" onClick={onSave}>
            Download backup and leave
          </button>
          <button type="button" className="hud-btn w-full" onClick={onDiscard}>
            Leave
          </button>
          <button type="button" className="hud-btn w-full" onClick={onCancel}>
            Stay
          </button>
        </div>
      </div>
    </div>
  );
}
