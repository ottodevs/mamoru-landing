/** The Stats mockup in the browser: tabs, split, periods, the two charts and their notes. */
import { STATS_COPY as C } from "../../v4-stats-copy";
import { PRICE_COLOUR, YIELD_COLOUR, seriesOf, splitOf, type Day, type Split, type Tab } from "./stats-data";
import { accounts, dailyKey, hero, performance, signed, split, usd } from "./stats-view";

const root = document.querySelector<HTMLElement>("[data-stats]")!;
const $ = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;
const state: { tab: Tab; by: Split; range: { value: number; daily: number } } = { tab: "global", by: "asset", range: { value: 30, daily: 30 } };

const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const axis = (v: number) => (v < 0 ? "−" : "") + (Math.abs(v) >= 1000 ? `$${(Math.abs(v) / 1000).toFixed(v % 1000 ? 1 : 0)}K` : `$${Math.abs(v)}`);
/** A round step for about `n` grid lines. */
const step = (span: number, n: number) => {
  const p = 10 ** Math.floor(Math.log10(span / n));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => span / s <= n) ?? 10 * p;
};

// ── Notes: one floating panel for every ⓘ and for the bar's parts ─────────────────────────────────────────────────
const note = $("[data-note]");
let owner: HTMLElement | null = null;
let pinned = false;
const hide = () => {
  owner?.setAttribute("aria-expanded", "false");
  owner = null;
  pinned = false;
  note.hidden = true;
};
const show = (el: HTMLElement, pin: boolean) => {
  if (owner && owner !== el) owner.setAttribute("aria-expanded", "false");
  owner = el;
  pinned = pin;
  el.setAttribute("aria-expanded", "true");
  note.textContent = el.dataset.tip!;
  note.hidden = false;
  const r = el.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  note.style.left = `${Math.max(12, Math.min(r.left + r.width / 2 - note.offsetWidth / 2, vw - 12 - note.offsetWidth))}px`;
  const below = r.bottom + 8 + note.offsetHeight < window.innerHeight - 12;
  note.style.top = `${below ? r.bottom + 8 : r.top - 8 - note.offsetHeight}px`;
};
const tipOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>("[data-tip]");
root.addEventListener("pointerover", (e) => {
  const el = tipOf(e);
  if (e.pointerType === "mouse" && el && !pinned) show(el, false);
});
root.addEventListener("pointerout", (e) => {
  if (e.pointerType === "mouse" && tipOf(e) && !pinned) hide();
});
root.addEventListener("focusin", (e) => {
  const el = tipOf(e);
  if (el?.matches(":focus-visible")) show(el, false);
});
root.addEventListener("focusout", () => hide());
document.addEventListener("click", (e) => {
  const el = tipOf(e);
  if (!el) return hide();
  if (owner === el && pinned) hide();
  else show(el, true);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hide();
});
window.addEventListener("scroll", hide, { passive: true });

// ── The split bar: pointing at a part (or its key) names it and quiets the others ─────────────────────────────────
const splitBox = $("[data-split]");
const mark = (key: string | null) => {
  splitBox.toggleAttribute("data-on", key !== null);
  for (const el of splitBox.querySelectorAll<HTMLElement>("[data-slice]")) el.toggleAttribute("data-hit", el.dataset.slice === key);
};
const slice = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>("[data-slice]")?.dataset.slice ?? null;
splitBox.addEventListener("pointerover", (e) => mark(slice(e)));
splitBox.addEventListener("pointerleave", () => mark(null));
splitBox.addEventListener("focusin", (e) => mark(slice(e)));
splitBox.addEventListener("focusout", () => mark(null));

// ── Charts ────────────────────────────────────────────────────────────────────────────────────────────────────────
const H = 240;
const T = 14;
type Chart = { box: HTMLElement; rows: Day[]; x: (i: number) => number; tip: (d: Day) => string; dot?: (d: Day) => number };
const charts = new Map<HTMLElement, Chart>();
const rowsFor = (range: number) => {
  const all = seriesOf(state.tab);
  return range ? all.slice(-range) : all;
};
const when = (d: Day, last: Day) => `${dayLabel(d.day)}${d === last ? ` (${C.soFar})` : ""}`;

function frame(box: HTMLElement, rows: Day[], svg: string, table: string, name: string) {
  box.innerHTML = `<div class="st-plot"><svg viewBox="0 0 ${box.clientWidth} ${H}" height="${H}" role="img" aria-label="${name}">${svg}<line class="hair" y1="${T}" y2="${H - 1}" hidden/><circle class="pt" r="4.5" hidden/></svg><div class="st-tip" hidden></div></div>
<div class="st-ends" aria-hidden="true"><span>${dayLabel(rows[0]!.day)}</span><span>${dayLabel(rows.at(-1)!.day)}</span></div><div class="sr"><table><caption>${name}</caption>${table}</table></div>`;
}
const grid = (ticks: number[], y: (v: number) => number, W: number) =>
  ticks.map((t) => `<line x1="0" x2="${W}" y1="${y(t)}" y2="${y(t)}" class="${t === 0 ? "base" : "grid"}"/>${t === 0 ? "" : `<text x="0" y="${y(t) - 4}">${axis(t)}</text>`}`).join("");

function drawValue() {
  const box = $("[data-chart=value]");
  const rows = rowsFor(state.range.value);
  const W = box.clientWidth;
  const s = step(Math.max(...rows.map((r) => r.value)), 5);
  const top = Math.ceil(Math.max(...rows.map((r) => r.value)) / s) * s;
  const x = (i: number) => (W * i) / Math.max(1, rows.length - 1);
  const y = (v: number) => T + (H - T - 1) * (1 - v / top);
  const line = rows.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(r.value).toFixed(1)}`).join("");
  frame(
    box,
    rows,
    `<defs><linearGradient id="st-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${YIELD_COLOUR}" stop-opacity=".24"/><stop offset="1" stop-color="${YIELD_COLOUR}" stop-opacity="0"/></linearGradient></defs>
<path d="${line}L${W},${y(0)}L0,${y(0)}Z" fill="url(#st-fill)"/>${grid(Array.from({ length: Math.round(top / s) + 1 }, (_, i) => i * s), y, W)}<path d="${line}" class="area"/>`,
    rows.map((r) => `<tr><th>${dayLabel(r.day)}</th><td>${usd(r.value)}</td></tr>`).join(""),
    C.value,
  );
  charts.set(box, { box, rows, x, dot: (d) => y(d.value), tip: (d) => `<b>${usd(d.value)}</b>${when(d, rows.at(-1)!)}` });
}

/** Yield sits on the zero line. A gain in price stacks on it, a loss goes below zero, and the thin line is the total. */
function drawDaily() {
  const box = $("[data-chart=daily]");
  const rows = rowsFor(state.range.daily);
  const W = box.clientWidth;
  const hi = Math.max(1, ...rows.map((r) => r.yield + Math.max(0, r.price)));
  const lo = Math.min(-1, ...rows.map((r) => r.price));
  const s = step(hi - lo, 6);
  const top = Math.ceil(hi / s) * s;
  const bottom = Math.floor(lo / s) * s;
  const band = W / rows.length;
  const bw = Math.max(2, Math.min(18, band * 0.62));
  const x = (i: number) => band * (i + 0.5);
  const y = (v: number) => T + (H - T - 1) * ((top - v) / (top - bottom));
  const bar = (i: number, from: number, to: number, fill: string) => `<rect x="${(x(i) - bw / 2).toFixed(1)}" width="${bw.toFixed(1)}" y="${Math.min(from, to).toFixed(1)}" height="${Math.max(1.5, Math.abs(to - from)).toFixed(1)}" rx="${Math.min(2, bw / 3).toFixed(1)}" fill="${fill}"/>`;
  const bars = rows
    .map((r, i) => {
      const yTop = r.yield > 0 ? Math.min(y(r.yield), y(0) - 1.5) : y(0);
      const gap = r.yield > 0 ? 1 : 0;
      const price = r.price > 0 ? bar(i, yTop - gap, Math.min(yTop - gap - 1.5, y(r.yield + r.price)), PRICE_COLOUR) : r.price < 0 ? bar(i, y(0) + 1, y(r.price), PRICE_COLOUR) : "";
      return (r.yield > 0 ? bar(i, y(0), yTop, YIELD_COLOUR) : "") + price;
    })
    .join("");
  const net = (d: Day) => d.yield + d.price;
  const line = state.tab === "spot" ? "" : `<path class="net" d="${rows.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(net(r)).toFixed(1)}`).join("")}"/>`;
  const row = (k: string, v: number, c: string) => `<span class="r"><span>${c ? `<i style="background:${c}"></i>` : ""}${k}</span><span>${signed(v)}</span></span>`;
  frame(
    box,
    rows,
    grid(Array.from({ length: Math.round((top - bottom) / s) + 1 }, (_, i) => Math.round((bottom + i * s) * 100) / 100), y, W) + bars + line,
    `<tr><th></th><th>${C.yield}</th><th>${C.price}</th><th>${C.net}</th></tr>` + rows.map((r) => `<tr><th>${dayLabel(r.day)}</th><td>${signed(r.yield)}</td><td>${signed(r.price)}</td><td>${signed(net(r))}</td></tr>`).join(""),
    C.daily,
  );
  charts.set(box, {
    box,
    rows,
    x,
    dot: state.tab === "spot" ? undefined : (d) => y(net(d)),
    tip: (d) => `<span class="w">${when(d, rows.at(-1)!)}</span>${state.tab === "spot" ? "" : row(C.yield, d.yield, YIELD_COLOUR)}${row(C.price, d.price, PRICE_COLOUR)}<span class="r t"><span>${C.net}</span><b>${signed(net(d))}</b></span>`,
  });
}

/** The day nearest the pointer, on hover or tap. */
function point(e: PointerEvent) {
  const box = (e.target as HTMLElement).closest<HTMLElement>("[data-chart]");
  for (const [b, c] of charts) {
    const on = b === box && !!(e.target as HTMLElement).closest("svg");
    const tip = b.querySelector<HTMLElement>(".st-tip")!;
    const hair = b.querySelector(".hair")!;
    const pt = b.querySelector(".pt")!;
    tip.hidden = !on;
    hair.toggleAttribute("hidden", !on);
    pt.toggleAttribute("hidden", !on || !c.dot);
    if (!on) continue;
    const left = b.getBoundingClientRect().left;
    let i = 0;
    for (let k = 1; k < c.rows.length; k++) if (Math.abs(c.x(k) - (e.clientX - left)) < Math.abs(c.x(i) - (e.clientX - left))) i = k;
    const d = c.rows[i]!;
    const at = c.x(i);
    hair.setAttribute("x1", String(at));
    hair.setAttribute("x2", String(at));
    if (c.dot) {
      pt.setAttribute("cx", String(at));
      pt.setAttribute("cy", String(c.dot(d)));
    }
    tip.innerHTML = c.tip(d);
    // Beside the day, never over it.
    const W = b.clientWidth;
    const right = at + 14 + tip.offsetWidth <= W;
    tip.style.left = `${right ? at + 14 : Math.max(0, at - 14 - tip.offsetWidth)}px`;
  }
}
root.addEventListener("pointermove", point);
root.addEventListener("pointerdown", point);
// A finger leaves when it lifts: its day stays until the next tap elsewhere.
root.addEventListener("pointerleave", (e) => {
  if (e.pointerType === "mouse") point(e);
});

// ── State ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const press = (group: string, value: string) => {
  for (const b of root.querySelectorAll<HTMLElement>(`[data-group="${group}"] button`)) b.setAttribute("aria-pressed", String(b.dataset.v === value));
};
const drawSplit = () => {
  splitBox.innerHTML = split(state.tab, state.by);
  splitBox.setAttribute("aria-label", `${C.splits[state.by]}: ${splitOf(state.tab, state.by).map((r) => `${r.key} ${r.pct}%`).join(", ")}`);
};
function drawTab() {
  const tab = state.tab;
  for (const b of root.querySelectorAll<HTMLElement>("[role=tab]")) {
    const on = b.dataset.v === tab;
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  }
  $("[role=tabpanel]").setAttribute("aria-labelledby", `st-tab-${tab}`);
  $("[data-hero]").innerHTML = hero(tab);
  $("[data-performance]").innerHTML = performance(tab);
  $("[data-performance]").classList.toggle("n2", tab === "spot");
  $("[data-accounts]").innerHTML = accounts(tab);
  $("[data-daily-key]").innerHTML = dailyKey(tab);
  $("[data-about=daily] [data-tip]").dataset.tip = tab === "spot" ? C.dailyTipSpot : C.dailyTip;
  drawSplit();
  drawValue();
  drawDaily();
}

const tabs = $("[role=tablist]");
const open = (tab: Tab, focus = false) => {
  hide();
  state.tab = tab;
  drawTab();
  if (focus) tabs.querySelector<HTMLElement>("[aria-selected=true]")!.focus();
};
tabs.addEventListener("click", (e) => {
  const v = (e.target as HTMLElement).closest<HTMLElement>("[data-v]")?.dataset.v;
  if (v) open(v as Tab);
});
tabs.addEventListener("keydown", (e) => {
  const all = [...tabs.querySelectorAll<HTMLElement>("[data-v]")].map((b) => b.dataset.v as Tab);
  const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (by) open(all[(all.indexOf(state.tab) + by + all.length) % all.length]!, true);
});
for (const group of root.querySelectorAll<HTMLElement>("[data-group]")) {
  group.addEventListener("click", (e) => {
    const v = (e.target as HTMLElement).closest<HTMLElement>("[data-v]")?.dataset.v;
    if (!v) return;
    const name = group.dataset.group!;
    press(name, v);
    if (name === "split") {
      state.by = v as Split;
      drawSplit();
    } else {
      state.range[name as "value" | "daily"] = Number(v);
      name === "value" ? drawValue() : drawDaily();
    }
  });
}
drawTab();
let width = root.clientWidth;
new ResizeObserver(() => {
  if (root.clientWidth === width) return;
  width = root.clientWidth;
  drawValue();
  drawDaily();
}).observe(root);
