import { useCampaignStore } from "../../store/useCampaignStore";
import {
  IMPLEMENTED_MODULE_IDS,
  MODULE_DEPENDENCIES,
  MODULE_LABELS,
  MODULE_SUMMARIES,
  applyModuleDependencies,
  customProjectConfig,
  resolveProjectConfig,
  type ImplementedModuleId,
} from "../../lib/projectConfig";

export function EditGalaxyProjectPanel() {
  const campaign = useCampaignStore((s) => s.campaign);
  const setProjectConfig = useCampaignStore((s) => s.setProjectConfig);
  const config = resolveProjectConfig(campaign);

  const toggle = (id: ImplementedModuleId, enabled: boolean) => {
    if (id === "cartography") return;
    const next = { ...config.modules, [id]: enabled };
    if (!enabled) {
      for (const other of IMPLEMENTED_MODULE_IDS) {
        if (MODULE_DEPENDENCIES[other].includes(id)) next[other] = false;
      }
    }
    setProjectConfig(customProjectConfig(applyModuleDependencies(next)));
  };

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-xl space-y-4">
        <div>
          <h3 className="font-display text-sm text-cyan uppercase tracking-[0.14em]">
            Project systems
          </h3>
          <p className="text-sm text-muted mt-2 leading-relaxed">
            These settings change which tools and rules this project uses.
            Turning a system off hides its interface and pauses its mechanics.
            Existing fleets, notes, battles, and other saved data stay in the
            project.
          </p>
          {config.legacy && (
            <p className="text-sm text-star mt-2 leading-relaxed">
              This galaxy was created before modular projects. It currently
              keeps the full existing feature set. Changing a system here
              writes a project configuration without deleting campaign data.
            </p>
          )}
        </div>
        <ul className="space-y-2">
          {IMPLEMENTED_MODULE_IDS.map((id) => {
            const locked = id === "cartography";
            return (
              <li key={id} className="hud-panel p-3">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={config.modules[id]}
                    disabled={locked}
                    onChange={(e) => toggle(id, e.target.checked)}
                  />
                  <span>
                    <span className="block text-sm text-star">
                      {MODULE_LABELS[id]}
                      {locked ? " · always on" : ""}
                    </span>
                    <span className="block text-xs text-muted mt-1 leading-relaxed">
                      {MODULE_SUMMARIES[id]}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
