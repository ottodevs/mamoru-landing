import { describe, expect, test } from "bun:test";
import { linked, UPDATES, updateDate, updateText } from "../src/updates";

describe("weekly updates", () => {
  test("newest first, one a week, numbered without gaps", () => {
    UPDATES.forEach((u, i) => {
      expect(u.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(u.number).toBe(UPDATES.length - i);
      const older = UPDATES[i + 1];
      // DeltaV counts one a week, Sunday to Saturday in UTC.
      const week = (d: string) => Math.floor((Date.parse(`${d}T00:00:00Z`) / 86_400_000 + 4) / 7);
      if (older) expect(week(u.date)).toBeGreaterThan(week(older.date));
    });
  });

  test("the posted text: every line of the entry, once, under DeltaV's limit", () => {
    for (const u of UPDATES) {
      const text = updateText(u);
      const lines = text.split("\n");
      for (const s of u.sections) for (const l of [s.heading, ...(s.list ?? []).map((x) => `- ${x}`), ...(s.body ?? [])]) expect(lines.filter((x) => x === l)).toHaveLength(1);
      expect(text.length).toBeLessThan(2_000);
      expect(text).not.toMatch(/[—–]/);
      expect(text).not.toMatch(/0x[0-9a-f]{6}|@[a-z0-9-]+\.[a-z]/i);
    }
  });

  test("the first one is the one that went out on 31 December 2026, to the character", () => {
    const first = updateText(UPDATES.at(-1)!);
    expect(first).toHaveLength(1_123);
    expect(new Bun.CryptoHasher("sha256").update(first).digest("hex")).toBe("2a6966079ea828bcd5d190f11f357028f29e3b3158dd1d4cd672c49b2e8c65a5");
  });
});

test("dates and links on the page", () => {
  expect(updateDate("2026-12-31")).toBe("31 December 2026");
  expect(linked("Public at https://app.mamoru.lol/stats.")).toEqual([{ text: "Public at " }, { text: "app.mamoru.lol/stats", href: "https://app.mamoru.lol/stats" }, { text: "." }]);
  expect(linked("Seen https://app.mamoru.lol/stats?")[1]).toEqual({ text: "app.mamoru.lol/stats", href: "https://app.mamoru.lol/stats" });
  expect(linked("no link")).toEqual([{ text: "no link" }]);
});
