import { describe, expect, it } from "vitest";
import { battleDateSortKey, formatBattleDate } from "../src/lib/battleResolve";

describe("battle dates", () => {
  it("formats as DD.MM.YYYY", () => {
    expect(formatBattleDate(new Date(2026, 6, 5))).toBe("05.07.2026");
  });

  it("orders dates saved in the older format alongside new ones", () => {
    const old = battleDateSortKey("04.07.026.M41");
    const fresh = battleDateSortKey("05.07.2026");
    expect(old).toBeGreaterThan(0);
    expect(fresh).toBeGreaterThan(old);
    expect(battleDateSortKey("05.07.026.M41")).toBe(fresh);
    expect(battleDateSortKey("not a date")).toBe(0);
  });
});
