/**
 * /ops/accounts/owners (otto/mamoru#487): who can sign for each account on each chain, and how many accounts are below
 * the minimum of two methods (two signers, or one signer and one recovery: a guardian of the recovery module, enabled on
 * that Safe). Beside it, what D1 records: the signers the Safe was created with, the owner set the account should hold
 * (`account_owner_sets`) and the passkey's BE/BS flags. Read only. Data: owner-invariant.ts; the
 * balance column is the Accounts view's figure (every chain, from the cached infra reading), never a new RPC read.
 */

import { money } from "./console-data";
import { csrfField, type SectionView, when } from "./ops";
import { lineFileOwners, lineMethods, lineVerdict, nextRefreshAt, OWNER_CHAINS, type OwnerLine, type OwnerLoad, type OwnerReading, type OwnerSet, type PasskeyFlags, RECOVERY_MODULE, recoveryWorks, SAFE7579_ADAPTER, type SafeRead, signerKind } from "./owner-invariant";
import { esc } from "./text";

export type Held = { held: number; floor: boolean };

export type LineState = "below" | "ok" | "unproven" | "undeployed" | "unread";

export function lineState(line: OwnerLine): LineState {
  if (!line.chain) return "unread";
  if (line.chain.kind === "none") return "undeployed";
  return lineVerdict({ ...line, chain: line.chain });
}

export interface OwnerSummary {
  /** Users (not test) with at least one deployed chain below the minimum. */
  below: number;
  /** Users (not test) not below anywhere read, with a chain that was not read for them: neither passing nor below. */
  unknown: number;
  /** Users (not test) read on every chain, with a Safe on at least one, meeting the minimum on each. */
  ok: number;
  /** below + unknown + ok: the accounts the headline speaks of. */
  total: number;
  /** Lines (not test) whose chain could not be read. */
  unread: number;
  /** Test users below the minimum: listed, not counted above. */
  testBelow: number;
}

/**
 * Counted per user, not per account row: one user's Base and Monad accounts are separate D1 rows (separate account keys)
 * under the same `user_id`, and they are one account to the person. A row without a user id counts on its own. A user
 * with any chain not read (a line, or an address in `unlisted`) is unknown unless a chain read shows it below: an
 * unread chain can hide a Safe below the minimum, so it never counts as a pass.
 */
export function summarize(lines: readonly OwnerLine[], unlisted: OwnerReading["unlisted"] = [], truncated?: OwnerReading["truncated"]): OwnerSummary {
  const below = new Set<string>();
  const testBelow = new Set<string>();
  const fine = new Set<string>();
  const unknown = new Set<string>();
  let unread = 0;
  const who = (l: OwnerLine) => (l.userId ? `u:${l.userId}` : `a:${l.accountKey}`);
  const missed = new Set((unlisted ?? []).flatMap((u) => u.addresses ?? []));
  // A user with a row past the scan cap has a Safe that was not read: unknown and in the total, read lines or not.
  // A cut reading without that list (older shape) makes every user unknown.
  const cut = truncated ? (truncated.unread ? new Set(truncated.unread) : null) : new Set<string>();
  const pastCap = (l: OwnerLine) => cut === null || cut.has(who(l));
  for (const l of lines) {
    const s = lineState(l);
    if (l.isTest) {
      if (s === "below") testBelow.add(who(l));
      continue;
    }
    if (s === "unread") unread += 1;
    if (s === "unread" || s === "unproven" || missed.has(l.address) || pastCap(l)) unknown.add(who(l));
    if (s === "ok") fine.add(who(l));
    if (s === "below") below.add(who(l));
  }
  for (const u of cut ?? []) unknown.add(u);
  for (const u of below) unknown.delete(u);
  const ok = [...fine].filter((u) => !below.has(u) && !unknown.has(u)).length;
  return { below: below.size, unknown: unknown.size, ok, total: below.size + unknown.size + ok, unread, testBelow: testBelow.size };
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

const BACKUP_LABEL: Record<OwnerSet["kind"], string> = { "recovery-file": "recovery file", wallet: "own wallet" };

const addr = (a: string) => `<span class="rg-addr" title="${esc(a)}">${esc(short(a))}</span>`;

/** Owners as names where the address says it (the passkey signer, the recorded backup), else the short address. */
function signers(owners: readonly string[], set: OwnerSet | null = null): string {
  return owners.map((o) => (signerKind(o) === "passkey" ? "passkey" : set && o === set.backup ? `${esc(BACKUP_LABEL[set.kind])} ${addr(o)}` : addr(o))).join(", ");
}

/** BE/BS of the passkey: whether a copy of it exists beyond this device. Null flags: not seen since they were recorded. */
export function passkeyCopies(f: PasskeyFlags): string {
  if (f.be === null || f.bs === null) return "passkey copies unknown";
  if (f.be === 0) return "passkey device-bound";
  return f.bs === 1 ? "passkey synced" : "passkey not backed up yet";
}

function recoveryCell(safe: Extract<SafeRead, { kind: "safe" }> | null, s: LineState, self: string, fromFile: readonly string[]): string {
  if (!safe) return `<span class="dim">${s === "undeployed" ? "—" : "not read"}</span>`;
  const r = safe.recovery;
  const who = r.guardians.length ? `${r.threshold} of ${r.guardians.length} guardian${r.guardians.length === 1 ? "" : "s"}: ${r.guardians.map(addr).join(", ")}` : "no guardian";
  if (!r.enabled) return r.guardians.length ? `<span class="dim">module off · ${who}</span>` : `<span class="dim">none</span>`;
  const overlap = r.guardians.some((g) => safe.owners.includes(g)) ? ` ${chip("guardian is an owner", "warn")}` : "";
  // An owner no record explains, beside the file's guardian: the file's own (one secret), counted with it as one method.
  const file = fromFile.length ? ` ${chip(`owner ${fromFile.map((o) => short(o)).join(", ")} counted with the recovery file`, "warn")}` : "";
  return recoveryWorks(safe, self) ? `${who}${overlap}${file}` : `${who}${overlap}${file} ${chip("cannot act", "warn")}`;
}

function d1Cell(l: OwnerLine, safe: Extract<SafeRead, { kind: "safe" }> | null): string {
  const created = l.d1 === null ? `<span class="dim">no row on this chain</span>` : l.d1.length ? signers(l.d1, l.ownerSet) : `<span class="dim">none</span>`;
  const drift = safe && l.d1 && !l.ownerSet && !sameSet(safe.owners, l.d1) ? ` ${chip("differs from chain", "warn")}` : "";
  const set = l.ownerSet;
  const target = set
    ? `<br>Owner set: ${esc(BACKUP_LABEL[set.kind])} ${addr(set.backup)} · ${set.owners ? "confirmed on the home Safe" : "not confirmed yet"}${safe && set.owners && !sameSet(safe.owners, set.owners) ? ` ${chip("differs from chain", "warn")}` : ""}`
    : "";
  return `${created}${drift}${target}<br><span class="dim">${esc(passkeyCopies(l.passkey))}</span>`;
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

function row(l: OwnerLine, held: ReadonlyMap<string, Held>): string {
  const s = lineState(l);
  const safe = l.chain?.kind === "safe" ? l.chain : null;
  const m = safe ? lineMethods({ ...l, chain: safe }) : null;
  const tags = [l.isTest ? chip("test") : l.env === "beta" ? chip("beta") : ""].join("");
  const extra = safe ? safe.modules.filter((x) => x !== SAFE7579_ADAPTER && x !== RECOVERY_MODULE).length + (safe.moreModules ? 1 : 0) : 0;
  const owners = safe ? `${signers(safe.owners, l.ownerSet)}${extra ? ` <span class="dim">· ${extra}${safe.moreModules ? "+" : ""} other module${extra === 1 ? "" : "s"}</span>` : ""}` : `<span class="dim">${s === "undeployed" ? "not deployed" : "not read"}</span>`;
  const state =
    s === "below" ? chip("Below minimum", "bad") : s === "ok" ? chip("OK", "good") : s === "unproven" ? chip("Unproven", "warn") : s === "undeployed" ? chip("Not deployed") : chip("Not read", "warn");
  const methods = m ? `${m.total}${m.recovery ? ` <span class="dim">(${m.recovery} recovery)</span>` : ""}` : "—";
  const h = held.get(l.accountKey);
  const balance = h ? esc(`${h.floor ? "≥ " : ""}${money(h.held)}`) : '<span class="dim">n/a</span>';
  // State, methods, recovery and balance come first: on a phone they are what shows before the table scrolls sideways.
  return `<tr><td><span class="c-mono" style="white-space:nowrap" title="${esc(l.address)}">${esc(l.accountKey.slice(0, 8))}</span> ${tags}</td><td>${esc(chainName(l.chainId))}</td><td>${state}</td><td>${methods}</td><td>${recoveryCell(safe, s, l.address, lineFileOwners(l))}</td><td>${balance}</td><td>${owners}</td><td>${safe ? safe.threshold : "—"}</td><td>${d1Cell(l, safe)}</td></tr>`;
}

/** One sentence per chain for the addresses without a D1 row there that it did not answer for; "" when none. */
export function unlistedNote(unlisted: readonly { chainId: number; count: number }[] | undefined): string {
  return (unlisted ?? [])
    .filter((u) => u.count > 0)
    .map((u) => ` ${chainName(u.chainId)} did not answer for ${u.count} address${u.count === 1 ? "" : "es"} without an account row there; a Safe there would not be counted.`)
    .join("");
}

export function ownersSection(load: OwnerLoad, held: ReadonlyMap<string, Held>, opts: { csrf: string; now: number }): SectionView {
  const r = load.reading;
  if (load.pending) {
    const note = `<div class="notice" role="status"><p>A first reading is being taken. Look again in a minute.</p></div>`;
    return { section: "owners", title: "Signing methods", html: `<header class="pg-head"><h1>Signing methods</h1></header>${note}` };
  }
  const sum = summarize(r.lines, r.unlisted, r.truncated);
  const until = nextRefreshAt(load.storedAt);
  const cooling = opts.now < until;
  // The button is off until the Worker would accept a refresh; the Worker refuses one earlier whatever the page sends.
  const refresh = `<form method="post" action="/ops/accounts/owners/refresh" data-ops-form>${csrfField(opts.csrf)}<button class="link" type="submit"${cooling ? ` disabled title="${esc(`Available from ${when(new Date(until).toISOString())}`)}"` : ""}>Refresh</button></form>`;
  const head = `<header class="pg-head"><h1>Signing methods</h1><div class="asof">As of <time datetime="${esc(r.asOf)}">${esc(when(r.asOf))}</time>${refresh}</div></header>`;
  // An account with a chain not read is unknown, never a pass: it is named in the headline beside the ones below.
  const unknown = sum.unknown
    ? `, <b class="rg-bad">${sum.unknown} unknown</b> (a chain or an account row was not read, or an owner's source is not on record, so two independent methods are not proven and ${sum.unknown === 1 ? "it does" : "they do"} not count as meeting it)`
    : "";
  const headline = `<p class="rg-lead"><b class="${sum.below ? "rg-bad" : ""}">${sum.below} of ${sum.total} account${sum.total === 1 ? "" : "s"} below the minimum</b>${unknown}, ${sum.ok} meeting it: on every chain its Safe is deployed on, an account needs two signers, or one signer and one recovery method.${sum.unread ? ` ${sum.unread} account-chain pair${sum.unread === 1 ? " was" : "s were"} not read.` : ""}${unlistedNote(r.unlisted)}${sum.testBelow ? ` Test accounts below it, not counted: ${sum.testBelow}.` : ""}</p>`;
  const names = OWNER_CHAINS.map((c) => c.name);
  const chainList = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names.join("");
  const notes = `<p class="rg-lead">Read from each Safe (owners, threshold, modules, and the recovery module's guardians while it is enabled) on ${chainList}, beside what D1 records: the signers each Safe was created with, the owner set the account should hold, and the passkey's copies. Kept for an hour; a refresh is accepted every ${Math.round((until - load.storedAt) / 60_000)} minutes.${cooling ? ` Next refresh from ${esc(when(new Date(until).toISOString()))}.` : ""}</p>`;
  const cut = r.truncated ? `<div class="notice bad" role="status"><p>${esc(`Incomplete: only the oldest ${r.truncated.cap.toLocaleString("en-US")} accounts in D1 were read. Newer accounts are left out; a user with any newer account counts as unknown.`)}</p></div>` : "";
  const notice = load.refusedUntil ? `<div class="notice" role="status"><p>${esc(`Not refreshed: the last reading is under ${Math.round((until - load.storedAt) / 60_000)} minutes old. Next refresh from ${when(new Date(load.refusedUntil).toISOString())}.`)}</p></div>` : "";
  const lines = sortLines(r.lines, held);
  const table = lines.length
    ? `<div class="rg-scroll"><table class="ledger"><thead><tr><th>Account</th><th>Chain</th><th>State</th><th>Methods</th><th>Recovery</th><th>Held</th><th>Owners on chain</th><th>Threshold</th><th>In D1</th></tr></thead><tbody>${lines.map((l) => row(l, held)).join("")}</tbody></table></div>`
    : `<p class="rg-empty">No account to read.</p>`;
  return { section: "owners", title: "Signing methods", html: `${head}${notice}${cut}${headline}${notes}${table}` };
}
