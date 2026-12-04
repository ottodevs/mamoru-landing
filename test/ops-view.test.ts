import { describe, expect, test } from "bun:test";
import type { D1Db } from "../src/d1-infra";
import { sealSession } from "../src/ops";
import { viewLinkHash, VIEW_LINK_TTL_SECONDS } from "../src/ops-view";
import worker, { type Env } from "../src/worker";
import { A, capsDb } from "./account-caps-fixture";

// otto/mamoru#485: "View as user" from an account's drawer. Gated like every /ops route; the link is made on request,
// recorded with who asked, and shown once; only its hash is stored.

const VIEWS = `CREATE TABLE ops_views (token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64), account_key TEXT NOT NULL, viewer TEXT NOT NULL, env TEXT NOT NULL CHECK (env IN ('prod', 'beta')), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, opened_at INTEGER, CHECK (expires_at > created_at AND expires_at - created_at <= 600));`;

function viewsDb(table = true) {
  const db = capsDb();
  if (table) db.raw.exec(VIEWS);
  return db;
}

async function opsEnv(db: D1Db | undefined) {
  const env: Env = {
    ASSETS: { fetch: async () => new Response("asset") } as unknown as Fetcher,
    GOOGLE_CLIENT_ID: "id",
    GOOGLE_CLIENT_SECRET: "secret",
    OPS_SESSION_SECRET: "k1",
    ...(db ? { MAMORU_DB: db } : {}),
  };
  const sealed = await sealSession("k1", "owner3@example.com");
  return { env, cookie: `mamoru_list=${sealed}` };
}

const get = (path: string, cookie = "") => new Request(`https://mamoru.lol${path}`, { headers: cookie ? { cookie } : {} });
const post = (path: string, body: URLSearchParams, cookie = "") =>
  new Request(`https://mamoru.lol${path}`, { method: "POST", headers: { ...(cookie ? { cookie } : {}), "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
const csrfOf = (html: string) => html.match(/name="csrf" value="([^"]+)"/)![1]!;
const rows = (db: ReturnType<typeof viewsDb>) => db.raw.query("SELECT * FROM ops_views").all() as { token_hash: string; account_key: string; viewer: string; env: string; created_at: number; expires_at: number; opened_at: number | null }[];

async function signedIn(db: ReturnType<typeof viewsDb>) {
  const { env, cookie } = await opsEnv(db);
  const page = await (await worker.fetch(get("/ops/accounts", cookie), env)).text();
  return { env, cookie, page, csrf: csrfOf(page) };
}

describe("view as user", () => {
  test("the hash of a token is the one the app looks up (same vector in ottodevs/mamoru)", async () => {
    expect(await viewLinkHash("A".repeat(43))).toBe("555a74bf2e366e60c354cd1f364b67db2f3b6f44c7833df6b64cae622d3baa4f");
  });

  test("a beta account gets a link to the beta app, recorded as beta", async () => {
    const db = viewsDb();
    db.raw.exec("UPDATE accounts SET env = 'beta' WHERE account_key = '" + A + "'");
    const { env, cookie, csrf } = await signedIn(db);
    const html = await (await worker.fetch(post("/ops/accounts/view", new URLSearchParams({ csrf, key: A.slice(0, 8) }), cookie), env)).text();
    expect(html).toMatch(/href="https:\/\/beta\.mamoru\.lol\/ops-view#[A-Za-z0-9_-]{43}"/);
    expect(rows(db)[0]!.env).toBe("beta");
  });

  test("an account with no prod or beta environment gets no link", async () => {
    const db = viewsDb();
    db.raw.exec("UPDATE accounts SET env = 'dev' WHERE account_key = '" + A + "'");
    const { env, cookie, csrf } = await signedIn(db);
    const res = await worker.fetch(post("/ops/accounts/view", new URLSearchParams({ csrf, key: A.slice(0, 8) }), cookie), env);
    expect(res.status).toBe(400);
    expect(rows(db)).toHaveLength(0);
  });

  test("the Accounts drawer offers it as a form to a new tab", async () => {
    const { page } = await signedIn(viewsDb());
    expect(page).toContain('action="/ops/accounts/view" target="_blank"');
    expect(page).toContain(`name="key" value="${A.slice(0, 8)}"`);
    expect(page).toContain("View as user");
  });

  test("issues a one-time link on the account's host, records who asked, stores only the hash", async () => {
    const db = viewsDb();
    const { env, cookie, csrf } = await signedIn(db);
    const before = Math.floor(Date.now() / 1000);
    const res = await worker.fetch(post("/ops/accounts/view", new URLSearchParams({ csrf, key: A.slice(0, 8) }), cookie), env);
    expect(res.status).toBe(200);
    const html = await res.text();
    const m = html.match(/href="https:\/\/app\.mamoru\.lol\/ops-view#([A-Za-z0-9_-]{43})"/);
    expect(m).not.toBeNull();
    const [row] = rows(db);
    expect(rows(db)).toHaveLength(1);
    expect(row!.token_hash).toBe(await viewLinkHash(m![1]!));
    expect(row!.account_key).toBe(A);
    expect(row!.viewer).toBe("owner3@example.com");
    expect(row!.env).toBe("prod");
    expect(row!.opened_at).toBeNull();
    expect(row!.created_at).toBeGreaterThanOrEqual(before);
    expect(row!.expires_at - row!.created_at).toBe(VIEW_LINK_TTL_SECONDS);
    expect(JSON.stringify(rows(db))).not.toContain(m![1]!);
  });

  test("without a session nothing is written and nothing is shown", async () => {
    const db = viewsDb();
    const { env } = await opsEnv(db);
    const res = await worker.fetch(post("/ops/accounts/view", new URLSearchParams({ csrf: "x", key: A.slice(0, 8) })), env);
    expect(res.status).not.toBe(200);
    expect(await res.text()).not.toContain("ops-view#");
    expect(rows(db)).toHaveLength(0);
  });

  test("a wrong CSRF token, an unknown key or a missing table write nothing", async () => {
    const db = viewsDb();
    const { env, cookie, csrf } = await signedIn(db);
    const bad = await worker.fetch(post("/ops/accounts/view", new URLSearchParams({ csrf: "nope", key: A.slice(0, 8) }), cookie), env);
    expect(bad.status).toBe(403);
    const unknown = await worker.fetch(post("/ops/accounts/view", new URLSearchParams({ csrf, key: "deadbeef" }), cookie), env);
    expect(unknown.status).toBe(400);
    expect(rows(db)).toHaveLength(0);

    const bare = viewsDb(false);
    const s = await signedIn(bare);
    const missing = await worker.fetch(post("/ops/accounts/view", new URLSearchParams({ csrf: s.csrf, key: A.slice(0, 8) }), s.cookie), s.env);
    expect(missing.status).toBe(503);
    expect(await missing.text()).not.toContain("ops-view#");
  });
});
