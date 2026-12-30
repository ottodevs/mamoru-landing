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

/** True only on a public page of the live site. */
export const PUBLIC_PAGE = `location.hostname === "mamoru.lol" && !/^\\/ops(\\/|$)/i.test(location.pathname)`;

/**
 * The token goes in `data-cf-beacon`, never in the address: a module has no `document.currentScript`, so the script
 * finds its own tag by that attribute. With `?token=` it loads, finds no token and sends nothing.
 *
 * `send.to` is this site's own `/cdn-cgi/rum`, which Cloudflare answers before the worker: the address the app uses.
 * Without it the script posts to cloudflareinsights.com, which answers 404 to the token of a proxied site.
 */
export const BEACON_SNIPPET = `if (${PUBLIC_PAGE}) {
  const s = document.createElement("script");
  s.type = "module";
  s.setAttribute("data-cf-beacon", '{"token": "${TOKEN}", "send": {"to": "/cdn-cgi/rum"}}');
  s.src = "${SRC}";
  document.head.append(s);
}`;
