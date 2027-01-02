import { useEffect, useState } from "react";
import { AppFrame } from "../app/AppFrame";
import { ShareMapPanel } from "../ShareMapPanel";
import { EditGalaxyProjectPanel } from "../editGalaxy/EditGalaxyProjectPanel";
import { ViewErrorBoundary } from "../ViewErrorBoundary";
import { useAccountControls } from "../../lib/accountContext";
import {
  SETTINGS_SECTIONS,
  libraryPath,
  settingsPath,
  workspacePath,
  type SettingsSection,
} from "../../lib/appRoutes";
import {
  ROLE_LABELS,
  canRunCampaign,
  listMapRevisions,
  restoreMapRevision,
  type MapRevisionInfo,
} from "../../lib/cloudMapsApi";
import { getMapRevision, reloadMapFromCloud } from "../../lib/cloudSync";
import { downloadCampaign, readCampaignFile } from "../../lib/io";
import {
  PRESET_COPY,
  projectConfigStatusMessage,
  resolveProjectConfig,
} from "../../lib/projectConfig";
import {
  readViewPreferences,
  writeViewPreferences,
} from "../../lib/viewPreferences";
import { useCampaignStore } from "../../store/useCampaignStore";
import {
  campaignTerritoryMode,
  normalizeCampaignPlay,
  type TerritoryMode,
} from "../../types/campaign";
import { useConfirm } from "../../lib/useConfirm";

const SECTION_LABELS: Record<SettingsSection, string> = {
  general: "General",
  modules: "Project modules",
  people: "Multiplayer",
  appearance: "Appearance",
  data: "Data",
};

const TERRITORY_LABELS: Record<TerritoryMode, string> = {
  soi: "Spheres of influence",
  voronoi: "Clean sectors",
  voronoi_soft: "Soft sectors",
  voronoi_shaky: "Shaky sectors",
  metaball: "Metaball territories",
};

export function GalaxySettings({
  mapId,
  section,
  onOpen,
}: {
  mapId: string;
  section: SettingsSection;
  onOpen: (path: string) => void;
}) {
  const campaign = useCampaignStore((s) => s.campaign);
  const maps = useCampaignStore((s) => s.maps);
  const mapRoles = useCampaignStore((s) => s.mapRoles);
  const setCampaignName = useCampaignStore((s) => s.setCampaignName);
  const setTerritoryMode = useCampaignStore((s) => s.setTerritoryMode);
  const saveGalaxy = useCampaignStore((s) => s.saveGalaxy);
  const importCampaign = useCampaignStore((s) => s.importCampaign);
  const resetToDemo = useCampaignStore((s) => s.resetToDemo);
  const isDirty = useCampaignStore((s) => s.isDirty);
  const account = useAccountControls();
  const { ask } = useConfirm();
  const role = mapRoles[mapId] ?? "owner";
  const canEdit = canRunCampaign(role);
  const isOwner = role === "owner";
  const signedIn = Boolean(account?.account);
  const config = resolveProjectConfig(campaign);
  const playActive = normalizeCampaignPlay(campaign.play).active;
  const statusMessage = projectConfigStatusMessage(config.status);
  const [prefs, setPrefs] = useState(readViewPreferences);
  const [revisions, setRevisions] = useState<MapRevisionInfo[] | null>(null);
  const [restoreRev, setRestoreRev] = useState<number | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);

  useEffect(() => {
    const onPrefs = () => setPrefs(readViewPreferences());
    window.addEventListener("gmm-view-preferences", onPrefs);
    return () => window.removeEventListener("gmm-view-preferences", onPrefs);
  }, []);

  if (!maps[mapId]) {
    return (
      <AppFrame
        title="Settings"
        skipHref="#settings-main"
        skipLabel="Skip to settings"
        onHome={() => onOpen(libraryPath())}
      >
        <main id="settings-main" className="settings-page">
          <h1>Galaxy not found</h1>
          <p>That galaxy is not available in this browser or account.</p>
          <button type="button" className="hud-btn" onClick={() => onOpen(libraryPath())}>
            Back to library
          </button>
        </main>
      </AppFrame>
    );
  }

  return (
    <AppFrame
      title={campaign.name}
      skipHref="#settings-main"
      skipLabel="Skip to settings"
      onHome={() => onOpen(libraryPath())}
      actions={
        <>
          <button type="button" className="hud-btn" onClick={() => onOpen(libraryPath())}>
            Library
          </button>
          <button
            type="button"
            className="hud-btn hud-btn-active"
            onClick={() => onOpen(workspacePath(mapId))}
          >
            Open map
          </button>
        </>
      }
    >
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Galaxy settings">
          {SETTINGS_SECTIONS.map((id) => (
            <button
              key={id}
              type="button"
              className={`outliner-item ${section === id ? "outliner-item-active" : ""}`}
              aria-current={section === id ? "page" : undefined}
              onClick={() => onOpen(settingsPath(mapId, id))}
            >
              {SECTION_LABELS[id]}
            </button>
          ))}
        </nav>
        <main id="settings-main" className="settings-page" tabIndex={-1}>
          <p className="settings-kicker">
            {signedIn ? ROLE_LABELS[role] : "Saved in this browser"}
            {playActive ? " · Campaign active" : ""}
            {isDirty ? " · Unsaved changes" : ""}
          </p>
          {statusMessage && (
            <p className="library-warning" role="status">
              {statusMessage}
            </p>
          )}

          {section === "general" && (
            <section className="settings-section">
              <h1>General</h1>
              <label className="settings-field">
                Galaxy name
                <input
                  className="hud-input"
                  value={campaign.name}
                  disabled={!canEdit}
                  onChange={(e) => setCampaignName(e.target.value)}
                />
              </label>
              <p className="settings-help">
                {config.legacy
                  ? "This galaxy was created before modular projects. It currently keeps the full existing feature set."
                  : `This is a ${PRESET_COPY[config.preset].title.toLowerCase()} project.`}
              </p>
              {!canEdit && (
                <p className="settings-help">
                  Only the owner or a game master can rename this galaxy.
                </p>
              )}
            </section>
          )}

          {section === "modules" && (
            <section className="settings-section">
              <h1>Project modules</h1>
              {!canEdit && (
                <p className="settings-help">
                  Only the owner or a game master can change project modules.
                </p>
              )}
              <EditGalaxyProjectPanel readOnly={!canEdit} />
            </section>
          )}

          {section === "people" && (
            <section className="settings-section">
              <h1>Multiplayer and permissions</h1>
              {!signedIn ? (
                <div className="settings-help">
                  <p>Sign in to invite players, manage roles, or share this galaxy.</p>
                  <button
                    type="button"
                    className="hud-btn hud-btn-active"
                    onClick={() => account?.openSignIn()}
                  >
                    Sign in
                  </button>
                </div>
              ) : (
                <ViewErrorBoundary label="Multiplayer panel">
                  <ShareMapPanel mapId={mapId} />
                </ViewErrorBoundary>
              )}
            </section>
          )}

          {section === "appearance" && (
            <section className="settings-section">
              <h1>Appearance</h1>
              <h2>Project appearance</h2>
              <p className="settings-help">
                These defaults belong to the galaxy and are shared with everyone
                who opens it.
              </p>
              <label className="settings-field">
                Territory style
                <select
                  className="hud-input"
                  value={campaignTerritoryMode(campaign)}
                  disabled={!canEdit}
                  onChange={(e) => setTerritoryMode(e.target.value as TerritoryMode)}
                >
                  {(Object.keys(TERRITORY_LABELS) as TerritoryMode[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {TERRITORY_LABELS[mode]}
                    </option>
                  ))}
                </select>
              </label>
              <h2>Personal viewing preferences</h2>
              <p className="settings-help">
                These stay in this browser and do not change the galaxy for
                anyone else.
              </p>
              <label className="settings-check">
                <input
                  type="checkbox"
                  checked={prefs.showKeyboardHints}
                  onChange={(e) => {
                    const next = {
                      ...prefs,
                      showKeyboardHints: e.target.checked,
                    };
                    writeViewPreferences(next);
                    setPrefs(next);
                  }}
                />
                Show keyboard hints on maps
              </label>
            </section>
          )}

          {section === "data" && (
            <section className="settings-section">
              <h1>Data management</h1>
              <p className="settings-help">
                Browser and cloud copies keep your current work. JSON files are
                portable backups you can store or share.
              </p>
              {dataError && (
                <p className="library-error" role="alert">
                  {dataError}
                </p>
              )}
              <div className="settings-data-action">
                <button type="button" className="hud-btn" onClick={() => saveGalaxy()}>
                  Download JSON backup
                </button>
                <p className="settings-help">
                  Saves a file of this galaxy to your computer and marks the
                  current edits as backed up.
                </p>
              </div>
              <div className="settings-data-action">
                <button
                  type="button"
                  className="hud-btn"
                  onClick={() => downloadCampaign(campaign)}
                >
                  Export a copy
                </button>
                <p className="settings-help">
                  Downloads the same JSON without changing backup status.
                </p>
              </div>
                {canEdit && (
                  <div className="settings-data-action">
                    <label className="hud-btn">
                      Import a JSON file
                      <input
                        type="file"
                        accept="application/json,.json"
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (!file) return;
                          void readCampaignFile(file)
                            .then((data) => importCampaign(data))
                            .catch(() => setDataError("Invalid campaign file. Check JSON format."));
                        }}
                      />
                    </label>
                    <p className="settings-help">
                      Replaces this galaxy with the contents of a campaign file.
                    </p>
                  </div>
                )}
                {canEdit && (
                  <div className="settings-data-action">
                    <button
                      type="button"
                      className="hud-btn"
                      onClick={() => {
                        void ask("Replace this galaxy with the demo campaign? Current edits in this galaxy will be lost.", {
                          title: "Load demo data",
                          confirmLabel: "Load demo",
                        }).then((ok) => {
                          if (ok) resetToDemo();
                        });
                      }}
                    >
                      Load demo data
                    </button>
                    <p className="settings-help">
                      Replaces this galaxy with the sample campaign used for
                      exploring the app.
                    </p>
                  </div>
                )}
              {isOwner && signedIn && (
                <div className="settings-revisions">
                  <h2>Revision history</h2>
                  <button
                    type="button"
                    className="hud-btn"
                    onClick={() => {
                      void listMapRevisions(mapId)
                        .then(setRevisions)
                        .catch((err) =>
                          setDataError(
                            err instanceof Error ? err.message : "Could not list revisions",
                          ),
                        );
                    }}
                  >
                    Load earlier saves
                  </button>
                  {revisions && (
                    <ul>
                      {revisions.map((revision) => (
                        <li key={revision.revision}>
                          <button
                            type="button"
                            className="hud-btn"
                            disabled={revision.current}
                            onClick={() => setRestoreRev(revision.revision)}
                          >
                            Revision {revision.revision}
                            {revision.current ? " (current)" : ""} ·{" "}
                            {new Date(revision.createdAt).toLocaleString()}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          )}
        </main>
      </div>

      {restoreRev != null && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-void/75">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="restore-revision-title"
            className="hud-panel p-4 max-w-sm space-y-3"
          >
            <h2 id="restore-revision-title" className="font-display text-sm text-cyan uppercase tracking-[0.14em]">
              Restore revision
            </h2>
            <p className="text-sm">
              Restore revision {restoreRev}? This writes that save as a new revision.
              Current membership and access stay unchanged.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                className="hud-btn"
                onClick={() => {
                  const rev = restoreRev;
                  setRestoreRev(null);
                  void restoreMapRevision(mapId, rev, getMapRevision(mapId))
                    .then(() => reloadMapFromCloud(mapId))
                    .then(() => listMapRevisions(mapId).then(setRevisions))
                    .catch((err) =>
                      setDataError(err instanceof Error ? err.message : "Restore failed"),
                    );
                }}
              >
                Confirm restore
              </button>
              <button type="button" className="hud-btn" onClick={() => setRestoreRev(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </AppFrame>
  );
}
