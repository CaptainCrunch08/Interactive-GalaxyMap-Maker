/**
 * @vitest-environment jsdom
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import axe from "axe-core";

const pages = [
  "public/accessibility.html",
  "public/privacy.html",
  "public/terms.html",
  "public/contact.html",
];

describe("static policy pages", () => {
  for (const page of pages) {
    it(`has no serious axe violations on ${page}`, async () => {
      const html = readFileSync(resolve(page), "utf8");
      document.open();
      document.write(html);
      document.close();
      const results = await axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag22aa"] },
      });
      const serious = results.violations.filter(
        (violation) =>
          violation.impact === "serious" || violation.impact === "critical",
      );
      expect(serious.map((violation) => violation.id)).toEqual([]);
    });
  }
});
