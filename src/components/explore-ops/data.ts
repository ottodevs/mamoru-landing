/**
 * Sample data for the /explore/ops design explorations. NOT live data.
 * Aggregates match the public figures of 4 Dec 2026 (75 accounts, ~9.45k USD
 * deposited, 285.69 USD earned, APR 7d 30.7 %, 30d 48.6 %, policy v8 on Base).
 * Every account id, case and ticket below is a placeholder.
 */

export const asOf = "Mon 7 Dec 2026 · 09:40 CET";
export const asOfShort = "09:40";

export const areas = [
  { id: "today", label: "Today", count: 6, state: "warn" },
  { id: "dev", label: "Development", count: 14, state: "ok" },
  { id: "accounts", label: "Accounts", count: 75, state: "warn" },
  { id: "support", label: "Support", count: 4, state: "warn" },
  { id: "crm", label: "CRM", count: 9, state: "ok" },
  { id: "business", label: "Business", count: 0, state: "ok" },
  { id: "marketing", label: "Marketing", count: 3, state: "stale" },
  { id: "engine", label: "Engine", count: 2, state: "bad" },
] as const;

export type State = "ok" | "warn" | "bad" | "stale" | "idle";

export const stats = {
  accounts: 75,
  deposited: 9450,
  earnedTotal: 285.69,
  earned7d: 54.38,
  apr7d: 30.7,
  apr30d: 48.6,
  feeRate: 10,
  feesCollected: 18.4,
  feesProjected: 28.57,
  costsMonth: 61.2,
  relayerRunwayDays: 19,
  openTickets: 221,
};

/** Policy v8 (conservador-live-v8), Base only. */
export const policyBase = [
  { key: "Stable", what: "Morpho gtUSDCp + Aave waBasUSDC", share: 50 },
  { key: "Growth", what: "Uniswap v3 WETH/USDC 0.3 %", share: 25 },
  { key: "Balanced", what: "Uniswap v3 USDC/cbBTC 0.05 %", share: 25 },
];

/** The north line: net yield vs hold, 7 days (owner view), and rerange bleed. */
export const north = {
  vsHold7d: -0.8,
  aboveHold: 41, // % of accounts above hold over 7 d
  bleed7d: -41.2,
  reranges7d: 9,
  coverage: "72 of 75 owners",
};

export const alerts = [
  { sev: "p0", area: "Engine", title: "2 cbBTC positions out of range for 6 h", detail: "acct 63b0… and acct a41e…, rerange waiting on gas window", age: "6 h", state: "bad" as State },
  { sev: "p1", area: "Engine", title: "Relayer runway 19 days", detail: "0.0061 ETH on Base, top-up below 14 days", age: "today", state: "warn" as State },
  { sev: "p1", area: "Accounts", title: "2 accounts with funds not placed for more than 48 h", detail: "350.00 USD idle in acct c05e… and acct 40fd…", age: "2 d", state: "warn" as State },
  { sev: "p1", area: "Support", title: "SOP-019 closes by inactivity on Thu", detail: "notice sent Thu 3 Dec, waiting on user", age: "4 d", state: "warn" as State },
  { sev: "p2", area: "Development", title: "Freeze on Thursday, 3 tickets still in branch", detail: "#512, #518 and #521 not merged to main", age: "Thu", state: "warn" as State },
  { sev: "p2", area: "Marketing", title: "Release note for v8 not drafted", detail: "Friday ship needs a post on X and Farcaster", age: "Fri", state: "stale" as State },
];

export const due = [
  { when: "today 10:30", what: "Daily, Ot + Rowan", area: "Business" },
  { when: "today 18:00", what: "SOP-020 reply window (24 h target)", area: "Support" },
  { when: "Tue 8 Dec", what: "Grant follow-up, ecosystem fund", area: "CRM" },
  { when: "Thu 10 Dec", what: "Beta freeze", area: "Development" },
];

export const decisions = [
  { id: "D3", q: "Support register: D1 as source of truth, the vault as its mirror?" },
  { id: "D4", q: "CRM scope: which personal data is kept for users and investors?" },
  { id: "D5", q: "May mamorusan publish from a cockpit action, or only prepare?" },
  { id: "D6", q: "Cockpit inside the sprint of 7 Dec, or in parallel?" },
];

export const sources = [
  { name: "D1 metrics", as: "09:38", state: "ok" as State },
  { name: "Forgejo", as: "09:39", state: "ok" as State },
  { name: "git + release log", as: "09:39", state: "ok" as State },
  { name: "sop:verify", as: "07:05", state: "ok" as State },
  { name: "Marketing log", as: "Thu 3 Dec", state: "stale" as State },
];

/** Weekly release train, ISO week 50. Today is Monday: plan day. */
export const train = {
  week: "Week 50 · 7–13 Dec",
  stages: [
    { key: "plan", label: "Plan", day: "Mon", state: "now" },
    { key: "beta", label: "Beta", day: "Mon–Thu", state: "next" },
    { key: "freeze", label: "Freeze", day: "Thu", state: "next" },
    { key: "prod", label: "Prod", day: "Fri", state: "next" },
  ],
  prod: { tag: "2026.12.04", sha: "f8a4e05", at: "Fri 4 Dec 16:12" },
  beta: { tag: "2026.12.07-b1", sha: "c71d2a9", at: "Mon 7 Dec 09:05" },
  betaAhead: 7, // commits beta is ahead of prod
  planned: 14,
  added: 2,
  byStage: { branch: 6, main: 4, beta: 5, frozen: 0, prod: 1 },
  mismatch: 2,
  p50: "1.6 d",
  p90: "4.2 d",
};

export type Methods = { passkey: boolean; guardian: boolean; backup: boolean };
export type Account = {
  id: string;
  usd: number;
  state: "earning" | "idle" | "waiting" | "signed-up";
  inRange: boolean | null;
  vsHold7d: number | null;
  bleed7d: number;
  methods: Methods;
  sop?: string;
  since: string;
  spark: number[];
};

export const accounts: Account[] = ([
  { id: "63b0", usd: 1204.18, state: "earning", inRange: false, vsHold7d: -2.1, bleed7d: -11.4, methods: { passkey: true, guardian: true, backup: false }, sop: "SOP-019", since: "12 Nov", spark: [1180, 1188, 1195, 1201, 1196, 1199, 1204] },
  { id: "a41e", usd: 986.4, state: "earning", inRange: false, vsHold7d: -1.4, bleed7d: -8.9, methods: { passkey: true, guardian: false, backup: true }, since: "9 Nov", spark: [970, 975, 981, 979, 984, 983, 986] },
  { id: "1f9c", usd: 812.02, state: "earning", inRange: true, vsHold7d: 0.6, bleed7d: 0, methods: { passkey: true, guardian: true, backup: true }, since: "3 Nov", spark: [800, 802, 805, 806, 808, 810, 812] },
  { id: "7d2a", usd: 640.55, state: "earning", inRange: true, vsHold7d: 0.2, bleed7d: -2.3, methods: { passkey: true, guardian: true, backup: false }, since: "18 Nov", spark: [631, 633, 635, 636, 638, 639, 640] },
  { id: "c05e", usd: 140.0, state: "idle", inRange: null, vsHold7d: null, bleed7d: 0, methods: { passkey: true, guardian: false, backup: false }, sop: "SOP-021", since: "5 Dec", spark: [0, 0, 0, 0, 0, 140, 140] },
  { id: "88b1", usd: 488.73, state: "earning", inRange: true, vsHold7d: -0.4, bleed7d: -4.1, methods: { passkey: true, guardian: true, backup: true }, since: "27 Oct", spark: [480, 482, 483, 485, 486, 487, 488] },
  { id: "e3d7", usd: 402.11, state: "earning", inRange: true, vsHold7d: 0.9, bleed7d: 0, methods: { passkey: true, guardian: false, backup: true }, since: "21 Nov", spark: [395, 396, 398, 399, 400, 401, 402] },
  { id: "2b6f", usd: 350.0, state: "waiting", inRange: null, vsHold7d: null, bleed7d: 0, methods: { passkey: true, guardian: false, backup: false }, sop: "SOP-020", since: "6 Dec", spark: [0, 0, 0, 0, 0, 0, 350] },
  { id: "9a40", usd: 301.67, state: "earning", inRange: true, vsHold7d: -0.9, bleed7d: -3.6, methods: { passkey: true, guardian: true, backup: false }, since: "14 Nov", spark: [298, 299, 299, 300, 300, 301, 301] },
  { id: "d6e2", usd: 254.9, state: "earning", inRange: true, vsHold7d: 0.3, bleed7d: 0, methods: { passkey: true, guardian: false, backup: false }, sop: "SOP-018", since: "30 Oct", spark: [251, 252, 252, 253, 253, 254, 254] },
  { id: "40fd", usd: 210.0, state: "idle", inRange: null, vsHold7d: null, bleed7d: 0, methods: { passkey: true, guardian: false, backup: false }, since: "4 Dec", spark: [0, 0, 0, 0, 210, 210, 210] },
  { id: "5c13", usd: 0, state: "signed-up", inRange: null, vsHold7d: null, bleed7d: 0, methods: { passkey: true, guardian: false, backup: false }, since: "6 Dec", spark: [0, 0, 0, 0, 0, 0, 0] },
] as Account[]).sort((a, b) => b.usd - a.usd);

/** All 75 accounts as balances for map views: the 12 above plus 63 smaller sample balances. */
export const allBalances: { id: string; usd: number; state: Account["state"]; out: boolean }[] = (() => {
  const head = accounts.map((a) => ({ id: a.id, usd: a.usd, state: a.state, out: a.inRange === false }));
  const rest: { id: string; usd: number; state: Account["state"]; out: boolean }[] = [];
  // deterministic pseudo-random sample so the build is stable
  let seed = 7;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const target = stats.deposited - head.reduce((s, a) => s + a.usd, 0);
  const raw: number[] = [];
  for (let i = 0; i < 63; i++) raw.push(i < 4 ? 0 : 0.2 + rnd() * rnd() * 3);
  const sum = raw.reduce((s, v) => s + v, 0);
  for (let i = 0; i < 63; i++) {
    const usd = raw[i] === 0 ? 0 : Math.round((raw[i] / sum) * target * 100) / 100;
    const id = Math.floor(rnd() * 0xffff).toString(16).padStart(4, "0");
    const state: Account["state"] = usd === 0 ? "signed-up" : "earning";
    rest.push({ id, usd, state, out: false });
  }
  return [...head, ...rest];
})();

export const cases = [
  { id: "SOP-018", acct: "d6e2", kind: "Recovery kit question", state: "waiting on user", opened: "28 Nov", notice: "1 Dec", closesIn: "closes in 1 d", left: 1, funds: "verified 07:05" },
  { id: "SOP-019", acct: "63b0", kind: "Passkey on a new phone", state: "waiting on user", opened: "30 Nov", notice: "3 Dec", closesIn: "closes in 3 d", left: 3, funds: "verified 07:05" },
  { id: "SOP-020", acct: "2b6f", kind: "Deposit not placed yet", state: "waiting on user", opened: "6 Dec", notice: "—", closesIn: "reply due today 18:00", left: null, funds: "verified 07:05" },
  { id: "SOP-021", acct: "c05e", kind: "Withdrawal needs second signature", state: "waiting on user", opened: "5 Dec", notice: "6 Dec", closesIn: "closes in 6 d", left: 6, funds: "verified 07:05" },
];

/** The account opened in every drawer, so the three directions show the same thing. */
export const focus = {
  id: "63b0",
  full: "acct 63b0…e91c",
  usd: 1204.18,
  policy: "v8 · Base",
  split: [
    { key: "Stable", usd: 602.1 },
    { key: "Growth", usd: 301.05 },
    { key: "Balanced", usd: 301.03 },
  ],
  vsHold7d: -2.1,
  vsHold30d: 1.3,
  bleed7d: -11.4,
  methods: { passkey: true, guardian: true, backup: false },
  sop: cases[1],
  timeline: [
    { at: "7 Dec 03:12", what: "Balanced position left range (cbBTC up 3.4 %)" },
    { at: "5 Dec 11:40", what: "Harvest 3.18 USD, fee 0.32 USD booked" },
    { at: "3 Dec 18:02", what: "SOP-019 inactivity notice sent" },
    { at: "30 Nov 21:15", what: "SOP-019 opened from #in-support" },
    { at: "26 Nov 09:00", what: "Moved to policy v8" },
    { at: "12 Nov 17:44", what: "First deposit 1,150.00 USDC" },
  ],
  script: [
    "Confirm the user still has the old phone or a synced passkey",
    "If not: guardian recovery, never a reset by Mamoru",
    "Send the recovery-kit template",
    "Verify funds against chain after any owner change",
  ],
};

export const devTickets = [
  { id: "#512", title: "Withdraw sheet: second-signer step", stage: "branch", mismatch: true },
  { id: "#514", title: "Stats: withheld figure keeps last date", stage: "beta", mismatch: false },
  { id: "#516", title: "Operator: rerange gas window", stage: "beta", mismatch: false },
  { id: "#517", title: "Privacy toggle fixed width", stage: "prod", mismatch: false },
  { id: "#518", title: "Recovery kit PDF copy", stage: "branch", mismatch: false },
  { id: "#519", title: "Deposit-first placeholder", stage: "main", mismatch: true },
];

/** Hourly-ish 14-day series for sparklines (sample). */
export const series = {
  deposits: [7120, 7340, 7610, 7790, 8020, 8210, 8390, 8560, 8810, 8990, 9120, 9280, 9390, 9450],
  earnedDay: [5.1, 6.3, 7.8, 6.9, 8.4, 9.1, 7.7, 8.8, 7.2, 6.4, 8.9, 7.6, 7.9, 7.8],
  support: [1, 2, 2, 3, 2, 2, 3, 4, 3, 3, 4, 5, 4, 4],
  tickets: [238, 236, 233, 231, 230, 229, 226, 225, 224, 224, 223, 222, 221, 221],
  crm: [5, 5, 6, 6, 6, 7, 7, 7, 8, 8, 8, 9, 9, 9],
  posts: [1, 0, 2, 1, 0, 0, 1, 2, 0, 1, 0, 0, 0, 0],
  runway: [31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 21, 20, 19],
  vsHold: [0.4, 0.2, 0.1, -0.2, -0.3, -0.1, -0.4, -0.6, -0.5, -0.7, -0.9, -0.8, -0.8, -0.8],
};

export const usd = (n: number, d = 2) =>
  n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
export const signed = (n: number, d = 1) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n).toFixed(d);

/** SVG path for a sparkline in a w×h box. */
export function sparkPath(values: number[], w: number, h: number, pad = 2): string {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  return values
    .map((v, i) => {
      const x = pad + (i * (w - pad * 2)) / (values.length - 1);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}

/** Derived so every view agrees: idle = balances of idle and waiting accounts. */
export const derived = (() => {
  const idleUsd = allBalances.filter((a) => a.state === "idle" || a.state === "waiting").reduce((s, a) => s + a.usd, 0);
  const idleAccts = allBalances.filter((a) => a.state === "idle" || a.state === "waiting").length;
  const earning = allBalances.filter((a) => a.state === "earning").length;
  const signedUp = allBalances.filter((a) => a.state === "signed-up").length;
  const placed = stats.deposited - idleUsd;
  return { idleUsd, idleAccts, earning, signedUp, placed };
})();

export const policy = policyBase.map((p) => ({ ...p, usd: Math.round((derived.placed * p.share) / 100) }));
