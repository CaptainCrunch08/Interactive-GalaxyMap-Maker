/**
 * @vitest-environment jsdom
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import axe from "axe-core";
import { DeleteAccountDialog } from "../src/components/AccountDialogs";
import type { DeletionPreview } from "../src/lib/cloudMapsApi";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../src/lib/cloudMapsApi", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/cloudMapsApi")>("../src/lib/cloudMapsApi");
  return {
    ...actual,
    startSignIn: async () => ({ clientId: "test-client", nonce: "nonce" }),
  };
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(node: ReactNode, width = 1024) {
  host = document.createElement("div");
  host.style.width = `${width}px`;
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

const preview: DeletionPreview = {
  recentAuth: true,
  campaigns: [
    {
      id: "solo",
      name: "Solo Galaxy",
      otherMembers: 0,
      members: [],
    },
    {
      id: "shared",
      name: "Shared Galaxy",
      otherMembers: 1,
      members: [{ playerId: "p-member", displayName: "Pat", role: "player" }],
    },
  ],
};

function dialog(overrides: Partial<Parameters<typeof DeleteAccountDialog>[0]> = {}) {
  return (
    <DeleteAccountDialog
      preview={preview}
      loading={false}
      busy={false}
      error={null}
      reviewNotice={null}
      acknowledged={false}
      transferTargets={{ shared: "p-member" }}
      onAcknowledged={() => undefined}
      onTransferTarget={() => undefined}
      onTransfer={() => undefined}
      onExport={() => undefined}
      onReauthenticated={() => undefined}
      onDelete={() => undefined}
      onBack={() => undefined}
      {...overrides}
    />
  );
}

describe("DeleteAccountDialog", () => {
  it("lists owned campaigns, shared members, optional transfer and export, and confirmation", () => {
    render(dialog());
    expect(document.body.textContent).toContain("Solo Galaxy");
    expect(document.body.textContent).toContain("No other members.");
    expect(document.body.textContent).toContain("Shared Galaxy");
    expect(document.body.textContent).toContain("Shared with 1 other member.");
    expect(document.body.textContent).toContain("Neither step is required.");
    expect(document.getElementById("transfer-shared")).toBeTruthy();
    expect([...document.querySelectorAll("button")].some((button) => button.textContent === "Download account data")).toBe(
      true,
    );
    const confirm = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete account permanently",
    );
    expect(confirm?.disabled).toBe(true);
  });

  it("asks for the same Google account when recent authentication is missing", () => {
    render(dialog({ preview: { ...preview, recentAuth: false }, acknowledged: true }));
    expect(document.body.textContent).toContain("Confirm the same Google account");
    const confirm = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete account permanently",
    );
    expect(confirm?.disabled).toBe(true);
  });

  it("keeps the dialog usable on a narrow screen and has no serious axe violations", async () => {
    render(dialog({ acknowledged: true, reviewNotice: "Campaign ownership changed. Review the updated list before deleting." }), 320);
    const panel = document.querySelector("[role=dialog]");
    expect(panel?.className).toContain("max-w-md");
    expect(panel?.className).toContain("overflow-y-auto");
    expect(panel?.className).toContain("w-full");
    const results = await axe.run(document.body, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag22aa"] },
    });
    const serious = results.violations.filter(
      (violation) => violation.impact === "serious" || violation.impact === "critical",
    );
    expect(serious.map((violation) => violation.id)).toEqual([]);
  });
});
