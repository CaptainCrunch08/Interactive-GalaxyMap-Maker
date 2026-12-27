/**
 * @vitest-environment jsdom
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import axe from "axe-core";
import { AccountEligibilityDialog, Dialog, SignInDialog } from "../src/components/AccountDialogs";
import { CloudApiError } from "../src/lib/cloudMapsApi";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  startSignIn: vi.fn(),
  checkRegistrationEligibility: vi.fn(),
  confirmAccountEligibility: vi.fn(),
  completeGoogleSignIn: vi.fn(),
  fetchMe: vi.fn(),
}));
vi.mock("../src/lib/cloudMapsApi", async () => ({
  ...(await vi.importActual<typeof import("../src/lib/cloudMapsApi")>("../src/lib/cloudMapsApi")),
  ...api,
}));

let root: Root;
let host: HTMLDivElement;
let googleCallback: (response: { credential?: string }) => void;

beforeEach(() => {
  vi.resetAllMocks();
  api.startSignIn.mockResolvedValue({ clientId: "test-client", nonce: "nonce" });
  window.google = {
    accounts: {
      id: {
        initialize: (config) => void (googleCallback = config.callback),
        renderButton: () => undefined,
        disableAutoSelect: () => undefined,
      },
    },
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete window.google;
});

const render = (node: ReactNode) => act(async () => root.render(node));
const title = () => document.querySelector("h1")!.textContent;
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === name)!;
const click = (name: string) => act(async () => button(name).click());

async function fill(age: string, country: string) {
  await act(async () => {
    const input = document.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, age);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const select = document.querySelector("select")!;
    select.value = country;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function expectAccessible() {
  const results = await axe.run(host, { rules: { "color-contrast": { enabled: false } } });
  expect(results.violations.map((v) => v.id)).toEqual([]);
}

describe("SignInDialog", () => {
  it("does not start Google sign-in until the questions are passed", async () => {
    api.checkRegistrationEligibility.mockResolvedValue(undefined);
    await render(<SignInDialog onSignedIn={() => undefined} />);
    await expectAccessible();
    await click("Create an account");
    expect(title()).toBe("Create an account");
    await expectAccessible();
    expect(api.startSignIn).not.toHaveBeenCalled();
    await fill("43", "US");
    await click("Continue");
    expect(api.checkRegistrationEligibility).toHaveBeenCalledWith(43, "US");
    expect(api.startSignIn).toHaveBeenCalledTimes(1);
  });

  it("asks neutrally: no default country and no stated requirement", async () => {
    await render(<SignInDialog onSignedIn={() => undefined} />);
    await click("Create an account");
    expect(document.querySelector("select")!.value).toBe("");
    const text = document.querySelector('[role="dialog"]')!.cloneNode(true) as HTMLElement;
    text.querySelector("select")!.remove();
    expect(text.textContent).not.toMatch(/18|adult|older|minimum|United States/i);
  });

  it("names each invalid field and focuses the first one", async () => {
    await render(<SignInDialog onSignedIn={() => undefined} />);
    await click("Create an account");
    await click("Continue");
    const input = document.querySelector("input")!;
    const select = document.querySelector("select")!;
    for (const field of [input, select]) {
      expect(field.getAttribute("aria-invalid")).toBe("true");
      const [error] = field.getAttribute("aria-describedby")!.split(" ");
      expect(document.getElementById(error!)!.textContent).toMatch(/^(Enter|Select) your/);
    }
    expect(document.activeElement).toBe(input);
    expect(api.checkRegistrationEligibility).not.toHaveBeenCalled();
    await expectAccessible();
  });

  it("offers the local editor and existing sign-in after an ineligible answer", async () => {
    api.checkRegistrationEligibility.mockRejectedValue(
      new CloudApiError("no", 403, { code: "ineligible" }),
    );
    await render(<SignInDialog onSignedIn={() => undefined} onClose={() => undefined} />);
    await click("Create an account");
    await fill("12", "US");
    await click("Continue");
    expect(title()).toBe("Account not available");
    expect(document.activeElement).toBe(document.querySelector('[role="dialog"]'));
    expect(document.body.textContent).toContain("editor without an account");
    expect(button("Continue without signing in")).toBeTruthy();
    expect(api.startSignIn).not.toHaveBeenCalled();
    await expectAccessible();
    await click("Sign in to an existing account");
    expect(api.startSignIn).toHaveBeenCalledTimes(1);
  });

  it("asks the questions when Google sign-in finds no account", async () => {
    api.completeGoogleSignIn.mockRejectedValue(
      new CloudApiError("no", 403, { code: "eligibility_required" }),
    );
    await render(<SignInDialog returning onSignedIn={() => undefined} />);
    await act(async () => googleCallback({ credential: "token" }));
    expect(title()).toBe("Create an account");
    expect(document.querySelector("select")).toBeTruthy();
  });
});

describe("AccountEligibilityDialog", () => {
  it("confirms the account and passes on its refreshed state", async () => {
    const next = { id: "u1", email: "a@example.test", displayName: null, needsEligibility: false };
    api.confirmAccountEligibility.mockResolvedValue(undefined);
    api.fetchMe.mockResolvedValue(next);
    const onConfirmed = vi.fn();
    await render(<AccountEligibilityDialog onConfirmed={onConfirmed} onClose={() => undefined} />);
    await expectAccessible();
    await fill("43", "US");
    await click("Continue");
    expect(onConfirmed).toHaveBeenCalledWith(next);
  });

  it("keeps account download and deletion reachable after an ineligible answer", async () => {
    api.confirmAccountEligibility.mockRejectedValue(
      new CloudApiError("no", 403, { code: "ineligible" }),
    );
    const onAccountOptions = vi.fn();
    await render(
      <AccountEligibilityDialog
        onConfirmed={() => undefined}
        onAccountOptions={onAccountOptions}
        onClose={() => undefined}
      />,
    );
    await fill("12", "US");
    await click("Continue");
    expect(title()).toBe("Cloud saving not available");
    await expectAccessible();
    await click("Download or delete account…");
    expect(onAccountOptions).toHaveBeenCalled();
  });
});

describe("Dialog", () => {
  it("keeps focus in place when the parent re-renders with a new close handler", async () => {
    const view = (close: () => void) => (
      <Dialog title="Test" onClose={close}>
        <button type="button">Inside</button>
      </Dialog>
    );
    await render(view(() => undefined));
    button("Inside").focus();
    const close = vi.fn();
    await render(view(close));
    expect(document.activeElement).toBe(button("Inside"));
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(close).toHaveBeenCalledTimes(1);
  });
});
