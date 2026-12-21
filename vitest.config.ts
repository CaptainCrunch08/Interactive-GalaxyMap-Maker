import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environmentMatchGlobs: [
      ["tests/axe-static.test.ts", "jsdom"],
      ["tests/collapsibleHudPanel.test.tsx", "jsdom"],
    ],
  },
});
