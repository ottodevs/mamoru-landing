/**
 * Who wants to know when sign-ups open again (otto/mamoru#667).
 * The app asks for the address on its first screen while no account can be opened, and sends it straight here: the
 * app Worker and its database never see it. Kept beside the landing list under its own prefix, without a welcome note.
 * One email when they open; then the address is deleted.
 */
import type { D1Db } from "./d1-infra";
import { deleteEntry, listEntries, readEntry, writeEntry, type WaitlistKv } from "./list";

export const SIGNUP_PREFIX = "s:";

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
    return room > 0n ? { state: "open", room: Number(room > 1000n ? 1000n : room) } : { state: "short" };
  } catch {
    console.error("signup_room_unread");
    return { state: "unknown" };
  }
}

/** One run writes to this many at most, and never to more people than there is room for. */
export const NOTICE_BATCH = 25;
const RETRY_MS = 24 * 3600_000;

export type Send = (email: string, joinedAt: string) => Promise<"sent" | "failed" | "unlinked">;

/**
 * The hourly run: while sign-ups are open, the ones who have waited longest get their one email and leave the list. A
 * refused email stays, marked, and is tried again a day later.
 */
export async function noticeSignups(kv: WaitlistKv, room: SignupRoom, send: Send, now = new Date()): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  if (room.state !== "open") return out;
  const { entries } = await listEntries(kv, 500, SIGNUP_PREFIX);
  const due = entries
    .filter((e) => !(e.note === "failed" && now.getTime() - Date.parse(e.noteAt ?? "") < RETRY_MS))
    .reverse()
    .slice(0, Math.min(NOTICE_BATCH, room.room));
  for (const entry of due) {
    const result = await send(entry.email, entry.at);
    if (result === "unlinked") return out;
    if (result === "sent") {
      out.sent += 1;
      await deleteEntry(kv, entry.email, SIGNUP_PREFIX);
    } else {
      out.failed += 1;
      await writeEntry(kv, { ...entry, note: "failed", noteAt: now.toISOString() }, SIGNUP_PREFIX);
    }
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
