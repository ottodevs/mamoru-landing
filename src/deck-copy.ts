/**
 * Words for mamoru.lol/deck. The cover takes its words from the landing hero (open-copy.ts), and the
 * third slide is a silent cut of the launch film (public/deck-media). Slides guide, the speaker tells.
 * Past decks are kept in /ops/archive (src/archive.ts), not as more public routes.
 */

export const DECK = {
  title: "Mamoru · Deck",
  description: "Savings, automated.",
  // 150% APY is the bait that falls to zero on screen. It is not a Mamoru rate.
  problem: {
    eyebrow: "The problem · example: a farm's launch APY",
    aria: "Your profits, where do they go?",
    from: 150,
    unit: "APY",
    axis: "time",
    asks: ["Harvest?", "Exit?", "Stay?"],
    question: ["Your profits,", "where do they go?"],
  },
  loop: {
    eyebrow: "The solution",
    // The slide is a silent film (public/deck-media, the landing's flow v4): one USDC deposit becomes Growth, Balanced and
    // Stable; while you sleep, the yield of Growth and Balanced is collected as USDC and added to Stable.
    aria: "One deposit of USDC on Base becomes three positions: 50% Stable, 25% Balanced and 25% Growth. While you sleep, the yield of Balanced and Growth is collected as USDC and added to Stable.",
  },
  // Six lines the speaker explains. A click brings the explanations up, for whoever reads the deck alone.
  trust: {
    heading: "Why trust Mamoru",
    rows: [
      {
        who: "You keep control",
        what: "Your wallet is a smart account, owned by a passkey on your device. Mamoru never holds the key that can move your money out.",
      },
      {
        who: "A key with limits",
        what: "Mamoru works through a session key. It can act only inside an on-chain policy, until a set date. Stop ends it at any time.",
      },
      { who: "Built on Base", what: "Half lent through Morpho and Aave vaults, half in two Uniswap v3 pools. Nothing else." },
      {
        who: "Half in stablecoins by rule",
        what: "Three positions. Mamoru keeps half of the capital in stablecoins, and the yield becomes stablecoins.",
      },
      { who: "No lockup", what: "Withdraw any amount, in USDC or another token, at any time." },
      { who: "No token", what: "Nothing to buy, hold or farm." },
    ],
  },
  built: {
    eyebrow: "How it's built",
    heading: "Under the stone.",
    layers: [
      { who: "Your account", what: "A Safe, owned by your passkey. The server never holds a key that can move your money out." },
      { who: "Morpho, Aave, Uniswap v3", what: "Where the capital works: two lending vaults and two pools, all named in the policy." },
      { who: "Session key", what: "The agent acts only inside an on-chain policy. Stop it anytime; leave without us." },
      { who: "Curvegrid", what: "MultiBaas indexes pool events; the app checks them against the chain." },
      { who: "Chain snapshots", what: "We replay leaked-key attacks on a fork of Base; the policy must refuse each one." },
    ],
  },
  more: {
    teaser: "One more thing…",
    eyebrow: "Mamoru San · x402",
    heading: "Agents pay agents. Ours checks first.",
    lede: "Every x402 payment is screened by Intercepta before it is signed, and before it is accepted.",
    verdicts: [
      { label: "PAY", note: "clean, under the cap", tone: "pay" },
      { label: "CAP", note: "doubt lowers the spend", tone: "hold" },
      { label: "HOLD", note: "silence never pays", tone: "hold" },
      { label: "REFUSE", note: "sanctioned payee, no signature", tone: "refuse" },
    ],
    href: "https://san.mamoru.lol",
    hrefLabel: "san.mamoru.lol",
  },
  demo: {
    eyebrow: "Live",
    heading: "Demo",
    href: "https://app.mamoru.lol",
    hrefLabel: "app.mamoru.lol",
    path: ["Sign in", "Fund", "Approve", "Watch it work", "Withdraw", "Stop allocation"],
  },
  outro: {
    eyebrow: "What's next",
    heading: "The garden grows.",
    futures: [
      { title: "Continuity", body: "Launched at ETHGlobal Tokyo, 2026.", lead: true },
      { title: "An agent that curates", body: "AI finds and vets new pools and strategies, and explains every move.", lead: false },
      { title: "A risk for everyone", body: "More strategies, one simple account.", lead: false },
      { title: "Spend it", body: "A card on top of the stablecoins. A savings module for neobanks.", lead: false },
      { title: "Protection pool", body: "A slice of revenue set aside to insure savers.", lead: false },
    ],
    restart: "Start over",
    links: [
      { label: "mamoru.lol", href: "https://mamoru.lol" },
      { label: "github.com/ottodevs/mamoru", href: "https://github.com/ottodevs/mamoru" },
      { label: "@entermamoru", href: "https://x.com/entermamoru" },
    ],
  },
} as const;
