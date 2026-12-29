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
const SRC = "https://static.cloudflareinsights.com/beacon.min.js";

/**
 * The token goes in `data-cf-beacon`, never in the address: a module has no `document.currentScript`, so the script
 * finds its own tag by that attribute. With `?token=` it loads, finds no token and sends nothing.
 */
export const BEACON_SNIPPET = `if (location.hostname === "mamoru.lol" && !/^\\/ops(\\/|$)/i.test(location.pathname)) {
  const s = document.createElement("script");
  s.type = "module";
  s.setAttribute("data-cf-beacon", '{"token": "${TOKEN}"}');
  s.src = "${SRC}";
  document.head.append(s);
}`;
