import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { D1Db, D1PreparedStatement } from "../src/d1-infra";
import { PRIVACY } from "../src/legal-copy";
import { ADD_SQL, deviceOf, handleVisit, MAX_SOURCES_PER_DAY, MAX_VIEWS_PER_DAY, totalsOf, VISIT_SNIPPET } from "../src/visits";
import worker from "../src/worker";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/149.0.0.0 Safari/537.36";

const open = { limit: async () => ({ success: true }) };

/** The real table and the real statement, on SQLite. */
function table() {
  const sqlite = new Database(":memory:");
  sqlite.exec(readFileSync(join(import.meta.dir, "../migrations/visits/0001_visit_totals.sql"), "utf8"));
  const db: D1Db = {
    prepare(sql) {
      let args: string[] = [];
      const stmt = {
        bind(...values: string[]) { args = values; return stmt; },
        async run() { return sqlite.query(sql).run(...args); },
      };
      return stmt as unknown as D1PreparedStatement;
    },
  };
  const totals = () => Object.fromEntries((sqlite.query("SELECT kind || ' ' || value AS k, n FROM visit_totals ORDER BY k").all() as Array<{ k: string; n: number }>).map((r) => [r.k, r.n]));
  return { db, sqlite, totals };
}

function visit(body: unknown, over: { headers?: Record<string, string>; url?: string; country?: string; method?: string } = {}): Request {
  const method = over.method ?? "POST";
  const request = new Request(over.url ?? "https://mamoru.lol/api/visit", {
    method,
    headers: { origin: "https://mamoru.lol", "user-agent": IPHONE, ...over.headers },
    ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  Object.defineProperty(request, "cf", { value: { country: over.country ?? "ES" } });
  return request;
}

describe("own visit counter (noema/sys#121)", () => {
  test("a visit adds one to each total, and no row joins them", async () => {
    const t = table();
    for (let i = 0; i < 2; i++) expect((await handleVisit(visit({ page: "/", from: "t.co" }), { VISITS_DB: t.db, VISIT_LIMIT: open })).status).toBe(204);
    expect(t.totals()).toEqual({ "country ES": 2, "device phone": 2, "page /": 2, "source t.co": 2 });
    const columns = (t.sqlite.query("PRAGMA table_info(visit_totals)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toEqual(["day", "site", "kind", "value", "n"]);
  });

  test("moving inside the site is a view, not another visit", () => {
    expect(totalsOf({ page: "/deck/", from: "www.mamoru.lol" }, "ES", MAC)).toEqual([["page", "/deck"]]);
    expect(totalsOf({ page: "/", from: "app.mamoru.lol" }, "ES", MAC)).toContainEqual(["source", "app.mamoru.lol"]);
  });

  test("Global Privacy Control, Do Not Track, bots and other sites are not counted", async () => {
    const t = table();
    const body = { page: "/", from: "" };
    for (const request of [
      visit(body, { headers: { "sec-gpc": "1" } }),
      visit(body, { headers: { dnt: "1" } }),
      visit(body, { headers: { "user-agent": "Googlebot/2.1" } }),
      visit(body, { headers: { origin: "https://evil.example" } }),
      visit(body, { url: "https://mamoru-lol-staging.ottodevs.workers.dev/api/visit", headers: { origin: "https://mamoru-lol-staging.ottodevs.workers.dev" } }),
    ]) expect((await handleVisit(request, { VISITS_DB: t.db, VISIT_LIMIT: open })).status).toBe(204);
    expect(t.totals()).toEqual({});
    expect((await handleVisit(visit(body, { method: "GET" }), { VISITS_DB: t.db, VISIT_LIMIT: open })).status).toBe(405);
  });

  test("only known pages and plain host names get in", async () => {
    for (const page of ["/ops", "/ops/landing", "/wp-login.php", "/user/ana", 7]) expect(totalsOf({ page, from: "" }, "ES", MAC)).toBeNull();
    for (const from of ["<script>", "https://x.com/ana?id=1", "a b.com", "192.168.1.20", "intranet", `${"a".repeat(101)}.com`]) expect(totalsOf({ page: "/", from }, "ES", MAC)).toContainEqual(["source", "other"]);
    expect(totalsOf({ page: "/", from: "" }, undefined, MAC)).toEqual([["page", "/"], ["source", "direct"], ["country", "unknown"], ["device", "computer"]]);
    const t = table();
    for (const body of ["", "null", "[]", "{", JSON.stringify({ page: "/", from: "x".repeat(600) })]) expect((await handleVisit(visit(body), { VISITS_DB: t.db, VISIT_LIMIT: open })).status).toBe(204);
    expect(t.totals()).toEqual({});
  });

  test("a flood stops at the day's ceiling, and new sources past theirs are «other»", () => {
    const { sqlite, totals } = table();
    const add = (source: string) => sqlite.query(ADD_SQL).run("2026-12-30", "mamoru.lol", JSON.stringify([["page", "/"], ["source", source]]));
    for (let i = 0; i < MAX_SOURCES_PER_DAY; i++) add(`s${i}.example`);
    add("new.example");
    add("s0.example");
    expect(totals()).toMatchObject({ "source other": 1, "source s0.example": 2 });
    expect(totals()["source new.example"]).toBeUndefined();
    sqlite.exec(`UPDATE visit_totals SET n = ${MAX_VIEWS_PER_DAY} WHERE kind = 'page'`);
    add("s0.example");
    expect(totals()).toMatchObject({ "page /": MAX_VIEWS_PER_DAY, "source s0.example": 2 });
    // another day starts from zero
    sqlite.query(ADD_SQL).run("2026-12-31", "mamoru.lol", JSON.stringify([["page", "/"]]));
    expect(sqlite.query("SELECT n FROM visit_totals WHERE day = '2026-12-31'").get()).toEqual({ n: 1 });
  });

  test("past the rate limit, or without it, no query runs", async () => {
    const t = table();
    const keys: string[] = [];
    const shut = { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: false }; } };
    const request = () => visit({ page: "/", from: "" }, { headers: { "cf-connecting-ip": "203.0.113.7" } });
    for (const env of [{ VISIT_LIMIT: shut }, {}, { VISIT_LIMIT: { limit: async () => { throw new Error("down"); } } }]) expect((await handleVisit(request(), { VISITS_DB: t.db, ...env })).status).toBe(204);
    expect(keys).toEqual(["visit"]); // the same key for everyone, never an address
    expect(t.totals()).toEqual({});
  });

  test("a missing table or database never reaches the visitor", async () => {
    const broken = { prepare: () => ({ bind: () => ({ run: async () => { throw new Error("no such table"); } }) }) } as unknown as D1Db;
    expect((await handleVisit(visit({ page: "/", from: "" }), { VISITS_DB: broken, VISIT_LIMIT: open })).status).toBe(204);
    expect((await handleVisit(visit({ page: "/", from: "" }), {})).status).toBe(204);
  });

  test("the Worker serves the route", async () => {
    const t = table();
    const waits: Promise<unknown>[] = [];
    const res = await worker.fetch(visit({ page: "/privacy/", from: "" }), { VISITS_DB: t.db, VISIT_LIMIT: open, ASSETS: { fetch: async () => new Response("asset") } } as never, { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as never);
    await Promise.all(waits);
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(t.totals()).toMatchObject({ "page /privacy": 1 });
  });

  test("the app's database is never touched", async () => {
    const t = table();
    const app = { prepare: () => { throw new Error("the counter used the app's database"); } } as unknown as D1Db;
    await handleVisit(visit({ page: "/", from: "" }), { MAMORU_DB: app, VISIT_LIMIT: open } as never);
    await handleVisit(visit({ page: "/", from: "" }), { MAMORU_DB: app, VISITS_DB: t.db, VISIT_LIMIT: open } as never);
    expect(t.totals()).toMatchObject({ "page /": 1 });
  });

  test("the page sends its path and the host it came from; nothing on /ops, staging or with a privacy signal", () => {
    const run = (url: string, navigator: Record<string, unknown> = {}, referrer = "https://x.com/ana/status/1?s=20") => {
      const sent: unknown[] = [];
      new Function("location", "document", "navigator", VISIT_SNIPPET)(new URL(url), { referrer }, { ...navigator, sendBeacon: (to: string, body: string) => sent.push([to, JSON.parse(body)]) });
      return sent;
    };
    expect(run("https://mamoru.lol/deck/?utm_source=x")).toEqual([["/api/visit", { page: "/deck/", from: "x.com" }]]);
    expect(run("https://mamoru.lol/", {}, "")).toEqual([["/api/visit", { page: "/", from: "" }]]);
    for (const url of ["https://mamoru.lol/ops", "https://mamoru.lol/ops/landing", "https://mamoru-lol-staging.ottodevs.workers.dev/", "http://localhost:8787/"]) expect(run(url)).toEqual([]);
    expect(run("https://mamoru.lol/", { globalPrivacyControl: true })).toEqual([]);
    expect(run("https://mamoru.lol/", { doNotTrack: "1" })).toEqual([]);
  });

  test("devices", () => {
    expect([IPHONE, MAC, "Mozilla/5.0 (iPad; CPU OS 18_0)", "Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/149 Mobile Safari", "Mozilla/5.0 (Linux; Android 16; SM-X910) Chrome/149 Safari"].map(deviceOf)).toEqual(["phone", "computer", "tablet", "phone", "tablet"]);
  });

  test("the privacy page says what it keeps", () => {
    const text = JSON.stringify(PRIVACY);
    for (const said of ["our own counter", "only adds to daily totals", "never reads or stores the address", "Global Privacy Control, it does not count you", "Cloudflare Web Analytics also counts"]) expect(text).toContain(said);
  });
});
