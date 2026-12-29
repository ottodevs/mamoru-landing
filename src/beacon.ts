/**
 * Visit counting on the public pages (otto/mamoru-astro#73): Cloudflare Web Analytics, no cookie, nothing stored in the
 * browser. The worker answers with no-transform, so Cloudflare cannot add it at the edge as it does on the app; the
 * pages that ask for it (`counted` in Base.astro) carry it in the static build.
 *
 * The same built page is also served behind the gate (/ops/landing, /ops/preview) and by the staging and preview
 * Workers. The guard keeps those out: only a visit to a public page of mamoru.lol is counted.
 */

/** The public site token of mamoru.lol, the one the app's pages already carry. It identifies, it does not authorize. */
const TOKEN = "8610ebfcab1045af880f72a77b13a146";
/** With the token in the address: Cloudflare's documented form for a tag that a script adds. */
const SRC = "https://static.cloudflareinsights.com/beacon.min.js";

export const BEACON_SNIPPET = `if (location.hostname === "mamoru.lol" && !/^\\/ops(\\/|$)/i.test(location.pathname)) {
  const s = document.createElement("script");
  s.type = "module";
  s.src = "${SRC}?token=${TOKEN}";
  document.head.append(s);
}`;
