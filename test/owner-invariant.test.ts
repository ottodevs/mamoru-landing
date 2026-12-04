import { beforeEach, describe, expect, test } from "bun:test";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, parseAbi, toFunctionSelector } from "viem";
import { lineState, ownersSection, passkeyCopies, sortLines, summarize, unlistedNote } from "../src/ops-owners";
import {
  buildLines,
  clearOwnerCache,
  computeOwnerReading,
  loadOwnerReading,
  methodsOf,
  OWNER_FRESH_MS,
  type OwnerReading,
  ownerCallData,
  fetchOwnerSets,
  type OwnerSet,
  PASSKEY_SHARED_SIGNER,
  parseOwnerAggregate,
  RECOVERY_MODULE,
  RECOVERY_MODULE_CODEHASH,
  RECOVERY_MODULE_READS,
  readSafes,
  REFRESH_MIN_MS,
  SAFE7579_ADAPTER,
  type SafeRead,
  type SignerRow,
  unlistedUnread,
} from "../src/owner-invariant";

const abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)",
  "function isModuleEnabled(address module) view returns (bool)",
  "function getGuardians(address wallet) view returns (address[])",
  "function threshold(address wallet) view returns (uint256)",
]);

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const GUARDIAN = "0x4444444444444444444444444444444444444444";
const SENTINEL = "0x0000000000000000000000000000000000000001";

/** A Safe; `recovery` is what the module answers for it: guardians and threshold, "revert", or "nocode" (empty answers). */
type Safe = { owners: string[]; threshold: number; modules?: string[]; enabled?: boolean; recovery?: { guardians: string[]; threshold: number } | "revert" | "nocode" };
type Res = { success: boolean; returnData: `0x${string}` };

const guardianAnswers = (g: { guardians: string[]; threshold: number }): Res[] => [
  { success: true, returnData: encodeFunctionResult({ abi, functionName: "getGuardians", result: g.guardians as `0x${string}`[] }) },
  { success: true, returnData: encodeFunctionResult({ abi, functionName: "threshold", result: BigInt(g.threshold) }) },
];

/** What aggregate3 answers for each address: a Safe, nothing deployed, or a revert. The module has code unless told. */
function answer(per: (Safe | "none" | "revert")[]): `0x${string}` {
  const res: Res[] = per.flatMap((p): Res[] => {
    // An address without code: the four Safe calls are empty; the module (it has code) answers no guardians.
    if (p === "none") return [...[0, 1, 2, 3].map(() => ({ success: true, returnData: "0x" as const })), ...guardianAnswers({ guardians: [], threshold: 0 })];
    if (p === "revert") return [0, 1, 2, 3, 4, 5].map(() => ({ success: false, returnData: "0x" }));
    const rec = p.recovery ?? { guardians: [], threshold: 0 };
    return [
      { success: true, returnData: encodeFunctionResult({ abi, functionName: "getOwners", result: p.owners as `0x${string}`[] }) },
      { success: true, returnData: encodeFunctionResult({ abi, functionName: "getThreshold", result: BigInt(p.threshold) }) },
      { success: true, returnData: encodeAbiParameters([{ type: "address[]" }, { type: "address" }], [(p.modules ?? [SAFE7579_ADAPTER]) as `0x${string}`[], SENTINEL]) },
      { success: true, returnData: encodeFunctionResult({ abi, functionName: "isModuleEnabled", result: p.enabled ?? false }) },
      ...(rec === "revert" ? [0, 1].map(() => ({ success: false, returnData: "0x" as const })) : rec === "nocode" ? [0, 1].map(() => ({ success: true, returnData: "0x" as const })) : guardianAnswers(rec)),
    ];
  });
  return encodeFunctionResult({ abi, functionName: "aggregate3", result: res });
}

const NO_RECOVERY = { enabled: false, guardians: [], threshold: 0 };
const safe = (owners: string[], threshold = 1, modules: string[] = [SAFE7579_ADAPTER], recovery: { enabled: boolean; guardians: string[]; threshold: number } = NO_RECOVERY): Extract<SafeRead, { kind: "safe" }> => ({
  kind: "safe",
  owners,
  threshold,
  modules,
  moreModules: false,
  recovery,
});
const withGuardian = (enabled = true) => safe([PASSKEY_SHARED_SIGNER], 1, enabled ? [SAFE7579_ADAPTER, RECOVERY_MODULE] : [SAFE7579_ADAPTER], { enabled, guardians: [GUARDIAN], threshold: 1 });

describe("parseOwnerAggregate", () => {
  test("a Safe, an address without code and a revert", () => {
    const got = parseOwnerAggregate([A, B, OTHER], answer([{ owners: [PASSKEY_SHARED_SIGNER], threshold: 1 }, "none", "revert"]));
    expect(got[0]).toEqual(safe([PASSKEY_SHARED_SIGNER]));
    expect(got[1]).toEqual({ kind: "none" });
    expect(got[2]).toBeNull();
  });

  test("the call data asks each Safe four things and the recovery module two about it", () => {
    const { args } = decodeFunctionData({ abi, data: ownerCallData([A, B]) });
    const calls = args[0] as readonly { target: string; callData: `0x${string}` }[];
    const M = RECOVERY_MODULE;
    expect(calls.map((c) => c.target.toLowerCase())).toEqual([A, A, A, A, M, M, B, B, B, B, M, M]);
    expect(decodeFunctionData({ abi, data: calls[3].callData })).toEqual({ functionName: "isModuleEnabled", args: [expect.stringMatching(/^0x088f6cfd8bb1ddb1bb069ccb3fc1a98927d233f2$/i)] });
    expect(decodeFunctionData({ abi, data: calls[10].callData }).args).toEqual([expect.stringMatching(new RegExp(`^${B}$`, "i"))]);
  });

  test("guardians are read with the module enabled; a failed guardian read then is 'not read', never 'no recovery'", () => {
    const got = parseOwnerAggregate(
      [A, B, OTHER],
      answer([
        { owners: [PASSKEY_SHARED_SIGNER], threshold: 1, modules: [SAFE7579_ADAPTER, RECOVERY_MODULE], enabled: true, recovery: { guardians: [GUARDIAN], threshold: 1 } },
        { owners: [PASSKEY_SHARED_SIGNER], threshold: 1, enabled: true, recovery: "revert" },
        { owners: [PASSKEY_SHARED_SIGNER], threshold: 1, enabled: false, recovery: "revert" },
      ]),
    );
    expect(got[0]).toEqual(withGuardian());
    expect(got[1]).toBeNull();
    expect(got[2]).toEqual(safe([PASSKEY_SHARED_SIGNER]));
  });

  test("a module without code on a chain answers empty: no guardians, the Safe still read", () => {
    const [got] = parseOwnerAggregate([A], answer([{ owners: [PASSKEY_SHARED_SIGNER], threshold: 1, enabled: true, recovery: "nocode" }]));
    expect(got).toEqual(safe([PASSKEY_SHARED_SIGNER], 1, [SAFE7579_ADAPTER], { enabled: true, guardians: [], threshold: 0 }));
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
  test("one owner plus a guardian of the enabled recovery module meets it", () => {
    expect(methodsOf(withGuardian())).toEqual({ signing: 1, recovery: 1, total: 2, ok: true });
  });
  test("a guardian does not count while the module is off, below its threshold, or with none set", () => {
    expect(methodsOf(withGuardian(false)).ok).toBe(false);
    expect(methodsOf(safe([PASSKEY_SHARED_SIGNER], 1, [RECOVERY_MODULE], { enabled: true, guardians: [GUARDIAN], threshold: 2 })).ok).toBe(false);
    expect(methodsOf(safe([PASSKEY_SHARED_SIGNER], 1, [RECOVERY_MODULE], { enabled: true, guardians: [], threshold: 0 })).ok).toBe(false);
  });
  test("a guardian that is also the owner never counts: losing that key loses signing and recovery", () => {
    expect(methodsOf(safe([GUARDIAN], 1, [RECOVERY_MODULE], { enabled: true, guardians: [GUARDIAN], threshold: 1 }))).toEqual({ signing: 1, recovery: 0, total: 1, ok: false });
    expect(methodsOf(safe([PASSKEY_SHARED_SIGNER, OTHER], 2, [RECOVERY_MODULE], { enabled: true, guardians: [OTHER, GUARDIAN], threshold: 2 })).ok).toBe(false);
    expect(methodsOf(safe([PASSKEY_SHARED_SIGNER, OTHER], 2, [RECOVERY_MODULE], { enabled: true, guardians: [OTHER, GUARDIAN], threshold: 1 })).ok).toBe(true);
  });
  test("the Safe as its own guardian never counts: it approves only with the owners it would replace", () => {
    const own = safe([PASSKEY_SHARED_SIGNER], 1, [RECOVERY_MODULE], { enabled: true, guardians: [A], threshold: 1 });
    expect(methodsOf(own, A).ok).toBe(false);
    expect(methodsOf(own, A.toUpperCase().replace("0X", "0x")).ok).toBe(false);
    expect(methodsOf(own, B).ok).toBe(true);
  });
  test("two owners at threshold 2 plus a working guardian meet it: recovery restores a lost signer", () => {
    expect(methodsOf(safe([PASSKEY_SHARED_SIGNER, OTHER], 2, [RECOVERY_MODULE], { enabled: true, guardians: [GUARDIAN], threshold: 1 })).ok).toBe(true);
  });
});

const row = (over: Partial<SignerRow>): SignerRow => ({ account_key: "aaaaaaaa-0000", user_id: "u1", chain_id: 8453, address: A, owners_json: JSON.stringify([PASSKEY_SHARED_SIGNER]), env: "prod", is_test: 0, ...over });

describe("buildLines", () => {
  test("every D1 row on its chain, plus a deployed Safe on another chain without a row; no code and no row is not listed", () => {
    const rows = [row({}), row({ account_key: "bbbbbbbb-0000", address: B })];
    const reads = new Map<number, Map<string, SafeRead>>([
      [8453, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])], [B, { kind: "none" }]])],
      [143, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])], [B, { kind: "none" }]])],
      [1, new Map<string, SafeRead>([[A, { kind: "none" }], [B, safe([PASSKEY_SHARED_SIGNER])]])],
    ]);
    const lines = buildLines(rows, reads);
    expect(lines.map((l) => [l.accountKey, l.chainId, l.d1 === null ? "no row" : "row", l.chain?.kind])).toEqual([
      ["aaaaaaaa-0000", 8453, "row", "safe"],
      ["bbbbbbbb-0000", 8453, "row", "none"],
      ["aaaaaaaa-0000", 143, "no row", "safe"],
      ["bbbbbbbb-0000", 1, "no row", "safe"],
    ]);
  });

  test("the owner set of the Base account and the passkey flags of the row reach every line of that user", () => {
    const set: OwnerSet = { backup: GUARDIAN, kind: "recovery-file", verifiedAt: "2026-12-02T00:00:00Z", owners: null };
    const rows = [row({ passkey_backup_eligible: 1, passkey_backed_up: 0 }), row({ account_key: "aaaaaaaa-mon", chain_id: 143, address: B })];
    const lines = buildLines(rows, new Map(), undefined, new Map([["aaaaaaaa-0000", set]]));
    expect(lines.every((l) => l.ownerSet === set)).toBe(true);
    expect(lines[0].passkey).toEqual({ be: 1, bs: 0 });
    expect(lines[1].passkey).toEqual({ be: null, bs: null });
  });

  test("a row without a user id takes only its own account's owner set, never another's", () => {
    const set: OwnerSet = { backup: GUARDIAN, kind: "wallet", verifiedAt: "t", owners: null };
    const lines = buildLines([row({ user_id: "" }), row({ account_key: "bbbbbbbb-0000", user_id: "", address: B })], new Map(), undefined, new Map([["aaaaaaaa-0000", set]]));
    expect(lines.map((l) => [l.accountKey, l.ownerSet])).toEqual([["aaaaaaaa-0000", set], ["bbbbbbbb-0000", null]]);
  });

  test("an address a chain did not answer is 'not read' on its own chain; on a chain without its row it is counted, not listed", () => {
    const lines = buildLines([row({})], new Map([[8453, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])]])]]));
    expect(lines.map((l) => [l.chainId, lineState(l)])).toEqual([[8453, "below"]]);
    const none = buildLines([row({})], new Map());
    expect(none.map((l) => [l.chainId, l.d1 === null, lineState(l)])).toEqual([[8453, false, "unread"]]);
    expect(unlistedUnread([row({})], new Map())).toEqual([{ chainId: 143, count: 1 }, { chainId: 1, count: 1 }]);
  });

  test("no Ethereum RPC answering, or nothing on Ethereum: no Ethereum line per account, one count at most", () => {
    const rows = [row({}), row({ account_key: "bbbbbbbb-0000", user_id: "u2", address: B }), row({ account_key: "aaaaaaaa-mon", chain_id: 143, address: A })];
    const base = new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])], [B, safe([PASSKEY_SHARED_SIGNER])]]);
    const monad = new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])], [B, { kind: "none" }]]);
    // Ethereum did not answer at all (no RPC configured, public hosts disagreeing).
    const unread = new Map([[8453, base], [143, monad]]);
    expect(buildLines(rows, unread).some((l) => l.chainId === 1)).toBe(false);
    expect(unlistedUnread(rows, unread)).toEqual([{ chainId: 1, count: 2 }]);
    expect(unlistedNote(unlistedUnread(rows, unread))).toBe(" Ethereum did not answer for 2 addresses without an account row there; a Safe there would not be counted.");
    // Ethereum answered: no code at either address. No line and no count.
    const read = new Map([[8453, base], [143, monad], [1, new Map<string, SafeRead>([[A, { kind: "none" }], [B, { kind: "none" }]])]]);
    expect(buildLines(rows, read).some((l) => l.chainId === 1)).toBe(false);
    expect(unlistedUnread(rows, read)).toEqual([]);
    expect(unlistedNote(unlistedUnread(rows, read))).toBe("");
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
      const asked = (decodeFunctionData({ abi, data: body.params[0].data }).args[0] as readonly { target: string }[]).filter((_, i) => i % 6 === 0);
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
      const count = (decodeFunctionData({ abi, data: body.params[0].data }).args[0] as readonly unknown[]).length / 6;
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

  test("while one request computes, another is served the stored reading and never awaits the other's computation", async () => {
    const { kv } = memoryKv();
    const t0 = 1_800_000_000_000;
    await loadOwnerReading(kv, async () => reading("r1"), { now: t0 });
    let release: () => void = () => undefined;
    const slow = loadOwnerReading(kv, () => new Promise<OwnerReading>((r) => (release = () => r(reading("r2")))), { now: t0 + OWNER_FRESH_MS, refresh: true });
    let computed = 0;
    const other = async () => ((computed += 1), reading("r3"));
    const plain = await loadOwnerReading(kv, other, { now: t0 + OWNER_FRESH_MS + 1 });
    expect(plain.reading.asOf).toBe("r1");
    const click = await loadOwnerReading(kv, other, { now: t0 + OWNER_FRESH_MS + 2, refresh: true });
    expect(click.reading.asOf).toBe("r1");
    expect(click.refusedUntil).toBeGreaterThan(t0 + OWNER_FRESH_MS + 2);
    expect(computed).toBe(0);
    release();
    expect((await slow).reading.asOf).toBe("r2");
  });
});

describe("ownersSection", () => {
  const lines = buildLines(
    [row({}), row({ account_key: "bbbbbbbb-0000", user_id: "u2", address: B }), row({ account_key: "cccccccc-0000", user_id: "u3", address: OTHER, is_test: 1 })],
    new Map([
      [8453, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])], [B, safe([PASSKEY_SHARED_SIGNER, OTHER])], [OTHER, safe([PASSKEY_SHARED_SIGNER])]])],
      [143, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])], [B, { kind: "none" }], [OTHER, { kind: "none" }]])],
      [1, new Map<string, SafeRead>([[A, withGuardian()], [B, { kind: "none" }], [OTHER, { kind: "none" }]])],
    ]),
  );
  const held = new Map([["aaaaaaaa-0000", { held: 12.5, floor: false }], ["bbbbbbbb-0000", { held: 40, floor: true }]]);

  test("count of accounts below the minimum: per account, not per chain; test accounts apart", () => {
    expect(summarize(lines)).toEqual({ below: 1, deployed: 2, unread: 0, testBelow: 1 });
  });

  test("one user's Base and Monad rows (two account keys, one user id) are one account: Base ok, Monad below is 1 of 1", () => {
    const rows = [row({ account_key: "base-u1", address: A }), row({ account_key: "monad-u1", chain_id: 143, address: B })];
    const reads = new Map([
      [8453, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER, OTHER])], [B, { kind: "none" }]])],
      [143, new Map<string, SafeRead>([[A, { kind: "none" }], [B, safe([PASSKEY_SHARED_SIGNER])]])],
      [1, new Map<string, SafeRead>([[A, { kind: "none" }], [B, { kind: "none" }]])],
    ]);
    const l = buildLines(rows, reads);
    expect(summarize(l)).toEqual({ below: 1, deployed: 1, unread: 0, testBelow: 0 });
    const now = 1_800_000_000_000;
    expect(ownersSection({ reading: { asOf: new Date(now).toISOString(), lines: l, chains: [] }, storedAt: now }, new Map(), { csrf: "t", now }).html).toContain("1 of 1 account below the minimum");
    // Test rows stay apart, per user too.
    const t = buildLines(rows.map((r) => ({ ...r, is_test: 1 })), reads);
    expect(summarize(t)).toEqual({ below: 0, deployed: 0, unread: 0, testBelow: 1 });
  });

  test("sorted by balance, accounts without a figure last", () => {
    expect(sortLines(lines, held).map((l) => `${l.accountKey.slice(0, 1)}${l.chainId}`)).toEqual(["b8453", "a8453", "a143", "a1", "c8453"]);
  });

  test("renders the count, the rows and a refresh button that is off until the Worker would take it", () => {
    const now = 1_800_000_000_000;
    const load = { reading: { asOf: new Date(now).toISOString(), lines, chains: [] }, storedAt: now };
    const html = ownersSection(load, held, { csrf: "tok", now: now + 1_000 }).html;
    expect(html).toContain("1 of 2 accounts below the minimum");
    expect(html).toContain("Test accounts below it, not counted: 1.");
    expect(html).toContain("differs from chain");
    expect(html).toContain("no row on this chain");
    expect(html).toContain("1 of 1 guardian");
    expect(html).toContain("Base, Monad and Ethereum");
    expect(html).toContain("passkey copies unknown");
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

describe("recovery module: same address and ABI as ottodevs/mamoru packages/account/guardian", () => {
  test("address, code hash and the read selectors", () => {
    expect(RECOVERY_MODULE).toBe("0x088f6cfD8BB1dDb1BB069CCb3fc1A98927D233f2".toLowerCase());
    expect(RECOVERY_MODULE_CODEHASH).toBe("0xd1d497d06956a300c318dd3df28e7cbaf64dc509bf9e8674753c4f69fd50746a");
    expect(RECOVERY_MODULE_READS).toEqual(["function getGuardians(address _wallet) view returns (address[])", "function threshold(address _wallet) view returns (uint256)"]);
    // getGuardians(address) and threshold(address): what the call data sends to the module.
    expect(RECOVERY_MODULE_READS.map((f) => toFunctionSelector(f))).toEqual(["0xf18858ab", "0xc86ec2bf"]);
    const sent = (decodeFunctionData({ abi, data: ownerCallData([A]) }).args[0] as readonly { target: string; callData: string }[]).slice(4);
    expect(sent.map((c) => [c.target.toLowerCase(), c.callData.slice(0, 10)])).toEqual([[RECOVERY_MODULE, "0xf18858ab"], [RECOVERY_MODULE, "0xc86ec2bf"]]);
  });
});

describe("D1 extras", () => {
  test("passkey copies from BE/BS; null is unknown, never 'no backup'", () => {
    expect(passkeyCopies({ be: 1, bs: 1 })).toBe("passkey synced");
    expect(passkeyCopies({ be: 1, bs: 0 })).toBe("passkey not backed up yet");
    expect(passkeyCopies({ be: 0, bs: 0 })).toBe("passkey device-bound");
    expect(passkeyCopies({ be: null, bs: 1 })).toBe("passkey copies unknown");
  });

  test("owner sets: parsed by account key; a missing table reads as none", async () => {
    const rows = [
      { account_key: "k1", backup: GUARDIAN.toUpperCase().replace("0X", "0x"), backup_kind: "wallet", verified_at: "t", owners_json: JSON.stringify([PASSKEY_SHARED_SIGNER, GUARDIAN]) },
      { account_key: "k2", backup: B, backup_kind: "recovery-file", verified_at: "t", owners_json: null },
      { account_key: "k3", backup: B, backup_kind: "other", verified_at: "t", owners_json: null },
    ];
    const db = (fail: boolean) => ({ prepare: () => { const st = { bind: () => st, all: async () => { if (fail) throw new Error("no such table: account_owner_sets"); return { results: rows, success: true }; }, first: async () => null }; return st; } });
    const got = await fetchOwnerSets(db(false) as never);
    expect(got.get("k1")).toEqual({ backup: GUARDIAN, kind: "wallet", verifiedAt: "t", owners: [PASSKEY_SHARED_SIGNER, GUARDIAN] });
    expect(got.get("k2")?.owners).toBeNull();
    expect(got.has("k3")).toBe(false);
    expect((await fetchOwnerSets(db(true) as never)).size).toBe(0);
  });

  test("the owner set's backup is named among the owners, and a chain that differs from it is flagged", () => {
    const set: OwnerSet = { backup: OTHER, kind: "recovery-file", verifiedAt: "t", owners: [PASSKEY_SHARED_SIGNER, OTHER] };
    const lines = buildLines([row({})], new Map([[8453, new Map<string, SafeRead>([[A, safe([PASSKEY_SHARED_SIGNER])]])]]), undefined, new Map([["aaaaaaaa-0000", set]]));
    const now = 1_800_000_000_000;
    const html = ownersSection({ reading: { asOf: new Date(now).toISOString(), lines, chains: [] }, storedAt: now }, new Map(), { csrf: "t", now }).html;
    expect(html).toContain("Owner set: recovery file");
    expect(html).toContain("confirmed on the home Safe");
    expect(html).toContain("differs from chain");
  });
});
