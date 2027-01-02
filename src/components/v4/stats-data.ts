/**
 * Example figures for the Stats mockup (/v4/stats). Invented, no real account behind them, and built so they add up:
 * every split sums to its total, each day's value is the day before plus deposits, yield and price impact, and
 * Global is Yield plus Spot (plus idle money, which earns and loses nothing).
 */
export type Tab = "global" | "yield" | "spot";
export type Split = "asset" | "chain" | "strategy";
export const TABS: Tab[] = ["global", "yield", "spot"];
export const SPLITS: Split[] = ["asset", "chain", "strategy"];

/** Emerald, ochre, slate: the app's chart colours. A name keeps its colour in every tab. */
const COLOURS: Record<string, string> = {
  USDC: "#2f5d50", cbBTC: "#c08a3e", WETH: "#5b7a99",
  Base: "#2f5d50", Monad: "#5b7a99",
  "Vaults/Pools only": "#2f5d50", "Vaults + Held": "#c08a3e", "Held only": "#5b7a99",
};
export const YIELD_COLOUR = "#2f5d50";
export const PRICE_COLOUR = "#c08a3e";

type Holding = { strategy: string; place: "yield" | "spot" | "idle"; asset: string; chain: string; usd: number; vault: number };
/** `vault`: how much of it is in lending vaults; the rest of a yield holding is in pools. */
const h = (strategy: string, place: Holding["place"], asset: string, chain: string, usd: number, vault = 0): Holding => ({ strategy, place, asset, chain, usd, vault });
/** Who holds what now. The strategy groups exclude each other: an account is in one of them. */
export const HOLDINGS: Holding[] = [
  h("Vaults/Pools only", "yield", "USDC", "Base", 5550, 4550),
  h("Vaults/Pools only", "yield", "USDC", "Monad", 350, 350),
  h("Vaults/Pools only", "yield", "cbBTC", "Base", 600),
  h("Vaults/Pools only", "yield", "WETH", "Base", 400),
  h("Vaults/Pools only", "idle", "USDC", "Base", 420),
  h("Vaults + Held", "yield", "USDC", "Base", 2730, 2730),
  h("Vaults + Held", "spot", "cbBTC", "Base", 1170),
  h("Vaults + Held", "idle", "USDC", "Base", 160),
  h("Held only", "spot", "cbBTC", "Base", 700),
  h("Held only", "spot", "WETH", "Base", 400),
];
const ORDER = ["USDC", "cbBTC", "WETH", "Base", "Monad", "Vaults/Pools only", "Vaults + Held", "Held only"];
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const inTab = (tab: Tab) => HOLDINGS.filter((x) => tab === "global" || x.place === tab);
export const totalOf = (tab: Tab) => sum(inTab(tab).map((x) => x.usd));
/** What is in lending vaults, the only money with an APR. */
export const inVaults = () => sum(HOLDINGS.map((x) => x.vault));
/** Everything but idle USDC. */
export const moneyWorking = () => ((totalOf("yield") + totalOf("spot")) / totalOf("global")) * 100;

export type Slice = { key: string; usd: number; pct: number; colour: string };
/** One split of a tab's value. Whole percentages that always sum to 100 (largest remainder). */
export function splitOf(tab: Tab, by: Split): Slice[] {
  const total = totalOf(tab);
  const by_ = new Map<string, number>();
  for (const x of inTab(tab)) by_.set(x[by], (by_.get(x[by]) ?? 0) + x.usd);
  const rows = [...by_].sort((a, b) => ORDER.indexOf(a[0]) - ORDER.indexOf(b[0])).map(([key, usd]) => ({ key, usd, exact: (usd / total) * 100 }));
  let left = 100 - sum(rows.map((r) => Math.floor(r.exact)));
  const up = new Set([...rows].sort((a, b) => (b.exact % 1) - (a.exact % 1)).filter(() => left-- > 0).map((r) => r.key));
  return rows.map((r) => ({ key: r.key, usd: r.usd, pct: Math.floor(r.exact) + (up.has(r.key) ? 1 : 0), colour: COLOURS[r.key]! }));
}

/** Accounts behind each tab (example): created in all, then those with money there. */
export const ACCOUNTS: Record<Tab, { total: number; funded: number; largest: number }> = {
  global: { total: 84, funded: 18, largest: 3480 },
  yield: { total: 15, funded: 15, largest: 3100 },
  spot: { total: 7, funded: 7, largest: 620 },
};

export type Day = { day: string; value: number; yield: number; price: number };
const FIRST = "2026-10-18";
const DAYS = 75; // 18 Oct to 31 Dec, the last one still open
const OPEN = 14.5 / 24; // the page is read at 14:31 UTC
const dayAt = (i: number) => new Date(Date.parse(`${FIRST}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
const cents = (v: number) => Math.round(v * 100);

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A made-up market: the daily move of the volatile assets, about 2% on a normal day. */
export function market(seed = SEED): number[] {
  const r = random(seed);
  return Array.from({ length: DAYS }, (_, i) => {
    const z = Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    return (0.0008 + 0.019 * z) * (i === DAYS - 1 ? OPEN : 1);
  });
}
const SEED = 7;

type Sleeve = { value: number; yield: number; price: number }[];
/** Rolls one sleeve forward from its deposits, scaled so it ends exactly at `end`. Whole cents. */
function sleeve(end: number, deposits: Record<number, number>, rate: (i: number) => number, move: (i: number) => number): Sleeve {
  let v = 0;
  for (let i = 0; i < DAYS; i++) v = v * (1 + rate(i) + move(i)) + (deposits[i] ?? 0);
  const k = end / v;
  const out: Sleeve = [];
  let c = 0;
  for (let i = 0; i < DAYS; i++) {
    const y = Math.round(c * rate(i));
    const p = Math.round(c * move(i));
    c += y + p + cents((deposits[i] ?? 0) * k);
    out.push({ value: c, yield: y, price: p });
  }
  // The cents lost to rounding go to the last day's close, as a deposit would.
  out[DAYS - 1]!.value = cents(end);
  return out;
}

const moves = market();
const noise = random(11);
const swing = Array.from({ length: DAYS }, () => 0.55 + noise() * 0.9);
const open = (i: number) => (i === DAYS - 1 ? OPEN : 1);
const yieldSleeve = sleeve(
  totalOf("yield"),
  { 0: 700, 6: 500, 15: 1600, 19: 2100, 24: 900, 33: 600, 44: 1200, 55: 700, 63: 900, 70: 400 },
  (i) => (0.094 / 365) * swing[i]! * open(i), // vaults near 4%, pools well above: about 9% together
  (i) => 0.104 * moves[i]!, // about a tenth of this money is volatile, inside the pools
);
const spotSleeve = sleeve(totalOf("spot"), { 27: 420, 34: 380, 44: 500, 52: 260, 60: 450, 68: 200 }, () => 0, (i) => moves[i]!);
const idleEnd = cents(totalOf("global") - totalOf("yield") - totalOf("spot"));

export function seriesOf(tab: Tab): Day[] {
  const rows = yieldSleeve.map((y, i): Day => {
    const s = spotSleeve[i]!;
    const idle = Math.round((idleEnd * Math.min(1, 0.2 + (i / DAYS) * 0.82)) / 100) * 100;
    const pick = tab === "global" ? [y.value + s.value + (i === DAYS - 1 ? idleEnd : idle), y.yield, y.price + s.price] : tab === "yield" ? [y.value, y.yield, y.price] : [s.value, 0, s.price];
    return { day: dayAt(i), value: pick[0]! / 100, yield: pick[1]! / 100, price: pick[2]! / 100 };
  });
  return rows.slice(rows.findIndex((r) => r.value > 0));
}

export type Money = { yield: number; price: number; net: number };
const money = (y: number, p: number): Money => {
  const a = cents(y);
  const b = cents(p);
  return { yield: a / 100, price: b / 100, net: (a + b) / 100 };
};
/** Everything gained or lost since launch: the days added up. */
export const pnlOf = (tab: Tab) => money(sum(seriesOf(tab).map((d) => d.yield)), sum(seriesOf(tab).map((d) => d.price)));
/** The last 24 hours: today so far and the end of yesterday. */
export function dayOf(tab: Tab): Money & { pct: number } {
  const [y, t] = seriesOf(tab).slice(-2) as [Day, Day];
  const m = money(t.yield + y.yield * (1 - OPEN), t.price + y.price * (1 - OPEN));
  return { ...m, pct: (m.net / (t.value - m.net)) * 100 };
}
/** The vaults' interest, day by day: their part of the yield money, near 4.4% a year. The pools' fees are the rest of the yield. */
const vaultDays = () => {
  const part = inVaults() / totalOf("yield");
  const days = seriesOf("yield");
  return days.map((d, i) => {
    const capital = (days[i - 1]?.value ?? 0) * part;
    return { capital, interest: cents((capital * 0.044 * (0.94 + 0.12 * (swing[i]! - 0.55))) / 365) / 100 };
  });
};
/** Interest of the last 30 closed days over the money in vaults on those days, as a yearly rate. */
export function vaultApr(): number {
  const days = vaultDays().slice(-31, -1);
  return (sum(days.map((d) => d.interest)) / sum(days.map((d) => d.capital))) * 365 * 100;
}
/** The pools' fees of a day: never below zero, or the vaults would be paying more than all the yield. */
export const poolFees = () => seriesOf("yield").map((d, i) => d.yield - vaultDays()[i]!.interest);
