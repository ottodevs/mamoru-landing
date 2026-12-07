import { describe, expect, test } from "bun:test";
import { openSession, sealSession } from "../src/ops";
import { OVERLAY_JS, OVERLAY_PATH } from "../src/preview-overlay";
import {
  parseFeedback,
  parseRect,
  parseViewport,
  previewHref,
  validAlias,
  validPath,
  validSelector,
  type FeedbackRow,
} from "../src/preview-feedback";
import { aliasOrigin, parsePreviewTarget, STAGING_PROXY_HEADER } from "../src/staging-preview";
import worker, { type Env } from "../src/worker";
import type { D1Db } from "../src/d1-infra";

/** A tiny in-memory stand-in for the one table these endpoints touch. */
function fakeDb(opts: { broken?: boolean } = {}) {
  const rows: FeedbackRow[] = [];
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) {
          args = a;
          return stmt;
        },
        async first() {
          return null;
        },
        async all() {
          if (opts.broken) throw new Error("no such table");
          if (args.length === 2) {
            return { success: true, results: rows.filter((r) => r.alias === args[0] && r.path === args[1]) };
          }
          return { success: true, results: [...rows].reverse() };
        },
        async run() {
          if (opts.broken) throw new Error("no such table");
          if (sql.startsWith("INSERT")) {
            const [id, created_at, author, alias, sha, path, selector, snippet, rect_json, viewport_json, category, body, updated_at] = args as string[];
            rows.push({ id, created_at, author, alias, sha, path, selector, snippet, rect_json, viewport_json, category, body, status: "open", ticket_ref: "", updated_at } as FeedbackRow);
            return { meta: { changes: 1 } };
          }
          const [status, ticket_ref, updated_at, id] = args as string[];
          const row = rows.find((r) => r.id === id);
          if (!row) return { meta: { changes: 0 } };
          Object.assign(row, { status, ticket_ref, updated_at });
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };
  return { db: db as unknown as D1Db, rows };
}

const GOOD = {
  alias: "staging",
  sha: "abc1234",
  path: "/open",
  selector: "main > section:nth-of-type(2) > h2",
  snippet: "  Seven   days ",
  rect: JSON.stringify({ x: 10, y: 200, w: 300, h: 40, mode: "element" }),
  viewport: JSON.stringify({ w: 1440, h: 900, dpr: 2, scrollY: 120 }),
  category: "number",
  body: "This number is wrong.",
};

function stagingFetcher(secret: string): Fetcher {
  return {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      if ((req.headers.get(STAGING_PROXY_HEADER) ?? "") !== secret) return new Response("no", { status: 403 });
      const url = new URL(req.url);
      if (url.pathname === "/_astro/site.css") return new Response(".x{}", { headers: { "content-type": "text/css" } });
      return new Response("<!doctype html><html><head><title>S</title></head><body><h1>Staged</h1></body></html>", {
        headers: { "content-type": "text/html", "x-mamoru-staging-sha": "abc1234567890def" },
      });
    },
  } as unknown as Fetcher;
}

function env(db?: D1Db): Env {
  return {
    ASSETS: { fetch: async () => new Response("a") } as unknown as Fetcher,
    GOOGLE_CLIENT_ID: "id",
    GOOGLE_CLIENT_SECRET: "secret",
    OPS_SESSION_SECRET: "k1",
    STAGING: stagingFetcher("shh"),
    STAGING_PROXY_SECRET: "shh",
    STAGING_BASE_URL: "https://mamoru-lol-staging.ottodevs.workers.dev",
    MAMORU_DB: db,
  };
}

async function login(email = "owner3@example.com") {
  const token = await sealSession("k1", email);
  const session = await openSession("k1", `mamoru_list=${token}`);
  return { cookie: `mamoru_list=${token}`, csrf: session!.csrf };
}

function post(path: string, cookie: string, fields: Record<string, string>) {
  return new Request(`https://mamoru.lol${path}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
}

describe("input validation", () => {
  test("alias", () => {
    expect(validAlias("pr-66")).toBe(true);
    expect(validAlias("staging")).toBe(true);
    for (const bad of ["", "A", "a b", "a/b", "a.b", "x".repeat(41), "../x", "a@b"]) expect(validAlias(bad)).toBe(false);
  });
  test("path and selector", () => {
    expect(validPath("/open")).toBe(true);
    expect(validPath("open")).toBe(false);
    expect(validPath("//evil.example")).toBe(false);
    expect(validPath("/a\nb")).toBe(false);
    expect(validPath("/" + "a".repeat(400))).toBe(false);
    expect(validSelector("#a > p:nth-of-type(2)")).toBe(true);
    expect(validSelector("a{x}")).toBe(false);
    expect(validSelector("a".repeat(401))).toBe(false);
  });
  test("rect and viewport are bounded", () => {
    expect(parseRect(GOOD.rect)).toEqual({ x: 10, y: 200, w: 300, h: 40, mode: "element" });
    expect(parseRect('{"x":"NaN","y":1,"w":1,"h":1}')).toBeNull();
    expect(parseRect('{"x":1,"y":1,"w":-5,"h":1}')).toBeNull();
    expect(parseRect("[1,2]")).toBeNull();
    expect(parseRect("not json")).toBeNull();
    expect(parseViewport(GOOD.viewport)?.dpr).toBe(2);
    expect(parseViewport('{"w":0,"h":1,"dpr":1,"scrollY":0}')).toBeNull();
  });
  test("a complete note parses; the snippet is collapsed and capped", () => {
    const r = parseFeedback({ ...GOOD, snippet: "x ".repeat(400) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.input.snippet.length).toBeLessThanOrEqual(200);
  });
  test("each bad field is named", () => {
    const bad = (patch: Record<string, string>) => {
      const r = parseFeedback({ ...GOOD, ...patch });
      return r.ok ? "ok" : r.error;
    };
    expect(bad({ alias: "No!" })).toBe("alias");
    expect(bad({ category: "rant" })).toBe("category");
    expect(bad({ body: "   " })).toBe("body");
    expect(bad({ body: "x".repeat(2001) })).toBe("body");
    expect(bad({ sha: "a b" })).toBe("sha");
    expect(bad({ rect: "{}" })).toBe("rect");
  });
  test("preview links", () => {
    expect(previewHref("staging", "/open")).toBe("/ops/preview/open");
    expect(previewHref("pr-66", "/")).toBe("/ops/preview/@pr-66/");
  });
});

describe("preview alias routing", () => {
  test("target parsing", () => {
    expect(parsePreviewTarget("/ops/preview")).toEqual({ alias: "staging", inner: "/" });
    expect(parsePreviewTarget("/ops/preview/open")).toEqual({ alias: "staging", inner: "/open" });
    expect(parsePreviewTarget("/ops/preview/@pr-66")).toEqual({ alias: "pr-66", inner: "/" });
    expect(parsePreviewTarget("/ops/preview/@pr-66/a/b")).toEqual({ alias: "pr-66", inner: "/a/b" });
    expect(parsePreviewTarget("/ops/preview/@Bad!/x")).toBeNull();
    expect(parsePreviewTarget("/ops/preview/@/x")).toBeNull();
  });
  test("alias origin comes from the staging host", () => {
    expect(aliasOrigin("https://mamoru-lol-staging.ottodevs.workers.dev", "pr-66")).toBe(
      "https://pr-66-mamoru-lol-staging.ottodevs.workers.dev",
    );
    expect(aliasOrigin(undefined, "pr-66")).toBeNull();
    expect(aliasOrigin("http://insecure.example", "pr-66")).toBeNull();
    expect(aliasOrigin("https://x.example", "../evil")).toBeNull();
  });
  test("an alias fetch goes to the alias origin with the staging secret and its base href", async () => {
    const seen: { url: string; secret: string | null }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      seen.push({ url: req.url, secret: req.headers.get(STAGING_PROXY_HEADER) });
      return new Response("<html><head></head><body>alias page</body></html>", { headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    try {
      const { cookie } = await login();
      const res = await worker.fetch(new Request("https://mamoru.lol/ops/preview/@pr-66/open?x=1", { headers: { cookie } }), env());
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(seen[0]).toEqual({ url: "https://pr-66-mamoru-lol-staging.ottodevs.workers.dev/open?x=1", secret: "shh" });
      expect(html).toContain('<base href="https://pr-66-mamoru-lol-staging.ottodevs.workers.dev">');
      expect(html).toContain("PREVIEW pr-66");
    } finally {
      globalThis.fetch = real;
    }
  });
  test("a malformed alias is a 404, a stranger is sent to Google", async () => {
    const { cookie } = await login();
    const bad = await worker.fetch(new Request("https://mamoru.lol/ops/preview/@Bad!/x", { headers: { cookie } }), env());
    expect(bad.status).toBe(404);
    const anon = await worker.fetch(new Request("https://mamoru.lol/ops/preview/@pr-66/x"), env());
    expect(anon.status).toBe(302);
  });
});

describe("overlay injection", () => {
  test("HTML gets the overlay script with an absolute same-origin URL and the session csrf, once", async () => {
    const { cookie, csrf } = await login();
    const res = await worker.fetch(new Request("https://mamoru.lol/ops/preview/open", { headers: { cookie } }), env());
    const html = await res.text();
    expect(html).toContain(`src="https://mamoru.lol${OVERLAY_PATH}"`);
    expect(html.split(OVERLAY_PATH).length - 1).toBe(1);
    const m = /data-cfg="([^"]*)"/.exec(html);
    const cfg = JSON.parse(m![1]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
    expect(cfg).toEqual({ csrf, alias: "staging", sha: "abc1234567890def", inner: "/open" });
  });
  test("non-HTML assets are not touched", async () => {
    const { cookie } = await login();
    const res = await worker.fetch(new Request("https://mamoru.lol/ops/preview/_astro/site.css", { headers: { cookie } }), env());
    expect(await res.text()).toBe(".x{}");
  });
  test("the staging Worker itself never serves or injects the overlay", async () => {
    const stagingEnv: Env = { ...env(), DEPLOY_CHANNEL: "staging" };
    const res = await worker.fetch(new Request("https://mamoru-lol-staging.ottodevs.workers.dev" + OVERLAY_PATH), stagingEnv);
    expect(res.status).not.toBe(200);
    expect(await res.text()).not.toContain("data-cfg");
  });
  test("the script is served only to a session, and stays free of secrets and template placeholders", async () => {
    const anon = await worker.fetch(new Request("https://mamoru.lol" + OVERLAY_PATH), env());
    expect(anon.status).not.toBe(200);
    const { cookie } = await login();
    const res = await worker.fetch(new Request("https://mamoru.lol" + OVERLAY_PATH, { headers: { cookie } }), env());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const js = await res.text();
    expect(js).toBe(OVERLAY_JS);
    expect(js).not.toMatch(/@[a-z0-9._-]+\.[a-z]|csrf":\s*"/);
    expect(() => new Function(js)).not.toThrow();
  });
});

describe("feedback API", () => {
  test("a POST without the csrf token is refused and writes nothing", async () => {
    const { db, rows } = fakeDb();
    const { cookie } = await login();
    const res = await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf: "wrong" }), env(db));
    expect(res.status).toBe(403);
    expect(rows.length).toBe(0);
    const none = await worker.fetch(post("/ops/feedback", cookie, GOOD), env(db));
    expect(none.status).toBe(403);
  });
  test("no session, or an address off the allowlist, reaches nothing", async () => {
    const { db, rows } = fakeDb();
    const anon = await worker.fetch(post("/ops/feedback", "", { ...GOOD, csrf: "x" }), env(db));
    expect(anon.status).toBe(404);
    const other = await login("someone@example.com");
    const res = await worker.fetch(post("/ops/feedback", other.cookie, { ...GOOD, csrf: other.csrf }), env(db));
    expect(res.status).toBe(404);
    expect(rows.length).toBe(0);
    const exp = await worker.fetch(new Request("https://mamoru.lol/ops/feedback/export.json", { headers: { cookie: other.cookie } }), env(db));
    expect(exp.status).toBe(404);
  });
  test("the author is the session address, whatever the client sends", async () => {
    const { db, rows } = fakeDb();
    const { cookie, csrf } = await login();
    const res = await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf, author: "mallory@example.com", status: "resolved" }), env(db));
    expect(res.status).toBe(201);
    expect(rows[0]!.author).toBe("owner3@example.com");
    expect(rows[0]!.status).toBe("open");
  });
  test("invalid input is a 400 naming the field", async () => {
    const { db, rows } = fakeDb();
    const { cookie, csrf } = await login();
    const res = await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf, body: "" }), env(db));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { field: string }).field).toBe("body");
    expect(rows.length).toBe(0);
  });
  test("list by alias and path shows the author as a local part only; export carries the full address", async () => {
    const { db } = fakeDb();
    const { cookie, csrf } = await login();
    await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf }), env(db));
    await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf, path: "/other" }), env(db));
    const list = await worker.fetch(new Request("https://mamoru.lol/ops/feedback?alias=staging&path=%2Fopen", { headers: { cookie } }), env(db));
    const body = (await list.json()) as { notes: { author: string; rect: { mode: string } }[] };
    expect(body.notes.length).toBe(1);
    expect(body.notes[0]!.author).toBe("ottodevs");
    expect(body.notes[0]!.rect.mode).toBe("element");
    const bad = await worker.fetch(new Request("https://mamoru.lol/ops/feedback?alias=NO&path=%2Fopen", { headers: { cookie } }), env(db));
    expect(bad.status).toBe(400);
    const exp = await worker.fetch(new Request("https://mamoru.lol/ops/feedback/export.json", { headers: { cookie } }), env(db));
    const all = (await exp.json()) as { notes: { author: string }[] };
    expect(all.notes.length).toBe(2);
    expect(all.notes[0]!.author).toBe("owner3@example.com");
  });
  test("status changes need csrf, a known status, and an existing note", async () => {
    const { db, rows } = fakeDb();
    const { cookie, csrf } = await login();
    await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf }), env(db));
    const id = rows[0]!.id;
    expect((await worker.fetch(post(`/ops/feedback/${id}/status`, cookie, { status: "resolved", csrf: "no" }), env(db))).status).toBe(403);
    expect((await worker.fetch(post(`/ops/feedback/${id}/status`, cookie, { status: "weird", csrf }), env(db))).status).toBe(400);
    expect((await worker.fetch(post(`/ops/feedback/${crypto.randomUUID()}/status`, cookie, { status: "resolved", csrf }), env(db))).status).toBe(404);
    const ok = await worker.fetch(post(`/ops/feedback/${id}/status`, cookie, { status: "ticketed", ticketRef: "otto/mamoru-astro#70", csrf }), env(db));
    expect(ok.status).toBe(200);
    expect(rows[0]!.status).toBe("ticketed");
    expect(rows[0]!.ticket_ref).toBe("otto/mamoru-astro#70");
  });
  test("without the binding or the table the endpoints answer 503", async () => {
    const { cookie, csrf } = await login();
    expect((await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf }), env())).status).toBe(503);
    expect((await worker.fetch(new Request("https://mamoru.lol/ops/feedback/export.json", { headers: { cookie } }), env())).status).toBe(503);
    const broken = fakeDb({ broken: true }).db;
    expect((await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf }), env(broken))).status).toBe(503);
  });
  test("the list page escapes everything it renders", async () => {
    const { db, rows } = fakeDb();
    const { cookie, csrf } = await login();
    await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf, body: "<img src=x onerror=alert(1)>", snippet: "<b>x</b>", selector: "a > b" }), env(db));
    expect(rows.length).toBe(1);
    const res = await worker.fetch(new Request("https://mamoru.lol/ops/preview-feedback", { headers: { cookie } }), env(db));
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain('href="/ops/preview/open"');
  });
});
