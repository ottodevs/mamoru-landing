/**
 * Reviewer feedback pinned to a staged preview (otto/mamoru-astro#66).
 *
 * The overlay (preview-overlay.ts) runs inside `/ops/preview/*` pages and posts here. Everything is behind
 * the same Google session gate as the rest of /ops (worker.ts calls these only after session + allowlist),
 * writes carry the session CSRF token, and the author is always the session's address, never a client field.
 * Storage is the additive D1 table `preview_feedback` (migrations/XXXX_preview_feedback.sql). Without the
 * binding or the table the handlers answer 503, never a silent success.
 */

import type { D1Db, D1PreparedStatement } from "./d1-infra";
import { pageHead, type SectionView } from "./ops";
import { RESERVED_ALIASES, PREVIEW_ALIAS_RE } from "./staging-preview";
import { esc } from "./text";

export const FEEDBACK_CATEGORIES = ["copy", "number", "design", "bug", "other"] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];
export const FEEDBACK_STATUSES = ["open", "resolved", "ticketed"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const MAX_BODY = 2000;
export const MAX_SNIPPET = 200;
export const MAX_SELECTOR = 400;
export const MAX_PATH = 300;
export const MAX_TICKET_REF = 120;
/** Hard ceiling on rows returned by one read. */
export const MAX_ROWS = 500;

/** Per author, server side: a hostile staged page can only forge notes as the reviewer looking at it, and only this many. */
export const RATE_MAX = 30;
export const RATE_WINDOW_MS = 10 * 60 * 1000;
const SHA_RE = /^[A-Za-z0-9._-]{0,40}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  /** How the note was pinned: to an element, or to a drawn box (a box keeps its own rect; an element is re-resolved). */
  mode?: "element" | "box";
}
export interface Viewport {
  w: number;
  h: number;
  dpr: number;
  scrollY: number;
}

export interface FeedbackInput {
  alias: string;
  sha: string;
  path: string;
  selector: string;
  snippet: string;
  rect: Rect;
  viewport: Viewport;
  category: FeedbackCategory;
  body: string;
}

export interface FeedbackRow {
  id: string;
  created_at: string;
  author: string;
  alias: string;
  sha: string;
  path: string;
  selector: string;
  snippet: string;
  rect_json: string;
  viewport_json: string;
  category: string;
  body: string;
  status: string;
  ticket_ref: string;
  updated_at: string;
}

type WriteStatement = D1PreparedStatement & { run(): Promise<{ meta?: { changes?: number } } | unknown> };

/** `staging` is the plain /ops/preview; any other alias must not be a reserved name. */
export function validAlias(value: string): boolean {
  return PREVIEW_ALIAS_RE.test(value) && (value === "staging" || !RESERVED_ALIASES.has(value));
}

/** A page path inside the staged site: begins with one slash, no control characters, bounded. */
export function validPath(value: string): boolean {
  return value.startsWith("/") && !value.startsWith("//") && value.length <= MAX_PATH && !CONTROL_RE.test(value);
}

function num(value: unknown, min: number, max: number): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Math.round(n * 100) / 100;
}

function parseJson(raw: string): Record<string, unknown> | null {
  if (raw.length > 400) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function parseRect(raw: string): Rect | null {
  const o = parseJson(raw);
  if (!o) return null;
  const x = num(o.x, -100, 100_000);
  const y = num(o.y, -100, 1_000_000);
  const w = num(o.w, 0, 100_000);
  const h = num(o.h, 0, 1_000_000);
  if (x === null || y === null || w === null || h === null) return null;
  return o.mode === "box" || o.mode === "element" ? { x, y, w, h, mode: o.mode } : { x, y, w, h };
}

export function parseViewport(raw: string): Viewport | null {
  const o = parseJson(raw);
  if (!o) return null;
  const w = num(o.w, 1, 20_000);
  const h = num(o.h, 1, 20_000);
  const dpr = num(o.dpr, 0.1, 10);
  const scrollY = num(o.scrollY, 0, 1_000_000);
  if (w === null || h === null || dpr === null || scrollY === null) return null;
  return { w, h, dpr, scrollY };
}

/** A CSS selector is stored and re-run with querySelector on the page: bound it and refuse anything but selector characters. */
export function validSelector(value: string): boolean {
  return value.length <= MAX_SELECTOR && !CONTROL_RE.test(value) && !/[{};\\]/.test(value);
}

export type Parsed = { ok: true; input: FeedbackInput } | { ok: false; error: string };

/** Validates the form fields the overlay posts. Nothing here is trusted; everything is bounded. */
export function parseFeedback(f: Record<string, string>): Parsed {
  const alias = (f.alias ?? "").trim();
  if (!validAlias(alias)) return { ok: false, error: "alias" };
  const path = f.path ?? "";
  if (!validPath(path)) return { ok: false, error: "path" };
  const sha = (f.sha ?? "").trim();
  if (!SHA_RE.test(sha)) return { ok: false, error: "sha" };
  const selector = (f.selector ?? "").trim();
  if (!validSelector(selector)) return { ok: false, error: "selector" };
  const category = f.category as FeedbackCategory;
  if (!FEEDBACK_CATEGORIES.includes(category)) return { ok: false, error: "category" };
  const body = (f.body ?? "").trim();
  if (body.length < 1 || body.length > MAX_BODY) return { ok: false, error: "body" };
  const rect = parseRect(f.rect ?? "");
  if (!rect) return { ok: false, error: "rect" };
  const viewport = parseViewport(f.viewport ?? "");
  if (!viewport) return { ok: false, error: "viewport" };
  const snippet = (f.snippet ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_SNIPPET);
  return { ok: true, input: { alias, sha, path, selector, snippet, rect, viewport, category, body } };
}

// ---- store ----

export type InsertResult = { id: string } | "rate" | null;

/**
 * One statement: the row goes in only while the author has fewer than RATE_MAX notes in the window, so two
 * concurrent creates at the limit cannot both pass (a separate count-then-insert could). `meta.changes` of 0 is the cap;
 * a result with no change count at all is treated as a failure, never as success.
 */
export async function insertFeedback(db: D1Db, author: string, input: FeedbackInput, now = new Date()): Promise<InsertResult> {
  const id = crypto.randomUUID();
  const at = now.toISOString();
  const since = new Date(now.getTime() - RATE_WINDOW_MS).toISOString();
  try {
    const stmt = db
      .prepare(
        "INSERT INTO preview_feedback (id, created_at, author, alias, sha, path, selector, snippet, rect_json, viewport_json, category, body, status, ticket_ref, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', '', ? WHERE (SELECT COUNT(*) FROM preview_feedback WHERE author = ? AND created_at > ?) < ?",
      )
      .bind(
        id,
        at,
        author,
        input.alias,
        input.sha,
        input.path,
        input.selector,
        input.snippet,
        JSON.stringify(input.rect),
        JSON.stringify(input.viewport),
        input.category,
        input.body,
        at,
        author,
        since,
        RATE_MAX,
      ) as WriteStatement;
    const res = (await stmt.run()) as { meta?: { changes?: number } } | undefined;
    const changes = res?.meta?.changes;
    if (typeof changes !== "number") return null;
    return changes > 0 ? { id } : "rate";
  } catch {
    return null;
  }
}

export async function listFeedback(db: D1Db, filter?: { alias: string; path: string }): Promise<FeedbackRow[] | null> {
  try {
    const cols =
      "id, created_at, author, alias, sha, path, selector, snippet, rect_json, viewport_json, category, body, status, ticket_ref, updated_at";
    const stmt = filter
      ? db
          .prepare(`SELECT ${cols} FROM preview_feedback WHERE alias = ? AND path = ? ORDER BY created_at ASC LIMIT ${MAX_ROWS}`)
          .bind(filter.alias, filter.path)
      : db.prepare(`SELECT ${cols} FROM preview_feedback ORDER BY created_at DESC LIMIT ${MAX_ROWS}`);
    return (await stmt.all<FeedbackRow>()).results;
  } catch {
    return null;
  }
}

export async function setStatus(db: D1Db, id: string, status: FeedbackStatus, ticketRef: string, now = new Date()): Promise<boolean | null> {
  try {
    const stmt = db
      .prepare("UPDATE preview_feedback SET status = ?, ticket_ref = ?, updated_at = ? WHERE id = ?")
      .bind(status, ticketRef, now.toISOString(), id) as WriteStatement;
    const res = (await stmt.run()) as { meta?: { changes?: number } } | undefined;
    const changes = res?.meta?.changes;
    return typeof changes === "number" ? changes > 0 : true;
  } catch {
    return null;
  }
}

// ---- handlers (JSON) ----

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
      "x-content-type-options": "nosniff",
    },
  });
}

const UNAVAILABLE = () => json({ error: "FEEDBACK_UNAVAILABLE" }, 503);
export const CSRF_REFUSED = () => json({ error: "FEEDBACK_CSRF_INVALID" }, 403);

/** What a client may see of a row. Rects and viewports are parsed back to objects; the author is shown as the local part only. */
export function publicNote(row: FeedbackRow) {
  const parse = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };
  return {
    id: row.id,
    createdAt: row.created_at,
    author: row.author.split("@")[0] ?? "",
    alias: row.alias,
    sha: row.sha,
    path: row.path,
    selector: row.selector,
    snippet: row.snippet,
    rect: parse(row.rect_json),
    viewport: parse(row.viewport_json),
    category: row.category,
    body: row.body,
    status: row.status,
    ticketRef: row.ticket_ref,
    updatedAt: row.updated_at,
  };
}

export async function handleCreate(db: D1Db | undefined, author: string, fields: Record<string, string>): Promise<Response> {
  if (!db) return UNAVAILABLE();
  const parsed = parseFeedback(fields);
  if (!parsed.ok) return json({ error: "FEEDBACK_INVALID", field: parsed.error }, 400);
  const res = await insertFeedback(db, author, parsed.input);
  if (res === "rate") return json({ error: "FEEDBACK_RATE" }, 429);
  if (!res) return UNAVAILABLE();
  return json({ ok: true, id: res.id }, 201);
}

export async function handleList(db: D1Db | undefined, alias: string, path: string): Promise<Response> {
  if (!db) return UNAVAILABLE();
  if (!validAlias(alias) || !validPath(path)) return json({ error: "FEEDBACK_INVALID" }, 400);
  const rows = await listFeedback(db, { alias, path });
  if (!rows) return UNAVAILABLE();
  return json({ notes: rows.map(publicNote) });
}

export async function handleStatus(db: D1Db | undefined, id: string, fields: Record<string, string>): Promise<Response> {
  if (!db) return UNAVAILABLE();
  const status = fields.status as FeedbackStatus;
  if (!FEEDBACK_STATUSES.includes(status)) return json({ error: "FEEDBACK_INVALID", field: "status" }, 400);
  if (!/^[0-9a-f-]{36}$/.test(id)) return json({ error: "FEEDBACK_NOT_FOUND" }, 404);
  const ticketRef = (fields.ticketRef ?? "").trim();
  if (ticketRef.length > MAX_TICKET_REF || CONTROL_RE.test(ticketRef)) return json({ error: "FEEDBACK_INVALID", field: "ticketRef" }, 400);
  const changed = await setStatus(db, id, status, ticketRef);
  if (changed === null) return UNAVAILABLE();
  if (!changed) return json({ error: "FEEDBACK_NOT_FOUND" }, 404);
  return json({ ok: true, id, status, ticketRef });
}

/** Everything, full author address included: for an agent that files tickets. Same gate as the rest of /ops. */
export async function handleExport(db: D1Db | undefined): Promise<Response> {
  if (!db) return UNAVAILABLE();
  const rows = await listFeedback(db);
  if (!rows) return UNAVAILABLE();
  return json({
    exportedAt: new Date().toISOString(),
    truncated: rows.length >= MAX_ROWS,
    notes: rows.map((r) => ({ ...publicNote(r), author: r.author })),
  });
}

// ---- /ops/preview-feedback: notes grouped by alias and page ----

/** Where a note's page lives in the gated preview: `staging` is the plain /ops/preview, any other alias is /ops/preview/@alias. */
export function previewHref(alias: string, path: string): string {
  const base = alias === "staging" ? "/ops/preview" : `/ops/preview/@${alias}`;
  return base + (path === "/" ? "/" : path);
}

function statusForm(row: FeedbackRow, csrf: string): string {
  const options = FEEDBACK_STATUSES.map((s) => `<option value="${s}"${s === row.status ? " selected" : ""}>${s}</option>`).join("");
  return `<form method="post" action="/ops/feedback/${esc(row.id)}/status" class="pf-status">
    <input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="back" value="1">
    <select name="status" aria-label="Status">${options}</select>
    <input name="ticketRef" value="${esc(row.ticket_ref)}" maxlength="${MAX_TICKET_REF}" placeholder="ticket" aria-label="Ticket reference">
    <button class="link" type="submit">Save</button>
  </form>`;
}

export function feedbackSection(rows: FeedbackRow[] | null, csrf: string): SectionView {
  const head = pageHead({ title: "Preview feedback" });
  if (!rows) {
    return {
      section: "archive",
      title: "Preview feedback",
      status: 503,
      html: `${head}<p class="lede">Feedback is not available: the preview_feedback table or the database binding is missing.</p>`,
    };
  }
  const groups = new Map<string, FeedbackRow[]>();
  for (const r of rows) {
    const key = `${r.alias}\u0000${r.path}`;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  const blocks = [...groups.values()]
    .map((list) => {
      const first = list[0]!;
      const items = list
        .map((r, i) => {
          const rect = (() => {
            try {
              return JSON.parse(r.rect_json) as Rect;
            } catch {
              return null;
            }
          })();
          const where = rect ? `${Math.round(rect.x)},${Math.round(rect.y)} &middot; ${Math.round(rect.w)}&times;${Math.round(rect.h)}` : "";
          return `<tr>
            <td>${i + 1}</td>
            <td><span class="soft">${esc(r.category)}</span><br>${esc(r.body)}<br><span class="soft">${esc(r.snippet)}</span></td>
            <td class="archive-wide"><code>${esc(r.selector)}</code><br><span class="soft">${where}</span></td>
            <td>${esc((r.author.split("@")[0] ?? ""))}<br><span class="soft">${esc(r.created_at.slice(0, 16).replace("T", " "))}</span></td>
            <td>${statusForm(r, csrf)}</td>
          </tr>`;
        })
        .join("");
      return `<section class="archive-kind">
        <h2>${esc(first.alias)} &middot; <a href="${esc(previewHref(first.alias, first.path))}" target="_blank" rel="noopener">${esc(first.path)}</a></h2>
        <p class="soft">${list.length} note${list.length === 1 ? "" : "s"}, sha ${esc(first.sha.slice(0, 12) || "unknown")}</p>
        <table><thead><tr><th>#</th><th>Note</th><th class="archive-wide">Element</th><th>By</th><th>Status</th></tr></thead><tbody>${items}</tbody></table>
      </section>`;
    })
    .join("");
  return {
    section: "archive",
    title: "Preview feedback",
    html: `${head}
    <p class="lede">Notes left on staged previews. An agent reads them from <code>/ops/feedback/export.json</code> and files the tickets, then marks them ticketed here.</p>
    <div class="cols" style="grid-template-columns:1fr">${blocks || '<p class="soft">No notes yet.</p>'}</div>`,
  };
}
