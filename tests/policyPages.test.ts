import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (page: string) => readFileSync(resolve(page), "utf8");

describe("draft policy pages", () => {
  it("keeps every policy page in draft and names the approved contact", () => {
    for (const page of ["public/privacy.html", "public/terms.html", "public/contact.html", "public/accessibility.html"]) {
      const html = read(page);
      expect(html).toContain("Draft dated 27 December 2026");
      expect(html).toContain("scottynix@galaxymapmaker.com");
    }
  });

  it("states the approved privacy and terms decisions without filling pending details", () => {
    const privacy = read("public/privacy.html");
    const terms = read("public/terms.html");
    const contact = read("public/contact.html");
    expect(privacy).toContain("Washington State");
    expect(privacy).toContain("Do Not Track");
    expect(privacy).toContain("Google Identity Services");
    expect(privacy).toContain("legal name will be");
    expect(privacy).toContain("mailing address has not been published");
    expect(terms).toContain("State of Washington");
    expect(terms).toContain("do not require arbitration");
    expect(terms).toContain("version 2026-12-27");
    expect(contact).toContain("counter-notice");
    expect(contact).toContain("repeated substantiated copyright");
    expect(contact).toContain("does not claim that DMCA safe-harbor protection has been obtained");
  });

  it("links the privacy policy from the homepage shell", () => {
    const home = read("index.html");
    expect(home).toContain('href="/privacy"');
    expect(home).toContain(">Privacy</a>");
  });
});
