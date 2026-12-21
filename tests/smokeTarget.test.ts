import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { assertSmokeTarget } from "../scripts/stagingTarget.mjs";

describe("smoke target allowlist", () => {
  it("accepts only authorized local and staging origins", () => {
    expect(assertSmokeTarget("local", "http://127.0.0.1:8788")).toBe("http://127.0.0.1:8788");
    expect(assertSmokeTarget("staging", "https://staging.galaxy-map-maker.pages.dev")).toBe(
      "https://staging.galaxy-map-maker.pages.dev",
    );
  });

  it("refuses production, preview aliases, and unverified hosts", () => {
    for (const base of [
      "https://galaxymapmaker.com",
      "https://galaxy-map-maker.pages.dev",
      "https://test-hardening.galaxy-map-maker.pages.dev",
      "https://staging.galaxy-map-maker.pages.dev.evil.example",
      "http://localhost:5173",
    ]) {
      expect(() => assertSmokeTarget("staging", base)).toThrow(/staging\.galaxy-map-maker\.pages\.dev/);
    }
    expect(() => assertSmokeTarget("local", "https://staging.galaxy-map-maker.pages.dev")).toThrow(/Local smoke/);
  });

  it("exits before writing fixtures when the smoke script is pointed at production", () => {
    const res = spawnSync(
      process.execPath,
      ["scripts/smoke-cloud.mjs", "staging", "https://galaxymapmaker.com"],
      { encoding: "utf8" },
    );
    expect(res.status).toBe(1);
    expect(`${res.stderr}${res.stdout}`).toMatch(/staging\.galaxy-map-maker\.pages\.dev/);
    expect(`${res.stderr}${res.stdout}`).not.toMatch(/INSERT INTO users/);
  });
});
