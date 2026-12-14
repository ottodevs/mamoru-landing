/**
 * Landing v4 preview (Brais, 14 Dec): benefit first, the technical detail behind "+ Under the hood".
 * Every word of /v4 and /v4/resources lives here. Facts follow the v8 copy on staging (open-copy.ts there) and the app
 * on beta. The example card uses the app's example account (otto/mamoru#520, a Lab replay of 10,530 USDC).
 */

export const APP_HREF = "https://app.mamoru.lol";
/** The app opens on its visitor page, where "See an example account" shows the read-only example. */
export const DEMO_HREF = "https://app.mamoru.lol/";
export const STATS_HREF = "https://app.mamoru.lol/stats";
export const HOME = "/v4/";
export const RESOURCES = "/v4/resources";

export const V4 = {
  title: "Mamoru · Put your USDC to work",
  description: "Automated savings in USDC. Deposit once; Mamoru keeps it working and the yield comes back in dollars.",
  nav: [
    { href: `${HOME}#how`, label: "How it works" },
    { href: `${HOME}#stats`, label: "Stats" },
    { href: RESOURCES, label: "Resources" },
  ],
  demo: "Explore Demo",
  launch: "Launch APP",
  menu: "Menu",

  hero: {
    kicker: "Automated savings in USDC",
    title: ["Your USDC,", "working on its own."],
    lede: "The principal keeps working. The yield becomes stablecoins.",
    trust: ["Non-custodial: only your passkey moves money out", "No lockup, withdraw any time", "10% of the yield, nothing on deposits"],
    risk: "Returns are not guaranteed. Your balance can go down.",
    riskLink: { label: "Read the risks", href: "https://mamoru.lol/risks" },
  },

  // The app's example account on beta (otto/mamoru#520), as it shows today.
  card: {
    tabs: ["Portfolio", "Positions", "History", "Stats"],
    tag: "Example account · illustrative figures",
    label: "Total value",
    value: "10,754.58",
    unit: "USDC",
    deposited: "deposited 10,530.00",
    vsLabel: "vs. idle USDC",
    vs: "+224.58",
    since: "since opening, 31 days",
    axis: ["Day 1", "Day 11", "Day 21", "Day 31"],
    foot: "Not a real account, not a forecast. A real account can earn less, or lose value.",
    series: [
      10532.6, 10516.56, 10630.68, 10600.68, 10617.95, 10638.62, 10616.96, 10610.73, 10603.89, 10572.42, 10575.84,
      10583.88, 10544.73, 10608.11, 10471.05, 10497.24, 10522.34, 10637.93, 10651.44, 10660.6, 10771.23, 10768.12,
      10727.52, 10732.99, 10733.8, 10741.08, 10741.86, 10734.7, 10740.24, 10744.98, 10754.58,
    ],
    deposit: 10530,
  },

  how: {
    kicker: "How it works",
    title: "Three steps. Then it runs on its own.",
    steps: [
      {
        n: "01",
        title: "Deposit USDC",
        body: "Open an account with your fingerprint or face, no passwords. Send USDC and approve once.",
        scene: "deposit",
      },
      {
        n: "02",
        title: "Mamoru puts it to work",
        body: "It spreads your money across places that pay for it, watches them day and night and adjusts when markets move.",
        scene: "work",
      },
      {
        n: "03",
        title: "The yield comes back in USDC",
        body: "What it earns is collected in dollars and keeps earning. Take part or all of it whenever you want.",
        scene: "yield",
      },
    ],
    play: "Play",
    pause: "Pause",
  },

  hood: {
    summary: "Under the hood",
    intro: "For the curious. None of this is needed to use Mamoru.",
    blocks: [
      {
        title: "Where the money goes",
        rows: [
          { pct: "50%", name: "Stable", what: "USDC lent through Morpho and Aave vaults." },
          { pct: "25%", name: "Balanced", what: "A USDC/cbBTC pool on Uniswap v3." },
          { pct: "25%", name: "Growth", what: "A WETH/USDC pool on Uniswap v3." },
        ],
        note: "All on Base. Mamoru rebalances toward these shares. Balanced and Growth hold part of their value in BTC and ETH, so it moves with those prices.",
      },
      {
        title: "What the engine may do",
        text: "Only what you approved: move between the named vaults and pools and swap between their tokens, up to the amounts you set and until a set date. Every move returns funds to your own account, a Safe that your passkey owns.",
      },
      {
        title: "Open and on-chain",
        text: "Every move is a Base transaction you can see in your history. The code is open source (MIT). It has not been audited by an external firm yet.",
      },
    ],
    // Gap: Brais wants a record of the tests. Nothing public exists yet.
    record: {
      title: "Test record",
      text: "Coming: the Lab replays and live results behind each strategy, with their dates.",
    },
    links: [
      { label: "Source code", href: "https://github.com/ottodevs/mamoru" },
      { label: "Risks", href: "https://mamoru.lol/risks" },
    ],
  },

  dollars: {
    kicker: "Your yield, in dollars",
    title: "Earned in USDC. Counted in USDC.",
    body: "What your money earns is collected as USDC, added to your balance and keeps working. Withdraw it to any address when you want.",
    statsTitle: "Mamoru accounts, all together",
    // Fixed figures from the public GET /api/stats (app.mamoru.lol/stats), read 14 Dec 2026 13:46 UTC.
    asOf: "As of 14 Dec 2026",
    stats: [
      { value: "77", label: "Accounts" },
      { value: "8,437", unit: "USDC", label: "Deposited" },
      { value: "452.63", unit: "USDC", label: "Earned so far" },
      { value: "84.5%", label: "Held in stablecoins" },
    ],
    statsNote: "Past results are not a promise. Live figures, by day, on Stats.",
    statsLink: "Open Stats",
  },

  faq: {
    kicker: "Questions",
    title: "Before you start",
    items: [
      {
        q: "Can I withdraw at any time?",
        a: "Yes, there is no lockup. You choose how much and where it goes, and confirm with your passkey. Network fees apply, and a pool position may be closed in part to pay you.",
      },
      {
        q: "Where does the yield come from, and can I lose money?",
        a: "From lending USDC and from the trading fees of two pools. Yes, you can lose money: half the plan sits in pools that hold ETH and BTC, so its value moves with their prices, and vaults, smart contracts and USDC carry their own risks.",
        link: { label: "Read the risks", href: "https://mamoru.lol/risks" },
      },
      {
        q: "What does Mamoru cost?",
        a: "Mamoru keeps 10% of the yield it collects for you, taken at your next withdrawal. Nothing on deposits. No yield, no fee.",
      },
    ],
    more: "All questions",
  },

  close: {
    title: "Let your USDC work.",
    body: "Open an account in a minute, or look around the example first.",
  },

  resources: {
    title: "Resources",
    lede: "Guides, videos and every question, in one place.",
    sections: [
      { id: "guides", title: "Guides" },
      { id: "videos", title: "Videos" },
      { id: "faq", title: "All questions" },
      { id: "legal", title: "Legal" },
    ],
    guides: [
      { title: "Open your account", body: "Create a passkey and check where it is saved.", soon: true },
      { title: "Fund it with USDC on Base", body: "Send USDC on Base. Any other token or network won't reach your account.", soon: true },
      { title: "Withdraw", body: "Take part or all of it, to any address.", soon: true },
      { title: "Keep access to your account", body: "The recovery kit, and what to do if a device is lost.", soon: true },
    ],
    soon: "Coming soon",
    videosEmpty: "New videos will appear here once the current app is in production.",
    faqGroups: [
      {
        title: "Getting started",
        items: [
          { q: "How do I start?", a: "Open the app and create a passkey. Send USDC on Base to your account address. Once it arrives, sign one approval and Mamoru puts it to work." },
          { q: "Which networks and tokens?", a: "Base only, and USDC only. Any other token or network won't reach your account." },
          { q: "Is there a minimum or a maximum?", a: "Mamoru starts from 1 USDC, but on small balances network costs take a large share of the yield. While the product is young, each account has a cap; the app tells you if a deposit goes over it." },
        ],
      },
      {
        title: "Money and yield",
        items: [
          { q: "Where does my money live?", a: "On Base. Half sits in USDC lending vaults on Morpho and Aave. The other half is in two Uniswap v3 pools, WETH/USDC and USDC/cbBTC. Every move is on-chain and appears in your history." },
          { q: "What are Stable, Balanced and Growth?", a: "Stable is USDC lent through Morpho and Aave vaults, 50% of the plan. Balanced is a USDC/cbBTC pool on Uniswap v3, 25%. Growth is a WETH/USDC pool on Uniswap v3, 25%. Mamoru rebalances toward these shares." },
          { q: "What can I earn?", a: "It changes with the markets, and past results are not a promise. Stats shows how Mamoru accounts have done, with dates." },
          { q: "How much does Mamoru cost?", a: "Mamoru keeps 10% of the yield it collects for you: pool fees and the growth of your vault shares. It is taken as one USDC line in your next withdrawal, never from your deposit. No yield, no fee. Network fees for Mamoru's moves are paid from a small ETH reserve in your account." },
          { q: "Can I withdraw my funds at any time?", a: "Yes, there is no lockup. You choose how much, which token and where it goes, and confirm with your passkey. Mamoru takes USDC from the Stable vaults first and closes part of a pool position if it needs more. Swaps and network fees apply." },
        ],
      },
      {
        title: "Risk and control",
        items: [
          { q: "Can I lose money?", a: "Yes. Half the plan sits in pools that hold ETH and BTC, so its value moves with their prices, and pool fees do not always make up for it. Lending vaults, smart contracts and USDC carry their own risks. Read the risks before you deposit." },
          { q: "Who holds the money?", a: "You do. Your money sits in a Safe smart account that your passkey owns. Mamoru never holds a key that can move it out." },
          { q: "What can Mamoru's engine do with my money?", a: "Only what you approved: deposit into and withdraw from the named vaults, manage positions in the named pools and swap between their tokens, up to the amounts you set and until a set date. Every move returns funds to your own account. It cannot send money anywhere else." },
          { q: "Can anyone pause or stop Mamoru on my account?", a: "You can, at any time: Stop closes every position and keeps the USDC in your account. A guardian key can also pause the engine. It cannot move funds, and your next approval ends the pause." },
          { q: "What if I lose the device with my passkey?", a: "It depends on where your passkey is saved. A passkey in iCloud Keychain, Google Password Manager or a password manager syncs to your other devices and opens the same account there. A passkey kept on one device or on a security key does not. Mamoru cannot recover an account whose only passkey is lost, so check where yours is saved before you deposit." },
          { q: "What if Mamoru shuts down?", a: "Your money stays in your account. With your passkey and the recovery kit you can withdraw it without Mamoru." },
        ],
      },
      {
        title: "About Mamoru",
        items: [
          { q: "Has Mamoru been audited?", a: "Not by an external firm yet. The code is open source, and reviews so far are internal." },
          { q: "Is Mamoru open source?", a: "Yes. The code is public under the MIT license, so anyone can review how Mamoru works." },
          { q: "Is there a token?", a: "No." },
          { q: "What is cbBTC?", a: "Bitcoin wrapped by Coinbase so it can be used on Base. Its value depends on Coinbase holding the bitcoin behind it." },
          { q: "Who sees my activity?", a: "Everything your account does on Base is public, like any blockchain address. Mamoru keeps as little else as it can; see Privacy." },
        ],
      },
    ],
  },

  footer: {
    links: [
      { label: "How Mamoru works", href: `${HOME}#how` },
      { label: "Resources", href: RESOURCES },
      { label: "Stats", href: STATS_HREF },
    ],
    name: "Mamoru",
    line: "Non-custodial. No token.",
    x: { handle: "@entermamoru", href: "https://x.com/entermamoru" },
    licence: { label: "Open source · MIT", href: "https://github.com/ottodevs/mamoru" },
    legal: [
      { label: "Terms", href: "https://mamoru.lol/terms" },
      { label: "Privacy", href: "https://mamoru.lol/privacy" },
      { label: "Risks", href: "https://mamoru.lol/risks" },
    ],
  },
} as const;
