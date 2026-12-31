/**
 * The weekly updates: one entry a week, newest first, shown at mamoru.lol/updates and posted to DeltaV as `updateText`.
 * One source for both, so the two always say the same and the git history of this file is the record.
 *
 * What a DeltaV update has to be, and what gets read there: 300 to 1,000 characters if it can be, figures with their date,
 * what is live apart from what is in beta, one thing that did not work, what comes next, one question. One a week counts,
 * and the week closes on Saturday at midnight UTC. Ot approves every text before it goes out.
 */
export type UpdateSection = { heading: string; list?: readonly string[]; body?: readonly string[] };
export type Update = { number: number; date: string; intro: string; sections: readonly UpdateSection[] };

export const UPDATES: readonly Update[] = [
  {
    number: 1,
    date: "2026-12-31",
    intro:
      "First update from Mamoru, an automated savings account for your dollars. You deposit USDC, our engine moves it between a stablecoin vault and Uniswap pools, and only you can take the money out. Live since September.",
    sections: [
      {
        heading: "Numbers (30 Dec)",
        list: [
          "79 accounts, up from 75 on 3 Dec",
          "$11,552 deposited, up from $9,532. The average funded account holds $825",
          "Public at https://app.mamoru.lol/stats",
        ],
      },
      {
        heading: "In beta, with a small group",
        list: [
          "You choose the strategy with one passkey approval: 100% stablecoin vault, or 70% vault and 30% bitcoin, bought once and held. The bitcoin part can fall in value.",
          "You can add a second passkey, so losing one device doesn't lock you out.",
          "New accounts must add a second way in before we show a deposit address.",
        ],
      },
      {
        heading: "What didn't work",
        body: [
          "We tested a rule that takes the money out of the Uniswap pool when fees don't cover the price risk. On 2026 data it did no better than leaving at random hours, so we're not shipping it.",
        ],
      },
      {
        heading: "Next",
        body: ["A release planned for 1 January, with a clearer account screen for everyone. Then we open the strategies to more accounts."],
      },
      { heading: "Ask", body: ["If you hold USDC and don't use it in DeFi, what stops you?"] },
    ],
  },
];

/** The update as plain text, as it is posted. */
export function updateText(u: Update): string {
  const section = (s: UpdateSection) => [s.heading, ...(s.list ?? []).map((l) => `- ${l}`), ...(s.body ?? [])].join("\n");
  return [u.intro, ...u.sections.map(section)].join("\n\n");
}

/** "31 December 2026". */
export function updateDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** A line cut at its addresses, so the page can link them. */
export function linked(line: string): { text: string; href?: string }[] {
  return line
    .split(/(https:\/\/[^\s]*[^\s.,;:!?)\]"'])/)
    .filter(Boolean)
    .map((part) => (part.startsWith("https://") ? { text: part.replace("https://", ""), href: part } : { text: part }));
}
