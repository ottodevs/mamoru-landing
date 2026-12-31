/**
 * Our own visit counter (noema/sys#121), next to Cloudflare Web Analytics while the two are compared.
 *
 * POST /api/visit adds one to daily totals and nothing else. There is no row per visit, no cookie, no visitor id, and
 * this code never reads the IP address: Cloudflare works out the country from it and passes only that. Each total stands alone (a page, a
 * source, a country, a kind of device), so no row says that a visitor from X on a phone read page Y.
 *
 * A browser that sends Global Privacy Control or Do Not Track is not counted: the page sends nothing, and the Worker
 * checks again. Anyone can forge a request to a public counter, so it has a database of its own, away from the app's,
 * VISIT_LIMIT refuses a flood before any query, and the day has a ceiling. A flood can spoil the count, nothing else.
 *
 * A reload keeps its outside source and counts again, as in Cloudflare; a page restored by the back button does not.
 */

import { PUBLIC_PAGE } from "./beacon";
import type { D1Db, D1PreparedStatement } from "./d1-infra";
import { type Background, sameOrigin } from "./exp-events";
import { declinesTracking, isBot } from "./exp-visitor";
import { utcDay } from "./metrics-math";

const SITE = "mamoru.lol";
const PAGES = new Set(["/", "/deck", "/privacy", "/risks", "/terms", "/updates"]);
export const MAX_VIEWS_PER_DAY = 20_000;
export const MAX_SOURCES_PER_DAY = 200;
const MAX_BODY = 500;

export interface VisitEnv {
  VISITS_DB?: D1Db;
  VISIT_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

/** The page sends its path and the host it came from, never the full address of the previous page. */
export const VISIT_SNIPPET = `if (${PUBLIC_PAGE} && navigator.globalPrivacyControl !== true && navigator.doNotTrack !== "1") {
  const count = () => {
    let from = "";
    try { from = new URL(document.referrer).hostname; } catch {}
    navigator.sendBeacon?.("/api/visit", JSON.stringify({ page: location.pathname, from }));
  };
  if (document.prerendering) document.addEventListener("prerenderingchange", count, { once: true });
  else count();
}`;

export function deviceOf(userAgent: string): "phone" | "tablet" | "computer" {
  if (/ipad|tablet|android(?!.*mobile)/i.test(userAgent)) return "tablet";
  return /mobi|iphone|ipod|android/i.test(userAgent) ? "phone" : "computer";
}

/**
 * The totals one page view adds to. Every view counts its page; a view that comes from outside this site is a visit
 * and counts its source, country and device too, which is how Cloudflare tells a visit from a view. null = not ours.
 */
export function totalsOf(body: unknown, country: unknown, userAgent: string): Array<[kind: string, value: string]> | null {
  const { page, from } = (body ?? {}) as { page?: unknown; from?: unknown };
  if (typeof page !== "string" || typeof from !== "string") return null;
  const path = page.toLowerCase().replace(/(.)\/+$/, "$1");
  if (!PAGES.has(path)) return null;
  const host = from.toLowerCase().replace(/^www\./, "");
  if (host === SITE) return [["page", path]];
  const source = host === "" ? "direct" : /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/.test(host) && host.length <= 100 ? host : "other";
  return [
    ["page", path],
    ["source", source],
    ["country", typeof country === "string" && /^[A-Z][A-Z0-9]$/.test(country) ? country : "unknown"],
    ["device", deviceOf(userAgent)],
  ];
}

/** One statement: past the day's ceiling it adds nothing, and a new source past its own ceiling counts as "other". */
export const ADD_SQL = `INSERT INTO visit_totals (day, site, kind, value, n)
SELECT ?1, ?2, e.value ->> 0,
  CASE WHEN e.value ->> 0 = 'source'
    AND NOT EXISTS (SELECT 1 FROM visit_totals WHERE day = ?1 AND site = ?2 AND kind = 'source' AND value = e.value ->> 1)
    AND (SELECT COUNT(*) FROM visit_totals WHERE day = ?1 AND site = ?2 AND kind = 'source') >= ${MAX_SOURCES_PER_DAY}
  THEN 'other' ELSE e.value ->> 1 END, 1
FROM json_each(?3) AS e
WHERE (SELECT COALESCE(SUM(n), 0) FROM visit_totals WHERE day = ?1 AND site = ?2 AND kind = 'page') < ${MAX_VIEWS_PER_DAY}
ON CONFLICT (day, site, kind, value) DO UPDATE SET n = n + 1`;

/** Always a 204, counted or not: the page never reads the answer. */
export async function handleVisit(request: Request, env: VisitEnv, ctx?: Background): Promise<Response> {
  const done = (status: number): Response => new Response(null, { status, headers: { "cache-control": "no-store" } });
  if (request.method !== "POST") return done(405);
  const userAgent = request.headers.get("user-agent") ?? "";
  if (new URL(request.url).hostname !== SITE || !sameOrigin(request) || declinesTracking(request) || isBot(userAgent)) return done(204);
  if (!env.VISITS_DB || !env.VISIT_LIMIT || Number(request.headers.get("content-length") ?? "0") > MAX_BODY) return done(204);

  let totals: ReturnType<typeof totalsOf>;
  try {
    if (!(await env.VISIT_LIMIT.limit({ key: "visit" })).success) return done(204);
    const text = await request.text();
    totals = text.length > MAX_BODY ? null : totalsOf(JSON.parse(text), (request as { cf?: { country?: unknown } }).cf?.country, userAgent);
  } catch {
    return done(204);
  }
  if (!totals) return done(204);

  const statement = env.VISITS_DB.prepare(ADD_SQL).bind(utcDay(new Date()), SITE, JSON.stringify(totals)) as D1PreparedStatement & { run(): Promise<unknown> };
  // The table may not be there yet; a visit must never cost the visitor an error.
  const write = statement.run().then(() => undefined, () => console.error("visit_total_failed"));
  if (ctx) ctx.waitUntil(write);
  else await write;
  return done(204);
}
