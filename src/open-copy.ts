/**
 * Copy for the page that replaces the countdown.
 * One place to edit the words. APP_HREF is the only "Open app" target.
 * A hash keeps the click on this page. A URL leaves it.
 */

export const APP_HREF = "https://app.mamoru.lol";

export const OPEN_COPY = {
  title: "Mamoru",
  description: "Savings on Base. Half in USDC lending vaults, half in two Uniswap pools. The yield comes back as USDC.",
  // The app's four tabs (otto/mamoru#510), same order and labels as its top bar.
  nav: [
    { href: `${APP_HREF}/`, label: "Portfolio" },
    { href: `${APP_HREF}/positions`, label: "Positions" },
    { href: `${APP_HREF}/history`, label: "History" },
    { href: `${APP_HREF}/stats`, label: "Stats" },
  ],
  cta: "Launch APP",
  onboard: {
    storageKey: "mamoru-onboarded-v5",
    skip: "Skip",
    next: "Next",
    finish: "Finish",
    screens: [
      {
        title: "Fund Mamoru",
        // #59 (support SOP-005): Mamoru takes USDC on Base only; same words as the app's deposit screen.
        body: ["Send USDC on Base. Any other token or network won't reach your account."],
        mix: false,
      },
      {
        title: "What's next?",
        body: [
          "Yield comes back as USDC and keeps earning. Withdraw part or all of it whenever you want.",
        ],
        mix: false,
      },
      {
        title: "You keep control",
        body: [
          "No lockups. Your passkey owns the account, and only it can take money out.",
          "Withdraw or stop at any time.",
        ],
        mix: false,
      },
    ],
  },
  hero: {
    line1: "SAVINGS,",
    line2: "AUTOMATED",
    lede: "The principal keeps working. The yield becomes stablecoins.",
  },
  works: {
    eyebrow: "How it works",
    heading: "One simple loop.",
    moves: [
      { title: "Fund", body: "You put capital to work." },
      { title: "Mamoru works", body: "Your capital works automatically." },
      { title: "You save", body: "Your yield becomes stablecoins." },
    ],
    scene: {
      coin: "USDC",
      aria: "You fund Mamoru. Your capital parts into three working positions. Their yield flows out, becomes USDC and returns to the stablecoin position, which grows and keeps working.",
    },
  },
  spend: {
    heading: "Your yield, in dollars",
    body: "Yield comes back as USDC and goes into your Stable position, where it keeps earning. Withdraw it to any address whenever you want.",
    link: { label: "See how Mamoru accounts have done", href: "https://app.mamoru.lol/stats" },
  },
  // The landing's how-it-works v4 (Rowan, 27 Oct): one deposit of USDC on Base rises into the column, which parts into
  // three positions; their yield is captured in Stables. The messages are HTML over the loop, on its clock (seconds).
  flow: {
    eyebrow: "How it works",
    messages: [
      { at: 0.4, out: 4.9, lines: ["You bring", "the capital."] },
      { at: 5.2, out: 8.4, lines: ["Mamoru puts it", "all to work."] },
      { at: 8.8, out: 11.7, lines: ["Yield, captured", "in stablecoins."] },
    ],
    aria: "One deposit of USDC on Base enters Mamoru and rises into one column, which parts into three positions: 50% Stable, 25% Balanced and 25% Growth. The yield of Balanced and Growth is collected as USDC and added to Stable.",
  },
  // Slide 3 v3 (Penpot "Mamoru — Slide 3 -v3 pools"): top to bottom, as the column reads.
  allocation: {
    eyebrow: "Portfolio allocation",
    heading: ["Three positions.", "One growing reserve."],
    body: "Capital works. The yield is captured in stablecoins.",
    note: "Half in stablecoins by rule",
    detail: [
      "Stable: USDC lent through Morpho and Aave vaults. Balanced: a USDC/cbBTC pool on Uniswap v3. Growth: a WETH/USDC pool on Uniswap v3. All on Base.",
      "Balanced and Growth hold part of their value in BTC and ETH, so it moves with those prices.",
    ],
    mix: [
      { pct: 25, name: "Growth", tone: "growth" },
      { pct: 25, name: "Balanced", tone: "balance" },
      { pct: 50, name: "Stable", tone: "stables" },
    ],
  },
  questions: {
    heading: "FAQs",
    items: [
      {
        q: "How do I start?",
        a: ["Open the app and create a passkey. Send USDC on Base to your account address. Once it arrives, sign one approval and Mamoru puts it to work."],
      },
      {
        q: "Which networks and tokens?",
        a: ["Base only, and USDC only. Any other token or network won't reach your account."],
      },
      {
        q: "Is there a minimum or a maximum?",
        a: ["Mamoru starts from 1 USDC, but on small balances network costs take a large share of the yield. While the product is young, each account has a cap; the app tells you if a deposit goes over it."],
      },
      {
        q: "Where does my money live?",
        a: ["On Base. Half sits in USDC lending vaults on Morpho and Aave. The other half is in two Uniswap v3 pools, WETH/USDC and USDC/cbBTC. Every move is on-chain and appears in your history."],
      },
      {
        q: "What are Stable, Balanced and Growth?",
        a: ["Stable is USDC lent through Morpho and Aave vaults, 50% of the plan. Balanced is a USDC/cbBTC pool on Uniswap v3, 25%. Growth is a WETH/USDC pool on Uniswap v3, 25%. Mamoru rebalances toward these shares."],
      },
      {
        q: "How much does Mamoru cost?",
        a: ["Mamoru keeps 10% of the yield it collects for you: pool fees and the growth of your vault shares. It is taken as one USDC line in your next withdrawal, never from your deposit. No yield, no fee. Network fees for Mamoru's moves are paid from a small ETH reserve in your account."],
      },
      {
        q: "What can I earn?",
        a: ["It changes with the markets, and past results are not a promise. See how Mamoru accounts have done, with dates."],
        link: { label: "Open the stats", href: "https://app.mamoru.lol/stats" },
      },
      {
        q: "Can I lose money?",
        a: ["Yes. Half the plan sits in pools that hold ETH and BTC, so its value moves with their prices, and pool fees do not always make up for it. Lending vaults, smart contracts and USDC carry their own risks. Read the risks before you deposit."],
        link: { label: "Read the risks", href: "/risks" },
      },
      {
        q: "Who holds the money?",
        a: ["You do. Your money sits in a Safe smart account that your passkey owns. Mamoru never holds a key that can move it out."],
      },
      {
        q: "Who can withdraw funds?",
        a: ["Only you, with your passkey. Mamoru's engine can move funds only inside your own account."],
      },
      {
        q: "Can I withdraw my funds at any time?",
        a: ["Yes, there is no lockup. You choose how much, which token and where it goes, and confirm with your passkey. Mamoru takes USDC from the Stable vaults first and closes part of a pool position if it needs more. Swaps and network fees apply."],
      },
      {
        q: "What can Mamoru's engine do with my money?",
        a: ["Only what you approved: deposit into and withdraw from the named vaults, manage positions in the named pools and swap between their tokens, up to the amounts you set and until a set date. Every move returns funds to your own account. It cannot send money anywhere else."],
      },
      {
        q: "Can anyone pause or stop Mamoru on my account?",
        a: ["You can, at any time: Stop closes every position and keeps the USDC in your account. A guardian key can also pause the engine. It cannot move funds, and your next approval ends the pause."],
      },
      {
        q: "What if I lose the device with my passkey?",
        a: ["It depends on where your passkey is saved. A passkey in iCloud Keychain, Google Password Manager or a password manager syncs to your other devices and opens the same account there. A passkey kept on one device or on a security key does not. Mamoru cannot recover an account whose only passkey is lost, so check where yours is saved before you deposit."],
      },
      {
        q: "What if Mamoru shuts down?",
        a: ["Your money stays in your account. With your passkey and the recovery kit you can withdraw it without Mamoru."],
      },
      {
        q: "Has Mamoru been audited?",
        a: ["Not by an external firm yet. The code is open source, and reviews so far are internal."],
      },
      {
        q: "Is Mamoru open source?",
        a: ["Yes. The code is public under the MIT license, so anyone can review how Mamoru works."],
        link: { label: "See the code on GitHub", href: "https://github.com/ottodevs/mamoru" },
      },
      {
        q: "Is there a token?",
        a: ["No."],
      },
      {
        q: "What is cbBTC?",
        a: ["Bitcoin wrapped by Coinbase so it can be used on Base. Its value depends on Coinbase holding the bitcoin behind it."],
      },
      {
        q: "Who sees my activity?",
        a: ["Everything your account does on Base is public, like any blockchain address. Mamoru keeps as little else as it can; see Privacy."],
        link: { label: "Read the privacy page", href: "/privacy" },
      },
    ],
  },
  footer: {
    name: "Mamoru",
    line: "Non-custodial. No token.",
    email: "hi@mamoru.lol",
    x: { handle: "@entermamoru", href: "https://x.com/entermamoru" },
    licence: "Open source · MIT",
    legal: [
      { label: "Terms", href: "/terms" },
      { label: "Privacy", href: "/privacy" },
      { label: "Risks", href: "/risks" },
    ],
  },
} as const;
