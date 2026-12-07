import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSession, sealSession } from "../src/ops";
import { OVERLAY_JS } from "../src/preview-overlay";
import { RATE_MAX as SHELL_RATE_MAX, RATE_WINDOW_MS as SHELL_WINDOW, SHELL_PURE_JS, SHELL_JS } from "../src/preview-shell";
import {
  parseFeedback,
  parseRect,
  parseViewport,
  previewHref,
  RATE_MAX,
  validAlias,
  validPath,
  validSelector,
  type FeedbackRow,
} from "../src/preview-feedback";
import { aliasOrigin, FRAME_CSP, FRAME_PREFIX, normalizeInner, parsePreviewTarget, RESERVED_ALIASES, STAGING_PROXY_HEADER } from "../src/staging-preview";
import worker, { type Env } from "../src/worker";
import type { D1Db } from "../src/d1-infra";

/** A tiny in-memory stand-in for the one table these endpoints touch. */
function fakeDb(opts: { broken?: boolean; seed?: (author: string) => FeedbackRow[] } = {}) {
  const rows: FeedbackRow[] = opts.seed ? opts.seed("ops.one@gmail.com") : [];
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) {
          args = a;
          return stmt;
        },
        async first() {
          if (opts.broken) throw new Error("no such table");
          if (sql.includes("COUNT(*)")) {
            const [author, since] = args as string[];
            return { n: rows.filter((r) => r.author === author && r.created_at > since).length };
          }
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
            // Atomic, like the single SQL statement: count and insert with no await in between.
            const [id, created_at, author, alias, sha, path, selector, snippet, rect_json, viewport_json, category, body, updated_at, a2, since, max] = args as string[];
            if (rows.filter((r) => r.author === a2 && r.created_at > since).length >= Number(max)) return { meta: { changes: 0 } };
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
    OPS_ALLOWED_EMAILS: "ops.one@gmail.com",
    GOOGLE_CLIENT_SECRET: "secret",
    OPS_SESSION_SECRET: "k1",
    STAGING: stagingFetcher("shh"),
    STAGING_PROXY_SECRET: "shh",
    STAGING_BASE_URL: "https://mamoru-lol-staging.ottodevs.workers.dev",
    PREVIEWS_BASE_URL: "https://mamoru-lol-previews.ottodevs.workers.dev",
    PREVIEWS_PROXY_SECRET: "prev-secret",
    MAMORU_DB: db,
  };
}

async function login(email = "ops.one@gmail.com") {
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
    expect(parsePreviewTarget("/ops/preview-frame/@pr-66/a", FRAME_PREFIX)).toEqual({ alias: "pr-66", inner: "/a" });
    expect(parsePreviewTarget("/ops/preview/@Bad!/x")).toBeNull();
    expect(parsePreviewTarget("/ops/preview/@/x")).toBeNull();
  });
  test("reserved aliases are refused everywhere", () => {
    for (const name of ["staging", "main", "prod", "previews", "www"]) {
      expect(RESERVED_ALIASES.has(name)).toBe(true);
      expect(parsePreviewTarget(`/ops/preview/@${name}/x`)).toBeNull();
      expect(aliasOrigin("https://mamoru-lol-previews.ottodevs.workers.dev", name)).toBeNull();
    }
    expect(validAlias("staging")).toBe(true); // a note on the plain preview
    expect(validAlias("main")).toBe(false);
    expect(validAlias("www")).toBe(false);
  });
  test("the preview script refuses reserved aliases", async () => {
    const proc = Bun.spawnSync(["bash", "scripts/preview-alias.sh", "previews", "main"], { stderr: "pipe" });
    expect(proc.exitCode).toBe(2);
    expect(proc.stderr.toString()).toContain("reserved");
    const bad = Bun.spawnSync(["bash", "scripts/preview-alias.sh", "Bad_Name", "main"], { stderr: "pipe" });
    expect(bad.exitCode).toBe(2);
  });
  test("alias origin comes from the previews host", () => {
    expect(aliasOrigin("https://mamoru-lol-previews.ottodevs.workers.dev", "pr-66")).toBe(
      "https://pr-66-mamoru-lol-previews.ottodevs.workers.dev",
    );
    expect(aliasOrigin(undefined, "pr-66")).toBeNull();
    expect(aliasOrigin("http://insecure.example", "pr-66")).toBeNull();
    expect(aliasOrigin("https://x.example", "../evil")).toBeNull();
  });
  test("inner paths are normalised to one leading slash and cannot name another host", () => {
    expect(normalizeInner("//evil.com/x")).toBe("/evil.com/x");
    expect(normalizeInner("///a//b")).toBe("/a/b");
    expect(normalizeInner("/\\evil.com")).toBeNull();
    expect(normalizeInner("/a\nb")).toBeNull();
    expect(parsePreviewTarget("/ops/preview/@a//evil.com/x")).toEqual({ alias: "a", inner: "/evil.com/x" });
  });

  async function frameFetchUrls(path: string): Promise<string[]> {
    const seen: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Request(input, init).url);
      return new Response("<html><head></head><body>x</body></html>", { headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const staging = stagingFetcher("shh");
    const inner = staging.fetch.bind(staging);
    try {
      const { cookie } = await login();
      const e = env();
      e.STAGING = { fetch: async (u: RequestInfo | URL, i?: RequestInit) => { seen.push(String(u)); return inner(u, i); } } as unknown as Fetcher;
      await worker.fetch(new Request(`https://mamoru.lol${path}`, { headers: { cookie } }), e);
    } finally {
      globalThis.fetch = real;
    }
    return seen;
  }
  test("hostile paths resolve to the alias host only", async () => {
    for (const path of ["/ops/preview-frame/@a//evil.com/x", "/ops/preview-frame/@a/%2F%2Fevil.com/x", "/ops/preview-frame/@a///evil.com"]) {
      const seen = await frameFetchUrls(path);
      expect(seen.length).toBe(1);
      expect(new URL(seen[0]!).host).toBe("a-mamoru-lol-previews.ottodevs.workers.dev");
    }
  });
  test("hostile paths on the plain staging channel stay on the staging origin; an encoded backslash cannot change the host", async () => {
    for (const path of ["/ops/preview-frame//evil.com/x", "/ops/preview-frame///evil.com"]) {
      const seen = await frameFetchUrls(path);
      expect(seen.length).toBe(1);
      expect(new URL(seen[0]!).host).toBe("staging.internal");
    }
    const seen = await frameFetchUrls("/ops/preview-frame/%5Cevil.com");
    expect(new URL(seen[0]!).host).toBe("staging.internal");
  });
  test("an alias fetch goes to the previews origin with the previews secret (never the staging one)", async () => {
    const seen: { url: string; secret: string | null; redirect: string }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      seen.push({ url: req.url, secret: req.headers.get(STAGING_PROXY_HEADER), redirect: req.redirect });
      return new Response("<html><head></head><body>alias page</body></html>", { headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    try {
      const { cookie } = await login();
      const res = await worker.fetch(new Request("https://mamoru.lol/ops/preview-frame/@pr-66/open?x=1", { headers: { cookie } }), env());
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(seen[0]).toEqual({ url: "https://pr-66-mamoru-lol-previews.ottodevs.workers.dev/open?x=1", secret: "prev-secret", redirect: "manual" });
      expect(html).toContain('<base href="https://pr-66-mamoru-lol-previews.ottodevs.workers.dev">');
    } finally {
      globalThis.fetch = real;
    }
  });
  test("without the previews secret or base an alias is 503, never the staging secret", async () => {
    const { cookie } = await login();
    const e = env();
    delete e.PREVIEWS_PROXY_SECRET;
    const res = await worker.fetch(new Request("https://mamoru.lol/ops/preview-frame/@pr-66/", { headers: { cookie } }), e);
    expect(res.status).toBe(503);
  });
  test("a malformed alias is a 404, a stranger gets nothing from the frame and Google from the shell", async () => {
    const { cookie } = await login();
    const bad = await worker.fetch(new Request("https://mamoru.lol/ops/preview-frame/@Bad!/x", { headers: { cookie } }), env());
    expect(bad.status).toBe(404);
    const badShell = await worker.fetch(new Request("https://mamoru.lol/ops/preview/@main/x", { headers: { cookie } }), env());
    expect(badShell.status).toBe(404);
    const anonShell = await worker.fetch(new Request("https://mamoru.lol/ops/preview/@pr-66/x"), env());
    expect(anonShell.status).toBe(302);
    const anonFrame = await worker.fetch(new Request("https://mamoru.lol/ops/preview-frame/@pr-66/x"), env());
    expect(anonFrame.status).toBe(404);
  });
});

describe("redirects are never followed", () => {
  async function viaRedirect(location: string, alias = "") {
    const calls: { url: string; redirect: string }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      calls.push({ url: req.url, redirect: req.redirect });
      return new Response(null, { status: 302, headers: { location } });
    }) as typeof fetch;
    try {
      const { cookie } = await login();
      const e = env();
      e.STAGING = {
        fetch: async (u: RequestInfo | URL, i?: RequestInit) => {
          calls.push({ url: String(u), redirect: String((i as RequestInit).redirect) });
          return new Response(null, { status: 302, headers: { location } });
        },
      } as unknown as Fetcher;
      const path = alias ? `/ops/preview-frame/@${alias}/start` : "/ops/preview-frame/start";
      return { res: await worker.fetch(new Request(`https://mamoru.lol${path}`, { headers: { cookie } }), e), calls };
    } finally {
      globalThis.fetch = real;
    }
  }
  test("a cross-origin Location is a 502 and nothing else is fetched", async () => {
    for (const alias of ["", "pr-66"]) {
      const { res, calls } = await viaRedirect("https://evil.example/steal", alias);
      expect(res.status).toBe(502);
      expect(res.headers.get("location")).toBeNull();
      expect(calls.length).toBe(1);
      expect(calls[0]!.redirect).toBe("manual");
    }
  });
  test("a same-origin Location becomes a frame path", async () => {
    const a = await viaRedirect("/open?x=1", "pr-66");
    expect(a.res.status).toBe(302);
    expect(a.res.headers.get("location")).toBe("/ops/preview-frame/@pr-66/open?x=1");
    const b = await viaRedirect("https://pr-66-mamoru-lol-previews.ottodevs.workers.dev//other", "pr-66");
    expect(b.res.headers.get("location")).toBe("/ops/preview-frame/@pr-66/other");
    const c = await viaRedirect("/open");
    expect(c.res.headers.get("location")).toBe("/ops/preview-frame/open");
  });
});

describe("the sandboxed frame and the trusted shell", () => {
  test("frame HTML is sandboxed without same-origin or top navigation, and carries no CSRF", async () => {
    const { cookie, csrf } = await login();
    const res = await worker.fetch(new Request("https://mamoru.lol/ops/preview-frame/open", { headers: { cookie } }), env());
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toBe(FRAME_CSP);
    expect(csp).toContain("sandbox allow-scripts allow-forms allow-popups allow-modals");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).not.toContain("allow-top-navigation");
    const html = await res.text();
    expect(html).not.toContain(csrf);
    expect(html).not.toContain("csrf");
    const m = /<script data-cfg="([^"]*)"/.exec(html);
    const cfg = JSON.parse(m![1]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
    expect(cfg).toEqual({ alias: "staging", sha: "abc1234567890def", deployedAt: "", inner: "/open", search: "" });
    expect(html.split("data-mamoru-feedback").length - 1).toBeGreaterThan(0);
    expect(html).not.toContain("/ops/feedback/overlay.js");
  });
  test("non-HTML in the frame gets the sandbox header too", async () => {
    const { cookie } = await login();
    const res = await worker.fetch(new Request("https://mamoru.lol/ops/preview-frame/_astro/site.css", { headers: { cookie } }), env());
    expect(res.headers.get("content-security-policy")).toBe(FRAME_CSP);
  });
  test("the old gated overlay script URL is gone", async () => {
    const { cookie } = await login();
    const res = await worker.fetch(new Request("https://mamoru.lol/ops/feedback/overlay.js", { headers: { cookie } }), env());
    expect(res.status).not.toBe(200);
  });
  test("the shell holds the CSRF token, frames the sandboxed page and restricts what it may load", async () => {
    const { cookie, csrf } = await login();
    const res = await worker.fetch(new Request("https://mamoru.lol/ops/preview/@pr-66/open", { headers: { cookie } }), env());
    const html = await res.text();
    expect(html).toContain('src="/ops/preview-frame/@pr-66/open"');
    expect(html).toContain(csrf);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/script-src 'nonce-[^']+'/);
    expect(html).toContain("PREVIEW pr-66");
  });
  test("the staging Worker itself never serves the shell or the frame as a preview", async () => {
    const stagingEnv: Env = { ...env(), DEPLOY_CHANNEL: "staging" };
    const res = await worker.fetch(new Request("https://mamoru-lol-staging.ottodevs.workers.dev/ops/preview-frame/"), stagingEnv);
    expect(res.status).toBe(403);
  });
  test("the previews Worker gates on its own secret, not the staging one", async () => {
    const previews: Env = { ASSETS: env().ASSETS, DEPLOY_CHANNEL: "staging", PREVIEWS_PROXY_SECRET: "prev-secret", GIT_SHA: "x" };
    const ok = await worker.fetch(new Request("https://pr-mamoru-lol-previews.x.workers.dev/", { headers: { [STAGING_PROXY_HEADER]: "prev-secret" } }), previews);
    expect(ok.status).toBe(200);
    const wrong = await worker.fetch(new Request("https://pr-mamoru-lol-previews.x.workers.dev/", { headers: { [STAGING_PROXY_HEADER]: "shh" } }), previews);
    expect(wrong.status).toBe(403);
  });
  test("static assets from staging answer CORS for the opaque frame", async () => {
    const stagingEnv: Env = { ASSETS: env().ASSETS, DEPLOY_CHANNEL: "staging", STAGING_PROXY_SECRET: "shh" };
    const res = await worker.fetch(new Request("https://mamoru-lol-staging.ottodevs.workers.dev/fonts/a.woff2"), stagingEnv);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const doc = await worker.fetch(new Request("https://mamoru-lol-staging.ottodevs.workers.dev/", { headers: { [STAGING_PROXY_HEADER]: "shh" } }), stagingEnv);
    expect(doc.headers.get("access-control-allow-origin")).toBeNull();
  });
  test("the overlay is inline-safe, secret-free and speaks postMessage only", () => {
    expect(OVERLAY_JS).not.toContain("</script");
    expect(OVERLAY_JS).not.toMatch(/\bfetch\(/);
    expect(OVERLAY_JS).not.toMatch(/csrf/i);
    expect(OVERLAY_JS).toContain("parent.postMessage");
    expect(() => new Function(OVERLAY_JS)).not.toThrow();
    expect(() => new Function(SHELL_PURE_JS + SHELL_JS)).not.toThrow();
  });

  // The pure half of the shell script, evaluated as the browser would.
  const MFB = new Function(`${SHELL_PURE_JS}; return MFB;`)() as {
    validate(m: unknown): unknown;
    accept(ev: unknown, frame: unknown): unknown;
    allow(stamps: number[], now: number, max: number, win: number): boolean;
  };
  const note = {
    path: "/open",
    selector: "main > h1",
    snippet: "x",
    rect: { x: 1, y: 2, w: 3, h: 4, mode: "box" },
    viewport: { w: 390, h: 800, dpr: 2, scrollY: 0 },
    category: "copy",
    body: "hello",
  };
  const create = { mfb: 1, type: "create", id: "1", note };
  test("the shell accepts only messages whose source is its own iframe", () => {
    const frame = {};
    expect(MFB.accept({ source: frame, data: create }, frame)).toEqual(create);
    expect(MFB.accept({ source: {}, data: create }, frame)).toBeNull();
    expect(MFB.accept({ source: null, data: create }, frame)).toBeNull();
    expect(MFB.accept({ source: frame, data: create }, null)).toBeNull();
  });
  test("the shell drops messages with a bad schema or out-of-bounds values", () => {
    const bad = (patch: Record<string, unknown>) => MFB.validate({ ...create, note: { ...note, ...patch } });
    expect(MFB.validate({ ...create, mfb: 2 })).toBeNull();
    expect(MFB.validate({ mfb: 1, type: "evil" })).toBeNull();
    expect(MFB.validate("str")).toBeNull();
    expect(bad({ category: "rant" })).toBeNull();
    expect(bad({ body: "   " })).toBeNull();
    expect(bad({ body: "x".repeat(2001) })).toBeNull();
    expect(bad({ path: "//evil.com" })).toBeNull();
    expect(bad({ path: "/a\\b" })).toBeNull();
    expect(bad({ selector: "a{b}" })).toBeNull();
    expect(bad({ rect: { x: "1", y: 2, w: 3, h: 4 } })).toBeNull();
    expect(bad({ rect: { x: 1, y: 2, w: -3, h: 4 } })).toBeNull();
    expect(bad({ viewport: { w: 0, h: 800, dpr: 2, scrollY: 0 } })).toBeNull();
    expect(MFB.validate({ mfb: 1, type: "navigate", path: "//evil.com" })).toBeNull();
    expect(MFB.validate({ mfb: 1, type: "navigate", path: "/ok?x=1" })).not.toBeNull();
    expect(MFB.validate({ mfb: 1, type: "hello", sha: "a b", deployedAt: "", path: "/" })).toBeNull();
    expect(MFB.validate({ mfb: 1, type: "hello", sha: undefined, deployedAt: "", path: "/" })).toBeNull();
    expect(MFB.validate({ mfb: 1, type: "hello", sha: "abc", deployedAt: "2026-12-07T00:00:00Z", path: "/" })).not.toBeNull();
  });
  test("the shell caps note creation per window", () => {
    const stamps: number[] = [];
    let t = 1_000;
    for (let i = 0; i < SHELL_RATE_MAX; i++) expect(MFB.allow(stamps, t++, SHELL_RATE_MAX, SHELL_WINDOW)).toBe(true);
    expect(MFB.allow(stamps, t, SHELL_RATE_MAX, SHELL_WINDOW)).toBe(false);
    expect(MFB.allow(stamps, t + SHELL_WINDOW + 5, SHELL_RATE_MAX, SHELL_WINDOW)).toBe(true);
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
    expect(rows[0]!.author).toBe("ops.one@gmail.com");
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
    expect(body.notes[0]!.author).toBe("ops.one");
    expect(body.notes[0]!.rect.mode).toBe("element");
    const bad = await worker.fetch(new Request("https://mamoru.lol/ops/feedback?alias=NO&path=%2Fopen", { headers: { cookie } }), env(db));
    expect(bad.status).toBe(400);
    const exp = await worker.fetch(new Request("https://mamoru.lol/ops/feedback/export.json", { headers: { cookie } }), env(db));
    const all = (await exp.json()) as { notes: { author: string }[] };
    expect(all.notes.length).toBe(2);
    expect(all.notes[0]!.author).toBe("ops.one@gmail.com");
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
  test("the API caps notes per author per window", async () => {
    const { db, rows } = fakeDb();
    const { cookie, csrf } = await login();
    for (let i = 0; i < RATE_MAX; i++) {
      expect((await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf }), env(db))).status).toBe(201);
    }
    const over = await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf }), env(db));
    expect(over.status).toBe(429);
    expect(rows.length).toBe(RATE_MAX);
  });
  test("a note for a reserved alias is refused", async () => {
    const { db, rows } = fakeDb();
    const { cookie, csrf } = await login();
    const res = await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf, alias: "main" }), env(db));
    expect(res.status).toBe(400);
    expect(rows.length).toBe(0);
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

describe("shell iframe hardening", () => {
  test("the preview iframe is sandboxed without same-origin, whatever it navigates to", async () => {
    const { renderShell } = await import("../src/preview-shell");
    const html = renderShell({ alias: "v8-review", csrf: "c", rest: "/", search: "", nonce: "n" });
    const tag = /<iframe id="pv"[^>]*>/.exec(html)?.[0] ?? "";
    expect(tag).toContain('sandbox="allow-scripts allow-forms allow-popups allow-modals"');
    expect(tag).not.toContain("allow-same-origin");
  });
  test("navigate only loads same-origin paths under the frame prefix", async () => {
    const { SHELL_JS } = await import("../src/preview-shell");
    expect(SHELL_JS).toContain('target.pathname.indexOf(cfg.framePrefix + "/") !== 0');
    expect(SHELL_JS).toContain("/%2e/i.test(m.path.split(/[?#]/)[0])");
  });
});

describe("round 2 hardening", () => {
  function seedRows(n: number) {
    return (author: string) =>
      Array.from({ length: n }, (_, i) => ({
        id: crypto.randomUUID(), created_at: new Date().toISOString(), author, alias: "staging", sha: "", path: "/open", selector: "a", snippet: "",
        rect_json: "{}", viewport_json: "{}", category: "copy", body: "b" + i, status: "open", ticket_ref: "", updated_at: "",
      })) as FeedbackRow[];
  }
  test("the cap is atomic: two concurrent creates at 29 let exactly one through", async () => {
    const { db, rows } = fakeDb({ seed: seedRows(RATE_MAX - 1) });
    const { cookie, csrf } = await login();
    const [a, b] = await Promise.all([
      worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf }), env(db)),
      worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf }), env(db)),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 429]);
    expect(rows.length).toBe(RATE_MAX);
  });
  test("a write result without a change count is a failure, not a success", async () => {
    const { db } = fakeDb();
    const odd = { prepare: (sql: string) => { const st = db.prepare(sql) as unknown as { run: () => Promise<unknown> }; return Object.assign(Object.create(st), { bind: () => ({ run: async () => ({}) }) }); } } as unknown as D1Db;
    const { cookie, csrf } = await login();
    expect((await worker.fetch(post("/ops/feedback", cookie, { ...GOOD, csrf }), env(odd))).status).toBe(503);
  });

  async function frameRes(upstream: Response, path = "/ops/preview-frame/open") {
    const { cookie } = await login();
    const e = env();
    e.STAGING = { fetch: async () => upstream } as unknown as Fetcher;
    return worker.fetch(new Request(`https://mamoru.lol${path}`, { headers: { cookie } }), e);
  }
  test("upstream headers are an allowlist: Clear-Site-Data, Set-Cookie, Refresh, Link, CSP, Permissions-Policy never cross", async () => {
    const hostile = {
      "set-cookie": "a=b; Domain=mamoru.lol", "clear-site-data": '"cookies"', refresh: "0; url=https://evil.example", link: "<https://evil.example>; rel=preload",
      "content-security-policy": "default-src *", "content-security-policy-report-only": "x", "permissions-policy": "camera=*", "strict-transport-security": "max-age=0",
      "access-control-allow-origin": "*", "x-frame-options": "ALLOWALL", etag: '"e1"', "content-language": "en", vary: "accept",
    };
    const html = await frameRes(new Response("<html><head></head><body>x</body></html>", { headers: { ...hostile, "content-type": "text/html" } }));
    const asset = await frameRes(new Response(".x{}", { headers: { ...hostile, "content-type": "text/css" } }), "/ops/preview-frame/_astro/a.css");
    for (const res of [html, asset]) {
      for (const bad of ["set-cookie", "clear-site-data", "refresh", "link", "content-security-policy-report-only", "strict-transport-security", "access-control-allow-origin", "x-frame-options"]) {
        expect(res.headers.get(bad)).toBeNull();
      }
      expect(res.headers.get("content-security-policy")).toBe(FRAME_CSP);
      expect(res.headers.get("permissions-policy")).not.toBe("camera=*");
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect(res.headers.get("etag")).toBe('"e1"');
      expect(res.headers.get("content-language")).toBe("en");
    }
  });
  test("redirects resolve against the full upstream URL, keeping queries", async () => {
    const go = async (loc: string, path: string) => (await frameRes(new Response(null, { status: 302, headers: { location: loc } }), path)).headers.get("location");
    expect(await go("?x=1", "/ops/preview-frame/a/start")).toBe("/ops/preview-frame/a/start?x=1");
    expect(await go("next?y=2", "/ops/preview-frame/a/start")).toBe("/ops/preview-frame/a/next?y=2");
    expect(await go("../up", "/ops/preview-frame/a/b/start")).toBe("/ops/preview-frame/a/up");
    expect(await go("//evil.example/x", "/ops/preview-frame/start")).toBeNull(); // scheme-relative to another host: 502
    expect((await frameRes(new Response(null, { status: 302, headers: { location: "//evil.example/x" } }), "/ops/preview-frame/start")).status).toBe(502);
  });

  // The shell script run against stubs, as the browser would.
  function runShell(initial: string, alias = "staging") {
    const posts: unknown[] = [];
    const fetches: string[] = [];
    const frameWin = { postMessage: (m: unknown) => posts.push(m) };
    const frame: { contentWindow: unknown; src: string } = { contentWindow: frameWin, src: "" };
    const label = { textContent: "" };
    let handler: ((e: unknown) => void) | null = null;
    const states: string[] = [];
    const cfg = { alias, csrf: "tok", initial, framePrefix: alias === "staging" ? "/ops/preview-frame" : `/ops/preview-frame/@${alias}`, rateMax: 30, rateWindowMs: 600000 };
    const doc = {
      currentScript: { getAttribute: () => JSON.stringify(cfg) },
      getElementById: (id: string) => (id === "pv" ? frame : label),
    };
    const win = { addEventListener: (_t: string, h: (e: unknown) => void) => { handler = h; } };
    const stubFetch = async (url: string) => {
      fetches.push(String(url));
      return { ok: true, status: 200, json: async () => ({ notes: [{ id: "1", author: "someone", createdAt: "t", path: "/x", selector: "a", snippet: "s", rect: {}, viewport: {}, category: "copy", body: "b", status: "open", ticketRef: "" }] }) };
    };
    new Function("window", "document", "location", "history", "fetch", "URLSearchParams", "URL", "Date", SHELL_PURE_JS + SHELL_JS)(
      win, doc, { origin: "https://mamoru.lol" }, { replaceState: (_a: unknown, _b: unknown, u: string) => states.push(u) }, stubFetch, URLSearchParams, URL, Date,
    );
    return {
      send: (data: unknown, fromFrame = true) => handler!({ source: fromFrame ? frameWin : {}, data }),
      posts, fetches, states, frame,
    };
  }
  const tick = () => new Promise((r) => setTimeout(r, 5));

  test("list ignores the frame's path: notes are read for the page the shell knows", async () => {
    const sh = runShell("/open?a=1");
    sh.send({ mfb: 1, type: "list", path: "/other-page" });
    await tick();
    expect(sh.fetches[0]).toContain("path=" + encodeURIComponent("/open"));
    expect(sh.fetches[0]).not.toContain("other-page");
  });
  test("notes handed to the frame never carry the author", async () => {
    const sh = runShell("/open");
    sh.send({ mfb: 1, type: "list", path: "/open" });
    await tick();
    const msg = sh.posts[0] as { type: string; path: string; notes: Record<string, unknown>[] };
    expect(msg.type).toBe("notes");
    expect(msg.path).toBe("/open");
    expect(msg.notes.length).toBe(1);
    expect("author" in msg.notes[0]!).toBe(false);
    expect(JSON.stringify(msg)).not.toContain("someone");
  });
  test("a validated hello moves the known path and keeps the query in the address bar", async () => {
    const sh = runShell("/", "pr-66");
    sh.send({ mfb: 1, type: "hello", sha: "abc", deployedAt: "", path: "/open?x=1&y=2" });
    expect(sh.states).toEqual(["/ops/preview/@pr-66/open?x=1&y=2"]);
    sh.send({ mfb: 1, type: "list", path: "/ignored" });
    await tick();
    expect(sh.fetches[0]).toContain("path=" + encodeURIComponent("/open"));
  });
  test("hello and navigate with dot segments never reach the address bar or the frame", () => {
    const sh = runShell("/", "pr-66");
    for (const bad of ["/../x", "/a/../x", "/a/./x", "/%2e%2e/x", "/%2E/x", "/a/.%2e/x", "/a/%2e./x", "/a/%2f/x", "/a/%5cx"]) {
      sh.send({ mfb: 1, type: "hello", sha: "", deployedAt: "", path: bad });
      sh.send({ mfb: 1, type: "navigate", path: bad });
    }
    expect(sh.states).toEqual([]);
    expect(sh.frame.src).toBe("");
    sh.send({ mfb: 1, type: "navigate", path: "/fine/page?x=1" });
    expect(sh.frame.src).toBe("/ops/preview-frame/@pr-66/fine/page?x=1");
  });
  test("messages from another window are ignored entirely", async () => {
    const sh = runShell("/open");
    sh.send({ mfb: 1, type: "list", path: "/open" }, false);
    await tick();
    expect(sh.fetches.length).toBe(0);
  });
  test("a note is saved against the shell's page, not the frame's claimed path", async () => {
    const bodies: string[] = [];
    const sh = runShell("/open");
    void bodies;
    sh.send({ mfb: 1, type: "create", id: "1", note: { path: "/elsewhere", selector: "a", snippet: "", rect: { x: 1, y: 1, w: 1, h: 1 }, viewport: { w: 1, h: 1, dpr: 1, scrollY: 0 }, category: "copy", body: "hi" } });
    await tick();
    expect(sh.fetches.length).toBe(1); // the POST went out; the path it carries is checked below via the pure parts
    expect(SHELL_JS).toContain('p.set("path", pathOnly(current))');
  });

  test("the preview script refuses a dirty main checkout, a bad alias and a reserved one", () => {
    const dir = mkdtempSync(join(tmpdir(), "pa-"));
    try {
      const sh = (cmd: string) => Bun.spawnSync(["bash", "-c", cmd], { stderr: "pipe", stdout: "pipe" });
      sh(`mkdir -p ${dir}/scripts && cp scripts/preview-alias.sh ${dir}/scripts/ && cd ${dir} && git init -q -b main && git -c user.email=a@b -c user.name=t commit -q --allow-empty -m x && echo dirty > f`);
      const run = (args: string) => Bun.spawnSync(["bash", `${dir}/scripts/preview-alias.sh`, ...args.split(" ")], { stderr: "pipe" });
      const dirty = run("pr-1 HEAD --dry-run");
      expect(dirty.exitCode).toBe(3);
      expect(dirty.stderr.toString()).toContain("uncommitted");
      expect(run("previews HEAD --dry-run").exitCode).toBe(2);
      expect(run("Bad_Name HEAD --dry-run").exitCode).toBe(2);
      expect(run("pr-1").exitCode).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("the script builds the branch with an empty environment and uploads from main with --assets", async () => {
    const src = await Bun.file("scripts/preview-alias.sh").text();
    expect(src).toContain('--ro-bind /nix/store /nix/store --ro-bind /etc /etc');
    expect(src).toContain('jail nonet "$wt" bun run build');
    expect(src).toContain('jail net "$inst" bun install --frozen-lockfile --ignore-scripts');
    expect(src).toContain('dist/ contains symlinks');
    expect(src).toContain('--bind "$dir" "$dir" --bind "$tmp/home" "$tmp/home"');
    expect(src).toContain('-p MemoryMax=4G -p TasksMax=1024');
    expect(src).toContain('must be a regular file in the branch');
    expect(src).toContain('--assets "$out"');
    expect(src).toContain("changed during the branch build");
    expect(src).toContain("--ignore-scripts");
    expect(src).not.toContain("--assets \"$wt/dist\"");
    expect(src).toContain("--env previews");
    expect(src).not.toContain("worktree prune");
    expect(await Bun.file("wrangler.toml").text()).toMatch(/\[env\.staging\][\s\S]*?preview_urls = false/);
  });
});
