import { useMemo, useState } from "react";
import { useDialogFocus } from "../lib/useDialogFocus";
import { GALAXY_MAP_SIZE, SIZE_SYSTEM_COUNT } from "../lib/generateGalaxy";
import type { GalaxySize } from "../lib/generateGalaxy";
import type { TerritoryMode } from "../types/campaign";
import {
  IMPLEMENTED_MODULE_IDS,
  MODULE_DEPENDENCIES,
  MODULE_LABELS,
  MODULE_SUMMARIES,
  PRESET_COPY,
  applyModuleDependencies,
  customProjectConfig,
  enabledImplementedModules,
  presetProjectConfig,
  type ImplementedModuleId,
  type ProjectConfig,
  type ProjectPresetId,
} from "../lib/projectConfig";

export type NewGalaxyOptions = {
  kind: "empty" | "generated";
  size: GalaxySize;
  territoryMode: TerritoryMode;
  name: string;
  project: ProjectConfig;
};

type NewGalaxyDialogProps = {
  open: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (options: NewGalaxyOptions) => void;
};

const PRESETS: ProjectPresetId[] = [
  "universe",
  "narrative",
  "strategic",
  "custom",
];

const TERRITORY_OPTIONS: {
  value: TerritoryMode;
  title: string;
  detail: string;
}[] = [
  {
    value: "voronoi_shaky",
    title: "Shaky sectors",
    detail: "Organic borders around each star. The usual starting look.",
  },
  {
    value: "voronoi_soft",
    title: "Soft sectors",
    detail: "Rounded tiles with gaps; matching claims merge.",
  },
  {
    value: "voronoi",
    title: "Sector tiles",
    detail: "Clean geometric sectors grown from each star.",
  },
  {
    value: "soi",
    title: "Spheres of influence",
    detail: "Circular claims that meet halfway between stars.",
  },
];

export function NewGalaxyDialog({
  open,
  busy = false,
  onCancel,
  onConfirm,
}: NewGalaxyDialogProps) {
  const [preset, setPreset] = useState<ProjectPresetId>("universe");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"empty" | "generated">("generated");
  const [size, setSize] = useState<GalaxySize>("medium");
  const [territoryMode, setTerritoryMode] =
    useState<TerritoryMode>("voronoi_shaky");
  const [customModules, setCustomModules] = useState(() =>
    applyModuleDependencies({ cartography: true, worldbuilding: true }),
  );
  const [mapOpen, setMapOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panel = useDialogFocus(open, busy ? undefined : onCancel);

  const project = useMemo<ProjectConfig>(() => {
    if (preset === "custom") return customProjectConfig(customModules);
    return presetProjectConfig(preset);
  }, [preset, customModules]);

  if (!open) return null;

  const reset = () => {
    setPreset("universe");
    setName("");
    setKind("generated");
    setSize("medium");
    setTerritoryMode("voronoi_shaky");
    setCustomModules(
      applyModuleDependencies({ cartography: true, worldbuilding: true }),
    );
    setMapOpen(false);
    setError(null);
  };

  const close = () => {
    if (busy) return;
    reset();
    onCancel();
  };

  const confirm = () => {
    if (busy) return;
    const trimmed = name.trim();
    if (trimmed.length > 120) {
      setError("Use a shorter project name.");
      return;
    }
    onConfirm({
      kind,
      size,
      territoryMode,
      name: trimmed,
      project,
    });
    reset();
  };

  const toggleModule = (id: ImplementedModuleId, enabled: boolean) => {
    if (id === "cartography") return;
    setCustomModules((current) => {
      const next = { ...current, [id]: enabled };
      if (!enabled) {
        for (const other of IMPLEMENTED_MODULE_IDS) {
          if (MODULE_DEPENDENCIES[other].includes(id)) next[other] = false;
        }
      }
      return applyModuleDependencies(next);
    });
  };

  return (
    <div
      className="gmm-dialog-backdrop"
      role="presentation"
    >
      <div
        ref={panel}
        tabIndex={-1}
        className="gmm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-title"
        aria-describedby="new-project-lead"
      >
        <header className="gmm-dialog-header">
          <div>
            <p className="gmm-kicker">New project</p>
            <h2 id="new-project-title" className="gmm-dialog-title">
              What do you want to create?
            </h2>
            <p id="new-project-lead" className="gmm-lead">
              Choose a starting point. You can change the systems later without
              losing the galaxy you build.
            </p>
          </div>
          <button
            type="button"
            className="gmm-icon-btn"
            onClick={close}
            disabled={busy}
            aria-label="Cancel new project"
          >
            ×
          </button>
        </header>

        <div className="gmm-dialog-body">
          <fieldset className="gmm-fieldset">
            <legend className="sr-only">Project type</legend>
            <div
              className="gmm-choice-grid"
              role="radiogroup"
              aria-label="Project type"
            >
              {PRESETS.map((id) => {
                const selected = preset === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`gmm-choice${selected ? " gmm-choice-selected" : ""}`}
                    onClick={() => setPreset(id)}
                    disabled={busy}
                  >
                    <span className="gmm-choice-title">{PRESET_COPY[id].title}</span>
                    <span className="gmm-choice-detail">{PRESET_COPY[id].summary}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>

          <label className="gmm-field">
            <span className="gmm-label">Project name</span>
            <input
              className="gmm-input"
              value={name}
              maxLength={120}
              placeholder="Optional — a name is chosen if you leave this blank"
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              disabled={busy}
            />
          </label>

          {preset === "custom" && (
            <fieldset className="gmm-fieldset">
              <legend className="gmm-label">Systems for this project</legend>
              <p className="gmm-help">
                Cartography stays on. Turning a system off hides its tools and
                pauses its rules. Saved data is kept.
              </p>
              <ul className="gmm-module-list">
                {IMPLEMENTED_MODULE_IDS.map((id) => {
                  const locked = id === "cartography";
                  const checked = project.modules[id];
                  return (
                    <li key={id}>
                      <label className={`gmm-check${locked ? " gmm-check-locked" : ""}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={busy || locked}
                          onChange={(e) => toggleModule(id, e.target.checked)}
                        />
                        <span>
                          <span className="gmm-check-title">{MODULE_LABELS[id]}</span>
                          <span className="gmm-check-detail">{MODULE_SUMMARIES[id]}</span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </fieldset>
          )}

          <section className="gmm-summary" aria-live="polite">
            <p className="gmm-label">This project will start with</p>
            <p className="gmm-summary-text">
              {enabledImplementedModules(project)
                .map((id) => MODULE_LABELS[id])
                .join(" · ")}
            </p>
            <p className="gmm-help">
              {kind === "generated"
                ? `A generated ${size} galaxy, about ${SIZE_SYSTEM_COUNT[size]} systems.`
                : "An empty map, ready for stars you place yourself."}{" "}
              Territory style can be changed later.
            </p>
          </section>

          <div className="gmm-disclosure">
            <button
              type="button"
              className="gmm-btn gmm-btn-ghost"
              aria-expanded={mapOpen}
              onClick={() => setMapOpen((v) => !v)}
              disabled={busy}
            >
              {mapOpen ? "Hide map options" : "Adjust map options"}
            </button>
            {mapOpen && (
              <div className="gmm-disclosure-panel">
                <fieldset className="gmm-fieldset">
                  <legend className="gmm-label">How the map begins</legend>
                  <div className="gmm-segment" role="radiogroup" aria-label="Map beginning">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={kind === "generated"}
                      className={`gmm-btn${kind === "generated" ? " gmm-btn-primary" : " gmm-btn-secondary"}`}
                      onClick={() => setKind("generated")}
                      disabled={busy}
                    >
                      Generate a galaxy
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={kind === "empty"}
                      className={`gmm-btn${kind === "empty" ? " gmm-btn-primary" : " gmm-btn-secondary"}`}
                      onClick={() => setKind("empty")}
                      disabled={busy}
                    >
                      Empty map
                    </button>
                  </div>
                </fieldset>

                {kind === "generated" && (
                  <fieldset className="gmm-fieldset">
                    <legend className="gmm-label">Galaxy size</legend>
                    <div className="gmm-segment" role="radiogroup" aria-label="Galaxy size">
                      {(["small", "medium", "large"] as const).map((value) => (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={size === value}
                          className={`gmm-btn${size === value ? " gmm-btn-primary" : " gmm-btn-secondary"}`}
                          onClick={() => setSize(value)}
                          disabled={busy}
                        >
                          {value}
                          <span className="gmm-btn-meta">
                            ~{SIZE_SYSTEM_COUNT[value]} · {GALAXY_MAP_SIZE[value]}
                          </span>
                        </button>
                      ))}
                    </div>
                  </fieldset>
                )}

                <fieldset className="gmm-fieldset">
                  <legend className="gmm-label">Territory appearance</legend>
                  <div className="gmm-choice-grid gmm-choice-grid-compact">
                    {TERRITORY_OPTIONS.map((option) => {
                      const selected = territoryMode === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          className={`gmm-choice${selected ? " gmm-choice-selected" : ""}`}
                          onClick={() => setTerritoryMode(option.value)}
                          disabled={busy}
                        >
                          <span className="gmm-choice-title">{option.title}</span>
                          <span className="gmm-choice-detail">{option.detail}</span>
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              </div>
            )}
          </div>

          {(kind === "generated" &&
            (project.modules.campaign || project.modules.military)) && (
            <p className="gmm-help">
              Generated maps start with stars and worlds, not factions. Add
              factions in Edit Galaxy before structured turns or fleets can
              begin.
            </p>
          )}

          {error && (
            <p className="gmm-error" role="alert">
              {error}
            </p>
          )}
        </div>

        <footer className="gmm-dialog-footer">
          <button
            type="button"
            className="gmm-btn gmm-btn-secondary"
            onClick={close}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="gmm-btn gmm-btn-primary"
            onClick={confirm}
            disabled={busy}
            aria-busy={busy}
          >
            {busy ? "Creating…" : "Create project"}
          </button>
        </footer>
      </div>
    </div>
  );
}
