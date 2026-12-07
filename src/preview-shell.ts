/**
 * The trusted shell of a preview (otto/mamoru-astro#66). `/ops/preview[/@alias]/<path>` answers with this page:
 * the preview banner and a full-viewport <iframe> whose src is the sandboxed `/ops/preview-frame/...` document.
 * The shell holds the session's CSRF token and makes every /ops/feedback call; it never runs staged code.
 * The framed overlay can only talk to it by postMessage, and the shell
 *   - accepts a message only when `event.source` is the iframe's window,
 *   - validates its shape and bounds (the same limits as preview-feedback.ts, which validates again server-side),
 *   - takes the alias from its own URL, never from the message,
 *   - caps note creation per page load (RATE_MAX per RATE_WINDOW_MS; the API caps per author too),
 *   - answers the frame only with note data for that alias and page ("*" is the only possible target origin of an
 *     opaque-origin document).
 * The shell reads notes only for the path it itself knows (the server-validated initial path, then a validated
 * navigate or hello), and hands the frame notes without author. Hello is the residual: preview code can claim another
 * path of its own alias and read those notes' bodies. Staged code can forge a note message: the worst it can do is create notes attributed to the reviewer who is
 * looking at it, inside those caps.
 */

import { esc } from "./text";
import { FRAME_PREFIX } from "./staging-preview";

export const RATE_MAX = 30;
export const RATE_WINDOW_MS = 10 * 60 * 1000;

/** Pure part of the shell script: no DOM. Evaluated alone in tests. Defines `MFB`. */
export const SHELL_PURE_JS = String.raw`var MFB = (function () {
  var CATS = ["copy", "number", "design", "bug", "other"];
  var CONTROL = /[\u0000-\u001f\u007f]/;
  function str(v, max) { return typeof v === "string" && v.length <= max; }
  function num(v, min, max) { return typeof v === "number" && isFinite(v) && v >= min && v <= max; }
  // No dot segments, plain or percent-encoded (any case), and no encoded slash or backslash: the address bar
  // and the frame address are built from this, so it can never name a path outside the alias.
  function path(p) {
    if (!(str(p, 2300) && str(p.split(/[?#]/)[0], 300) && str(p.slice(p.split(/[?#]/)[0].length), 2000) && p.length > 0 && p.charAt(0) === "/" && p.charAt(1) !== "/" && p.indexOf("\\") < 0 && !CONTROL.test(p))) return false;
    var segs = p.split(/[?#]/)[0].split("/");
    for (var i = 0; i < segs.length; i++) {
      if (/^(\.|%2e){1,2}$/i.test(segs[i]) || /%2f|%5c/i.test(segs[i])) return false;
    }
    return true;
  }
  function rect(r) {
    return !!r && typeof r === "object" && num(r.x, -100, 100000) && num(r.y, -100, 1000000) && num(r.w, 0, 100000) && num(r.h, 0, 1000000) &&
      (r.mode === undefined || r.mode === "element" || r.mode === "box");
  }
  function viewport(v) {
    return !!v && typeof v === "object" && num(v.w, 1, 20000) && num(v.h, 1, 20000) && num(v.dpr, 0.1, 10) && num(v.scrollY, 0, 1000000);
  }
  /** The message if it has exactly the shape the shell understands, else null. */
  function validate(m) {
    if (!m || typeof m !== "object" || m.mfb !== 1 || typeof m.type !== "string") return null;
    if (m.type === "hello") {
      return str(m.sha, 40) && /^[A-Za-z0-9._-]*$/.test(m.sha) && str(m.deployedAt, 40) && /^[0-9TZ:.+ -]*$/.test(m.deployedAt) && path(m.path) ? m : null;
    }
    if (m.type === "list") return path(m.path) ? m : null;
    if (m.type === "navigate") return path(m.path) ? m : null;
    if (m.type === "create") {
      var n = m.note;
      if (!str(m.id, 12) || !n || typeof n !== "object") return null;
      if (!path(n.path) || !str(n.selector, 400) || CONTROL.test(n.selector) || /[{};\\]/.test(n.selector)) return null;
      if (!str(n.snippet, 400) || CATS.indexOf(n.category) < 0 || !str(n.body, 2000) || n.body.replace(/\s/g, "").length < 1) return null;
      if (!rect(n.rect) || !viewport(n.viewport)) return null;
      return m;
    }
    return null;
  }
  /** A message from the framed document only: any other source is dropped before it is even looked at. */
  function accept(ev, frameWindow) {
    if (!frameWindow || !ev || ev.source !== frameWindow) return null;
    return validate(ev.data);
  }
  /** Sliding window: records and allows, or refuses without recording. */
  function allow(stamps, now, max, windowMs) {
    while (stamps.length && now - stamps[0] >= windowMs) stamps.shift();
    if (stamps.length >= max) return false;
    stamps.push(now);
    return true;
  }
  return { validate: validate, accept: accept, allow: allow, path: path };
})();
`;

export const SHELL_JS = String.raw`(function () {
  "use strict";
  var script = document.currentScript;
  var cfg = JSON.parse(script.getAttribute("data-cfg"));
  var frame = document.getElementById("pv");
  var label = document.getElementById("pv-label");
  var API = location.origin + "/ops/feedback";
  var stamps = [];
  var sha = "";
  // The page the shell itself knows the frame is on: the server-validated initial path, then a validated navigate or hello.
  // Notes are read for this path only, whatever a list message says. A hostile page can still claim another path of
  // this alias through hello: the residual is an alias-scoped read of note bodies (never authors).
  var current = cfg.initial;
  var shown = cfg.alias === "staging" ? "STAGING preview" : "PREVIEW " + cfg.alias;
  function reply(msg) {
    msg.mfb = 1;
    if (frame.contentWindow) frame.contentWindow.postMessage(msg, "*");
  }
  function pathOnly(p) { return p.split("?")[0].split("#")[0]; }
  function plainStaging(p) { return cfg.alias === "staging" && p.indexOf("/@") === 0; }
  var KEEP = ["id", "createdAt", "path", "selector", "snippet", "rect", "viewport", "category", "body", "status", "ticketRef"];
  /** Only these fields reach the frame: never the author. */
  function forFrame(n) {
    var o = {};
    for (var i = 0; i < KEEP.length; i++) if (n[KEEP[i]] !== undefined) o[KEEP[i]] = n[KEEP[i]];
    return o;
  }
  function json(res) { return res.json().catch(function () { return {}; }).then(function (j) { return { ok: res.ok, status: res.status, j: j }; }); }

  window.addEventListener("message", function (ev) {
    var m = MFB.accept(ev, frame.contentWindow);
    if (!m) return;
    if (m.type === "hello") {
      if (plainStaging(m.path)) return;
      sha = m.sha;
      current = m.path;
      label.textContent = shown + " · " + (m.sha ? m.sha.slice(0, 12) : "unknown") + " · " + (m.deployedAt || "unknown");
      var seg = cfg.alias === "staging" ? "" : "/@" + cfg.alias;
      try { history.replaceState(null, "", "/ops/preview" + seg + m.path); } catch (e) {}
    } else if (m.type === "navigate") {
      if (plainStaging(m.path)) return;
      var target = new URL(cfg.framePrefix + m.path, location.origin);
      // Dot segments (also %2e) could resolve outside the frame prefix: only same-origin paths under it are loaded.
      if (target.origin !== location.origin || target.pathname.indexOf(cfg.framePrefix + "/") !== 0 || /%2e/i.test(m.path.split(/[?#]/)[0])) return;
      current = m.path;
      frame.src = target.pathname + target.search;
    } else if (m.type === "list") {
      var path = pathOnly(current);
      fetch(API + "?alias=" + encodeURIComponent(cfg.alias) + "&path=" + encodeURIComponent(path), { credentials: "same-origin", headers: { accept: "application/json" } })
        .then(json)
        .then(function (r) {
          if (r.ok && r.j && Array.isArray(r.j.notes)) reply({ type: "notes", path: path, notes: r.j.notes.map(forFrame) });
          else reply({ type: "error", status: r.status });
        })
        .catch(function () {});
    } else if (m.type === "create") {
      if (!MFB.allow(stamps, Date.now(), cfg.rateMax, cfg.rateWindowMs)) { reply({ type: "saved", id: m.id, ok: false, status: 429 }); return; }
      var n = m.note;
      var p = new URLSearchParams();
      p.set("csrf", cfg.csrf);
      p.set("alias", cfg.alias);
      p.set("sha", sha);
      p.set("path", pathOnly(current));
      p.set("selector", n.selector);
      p.set("snippet", n.snippet);
      p.set("rect", JSON.stringify(n.rect));
      p.set("viewport", JSON.stringify(n.viewport));
      p.set("category", n.category);
      p.set("body", n.body);
      fetch(API, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/x-www-form-urlencoded" }, body: p.toString() })
        .then(json)
        .then(function (r) { reply({ type: "saved", id: m.id, ok: r.ok, status: r.status }); })
        .catch(function () { reply({ type: "saved", id: m.id, ok: false, status: 0 }); });
    }
  });
})();
`;

const SHELL_STYLE =
  "html,body{margin:0;height:100%;background:#f4f0e6}" +
  ".pv-bar{position:fixed;left:0;right:0;top:0;height:30px;z-index:2;display:flex;justify-content:center;align-items:center;padding:0 .6rem;box-sizing:border-box;" +
  "background:#1c1c1c;color:#f4f0e6;font:12px/1.4 -apple-system,Segoe UI,sans-serif;letter-spacing:.02em;white-space:nowrap;overflow:hidden}" +
  "#pv-label{min-width:0;overflow:hidden;text-overflow:ellipsis}.pv-bar a{color:#f4f0e6;margin-left:1rem;flex:none}" +
  "#pv{position:fixed;left:0;right:0;top:30px;bottom:0;width:100%;height:calc(100% - 30px);border:0;background:#f4f0e6}";

export function shellHeaders(nonce: string): Headers {
  const h = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  // Scripts only by nonce; the only thing framed or fetched is this origin; nothing else may load.
  h.set(
    "content-security-policy",
    `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  );
  return h;
}

/** `rest` is the path under /ops/preview (e.g. "/@pr-66/open"), `search` its query string, both already validated. */
export function renderShell(opts: { alias: string; csrf: string; rest: string; inner: string; search: string; nonce: string }): string {
  const frameSrc = `${FRAME_PREFIX}${opts.rest === "/" ? "" : opts.rest}${opts.search}`;
  const cfg = {
    alias: opts.alias,
    csrf: opts.csrf,
    initial: opts.inner + opts.search,
    framePrefix: opts.alias === "staging" ? FRAME_PREFIX : `${FRAME_PREFIX}/@${opts.alias}`,
    rateMax: RATE_MAX,
    rateWindowMs: RATE_WINDOW_MS,
  };
  const name = opts.alias === "staging" ? "STAGING preview" : `PREVIEW ${opts.alias}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(name)}</title><style>${SHELL_STYLE}</style></head><body><div class="pv-bar"><span id="pv-label">${esc(name)}</span><a href="/ops/preview-feedback">Notes</a><a href="/ops">Ops</a></div><iframe id="pv" title="Preview" sandbox="allow-scripts allow-forms allow-popups allow-modals" src="${esc(frameSrc)}"></iframe><script nonce="${esc(opts.nonce)}" data-cfg="${esc(JSON.stringify(cfg))}">${SHELL_PURE_JS}${SHELL_JS}</script></body></html>`;
}
