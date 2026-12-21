import { describe, expect, it } from "vitest";
import {
  MAX_CAMPAIGN_ALLOWANCE_BYTES,
  MAX_CAMPAIGN_BYTES,
  campaignLimitFor,
  requestLimitFor,
} from "../functions/_shared/limits";
import { limitCampaignReads } from "../functions/_shared/readLimit";

describe("campaign size limits", () => {
  it("caps ordinary cloud campaigns at 8 MiB plus a 64 KiB envelope", () => {
    expect(MAX_CAMPAIGN_BYTES).toBe(8 * 1024 * 1024);
    expect(requestLimitFor(MAX_CAMPAIGN_BYTES)).toBe(MAX_CAMPAIGN_BYTES + 64 * 1024);
    expect(campaignLimitFor()).toBe(MAX_CAMPAIGN_BYTES);
  });

  it("allows an operator-set legacy allowance up to 32 MiB", () => {
    expect(campaignLimitFor({ size_limit_bytes: 23 * 1024 * 1024 })).toBe(23 * 1024 * 1024);
    expect(campaignLimitFor({ size_limit_bytes: 40 * 1024 * 1024 })).toBe(MAX_CAMPAIGN_ALLOWANCE_BYTES);
  });
});

describe("campaign read budget", () => {
  it("allows a normal polling burst and then asks the client to retry", () => {
    const user = `reader-${crypto.randomUUID()}`;
    const now = Date.now();
    for (let i = 0; i < 300; i++) limitCampaignReads(user, now);
    expect(() => limitCampaignReads(user, now)).toThrow(/Too many campaign reads/);
    expect(() => limitCampaignReads(user, now + 60_000)).not.toThrow();
  });
});
