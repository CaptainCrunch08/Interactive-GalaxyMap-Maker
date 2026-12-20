import { describe, expect, it } from "vitest";
import { readJson } from "../functions/_shared/http";
import { rateLimit } from "../functions/_shared/limits";
import { isSameOriginRequest } from "../functions/api/_middleware";
import { fakeEnv } from "./cloudflareFakes";

const ORIGIN = "https://galaxymapmaker.com";

function streamingRequest(chunks: number, chunkBytes: number, pulled: { count: number }) {
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled.count >= chunks) return controller.close();
      pulled.count++;
      controller.enqueue(new Uint8Array(chunkBytes).fill(0x20));
    },
  });
  return new Request(`${ORIGIN}/api/x`, {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json" },
    duplex: "half",
  } as RequestInit);
}

describe("readJson", () => {
  it("parses JSON within the limit", async () => {
    const req = new Request(`${ORIGIN}/api/x`, {
      method: "POST",
      body: JSON.stringify({ a: 1 }),
      headers: { "Content-Type": "application/json" },
    });
    await expect(readJson(req, 100)).resolves.toEqual({ a: 1 });
  });

  it("rejects a declared oversized body without reading it", async () => {
    const req = new Request(`${ORIGIN}/api/x`, {
      method: "POST",
      body: "{}",
      headers: { "Content-Type": "application/json", "Content-Length": "5000" },
    });
    await expect(readJson(req, 100)).rejects.toMatchObject({ status: 413 });
  });

  it("stops reading a streamed body once it exceeds the limit", async () => {
    const pulled = { count: 0 };
    const req = streamingRequest(1000, 1024, pulled);
    await expect(readJson(req, 10 * 1024)).rejects.toMatchObject({
      status: 413,
      body: { code: "body_too_large" },
    });
    expect(pulled.count).toBeLessThan(20);
  });

  it("requires a JSON content type", async () => {
    const req = new Request(`${ORIGIN}/api/x`, {
      method: "POST",
      body: "{}",
      headers: { "Content-Type": "text/plain" },
    });
    await expect(readJson(req)).rejects.toMatchObject({ status: 415 });
  });
});

describe("isSameOriginRequest", () => {
  const req = (method: string, headers: Record<string, string>) =>
    new Request(`${ORIGIN}/api/maps`, { method, headers });

  it("allows safe methods from anywhere", () => {
    expect(isSameOriginRequest(req("GET", { Origin: "https://evil.example" }))).toBe(true);
  });

  it("allows same-origin writes", () => {
    expect(isSameOriginRequest(req("POST", { Origin: ORIGIN }))).toBe(true);
    expect(isSameOriginRequest(req("PUT", { "Sec-Fetch-Site": "same-origin" }))).toBe(true);
  });

  it("rejects cross-site and unattributed writes", () => {
    expect(isSameOriginRequest(req("POST", { Origin: "https://evil.example" }))).toBe(false);
    expect(isSameOriginRequest(req("DELETE", { "Sec-Fetch-Site": "cross-site" }))).toBe(false);
    expect(isSameOriginRequest(req("POST", {}))).toBe(false);
  });
});

describe("rateLimit", () => {
  it("allows up to the limit per window, then 429 with Retry-After", async () => {
    const { env } = fakeEnv();
    const t = Date.UTC(2026, 11, 20, 0, 0, 10);
    for (let i = 0; i < 3; i++) await rateLimit(env, "k", 3, 60, t);
    await expect(rateLimit(env, "k", 3, 60, t)).rejects.toMatchObject({
      status: 429,
      body: { code: "rate_limited", retryAfter: 50 },
    });
    await expect(rateLimit(env, "other", 3, 60, t)).resolves.toBeUndefined();
    await expect(rateLimit(env, "k", 3, 60, t + 60_000)).resolves.toBeUndefined();
  });
});
