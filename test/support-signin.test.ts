import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { D1Db } from "../src/d1-infra";
import { credentialBytes, credentialHints, linkHash, lookupSupport, LINK_TTL_SECONDS } from "../src/support-signin";
import { sealSession } from "../src/ops";
import worker, { type Env } from "../src/worker";

// otto/mamoru-astro#58 (ottodevs/mamoru#488): the support page reads the passkey record and issues one-time links.

const KEY = "5262aa00-1111-4222-8333-444455556666";
const SHORT = "5262aa00";
const LONG_ID = Buffer.alloc(64, 7).toString("base64url");

const SCHEMA = `
CREATE TABLE accounts (account_key TEXT PRIMARY KEY, user_id TEXT NOT NULL, chain_id INTEGER NOT NULL, address TEXT NOT NULL, created_at TEXT NOT NULL, env TEXT NOT NULL DEFAULT 'prod', is_test INTEGER NOT NULL DEFAULT 0, passkey_credential_id TEXT NOT NULL, passkey_x TEXT NOT NULL, passkey_y TEXT NOT NULL, passkey_sign_count INTEGER NOT NULL DEFAULT 0, passkey_verified_at TEXT);
INSERT INTO accounts VALUES ('${KEY}', 'u1', 8453, '0xA', '2026-11-20T09:00:00Z', 'prod', 0, '${LONG_ID}', '0x1', '0x2', 0, NULL);
INSERT INTO accounts VALUES ('${SHORT}-monad', 'u1', 10143, '0xB', '2026-11-21T09:00:00Z', 'prod', 0, '${LONG_ID}', '0x1', '0x2', 0, NULL);
INSERT INTO accounts VALUES ('9b0e41aa-1111-4222-8333-444455556666', 'u2', 8453, '0xC', '2026-11-22T09:00:00Z', 'beta', 0, 'c2hvcnQtaWQtMTZieXRlcw', '0x1', '0x2', 4, '2026-11-23T09:00:00Z');
`;
const LINKS = `CREATE TABLE support_signin_links (token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64), account_key TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, CHECK (expires_at > created_at AND expires_at - created_at <= 3600));`;

function db(withLinks = true): D1Db & { raw: Database } {
  const raw = new Database(":memory:");
  raw.exec(SCHEMA + (withLinks ? LINKS : ""));
  const stmt = (sql: string, values: unknown[] = []): any => ({
    bind: (...v: unknown[]) => stmt(sql, v),
    first: async () => (raw.query(sql).get(...(values as never[])) as unknown) ?? null,
    all: async () => ({ results: raw.query(sql).all(...(values as never[])), success: true }),
  });
  return { raw, prepare: (sql: string) => stmt(sql) };
}

async function opsEnv(d: D1Db) {
  const env: Env = { ASSETS: { fetch: async () => new Response("asset") } as unknown as Fetcher, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", OPS_SESSION_SECRET: "k1", MAMORU_DB: d };
  return { env, cookie: `mamoru_list=${await sealSession("k1", "ottodevs@gmail.com")}` };
}
const get = (path: string, cookie = "") => new Request(`https://mamoru.lol${path}`, { headers: cookie ? { cookie } : {} });
const post = (path: string, body: Record<string, string>, cookie = "") =>
  new Request(`https://mamoru.lol${path}`, { method: "POST", headers: { ...(cookie ? { cookie } : {}), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() });
const csrfOf = (html: string) => html.match(/name="csrf" value="([^"]+)"/)![1]!;

describe("support sign-in: record", () => {
  test("finds the Base account by its short key and reads the passkey record", async () => {
    const l = await lookupSupport(db(), SHORT);
    expect(l.kind).toBe("one");
    if (l.kind !== "one") return;
    expect(l.diagnostic).toMatchObject({ accountKey: KEY, rpId: "app.mamoru.lol", credentialBytes: 64, signCount: 0, verifiedAt: null, links: [] });
    expect(l.diagnostic.credentialStart).toHaveLength(10);
    expect(credentialHints(l.diagnostic).join(" ")).toContain("security key that keeps no passkey on the key");
    const beta = await lookupSupport(db(), "9b0e41aa");
    expect(beta.kind === "one" && beta.diagnostic.rpId).toBe("beta.mamoru.lol");
    expect(beta.kind === "one" && credentialHints(beta.diagnostic).join(" ")).toContain("signature counter is 4");
    expect((await lookupSupport(db(), "nope")).kind).toBe("none");
    expect((await lookupSupport(db(false), SHORT)).kind === "one").toBe(true);
    expect(credentialBytes("AAAA")).toBe(3);
  });
});

describe("/ops/accounts/support", () => {
  test("no session: 404, nothing written", async () => {
    const d = db();
    const { env } = await opsEnv(d);
    expect((await worker.fetch(get(`/ops/accounts/support?key=${SHORT}`), env)).status).toBe(404);
    expect((await worker.fetch(post("/ops/accounts/support", { csrf: "x", key: KEY }), env)).status).toBe(404);
    expect(d.raw.query("SELECT COUNT(*) AS n FROM support_signin_links").get()).toEqual({ n: 0 });
  });

  test("shows the record; a wrong CSRF token or a short key writes nothing", async () => {
    const d = db();
    const { env, cookie } = await opsEnv(d);
    const page = await (await worker.fetch(get(`/ops/accounts/support?key=${SHORT}`, cookie), env)).text();
    expect(page).toContain("app.mamoru.lol");
    expect(page).toContain("64 bytes");
    expect(page).not.toContain(LONG_ID);
    expect((await worker.fetch(post("/ops/accounts/support", { csrf: "wrong", key: KEY }, cookie), env)).status).toBe(403);
    expect((await worker.fetch(post("/ops/accounts/support", { csrf: csrfOf(page), key: SHORT }, cookie), env)).status).toBe(400);
    expect(d.raw.query("SELECT COUNT(*) AS n FROM support_signin_links").get()).toEqual({ n: 0 });
  });

  test("issues a link once: only its hash is stored, 30 minutes, on the account's host", async () => {
    const d = db();
    const { env, cookie } = await opsEnv(d);
    const csrf = csrfOf(await (await worker.fetch(get(`/ops/accounts/support?key=${SHORT}`, cookie), env)).text());
    const res = await worker.fetch(post("/ops/accounts/support", { csrf, key: KEY }, cookie), env);
    expect(res.status).toBe(200);
    const html = await res.text();
    const token = html.match(/https:\/\/app\.mamoru\.lol\/support-signin#([A-Za-z0-9_-]{43})/)![1]!;
    const row = d.raw.query("SELECT * FROM support_signin_links").get() as { token_hash: string; account_key: string; created_at: number; expires_at: number; used_at: null };
    expect(row.token_hash).toBe(await linkHash(token));
    expect(row.account_key).toBe(KEY);
    expect(row.expires_at - row.created_at).toBe(LINK_TTL_SECONDS);
    expect(JSON.stringify(row)).not.toContain(token);
    // The record page lists it without the link.
    const again = await (await worker.fetch(get(`/ops/accounts/support?key=${SHORT}`, cookie), env)).text();
    expect(again).toContain("open until");
    expect(again).not.toContain(token);
  });

  test("without the table: the record shows, no form, and a post writes nothing", async () => {
    const d = db(false);
    const { env, cookie } = await opsEnv(d);
    const page = await (await worker.fetch(get(`/ops/accounts/support?key=${SHORT}`, cookie), env)).text();
    expect(page).toContain("once the support links table");
    expect(page).not.toContain("Issue a sign-in link");
    expect((await worker.fetch(post("/ops/accounts/support", { csrf: csrfOf(page), key: KEY }, cookie), env)).status).toBe(503);
  });
});
