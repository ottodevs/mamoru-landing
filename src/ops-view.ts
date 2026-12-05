// otto/mamoru#485: "View as user". From an account's drawer an operator opens that account's Home and Portfolio in the
// app, read-only, exactly as its owner sees them. This Worker inserts one row in ops_views (the table belongs to
// ottodevs/mamoru, migrations/d1/XXXX_ops_views.sql): the token's hash, the account, who asked and when. The row is the
// record of the view; the app stamps when it was opened. The row names the app (prod or beta, which share D1) the view
// opens on, the account's own; the app refuses it anywhere else. The link goes only to the operator who asked, in the redirect
// to the app, and lives in the URL fragment, which the browser never sends to a server. It works once, for ten minutes;
// the view it opens refuses every write (apps/mamoru-app/src/api/auth/ops-view.ts).
import type { D1Db } from "./d1-infra";

export const VIEW_LINK_TTL_SECONDS = 10 * 60;
const LINK_LABEL = "mamoru:ops-view:v1";
const HOSTS = { prod: "app.mamoru.lol", beta: "beta.mamoru.lol" } as const;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** What D1 stores for a token; the app computes the same to find the row. */
export async function viewLinkHash(token: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${LINK_LABEL}\n${token}`))));
}

/** The account has no prod or beta host to open on: nothing was written. */
export class ViewEnvUnknown extends Error {}

/** The table is not on this database yet: nothing was written. */
export class ViewTableMissing extends Error {}

/**
 * Inserts one view for the account, asked by `viewer`, and returns the app URL that opens it. The token exists only in
 * the returned string. The view opens on the host the account was created on.
 */
export async function issueView(db: D1Db, o: { accountKey: string; env: string; viewer: string }, now: Date): Promise<string> {
  if (o.env !== "prod" && o.env !== "beta") throw new ViewEnvUnknown();
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const created = Math.floor(now.getTime() / 1000);
  let row: { token_hash: string } | null;
  try {
    row = await db
      .prepare("INSERT INTO ops_views (token_hash, account_key, viewer, env, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING token_hash")
      .bind(await viewLinkHash(token), o.accountKey, o.viewer, o.env, created, created + VIEW_LINK_TTL_SECONDS)
      .first<{ token_hash: string }>();
  } catch (e) {
    if (/no such table/i.test(e instanceof Error ? e.message : String(e))) throw new ViewTableMissing();
    throw e;
  }
  if (!row) throw new Error("view not written");
  return `https://${HOSTS[o.env]}/ops-view#${token}`;
}
