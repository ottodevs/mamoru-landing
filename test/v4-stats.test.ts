import { expect, test } from "bun:test";
import { SPLITS, TABS, dayOf, pnlOf, seriesOf, splitOf, totalOf } from "../src/components/v4/stats-data";

const c = (v: number) => Math.round(v * 100);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

test("every split adds up to its tab's total and to 100%", () => {
  for (const tab of TABS)
    for (const by of SPLITS) {
      const rows = splitOf(tab, by);
      expect(sum(rows.map((r) => r.usd))).toBe(totalOf(tab));
      expect(sum(rows.map((r) => r.pct))).toBe(100);
    }
});

test("Global is Yield plus Spot, day by day and in all", () => {
  const at = (tab: "yield" | "spot", day: string) => seriesOf(tab).find((d) => d.day === day) ?? { yield: 0, price: 0 };
  for (const d of seriesOf("global")) {
    expect(c(d.yield)).toBe(c(at("yield", d.day).yield + at("spot", d.day).yield));
    expect(c(d.price)).toBe(c(at("yield", d.day).price + at("spot", d.day).price));
  }
  expect(c(pnlOf("global").net)).toBe(c(pnlOf("yield").net + pnlOf("spot").net));
});

test("the chart ends at the total, and Spot earns no yield", () => {
  for (const tab of TABS) expect(seriesOf(tab).at(-1)!.value).toBe(totalOf(tab));
  expect(pnlOf("spot").yield).toBe(0);
  expect(dayOf("spot").yield).toBe(0);
});
