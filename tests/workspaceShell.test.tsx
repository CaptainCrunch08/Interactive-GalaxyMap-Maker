/**
 * @vitest-environment jsdom
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "../src/components/AppShell";
import { GalaxyWorkspace } from "../src/components/app/GalaxyWorkspace";
import { UnsavedLeaveDialog } from "../src/components/app/UnsavedLeaveDialog";
import { formatPlayerLabel } from "../src/lib/guestIdentity";
import { useCampaignStore } from "../src/store/useCampaignStore";
import type { ProjectConfig } from "../src/lib/projectConfig";

vi.mock("../src/views/GalaxyView", () => ({
  GalaxyView: () => <div data-testid="galaxy-map">Galaxy map</div>,
}));
vi.mock("../src/views/SystemView", () => ({
  SystemView: () => <div data-testid="system-map">System map</div>,
}));
vi.mock("../src/views/PlanetView", () => ({
  PlanetView: () => <div data-testid="planet-map">Planet view</div>,
}));
vi.mock("../src/views/StrategicView", () => ({
  StrategicView: () => <div data-testid="strategic-map">Strategic map</div>,
}));
vi.mock("../src/views/TimelineView", () => ({
  TimelineView: () => <div data-testid="timeline-map">Timeline</div>,
}));
vi.mock("../src/components/InspectorPanel", () => ({
  InspectorPanel: () => (
    <aside className="chart-inspector" aria-label="Details">
      Inspector
    </aside>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let narrow = false;

function stubMatchMedia() {
  window.matchMedia = ((query: string) =>
    ({
      matches: query.includes("max-width: 799px") ? narrow : false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
}

function render(node: ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(node);
  });
}

function button(name: string) {
  return [...document.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === name,
  );
}

function universeConfig(modules: Partial<ProjectConfig["modules"]> = {}): ProjectConfig {
  return {
    configVersion: 1,
    preset: "universe",
    modules: {
      cartography: true,
      worldbuilding: true,
      military: false,
      campaign: false,
      economy: false,
      warfare: false,
      diplomacy: false,
      chronicle: false,
      ...modules,
    },
  };
}

beforeEach(() => {
  narrow = false;
  stubMatchMedia();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  useCampaignStore.setState({
    sideMenuOpen: true,
    inspectorOpen: true,
    mapFocus: false,
    viewLevel: "galaxy",
    focusedSystemId: null,
    focusedPlanetId: null,
    selectedSystemId: null,
    selectedFleetId: null,
    mapRoles: {},
    galaxyEditorOpen: false,
    galaxyOverviewOpen: false,
  });
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
});

describe("workspace shell layout", () => {
  it("keeps header, navigation, map, and inspector in one chart table", () => {
    render(<AppShell onOpenLibrary={() => undefined} onOpenSettings={() => undefined} />);

    expect(document.querySelector(".chart-table")).not.toBeNull();
    expect(document.querySelector(".chart-header")).not.toBeNull();
    expect(document.querySelector('[aria-label="Galaxy navigation"]')).not.toBeNull();
    expect(document.querySelector("#main-content")).not.toBeNull();
    expect(document.querySelector('[aria-label="Details"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Map controls"]')).not.toBeNull();
    expect(document.querySelector('a.skip-link')?.getAttribute("href")).toBe("#main-content");
  });

  it("collapses navigation and inspector independently on desktop", () => {
    render(<AppShell />);

    act(() => button("Navigate")?.click());
    expect(document.querySelector('[aria-label="Galaxy navigation"]')).toBeNull();
    expect(document.querySelector('[aria-label="Details"]')).not.toBeNull();

    act(() => button("Details")?.click());
    expect(document.querySelector('[aria-label="Galaxy navigation"]')).toBeNull();
    expect(document.querySelector('[aria-label="Details"]')).toBeNull();

    act(() => button("Navigate")?.click());
    expect(document.querySelector('[aria-label="Galaxy navigation"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Details"]')).toBeNull();
  });

  it("hides both panels in map-focus mode and restores them afterwards", () => {
    render(<AppShell />);
    act(() => button("Map focus")?.click());

    expect(document.querySelector(".chart-table-focus")).not.toBeNull();
    expect(document.querySelector('[aria-label="Galaxy navigation"]')).toBeNull();
    expect(document.querySelector('[aria-label="Details"]')).toBeNull();
    expect(button("Exit map focus")?.getAttribute("aria-pressed")).toBe("true");

    act(() => button("Exit map focus")?.click());
    expect(document.querySelector('[aria-label="Galaxy navigation"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Details"]')).not.toBeNull();
  });

  it("shows only one tool sheet on a narrow screen", () => {
    narrow = true;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    useCampaignStore.setState({ sideMenuOpen: false, inspectorOpen: false });
    render(<AppShell />);

    act(() => button("Navigate")?.click());
    expect(document.querySelector('[aria-label="Galaxy navigation"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Details"]')).toBeNull();

    act(() => button("Details")?.click());
    expect(document.querySelector('[aria-label="Galaxy navigation"]')).toBeNull();
    expect(document.querySelector('[aria-label="Details"]')).not.toBeNull();
  });

  it("keeps the current selection when panels open and close", () => {
    const systemId = useCampaignStore.getState().campaign.systems[0]?.id ?? null;
    useCampaignStore.getState().selectSystem(systemId);
    render(<AppShell />);

    act(() => button("Details")?.click());
    act(() => button("Navigate")?.click());
    act(() => button("Map focus")?.click());
    act(() => button("Exit map focus")?.click());

    expect(useCampaignStore.getState().selectedSystemId).toBe(systemId);
    expect(document.querySelector('[data-testid="galaxy-map"]')).not.toBeNull();
  });

  it("uses the same shell after entering a system", () => {
    const systemId = useCampaignStore.getState().campaign.systems[0]?.id;
    expect(systemId).toBeTruthy();
    useCampaignStore.getState().enterSystem(systemId!);
    render(<AppShell />);

    expect(document.querySelector('[data-testid="system-map"]')).not.toBeNull();
    expect(button("Back")).toBeTruthy();
    expect(document.querySelector('[aria-label="Galaxy navigation"]')).not.toBeNull();
    expect(document.body.textContent).toContain(
      useCampaignStore.getState().campaign.systems[0]?.name,
    );
  });
});

describe("workspace module and role visibility", () => {
  it("hides chronicle tools when the chronicle module is off", () => {
    useCampaignStore.getState().setProjectConfig(universeConfig());
    render(<AppShell />);
    expect(button("Open chronicle")).toBeUndefined();
    expect(button("Start campaign")).toBeUndefined();
  });

  it("shows chronicle tools when the chronicle module is on", () => {
    useCampaignStore.getState().setProjectConfig(universeConfig({ chronicle: true }));
    render(<AppShell />);
    expect(button("Open chronicle")).toBeTruthy();
  });

  it("hides Edit galaxy for a player role", () => {
    const mapId = useCampaignStore.getState().activeMapId;
    useCampaignStore.setState({ mapRoles: { [mapId]: "player" } });
    render(<AppShell />);
    expect(button("Edit galaxy")).toBeUndefined();
    expect(document.body.textContent).toContain(
      "Editing this galaxy is reserved to its owner and game masters.",
    );
  });
});

describe("workspace keyboard and leave dialog", () => {
  it("closes a narrow sheet on Escape before leaving the view", () => {
    narrow = true;
    useCampaignStore.setState({
      sideMenuOpen: true,
      inspectorOpen: false,
      viewLevel: "system",
      focusedSystemId: useCampaignStore.getState().campaign.systems[0]?.id ?? null,
    });
    render(<GalaxyWorkspace onOpen={() => undefined} />);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    expect(useCampaignStore.getState().sideMenuOpen).toBe(false);
    expect(useCampaignStore.getState().viewLevel).toBe("system");
  });

  it("describes leaving without treating a JSON download as the only save", () => {
    const onSave = vi.fn();
    const onDiscard = vi.fn();
    const onCancel = vi.fn();
    render(
      <UnsavedLeaveDialog
        galaxyName="Segmentum Obscurus"
        onSave={onSave}
        onDiscard={onDiscard}
        onCancel={onCancel}
      />,
    );

    expect(document.body.textContent).toContain("Leave Segmentum Obscurus?");
    expect(document.body.textContent).toContain("Changes stay in this browser");
    act(() => button("Stay")?.click());
    expect(onCancel).toHaveBeenCalledOnce();
    act(() => button("Leave")?.click());
    expect(onDiscard).toHaveBeenCalledOnce();
  });
});

describe("player labels and shell styles", () => {
  it("prefers a display name and avoids showing a raw account id", () => {
    expect(formatPlayerLabel("abc", "Riley")).toBe("Riley");
    expect(formatPlayerLabel("gm@example.com")).toBe("gm");
    expect(formatPlayerLabel("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")).toBe("Player aaaa");
  });

  it("docks desktop rails and turns them into exclusive narrow sheets", () => {
    const css = readFileSync("src/index.css", "utf8");
    expect(css).toMatch(/\.chart-rail,\s*\n\.chart-inspector\s*\{[^}]*width:\s*17\.5rem/);
    expect(css).toMatch(/@media \(max-width: 799px\)[\s\S]*\.chart-rail,\s*\n\s*\.chart-inspector\s*\{[^}]*position:\s*absolute/);
    expect(css).toMatch(/\.hud-btn\s*\{[^}]*text-transform:\s*none/);
  });
});
