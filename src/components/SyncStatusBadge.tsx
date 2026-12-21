import { useSyncExternalStore } from "react";
import { getSyncStatus, subscribeSyncStatus, type SyncStatus } from "../lib/cloudSync";

const LABELS: Record<SyncStatus, { text: string; className: string; title: string }> = {
  local: { text: "Local", className: "text-muted", title: "Saved in this browser only" },
  saved: { text: "Saved", className: "text-muted", title: "All changes are in the cloud" },
  saving: { text: "Saving…", className: "text-cyan", title: "Uploading changes" },
  offline: {
    text: "Offline",
    className: "text-brass",
    title: "Changes are kept in this browser and upload when you reconnect",
  },
  reconnecting: {
    text: "Reconnecting…",
    className: "text-brass",
    title: "The cloud did not respond; retrying. Changes are kept in this browser.",
  },
  conflict: {
    text: "Conflict",
    className: "text-danger",
    title: "The campaign changed first. Held actions can be retried or discarded.",
  },
  error: { text: "Not saved", className: "text-danger", title: "The last cloud save failed" },
};

/** Cloud save state for screen readers and sighted users alike. */
export function SyncStatusBadge() {
  const status = useSyncExternalStore(subscribeSyncStatus, getSyncStatus);
  const label = LABELS[status];
  return (
    <span className={label.className} title={label.title} role="status" aria-live="polite">
      {label.text}
      <span className="sr-only">. {label.title}</span>
    </span>
  );
}
