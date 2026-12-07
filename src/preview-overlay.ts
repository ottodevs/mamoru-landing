/**
 * The preview feedback overlay (otto/mamoru-astro#66): one self-contained script, injected by
 * staging-preview.ts into HTML under /ops/preview, and served to the same gated session at
 * OVERLAY_PATH. Config (CSRF token, alias, sha, page path) rides on the script tag's data-cfg.
 * Everything it draws lives in one shadow root; with no mode active it attaches no page listeners.
 * No backticks and no template placeholders inside: it is a plain String.raw literal.
 */

export const OVERLAY_PATH = "/ops/feedback/overlay.js";

export const OVERLAY_JS = String.raw`(function () {
  "use strict";
  var script = document.currentScript;
  if (!script || window.__mamoruFeedback) return;
  var cfg;
  try { cfg = JSON.parse(script.getAttribute("data-cfg") || ""); } catch (e) { return; }
  if (!cfg || !cfg.csrf || !cfg.alias) return;
  window.__mamoruFeedback = true;

  var API = location.origin + "/ops/feedback";
  var CATS = ["copy", "number", "design", "bug", "other"];
  var notes = [];
  var pinsOn = true;
  var mode = null; // "element" | "box" | null
  var cleanup = null;
  var openId = null;

  var host = document.createElement("div");
  host.setAttribute("data-mamoru-feedback", "");
  host.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;z-index:2147483646;";
  var root = host.attachShadow({ mode: "open" });
  var css = document.createElement("style");
  css.textContent = [
    ":host{all:initial}",
    "*{box-sizing:border-box}",
    ".ink{color:#1c1c1c;font:14px/1.4 Georgia,'Times New Roman',serif}",
    ".bar{position:fixed;right:12px;bottom:12px;display:flex;gap:0;align-items:stretch;background:#f4f0e6;border:1px solid #1c1c1c;pointer-events:auto;max-width:calc(100vw - 24px);flex-wrap:wrap}",
    ".bar button{all:unset;cursor:pointer;padding:8px 11px;font:13px/1.2 Georgia,serif;color:#1c1c1c;border-left:1px solid #cfc8b6;min-height:20px}",
    ".bar button:first-child{border-left:0}",
    ".bar button:hover,.bar button[aria-pressed=true]{background:#1c1c1c;color:#f4f0e6}",
    ".bar button:focus-visible{outline:2px solid #1c1c1c;outline-offset:-4px}",
    ".bar .n{font-variant-numeric:tabular-nums}",
    ".status{position:fixed;right:12px;bottom:56px;background:#f4f0e6;border:1px solid #1c1c1c;padding:5px 9px;font:12px/1.3 Georgia,serif;color:#1c1c1c;pointer-events:none;max-width:calc(100vw - 24px)}",
    ".status.bad{border-style:dashed}",
    ".hover{position:absolute;pointer-events:none;outline:2px solid #1c1c1c;outline-offset:-1px;background:rgba(28,28,28,.06)}",
    ".box{position:absolute;pointer-events:none;border:1.5px dashed #1c1c1c;background:rgba(244,240,230,.35)}",
    ".layer{position:fixed;inset:0;cursor:crosshair;touch-action:none;pointer-events:auto}",
    ".hint{position:fixed;left:50%;top:44px;transform:translateX(-50%);background:#1c1c1c;color:#f4f0e6;padding:5px 10px;font:12px/1.3 Georgia,serif;pointer-events:none;max-width:calc(100vw - 24px);text-align:center}",
    ".pin{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:#1c1c1c;color:#f4f0e6;border:1px solid #f4f0e6;font:12px/20px Georgia,serif;text-align:center;cursor:pointer;pointer-events:auto;padding:0}",
    ".pin[data-s=resolved],.pin[data-s=ticketed]{background:#f4f0e6;color:#1c1c1c;border-color:#1c1c1c}",
    ".pin:focus-visible{outline:2px solid #1c1c1c;outline-offset:2px}",
    ".card,.form,.list{position:fixed;background:#f4f0e6;border:1px solid #1c1c1c;color:#1c1c1c;font:14px/1.45 Georgia,serif;padding:12px;pointer-events:auto;width:min(340px,calc(100vw - 24px))}",
    ".form{right:12px;bottom:56px}",
    ".list{right:12px;bottom:56px;max-height:60vh;overflow:auto}",
    ".card{left:12px;bottom:56px}",
    ".meta{color:#5d584c;font-size:12px}",
    ".form label{display:block;font-size:12px;color:#5d584c;margin:8px 0 3px}",
    ".form select,.form textarea{width:100%;font:14px/1.4 Georgia,serif;color:#1c1c1c;background:#fffdf7;border:1px solid #1c1c1c;padding:6px;border-radius:0}",
    ".form textarea{min-height:92px;resize:vertical}",
    ".row{display:flex;gap:8px;align-items:center;margin-top:10px}",
    ".row .sp{flex:1;font-size:12px;color:#5d584c}",
    ".btn{all:unset;cursor:pointer;padding:6px 12px;border:1px solid #1c1c1c;font:13px/1.2 Georgia,serif;color:#1c1c1c}",
    ".btn.pri{background:#1c1c1c;color:#f4f0e6}",
    ".btn:focus-visible{outline:2px solid #1c1c1c;outline-offset:2px}",
    ".list a{all:unset;cursor:pointer;display:block;padding:7px 0;border-top:1px solid #cfc8b6}",
    ".list a:first-of-type{border-top:0}",
    ".list a:hover{text-decoration:underline}",
    "h3{all:unset;display:block;font:15px/1.3 Georgia,serif;margin:0 0 6px}",
    "@media (max-width:480px){.form,.list,.card{left:8px;right:8px;bottom:52px;width:auto}.bar{right:8px;bottom:8px}.status{right:8px;bottom:52px}}"
  ].join("");
  root.appendChild(css);

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // ---- toolbar ----
  var bar = el("div", "bar ink");
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Preview feedback");
  var bEl = el("button", "", "Comment element");
  var bBox = el("button", "", "Draw box");
  var bPins = el("button", "", "Pins");
  var bList = el("button", "n", "Notes 0");
  [bEl, bBox, bPins, bList].forEach(function (b) { b.type = "button"; bar.appendChild(b); });
  bPins.setAttribute("aria-pressed", "true");
  root.appendChild(bar);

  var statusEl = el("div", "status ink");
  statusEl.setAttribute("role", "status");
  statusEl.hidden = true;
  root.appendChild(statusEl);
  var statusTimer = 0;
  function say(text, bad, sticky) {
    clearTimeout(statusTimer);
    statusEl.textContent = text;
    statusEl.className = "status ink" + (bad ? " bad" : "");
    statusEl.hidden = false;
    if (!sticky) statusTimer = setTimeout(function () { statusEl.hidden = true; }, bad ? 6000 : 2500);
  }

  // ---- geometry and selectors ----
  function docRect(r) {
    return { x: r.left + window.pageXOffset, y: r.top + window.pageYOffset, w: r.width, h: r.height };
  }
  function esc(s) { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, "\\$&"); }
  function count(sel) { try { return document.querySelectorAll(sel).length; } catch (e) { return 0; } }
  var DATA_ATTRS = ["data-testid", "data-id", "data-section", "data-name", "data-component"];
  function cssPath(node) {
    if (!node || node.nodeType !== 1) return "";
    var parts = [];
    var cur = node;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      var tag = cur.tagName.toLowerCase();
      if (cur.id && count("#" + esc(cur.id)) === 1) { parts.unshift("#" + esc(cur.id)); break; }
      var seg = null;
      for (var i = 0; i < DATA_ATTRS.length && !seg; i++) {
        var v = cur.getAttribute(DATA_ATTRS[i]);
        if (v && v.length < 60 && count(tag + "[" + DATA_ATTRS[i] + '="' + v.replace(/"/g, '\\"') + '"]') === 1) {
          seg = tag + "[" + DATA_ATTRS[i] + '="' + v.replace(/"/g, '\\"') + '"]';
        }
      }
      if (seg) { parts.unshift(seg); break; }
      var idx = 1, sib = cur;
      while ((sib = sib.previousElementSibling)) if (sib.tagName === cur.tagName) idx++;
      parts.unshift(tag + ":nth-of-type(" + idx + ")");
      cur = cur.parentElement;
    }
    return parts.join(" > ").slice(0, 400);
  }
  function snippetOf(node) {
    return ((node && node.textContent) || "").replace(/\s+/g, " ").trim().slice(0, 200);
  }
  function inOverlay(e) {
    var p = e.composedPath ? e.composedPath() : [];
    for (var i = 0; i < p.length; i++) if (p[i] === host) return true;
    return false;
  }
  function pageElementAt(x, y) {
    var all = document.elementsFromPoint(x, y);
    for (var i = 0; i < all.length; i++) {
      if (all[i] !== host && !host.contains(all[i]) && all[i] !== document.documentElement) return all[i];
    }
    return document.body;
  }

  // ---- modes ----
  function stopMode() {
    if (cleanup) { cleanup(); cleanup = null; }
    mode = null;
    bEl.setAttribute("aria-pressed", "false");
    bBox.setAttribute("aria-pressed", "false");
    hint(null);
  }
  var hintEl = null;
  function hint(text) {
    if (hintEl) { hintEl.remove(); hintEl = null; }
    if (text) { hintEl = el("div", "hint", text); root.appendChild(hintEl); }
  }
  function closePanels() {
    ["card", "form", "list"].forEach(function (c) {
      var n = root.querySelector("." + c);
      if (n) n.remove();
    });
    openId = null;
    clearOutline();
  }

  function startElement() {
    stopMode(); closePanels();
    mode = "element";
    bEl.setAttribute("aria-pressed", "true");
    hint("Click an element. Esc cancels.");
    var outline = el("div", "hover");
    root.appendChild(outline);
    var target = null;
    function move(e) {
      if (inOverlay(e)) { outline.style.display = "none"; target = null; return; }
      var t = e.target;
      if (!t || t.nodeType !== 1) return;
      target = t;
      var r = docRect(t.getBoundingClientRect());
      outline.style.cssText = "left:" + r.x + "px;top:" + r.y + "px;width:" + r.w + "px;height:" + r.h + "px";
    }
    function click(e) {
      if (inOverlay(e)) return;
      e.preventDefault(); e.stopPropagation();
      var t = e.target && e.target.nodeType === 1 ? e.target : target;
      if (!t) return;
      var r = docRect(t.getBoundingClientRect());
      stopMode();
      openForm({ mode: "element", rect: r, selector: cssPath(t), snippet: snippetOf(t) });
    }
    function swallow(e) { if (!inOverlay(e)) { e.preventDefault(); e.stopPropagation(); } }
    function key(e) { if (e.key === "Escape") stopMode(); }
    document.addEventListener("mousemove", move, true);
    document.addEventListener("click", click, true);
    document.addEventListener("auxclick", swallow, true);
    document.addEventListener("submit", swallow, true);
    document.addEventListener("keydown", key, true);
    cleanup = function () {
      document.removeEventListener("mousemove", move, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("auxclick", swallow, true);
      document.removeEventListener("submit", swallow, true);
      document.removeEventListener("keydown", key, true);
      outline.remove();
    };
  }

  function startBox() {
    stopMode(); closePanels();
    mode = "box";
    bBox.setAttribute("aria-pressed", "true");
    hint("Drag to draw a box. Esc cancels.");
    var layer = el("div", "layer");
    var box = el("div", "box");
    box.style.display = "none";
    root.appendChild(layer);
    root.appendChild(box);
    var sx = 0, sy = 0, drawing = false, pid = null;
    function pt(e) { return { x: e.clientX + window.pageXOffset, y: e.clientY + window.pageYOffset }; }
    function draw(a, b) {
      var x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
      box.style.cssText = "left:" + x + "px;top:" + y + "px;width:" + Math.abs(a.x - b.x) + "px;height:" + Math.abs(a.y - b.y) + "px";
    }
    layer.addEventListener("pointerdown", function (e) {
      drawing = true; pid = e.pointerId;
      try { layer.setPointerCapture(pid); } catch (er) {}
      var p = pt(e); sx = p.x; sy = p.y; draw(p, p);
      e.preventDefault();
    });
    layer.addEventListener("pointermove", function (e) { if (drawing) draw({ x: sx, y: sy }, pt(e)); });
    function end(e) {
      if (!drawing) return;
      drawing = false;
      var p = pt(e);
      var r = { x: Math.min(sx, p.x), y: Math.min(sy, p.y), w: Math.abs(sx - p.x), h: Math.abs(sy - p.y) };
      if (r.w < 8 || r.h < 8) { box.style.display = "none"; say("Drag a larger box.", true); return; }
      var t = pageElementAt(r.x + r.w / 2 - window.pageXOffset, r.y + r.h / 2 - window.pageYOffset);
      stopMode();
      outlineRect(r, true);
      openForm({ mode: "box", rect: r, selector: cssPath(t), snippet: snippetOf(t) });
    }
    layer.addEventListener("pointerup", end);
    layer.addEventListener("pointercancel", function () { drawing = false; box.style.display = "none"; });
    function key(e) { if (e.key === "Escape") stopMode(); }
    document.addEventListener("keydown", key, true);
    cleanup = function () {
      document.removeEventListener("keydown", key, true);
      layer.remove(); box.remove();
    };
  }

  var outlineNode = null;
  function clearOutline() { if (outlineNode) { outlineNode.remove(); outlineNode = null; } }
  // A note taken at another viewport width must never widen this page: clamp to the document's width.
  function clamp(r) {
    var W = document.documentElement.clientWidth;
    var x = Math.max(0, Math.min(r.x, W - 4));
    return { x: x, y: r.y, w: Math.max(0, Math.min(r.w, W - x)), h: r.h };
  }
  function outlineRect(r, dashed) {
    r = clamp(r);
    clearOutline();
    outlineNode = el("div", dashed ? "box" : "hover");
    outlineNode.style.cssText = "left:" + r.x + "px;top:" + r.y + "px;width:" + r.w + "px;height:" + r.h + "px";
    root.appendChild(outlineNode);
  }

  // ---- form ----
  function openForm(cap) {
    closePanels();
    if (cap.mode === "element") outlineRect(cap.rect, false); else outlineRect(cap.rect, true);
    var f = el("div", "form");
    f.setAttribute("role", "dialog");
    f.setAttribute("aria-label", "New note");
    var h = el("h3", "", cap.mode === "box" ? "Note on the box" : "Note on the element");
    var l1 = el("label", "", "Category");
    var sel = document.createElement("select");
    CATS.forEach(function (c) { var o = document.createElement("option"); o.value = c; o.textContent = c; sel.appendChild(o); });
    var l2 = el("label", "", "Note");
    var ta = document.createElement("textarea");
    ta.maxLength = 2000;
    ta.setAttribute("aria-label", "Note");
    var row = el("div", "row");
    var sp = el("span", "sp", "0 / 2000");
    var cancel = el("button", "btn", "Cancel"); cancel.type = "button";
    var save = el("button", "btn pri", "Save"); save.type = "button";
    row.appendChild(sp); row.appendChild(cancel); row.appendChild(save);
    [h, l1, sel, l2, ta, row].forEach(function (n) { f.appendChild(n); });
    root.appendChild(f);
    ta.focus();
    ta.addEventListener("input", function () { sp.textContent = ta.value.length + " / 2000"; });
    ta.addEventListener("keydown", function (e) { if (e.key === "Escape") closePanels(); e.stopPropagation(); });
    cancel.addEventListener("click", closePanels);
    save.addEventListener("click", function () {
      var body = ta.value.trim();
      if (!body) { sp.textContent = "Write a note first."; ta.focus(); return; }
      save.disabled = true; sp.textContent = "Saving...";
      var p = new URLSearchParams();
      p.set("csrf", cfg.csrf);
      p.set("alias", cfg.alias);
      p.set("sha", cfg.sha || "");
      p.set("path", cfg.inner);
      p.set("selector", cap.selector);
      p.set("snippet", cap.snippet);
      p.set("rect", JSON.stringify({ x: cap.rect.x, y: cap.rect.y, w: cap.rect.w, h: cap.rect.h, mode: cap.mode }));
      p.set("viewport", JSON.stringify({ w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1, scrollY: window.pageYOffset }));
      p.set("category", sel.value);
      p.set("body", body);
      fetch(API, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/x-www-form-urlencoded" }, body: p.toString() })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j, status: r.status }; }); })
        .then(function (res) {
          if (!res.ok) {
            save.disabled = false;
            sp.textContent = res.status === 503 ? "Feedback storage is not ready." : res.status === 403 ? "Session expired. Reload." : "Not saved: check the note.";
            return;
          }
          closePanels();
          say("Saved.");
          load();
        })
        .catch(function () { save.disabled = false; sp.textContent = "Network error. Try again."; });
    });
  }

  // ---- pins ----
  var pinNodes = [];
  function resolveRect(n) {
    var stored = n.rect || { x: 0, y: 0, w: 0, h: 0, mode: "element" };
    if (stored.mode === "box" || !n.selector) return stored;
    try {
      var t = document.querySelector(n.selector);
      if (t) return docRect(t.getBoundingClientRect());
    } catch (e) {}
    return stored;
  }
  function clearPins() { pinNodes.forEach(function (p) { p.remove(); }); pinNodes = []; }
  function renderPins() {
    clearPins();
    if (!pinsOn) return;
    notes.forEach(function (n, i) {
      var r = clamp(resolveRect(n));
      var p = el("button", "pin", String(i + 1));
      p.type = "button";
      p.setAttribute("data-s", n.status);
      p.setAttribute("aria-label", "Note " + (i + 1) + ", " + n.category + ", " + n.status);
      p.style.left = Math.max(11, Math.min(r.x, document.documentElement.clientWidth - 11)) + "px";
      p.style.top = Math.max(11, r.y) + "px";
      p.addEventListener("click", function (e) { e.stopPropagation(); showCard(n, i); });
      root.appendChild(p);
      pinNodes.push(p);
    });
  }
  function showCard(n, i) {
    closePanels();
    openId = n.id;
    outlineRect(resolveRect(n), n.rect && n.rect.mode === "box");
    var c = el("div", "card");
    c.appendChild(el("h3", "", "Note " + (i + 1) + " - " + n.category));
    c.appendChild(el("div", "", n.body));
    c.appendChild(el("div", "meta", n.author + " - " + (n.createdAt || "").slice(0, 16).replace("T", " ") + " - " + n.status + (n.ticketRef ? " (" + n.ticketRef + ")" : "")));
    var row = el("div", "row");
    row.appendChild(el("span", "sp", ""));
    var close = el("button", "btn", "Close"); close.type = "button";
    close.addEventListener("click", closePanels);
    row.appendChild(close);
    c.appendChild(row);
    root.appendChild(c);
  }
  function showList() {
    var had = root.querySelector(".list");
    closePanels();
    if (had) return;
    var l = el("div", "list");
    l.appendChild(el("h3", "", notes.length ? "Notes on this page" : "No notes on this page yet"));
    notes.forEach(function (n, i) {
      var a = el("a", "", (i + 1) + ". " + n.category + " - " + n.body.slice(0, 80));
      a.tabIndex = 0;
      a.setAttribute("role", "button");
      function go() {
        var r = resolveRect(n);
        window.scrollTo({ top: Math.max(0, r.y - 120), behavior: "smooth" });
        showCard(n, i);
      }
      a.addEventListener("click", go);
      a.addEventListener("keydown", function (e) { if (e.key === "Enter") go(); });
      l.appendChild(a);
    });
    root.appendChild(l);
  }

  function load() {
    var q = "?alias=" + encodeURIComponent(cfg.alias) + "&path=" + encodeURIComponent(cfg.inner);
    return fetch(API + q, { credentials: "same-origin", headers: { accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
      .then(function (j) {
        notes = (j && j.notes) || [];
        bList.textContent = "Notes " + notes.length;
        renderPins();
      })
      .catch(function (s) { if (s === 503) say("Feedback storage is not ready.", true); });
  }

  bEl.addEventListener("click", function () { if (mode === "element") stopMode(); else startElement(); });
  bBox.addEventListener("click", function () { if (mode === "box") stopMode(); else startBox(); });
  bPins.addEventListener("click", function () {
    pinsOn = !pinsOn;
    bPins.setAttribute("aria-pressed", String(pinsOn));
    if (!pinsOn) closePanels();
    renderPins();
  });
  bList.addEventListener("click", showList);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !mode) closePanels(); }, true);
  var rz = 0;
  window.addEventListener("resize", function () { clearTimeout(rz); rz = setTimeout(renderPins, 150); });
  window.addEventListener("load", function () { setTimeout(renderPins, 300); });

  document.documentElement.appendChild(host);
  load();
})();
`;
