import { useMemo, useState } from "react";
import { NewGalaxyDialog, type NewGalaxyOptions } from "../NewGalaxyDialog";
import { AppFrame } from "../app/AppFrame";
import { useAccountControls } from "../../lib/accountContext";
import {
  ROLE_LABELS,
  canRunCampaign,
  type MapRole,
} from "../../lib/cloudMapsApi";
import { createMapOnCloud, deleteMapOnCloud } from "../../lib/cloudSync";
import { GalaxyThumbnail } from "./GalaxyThumbnail";
import {
  compareRecentlyOpened,
  readRecentGalaxies,
  recentGalaxyScope,
} from "../../lib/recentGalaxies";
import {
  PRESET_COPY,
  projectConfigStatusMessage,
  resolveProjectConfig,
} from "../../lib/projectConfig";
import { settingsPath, workspacePath } from "../../lib/appRoutes";
import { useCampaignStore } from "../../store/useCampaignStore";
import { normalizeCampaignPlay } from "../../types/campaign";

type SortKey = "updated" | "name" | "type";

export function GalaxyLibrary({
  onOpen,
}: {
  onOpen: (path: string) => void;
}) {
  const maps = useCampaignStore((s) => s.maps);
  const mapOrder = useCampaignStore((s) => s.mapOrder);
  const mapRoles = useCampaignStore((s) => s.mapRoles);
  const isDirty = useCampaignStore((s) => s.isDirty);
  const activeMapId = useCampaignStore((s) => s.activeMapId);
  const account = useAccountControls();
  const signedIn = Boolean(account?.account);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("updated");
  const [filter, setFilter] = useState<"all" | "owned" | "shared" | "local">(
    "all",
  );
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    name: string;
  } | null>(null);

  const cards = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = mapOrder
      .map((id) => {
        const campaign = maps[id];
        if (!campaign) return null;
        const role: MapRole = mapRoles[id] ?? "owner";
        const config = resolveProjectConfig(campaign);
        const play = normalizeCampaignPlay(campaign.play);
        const local = !signedIn;
        const shared = signedIn && role !== "owner";
        return {
          id,
          campaign,
          role,
          local,
          shared,
          config,
          play,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item != null)
      .filter((item) => {
        if (filter === "owned" && (item.local || item.role !== "owner")) return false;
        if (filter === "shared" && !item.shared) return false;
        if (filter === "local" && !item.local) return false;
        if (!q) return true;
        return item.campaign.name.toLowerCase().includes(q);
      });

    const recent = readRecentGalaxies(recentGalaxyScope(account?.account?.id));
    list.sort((a, b) => {
      if (sort === "name") return a.campaign.name.localeCompare(b.campaign.name);
      if (sort === "type") {
        return resolveProjectConfig(a.campaign).preset.localeCompare(
          resolveProjectConfig(b.campaign).preset,
        );
      }
      return compareRecentlyOpened(a.id, b.id, recent, mapOrder);
    });
    return list;
  }, [maps, mapOrder, mapRoles, query, sort, filter, signedIn, account?.account?.id]);

  const createProject = (options: NewGalaxyOptions) => {
    setCreating(false);
    setBusy(true);
    setError(null);
    void createMapOnCloud(options)
      .then(() => {
        const id = useCampaignStore.getState().activeMapId;
        onOpen(workspacePath(id));
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Could not create the galaxy.");
      })
      .finally(() => setBusy(false));
  };

  return (
    <AppFrame
      title="Your galaxies"
      skipHref="#library-main"
      skipLabel="Skip to galaxies"
      onHome={() => onOpen("/")}
      actions={
        <button
          type="button"
          className="hud-btn hud-btn-active"
          disabled={busy}
          onClick={() => setCreating(true)}
        >
          New galaxy
        </button>
      }
    >
      <main id="library-main" className="library-page" tabIndex={-1}>
        <div className="library-intro">
          <h1>Choose a galaxy</h1>
          <p>
            Open a map to explore it, or open settings to change the project
            without loading the interactive galaxy.
          </p>
        </div>

        <div className="library-toolbar">
          <label className="library-search">
            <span className="sr-only">Search galaxies</span>
            <input
              className="hud-input"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name"
            />
          </label>
          <label>
            <span className="sr-only">Sort galaxies</span>
            <select
              className="hud-input"
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
            >
              <option value="updated">Recently opened</option>
              <option value="name">Name</option>
              <option value="type">Project type</option>
            </select>
          </label>
          <div className="library-filters" role="group" aria-label="Galaxy groups">
            {(
              [
                ["all", "All"],
                ["owned", "Owned"],
                ["shared", "Shared"],
                ["local", "This browser"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`hud-btn ${filter === id ? "hud-btn-active" : ""}`}
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <p className="library-error" role="alert">
            {error}
          </p>
        )}

        {cards.length === 0 ? (
          <div className="library-empty" role="status">
            <h2>{query ? "No matching galaxies" : "No galaxies yet"}</h2>
            <p>
              {query
                ? "Try a different name, or clear the search."
                : "Create a galaxy to start mapping a setting or campaign."}
            </p>
            {!query && (
              <button
                type="button"
                className="hud-btn hud-btn-active"
                onClick={() => setCreating(true)}
              >
                New galaxy
              </button>
            )}
          </div>
        ) : (
          <ul className="library-grid">
            {cards.map((card) => {
              const preset = card.config.legacy
                ? "Classic full feature set"
                : PRESET_COPY[card.config.preset].title;
              const status = projectConfigStatusMessage(card.config.status);
              const canDelete =
                card.role === "owner" && mapOrder.length > 1;
              const dirty = isDirty && card.id === activeMapId;
              return (
                <li key={card.id} className="library-card">
                  <GalaxyThumbnail
                    scope={recentGalaxyScope(account?.account?.id)}
                    mapId={card.id}
                    campaign={card.campaign}
                  />
                  <div className="library-card-body">
                    <h2>{card.campaign.name}</h2>
                    <p className="library-meta">
                      {preset}
                      {" · "}
                      {card.local
                        ? "Saved in this browser"
                        : card.shared
                          ? `Shared · ${ROLE_LABELS[card.role]}`
                          : "Cloud · Owner"}
                      {dirty ? " · Unsaved changes" : ""}
                    </p>
                    <p className="library-meta">
                      {card.campaign.systems.length}{" "}
                      {card.campaign.systems.length === 1 ? "system" : "systems"}
                      {card.play.active ? " · Campaign active" : ""}
                    </p>
                    {status && (
                      <p className="library-warning" role="status">
                        {status}
                      </p>
                    )}
                    <div className="library-card-actions">
                      <button
                        type="button"
                        className="hud-btn hud-btn-active"
                        onClick={() => onOpen(workspacePath(card.id))}
                      >
                        Open map
                      </button>
                      <button
                        type="button"
                        className="hud-btn"
                        onClick={() => onOpen(settingsPath(card.id))}
                      >
                        Settings
                      </button>
                      {canDelete && canRunCampaign(card.role) && (
                        <details className="library-card-menu">
                          <summary className="hud-btn">Manage</summary>
                          <div className="library-card-menu-panel">
                            <button
                              type="button"
                              className="hud-btn"
                              onClick={() =>
                                setPendingDelete({
                                  id: card.id,
                                  name: card.campaign.name,
                                })
                              }
                            >
                              Delete galaxy
                            </button>
                          </div>
                        </details>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </main>

      <NewGalaxyDialog
        open={creating}
        busy={busy}
        onCancel={() => setCreating(false)}
        onConfirm={createProject}
      />

      {pendingDelete && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-void/75"
          role="dialog"
          aria-modal="true"
          aria-labelledby="library-delete-title"
        >
          <div className="hud-panel w-full max-w-sm p-4 space-y-4">
            <h2 id="library-delete-title" className="font-display text-sm text-cyan uppercase tracking-[0.14em]">
              Delete galaxy
            </h2>
            <p className="text-sm text-muted">
              Delete {pendingDelete.name}? This cannot be undone from the library.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                className="hud-btn"
                onClick={() => {
                  const id = pendingDelete.id;
                  setPendingDelete(null);
                  setBusy(true);
                  void deleteMapOnCloud(id)
                    .catch((err) =>
                      setError(
                        err instanceof Error ? err.message : "Could not delete the galaxy.",
                      ),
                    )
                    .finally(() => setBusy(false));
                }}
              >
                Delete
              </button>
              <button
                type="button"
                className="hud-btn"
                onClick={() => setPendingDelete(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </AppFrame>
  );
}
