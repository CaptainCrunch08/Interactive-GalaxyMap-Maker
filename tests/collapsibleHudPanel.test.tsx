/**
 * @vitest-environment jsdom
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { CollapsibleHudPanel } from "../src/components/strategic/CollapsibleHudPanel";
import { HexTileNavigator } from "../src/components/strategic/HexTileNavigator";
import { StationMazeNavigator } from "../src/components/strategic/StationMazeNavigator";
import { useCampaignStore } from "../src/store/useCampaignStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(node: ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(node);
  });
}

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
});

describe("CollapsibleHudPanel", () => {
  it("exposes a heading, disclosure button, and labelled body", () => {
    render(
      <CollapsibleHudPanel title="Hex list">
        <p>Tile choices</p>
      </CollapsibleHudPanel>,
    );

    const heading = document.querySelector("h2");
    const button = document.querySelector("button");
    const bodyId = button?.getAttribute("aria-controls");
    const body = bodyId ? document.getElementById(bodyId) : null;

    expect(heading?.textContent).toBe("Hex list");
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(body).not.toBeNull();
    expect(body?.hidden).toBe(false);
    expect(body?.textContent).toContain("Tile choices");
    expect(document.querySelector("section")?.getAttribute("aria-labelledby")).toBe(
      heading?.id,
    );
  });

  it("keeps the controlled body in the document while collapsed", () => {
    render(
      <CollapsibleHudPanel title="Terrain">
        <p>Legend</p>
      </CollapsibleHudPanel>,
    );

    const button = document.querySelector("button")!;
    act(() => {
      button.click();
    });

    const body = document.getElementById(button.getAttribute("aria-controls")!);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(body).not.toBeNull();
    expect(body?.hidden).toBe(true);
    expect(body?.textContent).toContain("Legend");
  });

  it("toggles with a click and leaves header actions independent", () => {
    let closed = 0;
    render(
      <CollapsibleHudPanel
        title="Site of a Famous Battle"
        headerRight={
          <button type="button" onClick={() => closed++}>
            Close
          </button>
        }
      >
        <p>Plaque details</p>
      </CollapsibleHudPanel>,
    );

    const toggle = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Site of a Famous Battle"),
    )!;
    const close = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Close",
    )!;

    act(() => {
      close.click();
    });
    expect(closed).toBe(1);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    act(() => {
      toggle.click();
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("uses a native button that can receive keyboard focus", () => {
    render(
      <CollapsibleHudPanel title="Hint">
        <p>Drag to rotate</p>
      </CollapsibleHudPanel>,
    );

    const button = document.querySelector("button")!;
    expect(button.getAttribute("type")).toBe("button");
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });
});

describe("HexTileNavigator collapsibility", () => {
  it("keeps a static heading unless collapse is requested", () => {
    const planet = useCampaignStore.getState().campaign.planets.find(
      (item) => item.type !== "warp_gate",
    );
    expect(planet).toBeTruthy();

    render(<HexTileNavigator planet={planet!} />);
    expect(document.querySelector("h2")?.textContent).toBe("Hex list");
    expect(document.querySelector("button[aria-expanded]")).toBeNull();
  });

  it("toggles Show empty hexes with Enter", () => {
    const planet = useCampaignStore.getState().campaign.planets.find(
      (item) => item.type !== "warp_gate",
    );
    render(<HexTileNavigator planet={planet!} />);

    const box = document.querySelector(
      'input[type="checkbox"]',
    ) as HTMLInputElement;
    const before = document.querySelectorAll("ul li").length;
    box.focus();
    act(() => {
      box.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });

    expect(box.checked).toBe(true);
    expect(document.querySelectorAll("ul li").length).toBeGreaterThan(before);
  });

  it("reports the hex under focus and the hex that is chosen", () => {
    const planet = useCampaignStore.getState().campaign.planets.find(
      (item) => item.type !== "warp_gate",
    );
    const hovers: Array<number | null> = [];
    const chosen: number[] = [];
    render(
      <HexTileNavigator
        planet={planet!}
        onHoverTile={(index) => hovers.push(index)}
        onSelectedTileChange={(index) => chosen.push(index)}
      />,
    );

    const button = document.querySelector("ul button") as HTMLButtonElement;
    act(() => {
      button.focus();
    });
    expect(hovers.at(-1)).toEqual(expect.any(Number));

    act(() => {
      button.click();
    });
    expect(chosen).toEqual([hovers.at(-1)]);
    expect(button.className).toContain("outliner-item-active");
  });

  it("uses a disclosure heading on the strategic overlay", () => {
    const planet = useCampaignStore.getState().campaign.planets.find(
      (item) => item.type !== "warp_gate",
    );
    render(<HexTileNavigator planet={planet!} collapsible />);
    const toggle = document.querySelector("button[aria-expanded]");
    expect(toggle).not.toBeNull();
    expect(document.querySelector("h2")?.textContent).toBe("Hex list");
    expect(toggle?.getAttribute("aria-controls")).toBeTruthy();
  });
});

describe("StationMazeNavigator collapsibility", () => {
  it("keeps a static heading unless collapse is requested", () => {
    const source = useCampaignStore.getState().campaign.planets[0];
    expect(source).toBeTruthy();
    const planet = { ...source!, type: "warp_gate" as const };

    render(<StationMazeNavigator planet={planet} />);
    expect(document.querySelector("h2")?.textContent).toBe("Station corridors");
    expect(document.querySelector("button[aria-expanded]")).toBeNull();
  });
});
