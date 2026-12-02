import { beforeEach, describe, expect, test } from "bun:test";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, parseAbi } from "viem";
import { lineState, ownersSection, sortLines, summarize } from "../src/ops-owners";
import {
  buildLines,
  clearOwnerCache,
  computeOwnerReading,
  loadOwnerReading,
  methodsOf,
  OWNER_FRESH_MS,
  type OwnerReading,
  ownerCallData,
  PASSKEY_SHARED_SIGNER,
  parseOwnerAggregate,
  readSafes,
  REFRESH_MIN_MS,
  SAFE7579_ADAPTER,
  type SafeRead,
  type SignerRow,
} from "../src/owner-invariant";

const abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)",
]);

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const RECOVERY = "0x4444444444444444444444444444444444444444";
const SENTINEL = "0x0000000000000000000000000000000000000001";

type Safe = { owners: string[]; threshold: number; modules?: string[] };
type Res = { success: boolean; returnData: `0x${string}` };

/** What aggregate3 answers for each address: a Safe, nothing deployed, or a revert. */
function answer(per: (Safe | "none" | "revert")[]): `0x${string}` {
  const res: Res[] = per.flatMap((p): Res[] => {
    if (p === "none") return [0, 1, 2].map(() => ({ success: true, returnData: "0x" }));
    if (p === "revert") return [0, 1, 2].map(() => ({ success: false, returnData: "0x" }));
    return [
      { success: true, returnData: encodeFunctionResult({ abi, functionName: "getOwners", result: p.owners as `0x${string}`[] }) },
      { success: true, returnData: encodeFunctionResult({ abi, functionName: "getThreshold", result: BigInt(p.threshold) }) },
      { success: true, returnData: encodeAbiParameters([{ type: "address[]" }, { type: "address" }], [(p.modules ?? [SAFE7579_ADAPTER]) as `0x${string}`[], SENTINEL]) },
    ];
  });
  return encodeFunctionResult({ abi, functionName: "aggregate3", result: res });
}

const safe = (owners: string[], threshold = 1, modules: string[] = [SAFE7579_ADAPTER]): Extract<SafeRead, { kind: "safe" }> => ({ kind: "safe", owners, threshold, modules, moreModules: false });

describe("parseOwnerAggregate", () => {
  test("a Safe, an address without code and a revert", () => {
    const got = parseOwnerAggregate([A, B, OTHER], answer([{ owners: [PASSKEY_SHARED_SIGNER], threshold: 1 }, "none", "revert"]));
    expect(got[0]).toEqual(safe([PASSKEY_SHARED_SIGNER]));
    expect(got[1]).toEqual({ kind: "none" });
    expect(got[2]).toBeNull();
  });

  test("the call data asks getOwners, getThreshold and getModulesPaginated of each address", () => {
    const { args } = decodeFunctionData({ abi, data: ownerCallData([A, B]) });
    const calls = args[0] as readonly { target: string }[];
    expect(calls.map((c) => c.target.toLowerCase())).toEqual([A, A, A, B, B, B]);
  });

  test("a length that does not match is an error, not a guess", () => {
    expect(() => parseOwnerAggregate([A, B], answer(["none"]))).toThrow();
  });
});

describe("methodsOf: two methods, or one signer and one recovery", () => {
  test("one passkey owner is below the minimum (every account today)", () => {
    expect(methodsOf(safe([PASSKEY_SHARED_SIGNER]))).toEqual({ signing: 1, recovery: 0, total: 1, ok: false });
  });
  test("two owners at threshold 1 meet it", () => {
    expect(methodsOf(safe([PASSKEY_SHARED_SIGNER, OTHER])).ok).toBe(true);
  });
  test("two owners at threshold 2 do not: losing one locks the account", () => {
    expect(methodsOf(safe([PASSKEY_SHARED_SIGNER, OTHER], 2)).ok).toBe(false);
  });
  test("one owner plus a known recovery module meets it; the 7579 adapter never counts", () => {
    expect(methodsOf(safe([PASSKEY_SHARED_SIGNER], 1, [SAFE7579_ADAPTER, RECOVERY]), [RECOVERY])).toEqual({ signing: 1, recovery: 1, total: 2, ok: true });
    expect(methodsOf(safe([PASSKEY_SHARED_SIGNER], 1, [SAFE7579_ADAPTER, RECOVERY])).ok).toBe(false);
  });
});

const row = (over: Partial<SignerRow>): SignerRow => ({ account_key: "aaaaaaaa-0000", user_id: "u1", chain_id: 8453, address: A, owners_json: JSON.stringify([PASSKEY_SHARED_SIGNER]), env: "prod", is_test: 0, ...over });

describe("buildLines", () => {
  test("every D1 row on its chain, plus a deployed Safe on another chain without a row; no code and no row is not listed", () => {
    const rows = [row({}), row({ account_key: "bbbbbbbb-0000", address: B })];
    const reads = new Map<number, Map<string, SafeRead>>([
      [8453, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])], [B, { kind: "none" }]])],
      [143, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])], [B, { kind: "none" }]])],
    ]);
    const lines = buildLines(rows, reads);
    expect(lines.map((l) => [l.accountKey, l.chainId, l.d1 === null ? "no row" : "row", l.chain?.kind])).toEqual([
      ["aaaaaaaa-0000", 8453, "row", "safe"],
      ["bbbbbbbb-0000", 8453, "row", "none"],
      ["aaaaaaaa-0000", 143, "no row", "safe"],
    ]);
  });

  test("an address a chain did not answer is 'not read', never 'no owners', on its own chain and on the others", () => {
    const lines = buildLines([row({})], new Map([[8453, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])]])]]));
    expect(lines.map((l) => [l.chainId, lineState(l)])).toEqual([[8453, "below"], [143, "unread"]]);
    const none = buildLines([row({})], new Map());
    expect(none.map((l) => [l.chainId, l.d1 === null, lineState(l)])).toEqual([[8453, false, "unread"], [143, true, "unread"]]);
  });

  test("more D1 rows than one reading covers: the reading says it was cut", async () => {
    const rows = [row({}), row({ account_key: "bbbbbbbb-0000", address: B })];
    let bound = 0;
    const db = { prepare: () => { const st = { bind: (n: number) => ((bound = n), st), all: async () => ({ results: rows.slice(0, bound), success: true }), first: async () => null }; return st; } };
    const fetchFn = async () => new Response("no", { status: 500 });
    const r = await computeOwnerReading({ db: db as never, rpcUrls: { 8453: "https://rpc.example", 143: "https://rpc.example" }, fetchFn: fetchFn as never }, Date.now(), 1);
    expect(r.truncated).toEqual({ cap: 1 });
    expect(new Set(r.lines.map((l) => l.accountKey))).toEqual(new Set(["aaaaaaaa-0000"]));
  });
});

describe("readSafes", () => {
  test("one eth_call per chunk to Multicall3 on the configured RPC; the public pool is not asked when it answered", async () => {
    const calls: string[] = [];
    const fetchFn = async (url: string, init?: RequestInit) => {
      calls.push(url);
      const parsed = JSON.parse(String(init?.body)) as unknown;
      if (Array.isArray(parsed)) {
        // The eth_getCode batch that confirms "no code": B has none.
        expect(parsed.map((p: { method: string; params: string[] }) => [p.method, p.params[0]])).toEqual([["eth_getCode", B]]);
        return new Response(JSON.stringify(parsed.map((p: { id: number }) => ({ jsonrpc: "2.0", id: p.id, result: "0x" }))));
      }
      const body = parsed as { method: string; params: [{ to: string; data: `0x${string}` }] };
      expect(body.method).toBe("eth_call");
      const asked = (decodeFunctionData({ abi, data: body.params[0].data }).args[0] as readonly { target: string }[]).filter((_, i) => i % 3 === 0);
      const result = answer(asked.map((c) => (c.target.toLowerCase() === A ? { owners: [PASSKEY_SHARED_SIGNER], threshold: 1 } : "none")));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
    };
    const got = await readSafes({ chainId: 8453, name: "Base", pool: "base" }, [A, B, A.toUpperCase().replace("0X", "0x")], { rpcUrls: "https://rpc.example", fetchFn, deadlineMs: 2_000 });
    expect(calls).toEqual(["https://rpc.example", "https://rpc.example"]);
    expect(got.get(A)).toEqual(safe([PASSKEY_SHARED_SIGNER]));
    expect(got.get(B)).toEqual({ kind: "none" });
  });

  test("empty answers where eth_getCode finds code are 'not read', not 'not deployed'", async () => {
    const fetchFn = async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as unknown;
      if (Array.isArray(parsed)) return new Response(JSON.stringify(parsed.map((p: { id: number }) => ({ id: p.id, result: "0x6080" }))));
      return new Response(JSON.stringify({ result: answer(["none"]) }));
    };
    const got = await readSafes({ chainId: 8453, name: "Base", pool: "base" }, [A], { rpcUrls: "https://rpc.example", fetchFn, deadlineMs: 2_000 });
    expect(got.has(A)).toBe(false);
  });

  test("a public answer counts only when two hosts agree", async () => {
    let n = 0;
    const fetchFn = async (_url: string, init?: RequestInit) => {
      n += 1;
      const body = JSON.parse(String(init?.body)) as { params: [{ data: `0x${string}` }] };
      const count = (decodeFunctionData({ abi, data: body.params[0].data }).args[0] as readonly unknown[]).length / 3;
      // Every host gives a different owner: nothing may be taken.
      const owner = `0x${String(n).padStart(40, "5")}`;
      return new Response(JSON.stringify({ result: answer(Array.from({ length: count }, () => ({ owners: [owner], threshold: 1 }))) }));
    };
    const got = await readSafes({ chainId: 143, name: "Monad", pool: "monad" }, [A], { fetchFn, deadlineMs: 2_000, rotation: 0 });
    expect(got.size).toBe(0);
  });
});

function memoryKv() {
  const store = new Map<string, string>();
  return { store, kv: { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => void store.set(k, v), delete: async (k: string) => void store.delete(k), list: async () => ({ keys: [], list_complete: true }) } };
}

const reading = (asOf: string): OwnerReading => ({ asOf, lines: [], chains: [] });

describe("loadOwnerReading: cache an hour, refresh throttled on the Worker", () => {
  beforeEach(() => clearOwnerCache());

  test("served from cache within the hour, computed again after it", async () => {
    const { kv } = memoryKv();
    let computed = 0;
    const compute = async () => reading(`r${++computed}`);
    const t0 = 1_800_000_000_000;
    expect((await loadOwnerReading(kv, compute, { now: t0 })).reading.asOf).toBe("r1");
    expect((await loadOwnerReading(kv, compute, { now: t0 + OWNER_FRESH_MS - 1 })).reading.asOf).toBe("r1");
    clearOwnerCache(); // another isolate: KV alone serves it
    expect((await loadOwnerReading(kv, compute, { now: t0 + 1_000 })).reading.asOf).toBe("r1");
    expect((await loadOwnerReading(kv, compute, { now: t0 + OWNER_FRESH_MS })).reading.asOf).toBe("r2");
    expect(computed).toBe(2);
  });

  test("a refresh within the minimum interval is refused with the time it opens, even without KV", async () => {
    let computed = 0;
    const compute = async () => reading(`r${++computed}`);
    const t0 = 1_800_000_000_000;
    await loadOwnerReading(undefined, compute, { now: t0 });
    const refused = await loadOwnerReading(undefined, compute, { now: t0 + REFRESH_MIN_MS - 1, refresh: true });
    expect(refused.refusedUntil).toBe(t0 + REFRESH_MIN_MS);
    expect(refused.reading.asOf).toBe("r1");
    const accepted = await loadOwnerReading(undefined, compute, { now: t0 + REFRESH_MIN_MS, refresh: true });
    expect(accepted.refusedUntil).toBeUndefined();
    expect(accepted.reading.asOf).toBe("r2");
    expect(computed).toBe(2);
  });

  test("parallel loads share one computation", async () => {
    let computed = 0;
    const compute = async () => {
      computed += 1;
      await new Promise((r) => setTimeout(r, 10));
      return reading("r");
    };
    await Promise.all([loadOwnerReading(undefined, compute, { now: 1 }), loadOwnerReading(undefined, compute, { now: 1 })]);
    expect(computed).toBe(1);
  });
});

describe("ownersSection", () => {
  const lines = buildLines(
    [row({}), row({ account_key: "bbbbbbbb-0000", address: B }), row({ account_key: "cccccccc-0000", address: OTHER, is_test: 1 })],
    new Map([
      [8453, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])], [B, safe([PASSKEY_SHARED_SIGNER, OTHER])], [OTHER, safe([PASSKEY_SHARED_SIGNER])]])],
      [143, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])], [B, { kind: "none" }], [OTHER, { kind: "none" }]])],
    ]),
  );
  const held = new Map([["aaaaaaaa-0000", { held: 12.5, floor: false }], ["bbbbbbbb-0000", { held: 40, floor: true }]]);

  test("count of accounts below the minimum: per account, not per chain; test accounts apart", () => {
    expect(summarize(lines)).toEqual({ below: 1, deployed: 2, unread: 0, testBelow: 1 });
  });

  test("sorted by balance, accounts without a figure last", () => {
    expect(sortLines(lines, held).map((l) => `${l.accountKey.slice(0, 1)}${l.chainId}`)).toEqual(["b8453", "a8453", "a143", "c8453"]);
  });

  test("renders the count, the rows and a refresh button that is off until the Worker would take it", () => {
    const now = 1_800_000_000_000;
    const load = { reading: { asOf: new Date(now).toISOString(), lines, chains: [] }, storedAt: now };
    const html = ownersSection(load, held, { csrf: "tok", now: now + 1_000 }).html;
    expect(html).toContain("1 of 2 accounts below the minimum");
    expect(html).toContain("Test accounts below it, not counted: 1.");
    expect(html).toContain("differs from chain");
    expect(html).toContain("no row on this chain");
    expect(html).toMatch(/<button class="link" type="submit" disabled/);
    expect(html.indexOf("bbbbbbbb")).toBeLessThan(html.indexOf("aaaaaaaa"));
    const later = ownersSection(load, held, { csrf: "tok", now: now + REFRESH_MIN_MS }).html;
    expect(later).not.toMatch(/type="submit" disabled/);
    const refused = ownersSection({ ...load, refusedUntil: now + REFRESH_MIN_MS }, held, { csrf: "tok", now: now + 1_000 }).html;
    expect(refused).toContain("Not refreshed");
    const cut = ownersSection({ ...load, reading: { ...load.reading, truncated: { cap: 2000 } } }, held, { csrf: "tok", now }).html;
    expect(cut).toContain("only the oldest 2,000 accounts");
  });
});
