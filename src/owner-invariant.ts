/**
 * Owner invariant (otto/mamoru#487): every account keeps, on every chain its Safe is deployed on, either two methods
 * that can sign or one that signs plus one that recovers. Read only. For each account address and each chain this reads
 * the Safe's owners, threshold and modules (Multicall3 aggregate3, one eth_call per chunk of addresses per RPC) and sets
 * them beside the signer rows D1 holds (`accounts.owners_json`, `account_owner_sets`, the passkey's BE/BS flags). A recovery
 * method is a guardian of Candide's SocialRecoveryModule while the Safe has that module enabled (otto/mamoru-astro#60).
 *
 * Cost: owners change rarely, so a reading is kept for an hour (KV, plus a per-isolate copy) and a manual refresh is
 * refused within REFRESH_MIN_MS of the last reading, on the Worker whatever the page shows. KV is not atomic and takes
 * up to a minute to show a write elsewhere, so the bound is one refresh per isolate per REFRESH_MIN_MS (the per-isolate
 * copy and the shared in-flight computation hold it), behind the allowlisted /ops gate. One refresh is one eth_call per
 * chain per 60 accounts (six sub-calls each, guardians included) on Base, Monad and Ethereum, plus one eth_getCode batch
 * per chunk that has addresses without code, so even that bound costs little.
 *
 * Trust: the configured RPCs first; a public RPC's answer counts only when a second public host gave the same one
 * (rpc-pool.ts `readPooled`), and no RPC is asked before eth_chainId says it serves that chain (`chainGate`): a
 * configured URL for Base set as Ethereum's would otherwise pass Base's Safe off as Ethereum's at the same address.
 * A failed read is "not read", never "no owners". No URL is ever logged or rendered. The deadline stops the run: no
 * further RPC is asked after it and the ones in flight are cancelled.
 */

import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import type { D1Db, D1PreparedStatement, D1Result } from "./d1-infra";
import type { WaitlistKv } from "./list";
import { rpcCall, type OutsideFetch } from "./outside-base";
import { chainGate, hourRotation, ownRpcs, type PoolChain, publicPool, readPooled, RunHealth } from "./rpc-pool";

export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
/** SafeWebAuthnSharedSigner (same address on Base and Monad): the passkey owner. One passkey per Safe. */
export const PASSKEY_SHARED_SIGNER = "0x94a4f6affbd8975951142c3999aeab7ecee555c2";
/** Safe7579 adapter: enabled as a Safe module on every account, it is how the session key acts. Never a recovery method. */
export const SAFE7579_ADAPTER = "0x7579ee8307284f293b1927136486880611f20002";
/**
 * Candide SocialRecoveryModule 0.0.1, same address and runtime code on Base, Monad and Ethereum. Mirrors ottodevs/mamoru
 * `packages/account/guardian/module.ts` (`RECOVERY_MODULE`, `RECOVERY_MODULE_CODEHASH`); the ABI lines below are that
 * package's `socialRecoveryModuleAbi` entries, word for word. This repo does not depend on that package, so a test checks
 * the copy. Its guardians count as a recovery method only while the Safe has it enabled and the guardians reach the
 * module's threshold for that Safe: a disabled module cannot change the owners.
 */
export const RECOVERY_MODULE = "0x088f6cfd8bb1ddb1bb069ccb3fc1a98927d233f2";
/** keccak256 of the module's runtime code as ottodevs/mamoru records it (read on Base, Monad and Ethereum). */
export const RECOVERY_MODULE_CODEHASH = "0xd1d497d06956a300c318dd3df28e7cbaf64dc509bf9e8674753c4f69fd50746a";
/** The module's read functions, as in ottodevs/mamoru `socialRecoveryModuleAbi`. */
export const RECOVERY_MODULE_READS = ["function getGuardians(address _wallet) view returns (address[])", "function threshold(address _wallet) view returns (uint256)"] as const;

export interface OwnerChain {
  chainId: number;
  name: string;
  pool: PoolChain;
}

/** The chains an account's Safe can be deployed on today. */
export const OWNER_CHAINS: readonly OwnerChain[] = [
  { chainId: 8453, name: "Base", pool: "base" },
  { chainId: 143, name: "Monad", pool: "monad" },
  // Ethereum siblings: the same address as the Base Safe, deployed when funds come from Ethereum.
  { chainId: 1, name: "Ethereum", pool: "ethereum" },
];

const SENTINEL = "0x0000000000000000000000000000000000000001";
/** Modules read per Safe; more than this is shown as a floor ("10+"). */
const MODULE_PAGE = 10;
/** Safes per aggregate3 call (PER sub-calls each: SAFE_PER to the Safe, then two to the recovery module). */
const CHUNK = 60;
const SAFE_PER = 4;
const PER = 6;
const TIMEOUT_MS = 3_000;
const PHASE_MS = 2 * TIMEOUT_MS + 250;
const WAVE = 3;
const PUBLIC_PER_RUN = 6;
/** One chain's read gives up after this: the page never waits on a hung RPC. */
export const OWNER_DEADLINE_MS = 12_000;
/** Rows read from D1 at most. */
const ROW_CAP = 2_000;

const abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)",
  "function isModuleEnabled(address module) view returns (bool)",
  ...RECOVERY_MODULE_READS,
]);

/** The recovery module as one Safe has it: enabled or not, its guardians for that Safe and their threshold (0 = none set). */
export interface RecoveryRead {
  enabled: boolean;
  guardians: string[];
  threshold: number;
}

/** What one chain says about one address. `none` = no code there (the Safe is not deployed on this chain). */
export type SafeRead = { kind: "safe"; owners: string[]; threshold: number; modules: string[]; moreModules: boolean; recovery: RecoveryRead } | { kind: "none" };

const lower = (a: string) => a.toLowerCase();

export function ownerCallData(addresses: readonly string[]): `0x${string}` {
  const calls = addresses.flatMap((a) => {
    const target = a as `0x${string}`;
    const sub = (data: `0x${string}`, to: `0x${string}` = target) => ({ target: to, allowFailure: true, callData: data });
    const mod = RECOVERY_MODULE as `0x${string}`;
    return [
      sub(encodeFunctionData({ abi, functionName: "getOwners" })),
      sub(encodeFunctionData({ abi, functionName: "getThreshold" })),
      sub(encodeFunctionData({ abi, functionName: "getModulesPaginated", args: [SENTINEL, BigInt(MODULE_PAGE)] })),
      sub(encodeFunctionData({ abi, functionName: "isModuleEnabled", args: [mod] })),
      sub(encodeFunctionData({ abi, functionName: "getGuardians", args: [target] }), mod),
      sub(encodeFunctionData({ abi, functionName: "threshold", args: [target] }), mod),
    ];
  });
  return encodeFunctionData({ abi, functionName: "aggregate3", args: [calls] });
}

/**
 * One entry per address. A call to an address without code succeeds with no data: the four Safe calls empty is `none`.
 * Anything else that does not decode (a revert, a contract that is not a Safe, a malformed answer) is null, "not read".
 * The module's answers matter only when the Safe has it enabled: then a guardian read that fails makes the whole line
 * "not read" (never "no recovery"); a module without code on that chain answers empty, read as no guardians.
 */
export function parseOwnerAggregate(addresses: readonly string[], returnData: `0x${string}`): (SafeRead | null)[] {
  const results = decodeFunctionResult({ abi, functionName: "aggregate3", data: returnData }) as readonly { success: boolean; returnData: `0x${string}` }[];
  if (results.length !== addresses.length * PER) throw new Error("unexpected aggregate3 length");
  return addresses.map((_, i) => {
    const part = results.slice(i * PER, i * PER + PER);
    const [o, t, m, e, g, gt] = part;
    const safeCalls = part.slice(0, SAFE_PER);
    if (safeCalls.every((r) => r.success && r.returnData === "0x")) return { kind: "none" };
    if (!safeCalls.every((r) => r.success)) return null;
    try {
      const owners = (decodeFunctionResult({ abi, functionName: "getOwners", data: o.returnData }) as readonly string[]).map(lower);
      const threshold = Number(decodeFunctionResult({ abi, functionName: "getThreshold", data: t.returnData }) as bigint);
      const [mods, next] = decodeFunctionResult({ abi, functionName: "getModulesPaginated", data: m.returnData }) as readonly [readonly string[], string];
      const enabled = decodeFunctionResult({ abi, functionName: "isModuleEnabled", data: e.returnData }) as boolean;
      if (owners.length === 0 || !Number.isSafeInteger(threshold) || threshold < 1) return null;
      const recovery = readRecovery(enabled, g, gt);
      if (!recovery) return null;
      return { kind: "safe", owners, threshold, modules: mods.map(lower), moreModules: lower(next) !== SENTINEL && !/^0x0{40}$/.test(next), recovery };
    } catch {
      return null;
    }
  });
}

/** The module's guardians for one Safe; null when the Safe has it enabled and they could not be read. */
function readRecovery(enabled: boolean, g: { success: boolean; returnData: `0x${string}` }, gt: { success: boolean; returnData: `0x${string}` }): RecoveryRead | null {
  // No code at the module on this chain: both answers empty. Enabled or not, nothing there can recover the Safe.
  if (g.success && gt.success && g.returnData === "0x" && gt.returnData === "0x") return { enabled, guardians: [], threshold: 0 };
  try {
    if (!g.success || !gt.success) throw new Error("module call failed");
    const guardians = (decodeFunctionResult({ abi, functionName: "getGuardians", data: g.returnData }) as readonly string[]).map(lower);
    const threshold = Number(decodeFunctionResult({ abi, functionName: "threshold", data: gt.returnData }) as bigint);
    if (!Number.isSafeInteger(threshold) || threshold < 0) throw new Error("bad threshold");
    return { enabled, guardians, threshold };
  } catch {
    // Not enabled: the guardians cannot act, so a failed read changes nothing. Enabled: unknown, the line is not read.
    return enabled ? null : { enabled, guardians: [], threshold: 0 };
  }
}

/** eth_getCode of each address at latest, one JSON-RPC batch. Throws when the answer is not one string per address. */
export async function getCodes(url: string, addresses: readonly string[], fetchFn: OutsideFetch, signal?: AbortSignal): Promise<string[]> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(addresses.map((a, id) => ({ jsonrpc: "2.0", id, method: "eth_getCode", params: [a, "latest"] }))),
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (!res.ok) throw new Error(`batch ${res.status}`);
  const body = (await res.json()) as unknown;
  if (!Array.isArray(body)) throw new Error("batch answer not a list");
  const byId = new Map<number, unknown>(body.map((b: { id?: unknown; result?: unknown }) => [Number(b?.id), b?.result]));
  return addresses.map((_, id) => {
    const code = byId.get(id);
    if (typeof code !== "string" || !/^0x[0-9a-fA-F]*$/.test(code)) throw new Error("batch answer without code");
    return code.toLowerCase();
  });
}

const readKey = (r: SafeRead): string =>
  r.kind === "none" ? "none" : `${r.owners.join(",")}|${r.threshold}|${r.modules.join(",")}|${r.moreModules}|${r.recovery.enabled}|${r.recovery.guardians.join(",")}|${r.recovery.threshold}`;

/** Reads every address on one chain. Map keyed by lowercase address; absent = not read. Never throws. */
export async function readSafes(
  chain: OwnerChain,
  addresses: readonly string[],
  opts: { rpcUrls?: string; fetchFn?: OutsideFetch; deadlineMs?: number; rotation?: number } = {},
): Promise<Map<string, SafeRead>> {
  const out = new Map<string, SafeRead>();
  const unique = [...new Set(addresses.map(lower))].filter((a) => /^0x[0-9a-f]{40}$/.test(a));
  if (unique.length === 0) return out;
  const fetchFn = opts.fetchFn ?? fetch;
  const own = ownRpcs(opts.rpcUrls);
  const pub = publicPool(chain.pool, opts.rotation ?? hourRotation(), own);
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += CHUNK) chunks.push(unique.slice(i, i + CHUNK));
  // The deadline aborts the run: readPooled asks nothing after it and every fetch in flight gets the signal.
  const stop = new AbortController();
  const deadline = new Promise<void>((resolve) => {
    stop.signal.addEventListener("abort", () => resolve());
  });
  const timer = setTimeout(() => stop.abort(), opts.deadlineMs ?? OWNER_DEADLINE_MS);
  const sameChain = chainGate(chain.chainId, fetchFn, stop.signal);
  const read = readPooled(
    chunks,
    { own, public: pub, phaseMs: PHASE_MS, wave: WAVE, publicHosts: PUBLIC_PER_RUN },
    {
      ask: async (url, which, signal) => {
        await sameChain(url);
        const got = parseOwnerAggregate(which, await rpcCall(url, MULTICALL3, ownerCallData(which), fetchFn, signal));
        // Empty answers alone do not prove there is no code (a proxy over a missing implementation answers the same):
        // the same RPC confirms with eth_getCode, one batch for all of them; code there, or no answer, is "not read".
        const empty = got.flatMap((r, i) => (r?.kind === "none" ? [i] : []));
        if (empty.length) {
          const codes = await getCodes(url, empty.map((i) => which[i]), fetchFn, signal).catch(() => null);
          empty.forEach((i, k) => {
            if (codes?.[k] !== "0x") got[i] = null;
          });
        }
        return got;
      },
      key: readKey,
    },
    new RunHealth(own),
    out,
    stop.signal,
  ).catch(() => undefined);
  await Promise.race([deadline, read]);
  clearTimeout(timer);
  // Done or out of time: whatever is still in flight (a hung host a wave left behind) is cancelled.
  stop.abort();
  return new Map(out);
}

/**
 * Guardians that are not also owners. The module refuses an owner as a guardian when it is added, but a later owner swap
 * can make one an owner; that key lost, both signing and recovery go with it, so it never counts as recovery.
 */
export function independentGuardians(read: Extract<SafeRead, { kind: "safe" }>, self?: string): string[] {
  // The Safe as its own guardian approves only with its owners' signatures: no help once an owner is lost.
  const own = self ? lower(self) : null;
  return read.recovery.guardians.filter((g) => !read.owners.includes(g) && g !== own);
}

/**
 * Whether the recovery module can restore this Safe after an owner is lost: enabled, with at least as many guardians
 * that are not owners as its threshold (≥ 1).
 */
export function recoveryWorks(read: Extract<SafeRead, { kind: "safe" }>, self?: string): boolean {
  const r = read.recovery;
  return r.enabled && r.threshold >= 1 && independentGuardians(read, self).length >= r.threshold;
}

/**
 * Owners that may come from the recovery file, so they and its guardian may be one method (ottodevs/mamoru
 * `guardianMethods` `fileOwners`). Fail closed: with a guardian stored for the Safe, only the passkey signer is proven
 * to be another source. Any other owner (the address a lone finalize leaves, derived from the file with
 * `deriveRecoveryOwner`; a recorded wallet, whose proof shows control of the address, not where its key came from; an
 * owner that is also in the guardian list) could be the file's, and the file's key would be needed to tell. These are
 * grouped with the file for the strict count; `lineVerdict` then calls a Safe that meets the minimum only without that
 * grouping "unproven", never "ok" nor "below". With no guardian stored there is no file to group with.
 * `recorded` is kept for the call sites; it proves nothing about source and is not used.
 */
export function fileOwnersOf(read: Extract<SafeRead, { kind: "safe" }>, _recorded: readonly string[] = []): string[] {
  if (read.recovery.guardians.length === 0) return [];
  return read.owners.filter((o) => o !== PASSKEY_SHARED_SIGNER);
}

/**
 * How many methods a Safe has and whether one can be lost, as ottodevs/mamoru `guardianMethods` decides it. Methods:
 * each owner that is not the file's, and the recovery file (its guardian, while the module can act with guardians that
 * are not owners, together with every owner in `fileOwners`). The invariant holds when any one method can be lost and
 * the owners left still reach the threshold, or the recovery left can restore the Safe. Without `fileOwners`:
 * `owners − threshold + (recovery works ? 1 : 0) ≥ 1`.
 */
export function methodsOf(
  read: Extract<SafeRead, { kind: "safe" }>,
  self?: string,
  fileOwners: readonly string[] = [],
): { signing: number; recovery: number; total: number; fromFile: number; ok: boolean } {
  const works = recoveryWorks(read, self);
  const file = new Set(fileOwners.map(lower));
  const ofFile = read.owners.filter((o) => file.has(o)).length;
  const n = read.owners.length;
  const others = n - ofFile;
  const fileMethod = works || ofFile > 0;
  // Each method lost in turn: an owner that is not the file's (recovery stays), or the file (its owners and guardian).
  const losses = [...Array.from({ length: others }, () => ({ signers: 1, keepsRecovery: works })), ...(fileMethod ? [{ signers: ofFile, keepsRecovery: false }] : [])];
  const ok = n >= read.threshold && losses.length > 0 && losses.every((l) => n - l.signers >= read.threshold || l.keepsRecovery);
  return { signing: n, recovery: works ? 1 : 0, total: others + (fileMethod ? 1 : 0), fromFile: ofFile, ok };
}

/** What kind of signer an owner address is, as far as an address alone says. */
export function signerKind(address: string): "passkey" | "address" {
  return lower(address) === PASSKEY_SHARED_SIGNER ? "passkey" : "address";
}

export interface SignerRow {
  account_key: string;
  user_id: string;
  chain_id: number;
  address: string;
  owners_json: string;
  env: string;
  is_test: number;
  /** BE / BS of the passkey's authenticatorData (ottodevs/mamoru 0036): 1 or 0; null = not seen since that migration. */
  passkey_backup_eligible?: number | null;
  passkey_backed_up?: number | null;
}

const BASE_COLS = "account_key, user_id, chain_id, address, owners_json";

/** Ids of users past the cap read at most; one more than this and every user counts as unknown. */
export const PAST_CAP_ID_CAP = 5_000;

export interface SignerSnapshot {
  /** The oldest rows, at most `cap` + 1 (one more than the cap says the list was cut). */
  rows: SignerRow[];
  /**
   * Who has a row past the cap (`ownerOf` keys, test rows left out where D1 says which), from the same snapshot as
   * `rows`. null when it cannot be trusted: more than `idCap` ids, or no batch to read both in one snapshot.
   */
  pastCap: string[] | null;
}

const ORDER = "ORDER BY created_at ASC, account_key ASC";

/**
 * Rows of D1 `accounts` for one scan, bounded: the oldest `cap` + 1 rows (account key breaks ties, so the cut is the
 * same every time), and, in the same `db.batch` (one snapshot), only the ids of users with a row past the cap, at most
 * `idCap` + 1 of them. Never the whole table.
 */
export async function fetchSignerRows(d1: D1Db, cap = ROW_CAP, idCap = PAST_CAP_ID_CAP): Promise<SignerSnapshot> {
  // D1's batch: several statements in one implicit transaction, one snapshot. Absent on some test doubles.
  const db = d1 as D1Db & { batch?: (statements: D1PreparedStatement[]) => Promise<D1Result<unknown>[]> };
  const uid = `CASE WHEN user_id IS NOT NULL AND user_id != '' THEN 'u:' || user_id ELSE 'a:' || account_key END`;
  const read = async (cols: string, testCol: boolean): Promise<{ rows: SignerRow[]; pastCap: string[] | null }> => {
    const rowsQ = db.prepare(`SELECT ${cols} FROM accounts ${ORDER} LIMIT ?`).bind(cap + 1);
    const idsQ = db
      .prepare(`SELECT DISTINCT uid FROM (SELECT ${uid} AS uid${testCol ? ", is_test" : ""} FROM accounts ${ORDER} LIMIT -1 OFFSET ?)${testCol ? " WHERE is_test IS NOT 1" : ""} LIMIT ?`)
      .bind(cap, idCap + 1);
    if (!db.batch) return { rows: (await rowsQ.all<SignerRow>()).results, pastCap: null };
    const [r, ids] = await db.batch([rowsQ, idsQ]);
    const list = (ids.results as { uid: string }[]).map((x) => x.uid);
    return { rows: r.results as SignerRow[], pastCap: list.length > idCap ? null : list };
  };
  try {
    return await read(`${BASE_COLS}, env, is_test, passkey_backup_eligible, passkey_backed_up`, true);
  } catch {
    // Before the passkey flag columns: flags unknown.
  }
  try {
    const got = await read(`${BASE_COLS}, env, is_test`, true);
    return { ...got, rows: got.rows.map((r) => ({ ...r, passkey_backup_eligible: null, passkey_backed_up: null })) };
  } catch {
    // Before the env/is_test columns: every row reads as prod, not test (same fallback as d1-infra.ts).
    const got = await read(BASE_COLS, false);
    return { ...got, rows: got.rows.map((r) => ({ ...r, env: "prod", is_test: 0, passkey_backup_eligible: null, passkey_backed_up: null })) };
  }
}

/** The owner set an account is meant to hold on every chain (D1 `account_owner_sets`, keyed by the Base account). */
export interface OwnerSet {
  backup: string;
  kind: "recovery-file" | "wallet";
  verifiedAt: string;
  /** Owners in getOwners order once the add was confirmed on the home Safe; null while it is not. */
  owners: string[] | null;
}

interface OwnerSetRow {
  account_key: string;
  backup: string;
  backup_kind: string;
  verified_at: string;
  owners_json: string | null;
}

/** Owner sets of the accounts one reading covers, by account key. Missing table (migration not applied): none. */
export async function fetchOwnerSets(db: D1Db, cap = ROW_CAP): Promise<Map<string, OwnerSet>> {
  const out = new Map<string, OwnerSet>();
  let rows: OwnerSetRow[];
  try {
    rows = (
      await db
        .prepare(`SELECT account_key, backup, backup_kind, verified_at, owners_json FROM account_owner_sets WHERE account_key IN (SELECT account_key FROM accounts ORDER BY created_at ASC, account_key ASC LIMIT ?)`)
        .bind(cap)
        .all<OwnerSetRow>()
    ).results;
  } catch {
    return out;
  }
  for (const r of rows) {
    if (r.backup_kind !== "recovery-file" && r.backup_kind !== "wallet") continue;
    out.set(r.account_key, { backup: lower(r.backup), kind: r.backup_kind, verifiedAt: r.verified_at, owners: r.owners_json === null ? null : d1Owners(r.owners_json) });
  }
  return out;
}

export type PasskeyFlags = { be: number | null; bs: number | null };

/** The owners a D1 row says the Safe was set up with; null when the column does not parse. */
export function d1Owners(json: string): string[] | null {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]).map(lower) : null;
  } catch {
    return null;
  }
}

/** One account on one chain. */
export interface OwnerLine {
  accountKey: string;
  userId: string;
  env: string;
  isTest: boolean;
  chainId: number;
  address: string;
  /** Owners in this chain's D1 row; null = no D1 row for this address on this chain (deployed there all the same). */
  d1: string[] | null;
  /** undefined = not read. */
  chain?: SafeRead;
  /** The passkey flags D1 holds for this account row. */
  passkey: PasskeyFlags;
  /** The owner set D1 says the user's account should hold on every chain; null = none recorded. */
  ownerSet: OwnerSet | null;
  /**
   * Every owner a record explains for this user: the owners each of the user's D1 rows was created with, the owner set's
   * owners and its backup. An owner outside it, beside a guardian, is the recovery file's (`fileOwnersOf`).
   */
  recorded?: string[];
}

/** The owners of a line that may come from the recovery file (see `fileOwnersOf`). */
export function lineFileOwners(line: OwnerLine): string[] {
  if (line.chain?.kind !== "safe") return [];
  return fileOwnersOf(line.chain);
}

/** methodsOf for one line, every owner not proven apart from the recovery file grouped with it. */
export const lineMethods = (line: OwnerLine & { chain: Extract<SafeRead, { kind: "safe" }> }) => methodsOf(line.chain, line.address, lineFileOwners(line));

/**
 * One line's verdict, fail closed. "ok" only when it meets the minimum with every owner whose source is not proven
 * grouped with the recovery file; "below" only when it fails even with no owner grouped (each owner its own method, a
 * guardian that is an owner never recovery: same key); "unproven" in between, counted unknown.
 */
export function lineVerdict(line: OwnerLine & { chain: Extract<SafeRead, { kind: "safe" }> }): "ok" | "below" | "unproven" {
  if (lineMethods(line).ok) return "ok";
  return methodsOf(line.chain, line.address).ok ? "unproven" : "below";
}

export interface OwnerReading {
  asOf: string;
  lines: OwnerLine[];
  /**
   * Per chain: addresses with no D1 row there that the chain did not answer for. Counted here, not listed one line per
   * account: most accounts have nothing on such a chain (Ethereum above all), and a line each would bury the ones below.
   * `addresses` lets the count per account mark those accounts unknown, never passing.
   */
  unlisted?: { chainId: number; count: number; addresses?: string[] }[];
  /**
   * Set when D1 held more accounts than one reading covers: the oldest `cap` were read, the rest were not. `unread`:
   * every user (`u:<user id>`, or `a:<account key>` without one), not test, with a row past the cap, from the same
   * snapshot as the rows read. Each is unknown and in the total, whether or not any of its rows was read.
   */
  truncated?: { cap: number; unread?: string[] };
  /** Per chain: addresses asked and answered. */
  chains: { chainId: number; asked: number; answered: number }[];
}

/**
 * Every D1 row on its own chain, plus each account's address on the other chains where a Safe is found there without a
 * D1 row (deployed, so the invariant applies). An address with no D1 row on a chain is not listed when that chain shows
 * no code there, nor when it did not answer: those are counted per chain by `unlistedUnread`.
 */
export function buildLines(
  rows: readonly SignerRow[],
  reads: ReadonlyMap<number, ReadonlyMap<string, SafeRead>>,
  chains: readonly OwnerChain[] = OWNER_CHAINS,
  sets: ReadonlyMap<string, OwnerSet> = new Map(),
): OwnerLine[] {
  const lines: OwnerLine[] = [];
  const onChain = new Set(rows.map((r) => `${r.chain_id}:${lower(r.address)}`));
  // The owner set is keyed by the Base account; every account row of the same user shares it (one set for every chain).
  // A row without a user id shares with nobody: only its own account key's set.
  const setOfUser = new Map<string, OwnerSet>();
  for (const r of rows) {
    const s = sets.get(r.account_key);
    if (s && r.user_id) setOfUser.set(r.user_id, s);
  }
  // What D1 explains per user (or per account key without one): every row's creation owners, plus the owner set.
  const who = (r: SignerRow) => (r.user_id ? `u:${r.user_id}` : `a:${r.account_key}`);
  const recordedOf = new Map<string, Set<string>>();
  for (const r of rows) {
    const k = who(r);
    if (!recordedOf.has(k)) recordedOf.set(k, new Set());
    for (const o of d1Owners(r.owners_json) ?? []) recordedOf.get(k)!.add(o);
  }
  const common = (r: SignerRow) => ({
    accountKey: r.account_key,
    userId: r.user_id,
    env: r.env,
    isTest: r.is_test === 1,
    passkey: { be: r.passkey_backup_eligible ?? null, bs: r.passkey_backed_up ?? null },
    ownerSet: (r.user_id ? setOfUser.get(r.user_id) : sets.get(r.account_key)) ?? null,
    recorded: recordedList(r),
  });
  const recordedList = (r: SignerRow): string[] => {
    const set = (r.user_id ? setOfUser.get(r.user_id) : sets.get(r.account_key)) ?? null;
    return [...new Set([...(recordedOf.get(who(r)) ?? []), ...(set?.owners ?? []), ...(set ? [set.backup] : [])])];
  };
  for (const r of rows) {
    lines.push({ ...common(r), chainId: r.chain_id, address: lower(r.address), d1: d1Owners(r.owners_json), chain: reads.get(r.chain_id)?.get(lower(r.address)) });
  }
  const seen = new Set<string>();
  for (const r of rows) {
    for (const c of chains) {
      const a = lower(r.address);
      const at = `${c.chainId}:${a}`;
      if (onChain.has(at) || seen.has(at)) continue;
      const read = reads.get(c.chainId)?.get(a);
      // Only a Safe found there is listed. No code: nothing to check. Not read: counted per chain (`unlistedUnread`).
      if (read?.kind !== "safe") continue;
      seen.add(at);
      lines.push({ ...common(r), chainId: c.chainId, address: a, d1: null, chain: read });
    }
  }
  return lines;
}

/** Per chain, the addresses without a D1 row there that the chain did not answer for. Chains with none are left out. */
export function unlistedUnread(
  rows: readonly SignerRow[],
  reads: ReadonlyMap<number, ReadonlyMap<string, SafeRead>>,
  chains: readonly OwnerChain[] = OWNER_CHAINS,
): { chainId: number; count: number; addresses: string[] }[] {
  const onChain = new Set(rows.map((r) => `${r.chain_id}:${lower(r.address)}`));
  const addresses = [...new Set(rows.map((r) => lower(r.address)))];
  return chains
    .map((c) => {
      const missed = addresses.filter((a) => !onChain.has(`${c.chainId}:${a}`) && !reads.get(c.chainId)?.has(a));
      return { chainId: c.chainId, count: missed.length, addresses: missed };
    })
    .filter((x) => x.count > 0);
}

/** Who a row counts for: its user, or its own account without one (the same key `summarize` uses). */
export const ownerOf = (r: { user_id: string; account_key: string }): string => (r.user_id ? `u:${r.user_id}` : `a:${r.account_key}`);

export interface OwnerSources {
  db?: D1Db;
  rpcUrls: Partial<Record<number, string>>;
  fetchFn?: OutsideFetch;
}

export async function computeOwnerReading(src: OwnerSources, now = Date.now(), cap = ROW_CAP): Promise<OwnerReading> {
  const snap: SignerSnapshot = src.db ? await fetchSignerRows(src.db, cap) : { rows: [], pastCap: [] };
  const all = snap.rows;
  const rows = all.slice(0, cap);
  const sets = src.db ? await fetchOwnerSets(src.db, cap) : new Map<string, OwnerSet>();
  const addresses = [...new Set(rows.map((r) => lower(r.address)))];
  const reads = new Map<number, Map<string, SafeRead>>();
  await Promise.all(
    OWNER_CHAINS.map(async (c) => {
      reads.set(c.chainId, await readSafes(c, addresses, { rpcUrls: src.rpcUrls[c.chainId], fetchFn: src.fetchFn, rotation: hourRotation(now) }));
    }),
  );
  return {
    asOf: new Date(now).toISOString(),
    lines: buildLines(rows, reads, OWNER_CHAINS, sets),
    unlisted: unlistedUnread(rows, reads, OWNER_CHAINS),
    // Past the cap: the users the snapshot names, each unknown; no trusted list, every user unknown (no `unread`).
    ...(all.length > cap ? { truncated: snap.pastCap ? { cap, unread: snap.pastCap } : { cap } } : {}),
    chains: OWNER_CHAINS.map((c) => ({ chainId: c.chainId, asked: addresses.length, answered: reads.get(c.chainId)?.size ?? 0 })),
  };
}

// ---- cache and refresh throttle ----

// v6: `truncated.unread` names every user past the cap; v1–v5 are never served.
export const OWNER_KV_KEY = "ops:owners:v6";
/** KV marker of a scan under way in some isolate: a cold miss elsewhere waits instead of scanning too. */
export const OWNER_LEASE_KEY = "ops:owners:scanning";
const LEASE_TTL_SECONDS = 60;
const KV_KEY = OWNER_KV_KEY;
/** A reading this young is served as it is. */
export const OWNER_FRESH_MS = 60 * 60_000;
/** A manual refresh is refused this soon after the last reading, on the Worker. */
export const REFRESH_MIN_MS = 5 * 60_000;
const KV_TTL_SECONDS = 24 * 60 * 60;

interface Stored {
  reading: OwnerReading;
  storedAt: number;
}

/** Per isolate: spares a KV read, and keeps the throttle when KV is missing or not yet consistent. */
let memo: Stored | null = null;
/**
 * The computation this isolate has under way, if any: one scan per isolate at a time, whatever the cache holds. While
 * it runs, other requests are served the stored reading; with nothing stored yet they wait for it, never longer than
 * COMPUTING_STALE_MS (workerd ties I/O to the request that started it, and a cancelled request may never settle it),
 * and are then told a reading is being taken instead of starting one of their own.
 */
let computing: { since: number; done: Promise<Stored | null> } | null = null;
/** A computation older than this is taken as dead (its request was cancelled before it could clear the flag). */
const COMPUTING_STALE_MS = 3 * OWNER_DEADLINE_MS;
export const clearOwnerCache = (): void => {
  memo = null;
  computing = null;
};

async function readStored(kv: WaitlistKv | undefined): Promise<Stored | null> {
  let fromKv: Stored | null = null;
  if (kv) {
    try {
      const raw = await kv.get(KV_KEY);
      fromKv = raw ? (JSON.parse(raw) as Stored) : null;
    } catch {
      fromKv = null;
    }
  }
  if (memo && (!fromKv || memo.storedAt >= fromKv.storedAt)) return memo;
  if (fromKv) memo = fromKv;
  return fromKv;
}

export type OwnerLoad = {
  reading: OwnerReading;
  storedAt: number;
  /** Set when a refresh was asked and refused: the earliest time one is accepted. */
  refusedUntil?: number;
  /** Nothing stored yet and another request's scan did not end in time: `reading` is empty, not "no accounts". */
  pending?: boolean;
};

type Compute = () => Promise<OwnerReading>;

/**
 * Runs one scan and publishes it, unless a newer one was published meanwhile (a scan started later, in this isolate
 * after this one's slot went stale, or in another): a scan never overwrites a newer reading. null: another isolate
 * holds the KV lease, nothing was scanned. KV is not atomic, so the lease narrows duplicate scans across isolates to
 * the ones that miss it within KV's propagation delay; within one isolate the slot holds it.
 */
async function computeAndStore(kv: WaitlistKv | undefined, compute: Compute, now: number): Promise<Stored | null> {
  const lease = `${now}:${crypto.randomUUID()}`;
  const done = (async (): Promise<Stored | null> => {
    if (kv) {
      if (await kv.get(OWNER_LEASE_KEY).catch(() => null)) return null;
      await kv.put(OWNER_LEASE_KEY, lease, { expirationTtl: LEASE_TTL_SECONDS }).catch(() => undefined);
    }
    try {
      const stored: Stored = { reading: await compute(), storedAt: now };
      const newer = await readStored(kv);
      if (newer && newer.storedAt > now) return newer;
      memo = stored;
      if (kv) await kv.put(KV_KEY, JSON.stringify(stored), { expirationTtl: KV_TTL_SECONDS }).catch(() => undefined);
      return stored;
    } finally {
      // Only our own marker: a scan that outlived it never clears the next scan's (KV is not atomic; this narrows it).
      if (kv && (await kv.get(OWNER_LEASE_KEY).catch(() => null)) === lease) await kv.delete(OWNER_LEASE_KEY).catch(() => undefined);
    }
  })();
  const mine = { since: now, done };
  computing = mine;
  try {
    return await done;
  } finally {
    if (computing === mine) computing = null;
  }
}

/** The other computation's reading, or null when it fails or outlasts `ms`. */
async function awaitOther(done: Promise<Stored | null>, ms: number): Promise<Stored | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, ms));
  });
  try {
    return await Promise.race([done.catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

const pendingLoad = (now: number): OwnerLoad => ({ reading: { asOf: new Date(now).toISOString(), lines: [], chains: [] }, storedAt: now, pending: true });

/** The earliest time a manual refresh is accepted after a reading stored at `storedAt`. */
export const nextRefreshAt = (storedAt: number): number => storedAt + REFRESH_MIN_MS;

/**
 * The reading to show. `refresh` asks for a new one: accepted only when the last is at least REFRESH_MIN_MS old,
 * otherwise the stored one comes back with `refusedUntil`. Without a refresh a reading younger than OWNER_FRESH_MS is
 * served as it is, and an older one (or none) is computed now.
 */
export async function loadOwnerReading(kv: WaitlistKv | undefined, compute: Compute, opts: { refresh?: boolean; now?: number } = {}): Promise<OwnerLoad> {
  const now = opts.now ?? Date.now();
  const stored = await readStored(kv);
  if (stored && opts.refresh && now < nextRefreshAt(stored.storedAt)) return { ...stored, refusedUntil: nextRefreshAt(stored.storedAt) };
  if (stored && !opts.refresh && now - stored.storedAt < OWNER_FRESH_MS) return stored;
  // Another request of this isolate is computing: never a second scan. Serve what is stored (a refresh is refused until
  // that one ends); with nothing stored yet, wait for that one's reading, bounded.
  const busy = computing && now - computing.since < COMPUTING_STALE_MS ? computing : null;
  if (busy) {
    if (stored) return opts.refresh ? { ...stored, refusedUntil: Math.max(nextRefreshAt(stored.storedAt), now + 1) } : stored;
    const got = await awaitOther(busy.done, COMPUTING_STALE_MS - (now - busy.since));
    return got ?? pendingLoad(now);
  }
  const got = await computeAndStore(kv, compute, now);
  if (got) return got;
  // Another isolate is scanning: what is stored, a refresh refused until it ends; nothing stored, "being taken".
  if (stored) return opts.refresh ? { ...stored, refusedUntil: Math.max(nextRefreshAt(stored.storedAt), now + 1) } : stored;
  return pendingLoad(now);
}
