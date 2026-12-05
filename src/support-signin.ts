// otto/mamoru#488 (otto/mamoru-astro#58): support sign-in for one account. A security key that keeps no resident
// passkey is invisible to the app's normal sign-in, which asks the browser for any passkey of the site. From here
// support reads what D1 holds for the account's credential (read only) and issues a one-time link; the app page it
// opens asks for that credential id only and verifies the assertion like any sign-in.
//
// The table belongs to ottodevs/mamoru (migrations/d1/XXXX_support_signin_links.sql). This Worker only inserts rows,
// and only the token's hash: the link itself is shown once, on the response to the form, and never stored or logged.
import type { D1Db } from "./d1-infra";
import { csrfField, type SectionView } from "./ops";
import { esc } from "./text";

export const LINK_TTL_SECONDS = 30 * 60;
const LINK_LABEL = "mamoru:support-signin:v1";
const BASE_CHAIN = 8453;
const KEY = /^[0-9a-fA-F-]{8,64}$/;
const HOSTS = { prod: "app.mamoru.lol", beta: "beta.mamoru.lol" } as const;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const missingTable = (e: unknown) => /no such table/i.test(e instanceof Error ? e.message : String(e));

/** 32 random bytes, base64url: what goes after `#` in the link. */
export function newLinkToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** What D1 stores for a token; the app computes the same to find the row. */
export async function linkHash(token: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${LINK_LABEL}\n${token}`))));
}

type AccountPasskeyRow = {
  account_key: string;
  env: string | null;
  is_test: number | null;
  created_at: string;
  passkey_credential_id: string;
  passkey_sign_count: number | null;
  passkey_verified_at: string | null;
};
type LinkRow = { created_at: number; expires_at: number; used_at: number | null; attempts: number };

export type SupportDiagnostic = {
  accountKey: string;
  env: "prod" | "beta";
  isTest: boolean;
  rpId: string;
  createdAt: string;
  /** First characters only: enough to match a browser log, not the whole id. */
  credentialStart: string;
  credentialBytes: number;
  signCount: number;
  verifiedAt: string | null;
  /** Null when the links table is not on this database yet. */
  links: LinkRow[] | null;
};

export type Lookup = { kind: "none" } | { kind: "many"; count: number } | { kind: "one"; diagnostic: SupportDiagnostic };

/** Bytes of a base64url credential id. */
export function credentialBytes(id: string): number {
  return Math.floor((id.replace(/=+$/, "").length * 3) / 4);
}

/** The owner's Base account whose key starts with `key` (the drawer shows 8 characters), with its passkey record. */
export async function lookupSupport(db: D1Db, key: string): Promise<Lookup> {
  const k = key.trim().toLowerCase();
  if (!KEY.test(k)) return { kind: "none" };
  const { results } = await db
    .prepare(
      "SELECT account_key, env, is_test, created_at, passkey_credential_id, passkey_sign_count, passkey_verified_at FROM accounts WHERE lower(substr(account_key, 1, ?)) = ? AND chain_id = ? LIMIT 3",
    )
    .bind(k.length, k, BASE_CHAIN)
    .all<AccountPasskeyRow>();
  if (!results.length) return { kind: "none" };
  if (results.length > 1) return { kind: "many", count: results.length };
  const r = results[0]!;
  const env = r.env === "beta" ? "beta" : "prod";
  let links: LinkRow[] | null;
  try {
    links = (
      await db
        .prepare("SELECT created_at, expires_at, used_at, attempts FROM support_signin_links WHERE account_key = ? ORDER BY created_at DESC LIMIT 5")
        .bind(r.account_key)
        .all<LinkRow>()
    ).results;
  } catch (e) {
    if (!missingTable(e)) throw e;
    links = null;
  }
  return {
    kind: "one",
    diagnostic: {
      accountKey: r.account_key,
      env,
      isTest: r.is_test === 1,
      rpId: HOSTS[env],
      createdAt: r.created_at,
      credentialStart: r.passkey_credential_id.slice(0, 10),
      credentialBytes: credentialBytes(r.passkey_credential_id),
      signCount: r.passkey_sign_count ?? 0,
      verifiedAt: r.passkey_verified_at ?? null,
      links,
    },
  };
}

/** Inserts one link for the account and returns its URL. The token exists only in the returned string. */
export async function issueSupportLink(db: D1Db, d: SupportDiagnostic, now: Date): Promise<{ url: string; expiresAt: number }> {
  const token = newLinkToken();
  const created = Math.floor(now.getTime() / 1000);
  const expiresAt = created + LINK_TTL_SECONDS;
  const row = await db
    .prepare("INSERT INTO support_signin_links (token_hash, account_key, created_at, expires_at) VALUES (?, ?, ?, ?) RETURNING token_hash")
    .bind(await linkHash(token), d.accountKey, created, expiresAt)
    .first<{ token_hash: string }>();
  if (!row) throw new Error("support link not written");
  return { url: `https://${d.rpId}/support-signin#${token}`, expiresAt };
}

const when = (unix: number) => new Date(unix * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
const whenIso = (iso: string) => when(Math.floor(new Date(iso).getTime() / 1000));

function linkState(l: LinkRow, now: Date): string {
  const t = Math.floor(now.getTime() / 1000);
  if (l.used_at !== null) return `used ${when(l.used_at)}`;
  if (l.attempts >= 5) return `closed after ${l.attempts} refused signatures`;
  if (l.expires_at <= t) return `expired unused${l.attempts ? `, ${l.attempts} refused` : ""}`;
  return `open until ${when(l.expires_at)}${l.attempts ? `, ${l.attempts} refused` : ""}`;
}

/** What the credential record suggests. Hints, not proof: D1 has no authenticator type. */
export function credentialHints(d: SupportDiagnostic): string[] {
  const out: string[] = [];
  if (d.credentialBytes > 32)
    out.push(`The credential id is ${d.credentialBytes} bytes. Ids this long usually come from a security key that keeps no passkey on the key itself: the normal sign-in cannot find it, a support link can.`);
  else out.push(`The credential id is ${d.credentialBytes} bytes, the usual size of a passkey kept by a device or a password manager.`);
  if (d.signCount > 0) out.push(`The signature counter is ${d.signCount}: this authenticator counts its signatures, as security keys do. Synced passkeys always report 0.`);
  if (!d.verifiedAt) out.push("It has not signed a sign-in or a check since that was first recorded.");
  out.push(`Its site (RP ID) is ${d.rpId}: the passkey works there only, so the link points there.`);
  return out;
}

/** The support page: a key lookup, then the account's credential record and the form that issues a link. */
export function supportView(o: { csrf: string; key: string; lookup: Lookup | null; issued?: { url: string; expiresAt: number }; now: Date; notice?: { text: string; tone: "plain" | "bad" } }): SectionView {
  const find = `<form method="get" action="/ops/accounts/support" class="c-capform"><label for="support-key">Account key</label><input id="support-key" name="key" value="${esc(o.key)}" required maxlength="64" autocomplete="off" placeholder="the 8 characters from Accounts" /><button type="submit">Look up</button></form>`;
  const notice = o.notice ? `<p class="c-empty"${o.notice.tone === "bad" ? ' role="alert"' : ""}>${esc(o.notice.text)}</p>` : "";
  let body = "";
  const l = o.lookup;
  if (l?.kind === "none") body = `<p class="c-empty">No Base account starts with that key.</p>`;
  else if (l?.kind === "many") body = `<p class="c-empty">${l.count} accounts start with that key. Type more of it.</p>`;
  else if (l?.kind === "one") {
    const d = l.diagnostic;
    const dl = `<dl class="c-dl"><dt>Account</dt><dd class="c-mono">${esc(d.accountKey.slice(0, 8))}${d.env !== "prod" ? ` · ${esc(d.env)}` : ""}${d.isTest ? " · test" : ""}</dd>
<dt>Site (RP ID)</dt><dd>${esc(d.rpId)}</dd>
<dt>Credential id</dt><dd><span class="c-mono">${esc(d.credentialStart)}…</span> (${d.credentialBytes} bytes)</dd>
<dt>Transports</dt><dd>Not recorded: Mamoru does not store them at sign-up, so the link lets the browser offer every way a key connects.</dd>
<dt>Created</dt><dd>${esc(whenIso(d.createdAt))}</dd>
<dt>Last signed</dt><dd>${d.verifiedAt ? esc(whenIso(d.verifiedAt)) : "Never recorded"}</dd>
<dt>Signature counter</dt><dd>${d.signCount}</dd></dl>`;
    const hints = `<ul class="c-caplines">${credentialHints(d).map((h) => `<li>${esc(h)}</li>`).join("")}</ul>`;
    const issued = o.issued
      ? `<section class="c-sheet c-confirm" aria-labelledby="support-link"><header class="c-sheet-h"><h2 id="support-link">Link for ${esc(d.accountKey.slice(0, 8))}</h2><p>${esc(`Shown once. Works once, until ${when(o.issued.expiresAt)}, on ${d.rpId}.`)}</p></header>
<p class="c-mono" style="overflow-wrap:anywhere">${esc(o.issued.url)}</p>
<p class="c-foot">Send it to the owner only, in the conversation where they asked. Ask them to connect their security key before opening it, and not to guess a PIN: too many wrong PINs lock the key, and unlocking it erases the passkey.</p></section>`
      : "";
    const history =
      d.links === null
        ? `<p class="c-empty">Links can be issued once the support links table is on this database (ottodevs/mamoru#488 migration).</p>`
        : d.links.length
          ? `<ul class="c-caplines">${d.links.map((x) => `<li>${esc(`Issued ${when(x.created_at)}: ${linkState(x, o.now)}`)}</li>`).join("")}</ul>`
          : `<p class="c-foot">No link issued for this account yet.</p>`;
    const form =
      d.links === null
        ? ""
        : `<form method="post" action="/ops/accounts/support" class="c-capform" data-ops-form data-ops-no-retry>${csrfField(o.csrf)}<input type="hidden" name="key" value="${esc(d.accountKey)}" />
<button type="submit">Issue a sign-in link (${LINK_TTL_SECONDS / 60} min, one use)</button></form>`;
    body = `<section class="c-sheet"><header class="c-sheet-h"><h2>Passkey on record</h2><p>Read only, from D1</p></header>${dl}${hints}</section>${issued}<section class="c-sheet"><header class="c-sheet-h"><h2>Support sign-in links</h2><p>Newest first</p></header>${history}${form}</section>`;
  }
  const html = `<div class="c-view"><header class="c-head"><h1 tabindex="-1">Support sign-in</h1></header>${notice}
<p class="c-foot">For an owner whose passkey the normal sign-in does not find, usually a security key. The link asks the browser for this account's credential only; the owner still signs with it, and nothing moves.</p>${find}${body}</div>`;
  return { section: "accounts", title: "Support sign-in", html };
}
