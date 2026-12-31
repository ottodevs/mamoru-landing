/**
 * /v4/stats, mockup of the app's Stats page for a mixed portfolio (Brais, 31 Dec): every word on the page.
 * The live page is app.mamoru.lol/stats (ottodevs/mamoru); this one only shows the design, with example figures.
 */
import type { Split, Tab } from "./components/v4/stats-data";

export const STATS_COPY = {
  title: "Stats",
  sub: "Every Mamoru account, added up.",
  updated: "Updated today, 14:31 UTC",
  example: "Example figures",
  tabsLabel: "View",
  tabs: { global: "Global", yield: "Yield", spot: "Spot" } satisfies Record<Tab, string>,

  value: "Total value",
  valueTip: {
    global: "Value held in every Mamoru account, on every chain: pools, vaults, digital assets held and money not placed yet.",
    yield: "Value in liquidity pools and lending vaults, on every chain.",
    spot: "Value of the digital assets accounts hold directly, outside pools and vaults. It moves with their price.",
  } satisfies Record<Tab, string>,
  working: "Money working",
  workingTip: "Share of the total value placed in liquidity pools and lending vaults right now. The rest is digital assets some accounts hold, or idle.",
  share: "Share of total value",
  shareTip: {
    yield: "How much of the value of every account sits in pools and vaults.",
    spot: "How much of the value of every account is held as digital assets.",
  },

  splitLabel: "Split",
  splits: { asset: "By asset", chain: "By chain", strategy: "By strategy" } satisfies Record<Split, string>,

  pnl: "Total PnL",
  pnlTip: {
    global: "What all accounts have gained or lost since launch: yield plus price changes, realized and unrealized. Deposits and withdrawals do not count.",
    yield: "What the money in pools and vaults has gained or lost since launch: yield, plus the price changes of the assets inside the pools. Deposits and withdrawals do not count.",
    spot: "What the digital assets held have gained or lost since they were bought, realized and unrealized. No yield is counted here.",
  } satisfies Record<Tab, string>,
  day: "24h change",
  dayTip: "Gained or lost in the last 24 hours, from yield and prices. Deposits and withdrawals do not count.",
  apr: "Yield APR (30d avg)",
  aprTip: "Yield earned over the last 30 days by the money in pools and vaults, as a yearly rate. It leaves out digital assets held, idle money and every price change.",
  aprOn: (usd: string) => `On ${usd} in pools and vaults`,

  valueChartTip: "Value at each day's close, UTC. Deposits and withdrawals are part of it.",
  daily: "Daily performance",
  dailyTip: "What was gained or lost each UTC day: yield plus price impact. The line is the total of the two. Deposits and withdrawals do not count.",
  dailyTipSpot: "What the price of the assets held added or took away each UTC day. Deposits and withdrawals do not count.",
  yield: "Yield",
  price: "Price impact",
  priceShort: "Price",
  net: "Total daily performance",
  soFar: "today so far",
  period: "Period",
  ranges: [
    { v: 7, label: "1W" },
    { v: 30, label: "1M" },
    { v: 0, label: "ALL" },
  ],

  accounts: "Total accounts",
  accountsTip: {
    global: "Accounts created in Mamoru.",
    yield: "Accounts with money in pools or vaults.",
    spot: "Accounts that hold digital assets.",
  } satisfies Record<Tab, string>,
  average: "Average account",
  averageTip: {
    global: "Average value of an account with funds.",
    yield: "Average value in pools and vaults, among the accounts that have it.",
    spot: "Average value held as digital assets, among the accounts that have it.",
  } satisfies Record<Tab, string>,
  largest: "Largest account",
  largestTip: "Value of the largest single account. No account is named.",
  source: "Read from Base and Monad. Accounts are added up; any group of fewer than 3 accounts is shown inside a larger one.",
};
