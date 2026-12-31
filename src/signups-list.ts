/**
 * Who wants to know when sign-ups open again (otto/mamoru#667).
 * The app asks for the address on its first screen while no account can be opened, and sends it straight here: the
 * app Worker and its database never see it. Kept beside the landing list under its own prefix, without a welcome note.
 * One email when they open; then the address is deleted. What is left for a week is a mark under its hash, so that nobody
 * can have the same person written to again and again by posting the address after each email.
 */
import type { D1Db } from "./d1-infra";
import { deleteEntry, emailKey, listEntries, readEntry, writeEntry, type WaitlistKv } from "./list";

export const SIGNUP_PREFIX = "s:";
/** `sn:<hash>` → when the entry that was written to had joined. No address. */
const NOTICED_PREFIX = "sn:";
const NOTICED_TTL_S = 7 * 24 * 3600;
/** `sr:<when>:<hash>`: one key per email of the last day. A shared counter would lose some: KV takes one write a second per key. */
const RECENT_PREFIX = "sr:";

/** The app's hosts: the only other origins that may post an address here. */
const APP_ORIGINS: readonly string[] = ["https://app.mamoru.lol", "https://beta.mamoru.lol"];

/** CORS headers for the app's hosts; null for any other origin. */
export function appCors(request: Request): Record<string, string> | null {
  const origin = request.headers.get("origin") ?? "";
  if (!APP_ORIGINS.includes(origin)) return null;
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}

/** Saves once. The answer is the same for an address already there, so it tells nobody who is on the list. */
export async function joinSignups(kv: WaitlistKv, email: string, now = new Date()): Promise<void> {
  if (await readEntry(kv, email, SIGNUP_PREFIX)) return;
  await writeEntry(kv, { email, at: now.toISOString(), note: "pending" }, SIGNUP_PREFIX);
}

// The three figures below are the app's (apps/mamoru-app/src/api/onboarding/signups.ts in ottodevs/mamoru).
const SIGNUP_GAS_WEI = 200_000_000_000_000n;
const SIGNUPS_KEPT = 2n;
const FIGURES_FRESH_MS = 30 * 60_000;

export type SignupRoom =
  /** `room`: accounts it can pay for beyond the ones kept. 0 is open in the app, with nobody else to invite. */
  | { state: "open"; room: number }
  | { state: "short" }
  | { state: "closed" }
  | { state: "unknown" };

/** Closed by hand for app.mamoru.lol: the newest row says on, and the last scope written covers prod. */
async function closedByHand(db: D1Db): Promise<boolean> {
  const { results } = await db
    .prepare("SELECT enabled, accounts FROM ops_flag_changes WHERE flag = 'signups_closed' ORDER BY id")
    .all<{ enabled: number; accounts: string | null }>();
  if (results.at(-1)?.enabled !== 1) return false;
  const scope = results.filter((r) => r.accounts !== null).at(-1)?.accounts?.trim() ?? "*";
  return scope === "*" || scope.split(/[\s,]+/).includes("prod");
}

/** How many new accounts the relayer can pay for beyond the ones the app keeps back. Unknown is never "open". */
export async function signupRoom(db: D1Db | undefined, now = new Date()): Promise<SignupRoom> {
  if (!db) return { state: "unknown" };
  try {
    if (await closedByHand(db)) return { state: "closed" };
    const row = await db
      .prepare("SELECT payload_json, generated_at FROM operator_metrics_latest WHERE id = 1")
      .first<{ payload_json: string; generated_at: string }>();
    if (!row || !(now.getTime() - Date.parse(row.generated_at) <= FIGURES_FRESH_MS)) return { state: "unknown" };
    const payload = JSON.parse(row.payload_json) as { operator?: { relayer?: { balanceWei?: unknown } } } | null;
    const wei = payload?.operator?.relayer?.balanceWei;
    if (typeof wei !== "string" || !/^\d+$/.test(wei)) return { state: "unknown" };
    const room = BigInt(wei) / SIGNUP_GAS_WEI - SIGNUPS_KEPT;
    return room >= 0n ? { state: "open", room: Number(room > 1000n ? 1000n : room) } : { state: "short" };
  } catch {
    console.error("signup_room_unread");
    return { state: "unknown" };
  }
}

/** One run writes to this many at most, and one day to no more people than there is room for. */
export const NOTICE_BATCH = 25;
const DAY_MS = 24 * 3600_000;
/** A refused address is tried once a day, this many times, and then forgotten. */
export const NOTICE_TRIES = 3;

export type Send = (email: string, joinedAt: string) => Promise<"sent" | "failed" | "unlinked">;

/** Emails of the last day. Who was invited may not have come yet, so the relayer's balance does not show them. */
async function recentCount(kv: WaitlistKv, now: Date): Promise<number> {
  const from = `${RECENT_PREFIX}${new Date(now.getTime() - DAY_MS).toISOString()}`;
  let count = 0;
  let cursor: string | undefined;
  do {
    // 24 runs of NOTICE_BATCH are 600 keys, but KV can answer a short page while expired ones are being cleared.
    const page = await kv.list({ prefix: RECENT_PREFIX, cursor, limit: 1000 });
    count += page.keys.filter((k) => k.name > from).length;
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return count;
}

/** The idempotency key of one person's email: under Loops' 100 characters whatever the address, and without it. */
export const noticeKey = async (email: string, joinedAt: string) => `mamoru-signups:${await emailKey(email, "")}:${joinedAt}`;

/**
 * The hourly run: while sign-ups are open, the ones who have waited longest get their one email and leave the list.
 * An address written to in the last week waits on the list for that week to end.
 */
export async function noticeSignups(kv: WaitlistKv, room: SignupRoom, send: Send, now = new Date()): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  if (room.state !== "open") return out;
  let left = Math.min(NOTICE_BATCH, room.room - (await recentCount(kv, now)));
  if (left <= 0) return out;
  const { entries } = await listEntries(kv, 500, SIGNUP_PREFIX);
  for (const entry of entries.reverse()) {
    if (left <= 0) break;
    if (entry.note === "failed" && now.getTime() - Date.parse(entry.noteAt ?? "") < DAY_MS) continue;
    const mark = await emailKey(entry.email, NOTICED_PREFIX);
    const noticed = await kv.get(mark);
    if (noticed !== null) {
      // The same wait as the one already answered: its delete failed. Another one: too soon to write again.
      if (noticed === entry.at) await deleteEntry(kv, entry.email, SIGNUP_PREFIX);
      continue;
    }
    const result = await send(entry.email, entry.at);
    if (result === "unlinked") return out;
    left -= 1;
    if (result === "sent") {
      out.sent += 1;
      await kv.put(mark, entry.at, { expirationTtl: NOTICED_TTL_S });
      await kv.put(`${RECENT_PREFIX}${now.toISOString()}:${await emailKey(entry.email, "")}`, "1", { expirationTtl: DAY_MS / 1000 });
      await deleteEntry(kv, entry.email, SIGNUP_PREFIX);
      continue;
    }
    out.failed += 1;
    const tries = (entry.tries ?? 0) + 1;
    if (tries >= NOTICE_TRIES) await deleteEntry(kv, entry.email, SIGNUP_PREFIX);
    else await writeEntry(kv, { ...entry, note: "failed", noteAt: now.toISOString(), tries }, SIGNUP_PREFIX);
  }
  return out;
}

/** Source of truth for the Loops template behind LOOPS_SIGNUPS_ID. */
export const SIGNUPS_OPEN_SUBJECT = "Mamoru sign-ups are open";
export const SIGNUPS_OPEN_LINES = [
  "You asked us to tell you when Mamoru sign-ups open. They are open now.",
  "Open your account: https://app.mamoru.lol",
  "There is room for a few accounts at a time, so they may close again.",
  "This is the only email you get from this list. We have deleted your address from it.",
] as const;
