/** The Stats mockup's blocks as HTML, drawn once at build (Global) and again in the browser when a tab or a split changes. */
import { STATS_COPY as C } from "../../v4-stats-copy";
import { ACCOUNTS, dayOf, pnlOf, splitOf, totalOf, vaultApr, inVaults, moneyWorking, type Money, type Split, type Tab } from "./stats-data";

const dollars = (v: number, d: number) => `$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
export const usd = (v: number) => dollars(v, Math.abs(v) >= 100 ? 0 : 2);
/** Gains and losses always carry their sign. */
export const signed = (v: number) => (v === 0 ? "$0.00" : `${v > 0 ? "+" : "−"}${dollars(v, 2)}`);
const tone = (v: number) => (v > 0 ? "pos" : v < 0 ? "neg" : "");

export const info = (label: string, tip: string) =>
  `<button type="button" class="st-i" aria-label="About ${label}" aria-expanded="false" data-tip="${tip.replace(/"/g, "&quot;")}"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.4"/><path d="M8 7.3v3.6"/><circle class="d" cx="8" cy="4.9" r=".8"/></svg></button>`;
/** The ⓘ stays with the last word wherever the label wraps. */
export const label = (text: string, tip: string) => {
  const cut = text.lastIndexOf(" ") + 1;
  return `${text.slice(0, cut)}<span class="st-end">${text.slice(cut)}${info(text, tip)}</span>`;
};

export function hero(tab: Tab): string {
  const total = totalOf(tab);
  const share = Math.round(tab === "global" ? moneyWorking() : (total / totalOf("global")) * 100);
  return `<div><p class="st-lab">${label(C.value, C.valueTip[tab])}</p><p class="st-big">${usd(total)}</p></div>
<div class="st-side"><p class="st-lab">${tab === "global" ? label(C.working, C.workingTip) : label(C.share, C.shareTip[tab])}</p><p class="st-wv">${share}%</p></div>`;
}

export function split(tab: Tab, by: Split): string {
  const rows = splitOf(tab, by);
  return `<div class="st-bar">${rows
    .map((r) => `<button type="button" data-slice="${r.key}" style="flex:${r.usd};--c:${r.colour}" aria-label="${r.key}: ${usd(r.usd)}, ${r.pct}%"></button>`)
    .join("")}</div>
<ul class="st-keys">${rows
    .map((r) => `<li data-slice="${r.key}"><span class="n"><i style="background:${r.colour}"></i>${r.key}</span><span class="v">${usd(r.usd)}<small>${r.pct}%</small></span></li>`)
    .join("")}</ul>`;
}

const fig = (lab: string, value: string, note = "", cls = "") => `<div class="st-fig"><p class="st-lab">${lab}</p><p class="st-val ${cls}">${value}</p>${note ? `<p class="st-note">${note}</p>` : ""}</div>`;
/** What a gain or loss is made of. Spot has only its price, so there is nothing to break down. */
const parts = (tab: Tab, m: Money) => (tab === "spot" ? "" : `<span>${C.yield} ${signed(m.yield)}</span> · <span>${C.priceShort} ${signed(m.price)}</span>`);

export function performance(tab: Tab): string {
  const all = pnlOf(tab);
  const day = dayOf(tab);
  const pct = `<span>${day.pct < 0 ? "−" : "+"}${Math.abs(day.pct).toFixed(2)}%</span>`;
  return [
    fig(label(C.pnl, C.pnlTip[tab]), signed(all.net), parts(tab, all), tone(all.net)),
    fig(label(C.day, C.dayTip), signed(day.net), [pct, parts(tab, day)].filter(Boolean).join(" · "), tone(day.net)),
    // The rate is the vaults' alone: Spot has no APR.
    tab === "spot" ? "" : fig(label(C.apr, C.aprTip), `${vaultApr().toFixed(1)}%`, C.aprOn(usd(inVaults()))),
  ].join("");
}

export function accounts(tab: Tab): string {
  const a = ACCOUNTS[tab];
  return [
    fig(label(C.accounts, C.accountsTip[tab]), String(a.total)),
    fig(label(C.average, C.averageTip[tab]), usd(totalOf(tab) / a.funded)),
    fig(label(C.largest, C.largestTip), usd(a.largest)),
  ].join("");
}

/** The key of the daily chart. Spot has one series, and its total is that series. */
export const dailyKey = (tab: Tab) =>
  tab === "spot"
    ? `<span><i class="b price"></i>${C.price}</span>`
    : `<span><i class="b yield"></i>${C.yield}</span><span><i class="b price"></i>${C.price}</span><span><i class="l"></i>${C.net}</span>`;
