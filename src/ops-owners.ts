/**
 * /ops/accounts/owners (otto/mamoru#487): who can sign for each account on each chain, and how many accounts are below
 * the minimum of two methods (two signers, or one signer and one recovery). Read only. Data: owner-invariant.ts; the
 * balance column is the Accounts view's figure (every chain, from the cached infra reading), never a new RPC read.
 */

import { money } from "./console-data";
import { csrfField, type SectionView, when } from "./ops";
import { methodsOf, nextRefreshAt, OWNER_CHAINS, type OwnerLine, type OwnerLoad, SAFE7579_ADAPTER, signerKind } from "./owner-invariant";
import { esc } from "./text";

export type Held = { held: number; floor: boolean };

export type LineState = "below" | "ok" | "undeployed" | "unread";

export function lineState(line: OwnerLine): LineState {
  if (!line.chain) return "unread";
  if (line.chain.kind === "none") return "undeployed";
  return methodsOf(line.chain).ok ? "ok" : "below";
}

export interface OwnerSummary {
  /** Accounts (not test) with at least one deployed chain below the minimum. */
  below: number;
  /** Accounts (not test) with a Safe read on at least one chain. */
  deployed: number;
  /** Lines (not test) whose chain could not be read. */
  unread: number;
  /** Test accounts below the minimum: listed, not counted above. */
  testBelow: number;
}

export function summarize(lines: readonly OwnerLine[]): OwnerSummary {
  const below = new Set<string>();
  const testBelow = new Set<string>();
  const deployed = new Set<string>();
  let unread = 0;
  for (const l of lines) {
    const s = lineState(l);
    if (l.isTest) {
      if (s === "below") testBelow.add(l.accountKey);
      continue;
    }
    if (s === "unread") unread += 1;
    if (s === "below" || s === "ok") deployed.add(l.accountKey);
    if (s === "below") below.add(l.accountKey);
  }
  return { below: below.size, deployed: deployed.size, unread, testBelow: testBelow.size };
}

/** Highest balance first; an account without a figure after every one that has one. Ties: account key, then chain (Base first). */
export function sortLines(lines: readonly OwnerLine[], held: ReadonlyMap<string, Held>): OwnerLine[] {
  const v = (l: OwnerLine) => held.get(l.accountKey)?.held ?? -1;
  const c = (l: OwnerLine) => {
    const i = OWNER_CHAINS.findIndex((x) => x.chainId === l.chainId);
    return i < 0 ? OWNER_CHAINS.length : i;
  };
  return [...lines].sort((a, b) => v(b) - v(a) || a.accountKey.localeCompare(b.accountKey) || c(a) - c(b));
}

const chainName = (id: number) => OWNER_CHAINS.find((c) => c.chainId === id)?.name ?? `Chain ${id}`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const chip = (text: string, tone: "good" | "warn" | "bad" | "dim" = "dim") => `<span class="c-chip ${tone}">${esc(text)}</span>`;

function signers(owners: readonly string[]): string {
  return owners.map((o) => (signerKind(o) === "passkey" ? "passkey" : `<span class="rg-addr" title="${esc(o)}">${esc(short(o))}</span>`)).join(", ");
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

function row(l: OwnerLine, held: ReadonlyMap<string, Held>): string {
  const s = lineState(l);
  const safe = l.chain?.kind === "safe" ? l.chain : null;
  const m = safe ? methodsOf(safe) : null;
  const tags = [l.isTest ? chip("test") : l.env === "beta" ? chip("beta") : ""].join("");
  const d1 = l.d1 === null ? `<span class="dim">no row on this chain</span>` : l.d1.length ? signers(l.d1) : `<span class="dim">none</span>`;
  const drift = safe && l.d1 && !sameSet(safe.owners, l.d1) ? ` ${chip("differs from chain", "warn")}` : "";
  const extra = safe ? safe.modules.filter((x) => x !== SAFE7579_ADAPTER).length + (safe.moreModules ? 1 : 0) : 0;
  const owners = safe ? `${signers(safe.owners)}${extra ? ` <span class="dim">· ${extra}${safe.moreModules ? "+" : ""} other module${extra === 1 ? "" : "s"}</span>` : ""}` : `<span class="dim">${s === "undeployed" ? "not deployed" : "not read"}</span>`;
  const state =
    s === "below" ? chip("Below minimum", "bad") : s === "ok" ? chip("OK", "good") : s === "undeployed" ? chip("Not deployed") : chip("Not read", "warn");
  const methods = m ? `${m.total}${m.recovery ? ` <span class="dim">(${m.recovery} recovery)</span>` : ""}` : "—";
  const h = held.get(l.accountKey);
  const balance = h ? esc(`${h.floor ? "≥ " : ""}${money(h.held)}`) : '<span class="dim">n/a</span>';
  // State, methods and balance come first: on a phone they are what shows before the table scrolls sideways.
  return `<tr><td><span class="c-mono" style="white-space:nowrap" title="${esc(l.address)}">${esc(l.accountKey.slice(0, 8))}</span> ${tags}</td><td>${esc(chainName(l.chainId))}</td><td>${state}</td><td>${methods}</td><td>${balance}</td><td>${owners}</td><td>${safe ? safe.threshold : "—"}</td><td>${d1}${drift}</td></tr>`;
}

export function ownersSection(load: OwnerLoad, held: ReadonlyMap<string, Held>, opts: { csrf: string; now: number }): SectionView {
  const r = load.reading;
  const sum = summarize(r.lines);
  const until = nextRefreshAt(load.storedAt);
  const cooling = opts.now < until;
  // The button is off until the Worker would accept a refresh; the Worker refuses one earlier whatever the page sends.
  const refresh = `<form method="post" action="/ops/accounts/owners/refresh" data-ops-form>${csrfField(opts.csrf)}<button class="link" type="submit"${cooling ? ` disabled title="${esc(`Available from ${when(new Date(until).toISOString())}`)}"` : ""}>Refresh</button></form>`;
  const head = `<header class="pg-head"><h1>Signing methods</h1><div class="asof">As of <time datetime="${esc(r.asOf)}">${esc(when(r.asOf))}</time>${refresh}</div></header>`;
  const headline = `<p class="rg-lead"><b class="${sum.below ? "rg-bad" : ""}">${sum.below} of ${sum.deployed} account${sum.deployed === 1 ? "" : "s"} below the minimum</b>: on every chain its Safe is deployed on, an account needs two signers, or one signer and one recovery method.${sum.unread ? ` ${sum.unread} account-chain pair${sum.unread === 1 ? " was" : "s were"} not read.` : ""}${sum.testBelow ? ` Test accounts below it, not counted: ${sum.testBelow}.` : ""}</p>`;
  const notes = `<p class="rg-lead">Read from each Safe (owners, threshold, modules) on ${OWNER_CHAINS.map((c) => c.name).join(" and ")}, beside the signers D1 records. Kept for an hour; a refresh is accepted every ${Math.round((until - load.storedAt) / 60_000)} minutes.${cooling ? ` Next refresh from ${esc(when(new Date(until).toISOString()))}.` : ""}</p>`;
  const cut = r.truncated ? `<div class="notice bad" role="status"><p>${esc(`Incomplete: only the oldest ${r.truncated.cap.toLocaleString("en-US")} accounts in D1 were read. The count above leaves out every newer one.`)}</p></div>` : "";
  const notice = load.refusedUntil ? `<div class="notice" role="status"><p>${esc(`Not refreshed: the last reading is under ${Math.round((until - load.storedAt) / 60_000)} minutes old. Next refresh from ${when(new Date(load.refusedUntil).toISOString())}.`)}</p></div>` : "";
  const lines = sortLines(r.lines, held);
  const table = lines.length
    ? `<div class="rg-scroll"><table class="ledger"><thead><tr><th>Account</th><th>Chain</th><th>State</th><th>Methods</th><th>Held</th><th>Owners on chain</th><th>Threshold</th><th>Signers in D1</th></tr></thead><tbody>${lines.map((l) => row(l, held)).join("")}</tbody></table></div>`
    : `<p class="rg-empty">No account to read.</p>`;
  return { section: "owners", title: "Signing methods", html: `${head}${notice}${cut}${headline}${notes}${table}` };
}
