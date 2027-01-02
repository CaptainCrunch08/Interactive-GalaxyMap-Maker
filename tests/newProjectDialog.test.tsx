/**
 * @vitest-environment jsdom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import axe from "axe-core";
import { NewGalaxyDialog } from "../src/components/NewGalaxyDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function renderDialog(
  onConfirm = vi.fn(),
  onCancel = vi.fn(),
) {
  act(() => {
    root.render(
      <NewGalaxyDialog open onCancel={onCancel} onConfirm={onConfirm} />,
    );
  });
  return { onConfirm, onCancel };
}

describe("new project dialog", () => {
  it("creates a fictional universe with default map options", () => {
    const { onConfirm } = renderDialog();
    expect(host.textContent).toContain("What do you want to create?");
    const create = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Create project",
    );
    act(() => create?.click());
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "generated",
        size: "medium",
        territoryMode: "voronoi_shaky",
        project: expect.objectContaining({ preset: "universe" }),
      }),
    );
  });

  it("lets a custom project enable strategic systems", () => {
    const { onConfirm } = renderDialog();
    const custom = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Custom Project"),
    );
    act(() => custom?.click());
    const campaign = [...host.querySelectorAll("label")].find((label) =>
      label.textContent?.includes("Campaign management"),
    );
    const box = campaign?.querySelector("input");
    act(() => box?.click());
    const create = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Create project",
    );
    act(() => create?.click());
    expect(onConfirm.mock.calls[0]?.[0].project.modules.campaign).toBe(true);
    expect(onConfirm.mock.calls[0]?.[0].project.modules.military).toBe(true);
    expect(onConfirm.mock.calls[0]?.[0].project.preset).toBe("custom");
  });

  it("has no serious accessibility violations", async () => {
    renderDialog();
    const results = await axe.run(host, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag22aa"] },
    });
    expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  });
});
