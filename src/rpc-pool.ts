/**
 * Public RPC pools per chain (otto/mamoru-astro#42). A read never depends on two RPCs: the configured ones (secrets,
 * keyed) go first, then a wide pool of public ones from chainlist. Every entry answered a JSON-RPC batch of eth_chainId,
 * eth_getBalance and a Multicall3 eth_call with the right chain id (probed 2026-11-01). URLs that carry a key or a demo
 * key were left out, and so were variants of the same host.
 *
 * The public order is rotated per run, so load spreads and a dead host is not always first; within a run, an RPC that
 * failed is skipped for the rest of it (`RunHealth`).
 */

export const PUBLIC_RPCS = {
  ethereum: [
    "https://rpc.mevblocker.io",
    "https://ethereum-rpc.publicnode.com",
    "https://public.1rpc.io/eth",
    "https://xrpc.cl/eth",
    "https://eth.api.pocket.network",
    "https://ethereum-json-rpc.stakely.io",
    "https://ethereum.public.blockpi.network/v1/rpc/public",
    "https://ethereum-public.nodies.app",
    "https://eth-mainnet.public.blastapi.io",
    "https://api.blockvectra.com/v1/eth_mainnet/public",
    "https://gateway.tenderly.co/public/mainnet",
    "https://rpc-eth.blockmachine.io",
    "https://eth.meowrpc.com",
    "https://eth.drpc.org",
    "https://ethereum-rpc.blockreq.com/v1/rpc/public",
    "https://1.rpc.thirdweb.com",
    "https://mainnet.rpc.sentio.xyz",
    "https://0xrpc.io/eth",
    "https://eth.rpc.blxrbdn.com",
  ],
  base: [
    "https://base-rpc.publicnode.com",
    "https://mainnet.base.org",
    "https://base.drpc.org",
    "https://base-rpc.blockreq.com/v1/rpc/public",
    "https://base.rpc.sentio.xyz",
    "https://base-mainnet.public.blastapi.io",
    "https://base.meowrpc.com",
    "https://base.daybreak-rpc.network",
    "https://rpc-base.blockmachine.io",
    "https://api.blockvectra.com/v1/base_mainnet/public",
    "https://base.public.blockpi.network/v1/rpc/public",
    "https://base-public.nodies.app",
    "https://public.1rpc.io/base",
    "https://base.api.pocket.network",
    "https://xrpc.cl/base",
    "https://gateway.tenderly.co/public/base",
    "https://8453.rpc.thirdweb.com",
  ],
  monad: [
    "https://rpc.monad.xyz",
    "https://rpc2.monad.xyz",
    "https://rpc3.monad.xyz",
    "https://rpc4.monad.xyz",
    "https://monad-mainnet.rpc.sentio.xyz",
    "https://infra.originstake.com/monad/evm",
    "https://monad-mainnet-rpc.spidernode.net",
    "https://monad-rpc.huginn.tech",
    "https://gm.monad.at.htw.tech",
    "https://143.rpc.thirdweb.com",
  ],
} as const satisfies Record<string, readonly string[]>;

export type PoolChain = keyof typeof PUBLIC_RPCS;

/** The https URLs of a comma separated secret, in its order, without duplicates. */
export function ownRpcs(secret?: string): string[] {
  return [...new Set((secret ?? "").split(",").map((s) => s.trim()).filter((s) => /^https:\/\//.test(s)))];
}

/** This run's rotation: changes every hour, the snapshot's cadence, so consecutive runs start on different hosts. */
export const hourRotation = (now = Date.now()): number => Math.floor(now / 3_600_000);

/** `list` started at position `by` (mod length), order kept. */
export function rotated<T>(list: readonly T[], by: number): T[] {
  if (list.length === 0) return [];
  const k = ((by % list.length) + list.length) % list.length;
  return [...list.slice(k), ...list.slice(0, k)];
}

/** The public pool of a chain for this run, rotated, without any URL already configured. */
export function publicPool(chain: PoolChain, rotation: number, exclude: readonly string[] = []): string[] {
  return rotated(PUBLIC_RPCS[chain], rotation).filter((u) => !exclude.includes(u));
}

/**
 * RPCs that failed during one run: skipped for the rest of it, so one dead host costs one timeout, not one per chunk or
 * request. A configured (keyed) RPC passed as `lenient` is skipped only after two refusals in a row (an HTTP status or
 * a JSON-RPC error): one 429 from the provider the run trusts most should not hand the run to the public pool.
 */
export class RunHealth {
  private readonly fails = new Map<string, number>();
  private readonly lenient: ReadonlySet<string>;
  constructor(lenient: readonly string[] = []) {
    this.lenient = new Set(lenient);
  }
  /** `hard` (a timeout or an unreachable host) drops even a configured RPC at once: a hang costs one timeout per run. */
  fail(url: string, hard = false): void {
    this.fails.set(url, hard ? 2 : (this.fails.get(url) ?? 0) + 1);
  }
  /** An answer clears a configured RPC's strikes (only refusals in a row drop it); a public host's strike is final. */
  succeed(url: string): void {
    if (this.lenient.has(url)) this.fails.delete(url);
  }
  ok(url: string): boolean {
    return (this.fails.get(url) ?? 0) < (this.lenient.has(url) ? 2 : 1);
  }
  healthy(urls: readonly string[]): string[] {
    return urls.filter((u) => this.ok(u));
  }
}

/** The host of a URL, "?" when it does not parse: two URLs on one host are one witness. */
const hostKey = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return "?";
  }
};

/**
 * Per position, the answer that at least `need` different public hosts gave identically (by `key`); null otherwise.
 * A public RPC is not trusted alone: one that lies, or serves another chain, cannot set a figure by itself.
 */
export function agreed<T>(n: number, votes: readonly { url: string; answers: readonly (T | null)[] }[], key: (t: T) => string, need = 2): (T | null)[] {
  return Array.from({ length: n }, (_, i) => {
    const hosts = new Map<string, Set<string>>();
    const first = new Map<string, T>();
    for (const v of votes) {
      const a = v.answers[i];
      if (a == null) continue;
      const k = key(a);
      if (!hosts.has(k)) hosts.set(k, new Set());
      hosts.get(k)!.add(hostKey(v.url));
      if (!first.has(k)) first.set(k, a);
    }
    for (const [k, h] of hosts) if (h.size >= need) return first.get(k)!;
    return null;
  });
}

/**
 * Each promise's value if it settled within `ms`, else undefined (a rejection is undefined too). Resolves early once
 * every promise settled or `enough` says what came in suffices. Never rejects.
 */
export function settleWithin<T>(
  asks: readonly Promise<T>[],
  ms: number,
  enough?: (got: readonly (T | undefined)[]) => boolean,
  signal?: AbortSignal,
): Promise<(T | undefined)[]> {
  return new Promise((resolve) => {
    const got: (T | undefined)[] = asks.map(() => undefined);
    let settled = 0;
    // An abort (the caller's deadline) ends the wait with what came in, like the timer.
    const stop = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      resolve([...got]);
    };
    const timer = setTimeout(stop, ms);
    const done = () => {
      settled += 1;
      if (settled === asks.length || enough?.(got)) stop();
    };
    if (asks.length === 0 || signal?.aborted) return stop();
    signal?.addEventListener("abort", stop);
    asks.forEach((a, k) => {
      a.then((v) => void (got[k] = v)).catch(() => undefined).finally(done);
    });
  });
}

export interface PooledRead<T> {
  /** One RPC's answers for these addresses, null where it had none; throws when the RPC failed. `signal`: the run's deadline. */
  ask(url: string, addresses: readonly string[], signal?: AbortSignal): Promise<(T | null)[]>;
  /** Identity of an answer, for agreement between hosts. */
  key(t: T): string;
  /** Told why an RPC gave nothing ("host: kind"); must never carry a URL path or query. */
  failed?(url: string, e: unknown): void;
}

export interface PoolPlan {
  own: readonly string[];
  public: readonly string[];
  /** Per phase: the configured tier's wait for all its RPCs, and each public wave's. */
  phaseMs: number;
  wave: number;
  /** Different public hosts one run may ask at most, across every chunk. */
  publicHosts: number;
}

/**
 * Reads every chunk over a pool (otto/mamoru-astro#42) and writes each answer into `out` as soon as it is settled, so
 * a caller's deadline keeps what came in. The configured RPCs first, all at once per chunk, merged per address in their
 * list order: a healthy configured RPC is the only one that sees the addresses it answers. Then, for what they left,
 * the public pool in waves shared by every chunk: a value counts only when two different hosts gave it identically,
 * so one public RPC cannot set a figure by itself. A later wave asks only the addresses still unsettled, never a chunk
 * already agreed on. An RPC that failed or gave nothing is skipped for the rest of the run (`health`). An address with
 * no settled answer stays absent: never zero. Once `signal` aborts (the caller's deadline) no further RPC is asked, the
 * waits end and the RPCs in flight are given the signal to cancel.
 */
/** A timeout or a host that could not be reached, as opposed to a refusal (an HTTP status or a JSON-RPC error). */
export const isHardFailure = (e: unknown): boolean => {
  const name = e instanceof Error ? e.name : "";
  const text = e instanceof Error ? e.message : String(e);
  return name === "TimeoutError" || name === "AbortError" || !/^(rpc|batch) \d{3}$|^rpc error|not a list$|no balance answered$/.test(text);
};

export async function readPooled<T>(
  chunks: readonly (readonly string[])[],
  plan: PoolPlan,
  r: PooledRead<T>,
  health: RunHealth,
  out: Map<string, T>,
  signal?: AbortSignal,
): Promise<void> {
  const stopped = () => signal?.aborted === true;
  const asked = (url: string, addresses: readonly string[]): Promise<(T | null)[]> =>
    r.ask(url, addresses, signal).then(
      (got) => {
        if (got.some((x) => x != null)) health.succeed(url);
        else {
          health.fail(url);
          r.failed?.(url, new Error("no balance answered"));
        }
        return got;
      },
      (e: unknown) => {
        // Cancelled by the run's own deadline: not the RPC's fault.
        if (!stopped()) {
          health.fail(url, isHardFailure(e));
          r.failed?.(url, e);
        }
        throw e;
      },
    );
  if (plan.own.length) {
    // Every answer is written the moment it arrives (a caller's deadline keeps it); an earlier RPC in the list
    // overwrites a later one's, so list order decides among configured RPCs.
    const rank = new Map<string, number>();
    const ownChunk = async (chunk: readonly string[]) => {
      if (stopped()) return;
      const urls = health.healthy(plan.own);
      await settleWithin(
        urls.map((u) =>
          asked(u, chunk).then((got) => {
            const k = plan.own.indexOf(u);
            got.forEach((x, i) => {
              if (x != null && k < (rank.get(chunk[i]) ?? Infinity)) {
                rank.set(chunk[i], k);
                out.set(chunk[i], x);
              }
            });
          }),
        ),
        plan.phaseMs,
        undefined,
        signal,
      );
    };
    // The first chunk alone, so a configured RPC that fails is known before every other chunk asks it too.
    if (chunks.length) await ownChunk(chunks[0]);
    await Promise.all(chunks.slice(1).map(ownChunk));
  }
  // Public votes per address: a later wave asks only what is still unsettled, so its chunks change shape.
  const votes = new Map<string, { url: string; answers: (T | null)[] }[]>();
  const settled = (a: string): boolean => {
    if (out.has(a)) return true;
    const got = agreed(1, votes.get(a) ?? [], r.key)[0];
    if (got != null) out.set(a, got);
    return got != null;
  };
  const pending = chunks.map((c) => c.filter((a) => !out.has(a))).filter((c) => c.length > 0);
  if (!pending.length) return;
  let next = 0;
  let hosts = 0;
  for (;;) {
    if (stopped()) return;
    const open = pending.map((c) => c.filter((a) => !settled(a))).filter((c) => c.length > 0);
    if (!open.length) return;
    const wave: string[] = [];
    while (wave.length < plan.wave && next < plan.public.length && hosts < plan.publicHosts) {
      const u = plan.public[next++];
      if (!health.ok(u)) continue;
      wave.push(u);
      hosts += 1;
    }
    if (!wave.length) return;
    await Promise.all(
      open.map(async (c) => {
        // Each answer is a vote the moment it arrives, and what two hosts agree on is written at once; the wave ends
        // as soon as every address of the chunk is agreed, so one hung RPC never holds it back.
        let complete = false;
        await settleWithin(
          wave.map((u) =>
            asked(u, c).then((answers) => {
              c.forEach((a, i) => {
                if (!votes.has(a)) votes.set(a, []);
                votes.get(a)!.push({ url: u, answers: [answers[i] ?? null] });
              });
              complete = c.map(settled).every(Boolean);
            }),
          ),
          plan.phaseMs,
          () => complete,
          signal,
        );
      }),
    );
  }
}

/**
 * The chain id each RPC URL served, kept for the isolate's life (a URL does not change chains). Only settled numbers
 * are kept here, never a promise another request started; within one run `chainGate` asks each URL once.
 */
const chainIds = new Map<string, number>();
export const clearChainIds = (): void => chainIds.clear();

async function askChainId(url: string, fetchFn: (url: string, init?: RequestInit) => Promise<Response>, signal?: AbortSignal): Promise<number> {
  const timeout = AbortSignal.timeout(3_000);
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (!res.ok) throw new Error(`rpc ${res.status}`);
  const body = (await res.json()) as { result?: unknown };
  if (typeof body.result !== "string" || !/^0x[0-9a-fA-F]{1,16}$/.test(body.result)) throw new Error("rpc error no chain id");
  return Number(BigInt(body.result));
}

/**
 * For one run on one chain: `check(url)` resolves once that RPC is known to serve `chainId` (eth_chainId, asked once
 * per URL and kept), and throws "wrong chain" otherwise, a hard failure that drops the RPC for the run at once. An
 * answer from an RPC on another chain is never taken (sibling Safes share an address across chains). A failed ask is
 * not kept: the next run asks again.
 */
export function chainGate(chainId: number, fetchFn: (url: string, init?: RequestInit) => Promise<Response>, signal?: AbortSignal): (url: string) => Promise<void> {
  const inRun = new Map<string, Promise<number>>();
  return async (url) => {
    let got = chainIds.get(url);
    if (got === undefined) {
      let p = inRun.get(url);
      if (!p) {
        p = askChainId(url, fetchFn, signal);
        inRun.set(url, p);
      }
      got = await p;
      chainIds.set(url, got);
    }
    if (got !== chainId) throw new Error(`wrong chain ${got}`);
  };
}
