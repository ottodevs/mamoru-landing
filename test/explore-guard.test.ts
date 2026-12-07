import { describe, expect, test } from "bun:test";
import { internalOnlyOnProd } from "../src/staging-preview";

describe("design explorations never public on prod", () => {
  test("prod answers /explore and below as internal-only", () => {
    expect(internalOnlyOnProd("/explore", {})).toBe(true);
    expect(internalOnlyOnProd("/explore/", {})).toBe(true);
    expect(internalOnlyOnProd("/explore/ops/desk/", {})).toBe(true);
  });
  test("other paths and the staging channel are untouched", () => {
    expect(internalOnlyOnProd("/", {})).toBe(false);
    expect(internalOnlyOnProd("/explorer", {})).toBe(false);
    expect(internalOnlyOnProd("/explore/ops/", { DEPLOY_CHANNEL: "staging" })).toBe(false);
  });
});
