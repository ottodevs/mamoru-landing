import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { D1Db } from "../src/d1-infra";
import type { WaitlistKv } from "../src/list";
import { mailsSection } from "../src/ops";
import { joinSignups, NOTICE_BATCH, NOTICE_TRIES, noticeKey, noticeSignups, SIGNUPS_OPEN_LINES, type SignupRoom, signupRoom } from "../src/signups-list";
import worker, { type Env } from "../src/worker";

// otto/mamoru#667: the app's visitors who wait for sign-ups to open.

const NOW = new Date("2027-01-02T10:00:00Z");
const WEI = 200_000_000_000_000n;

function fakeKv(): WaitlistKv & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    get: async (key) => store.get(key) ?? null,
    put: async (key, value) => void store.set(key, value),
    delete: async (key) => void store.delete(key),
    list: async ({ prefix }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
  };
}

function fakeDb(): D1Db & { raw: Database } {
  const raw = new Database(":memory:");
  raw.run("CREATE TABLE ops_flag_changes (id INTEGER PRIMARY KEY, flag TEXT, enabled INTEGER, accounts TEXT)");
  raw.run("CREATE TABLE operator_metrics_latest (id INTEGER PRIMARY KEY, payload_json TEXT, generated_at TEXT)");
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...v: unknown[]) => stmt(sql, v),
    first: async () => (raw.query(sql).get(...(args as string[])) ?? null) as never,
    all: async () => ({ results: raw.query(sql).all(...(args as string[])) as never[], success: true }),
  });
  return { raw, prepare: (sql) => stmt(sql) };
}
const flag = (db: ReturnType<typeof fakeDb>, enabled: 0 | 1, accounts: string | null, name = "signups_closed") =>
  db.raw.query("INSERT INTO ops_flag_changes (flag, enabled, accounts) VALUES (?, ?, ?)").run(name, enabled, accounts);
const relayer = (db: ReturnType<typeof fakeDb>, balanceWei: unknown, at = NOW) =>
  db.raw
    .query("INSERT OR REPLACE INTO operator_metrics_latest VALUES (1, ?, ?)")
    .run(JSON.stringify({ operator: { relayer: { balanceWei } } }), at.toISOString());

const ASSETS = { fetch: async () => new Response("not found", { status: 404 }) } as unknown as Fetcher;
const post = (body: unknown, origin?: string) =>
  new Request("https://mamoru.lol/api/notify", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...(origin ? { origin } : {}) },
    body: JSON.stringify(body),
  });
const keys = (kv: { store: Map<string, string> }, prefix: string) => [...kv.store.keys()].filter((k) => k.startsWith(prefix));

let sent: { email: string; transactionalId: string; key: string | null }[];
let real: typeof fetch;
beforeEach(() => {
  sent = [];
  real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!String(url).includes("app.loops.so")) throw new Error(`unexpected fetch ${url}`);
    const body = JSON.parse(String(init?.body));
    sent.push({ email: body.email, transactionalId: body.transactionalId, key: new Headers(init?.headers).get("idempotency-key") });
    return Response.json({ success: true });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = real;
});

describe("the app's form", () => {
  test("saves on its own list, sends no welcome note, and says the same the second time", async () => {
    const kv = fakeKv();
    const env: Env = { ASSETS, WAITLIST: kv, LOOPS_API_KEY: "k", LOOPS_TRANSACTIONAL_ID: "welcome" };
    for (const email of ["Person@Example.com", "person@example.com"]) {
      const res = await worker.fetch(post({ email, list: "signups" }, "https://app.mamoru.lol"), env);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(res.headers.get("access-control-allow-origin")).toBe("https://app.mamoru.lol");
    }
    expect(keys(kv, "s:")).toHaveLength(1);
    expect(keys(kv, "e:")).toHaveLength(0);
    expect(keys(kv, "s:")[0]).not.toContain("@");
    expect(sent).toEqual([]);
  });

  test("the preflight and the answer are for the app's hosts alone", async () => {
    const env: Env = { ASSETS, WAITLIST: fakeKv() };
    const ask = (origin: string) =>
      worker.fetch(new Request("https://mamoru.lol/api/notify", { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" } }), env);
    for (const origin of ["https://app.mamoru.lol", "https://beta.mamoru.lol"]) {
      const res = await ask(origin);
      expect(res.status).toBe(204);
      expect(res.headers.get("access-control-allow-origin")).toBe(origin);
      expect(res.headers.get("access-control-allow-headers")).toBe("content-type");
      expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    }
    for (const origin of ["https://evil.example", "https://app.mamoru.lol.evil.example", "http://app.mamoru.lol", "null"]) {
      const res = await ask(origin);
      expect(res.status).toBe(405);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  test("a bad address, a bot, a flood and no list at all", async () => {
    const kv = fakeKv();
    const env: Env = { ASSETS, WAITLIST: kv };
    expect((await worker.fetch(post({ email: "nope", list: "signups" }), env)).status).toBe(400);
    expect((await worker.fetch(post({ email: "bot@example.com", list: "signups", leave_blank: "x" }), env)).status).toBe(200);
    expect(keys(kv, "s:")).toHaveLength(0);
    let last = 200;
    for (let i = 0; i < 9; i++) last = (await worker.fetch(post({ email: `p${i}@example.com`, list: "signups" }), env)).status;
    expect(last).toBe(429);
    expect((await worker.fetch(post({ email: "a@example.com", list: "signups" }), { ASSETS })).status).toBe(503);
  });

  test("the landing's own form is as it was", async () => {
    const kv = fakeKv();
    const res = await worker.fetch(post({ email: "a@example.com" }), { ASSETS, WAITLIST: kv, LOOPS_API_KEY: "k", LOOPS_TRANSACTIONAL_ID: "welcome" });
    expect(await res.json()).toEqual({ ok: true, status: "new" });
    expect(keys(kv, "e:")).toHaveLength(1);
    expect(sent).toEqual([{ email: "a@example.com", transactionalId: "welcome", key: "mamoru-welcome:a@example.com" }]);
  });
});

describe("room for new accounts", () => {
  test("two are kept back, and the rest are places", async () => {
    const db = fakeDb();
    relayer(db, (WEI * 2n - 1n).toString());
    expect(await signupRoom(db, NOW)).toEqual({ state: "short" });
    // Open in the app at this figure, and nobody else to invite.
    relayer(db, (WEI * 2n).toString());
    expect(await signupRoom(db, NOW)).toEqual({ state: "open", room: 0 });
    relayer(db, (WEI * 8n + 5n).toString());
    expect(await signupRoom(db, NOW)).toEqual({ state: "open", room: 6 });
  });

  test("closed by hand for production, by the last scope written", async () => {
    const db = fakeDb();
    relayer(db, (WEI * 9n).toString());
    flag(db, 1, "beta");
    expect((await signupRoom(db, NOW)).state).toBe("open");
    flag(db, 1, "beta, prod");
    expect((await signupRoom(db, NOW)).state).toBe("closed");
    flag(db, 0, null);
    expect((await signupRoom(db, NOW)).state).toBe("open");
    flag(db, 1, null);
    expect((await signupRoom(db, NOW)).state).toBe("closed");
    const never = fakeDb();
    relayer(never, (WEI * 9n).toString());
    flag(never, 1, null);
    expect((await signupRoom(never, NOW)).state).toBe("closed");
  });

  test("what is not known is never open", async () => {
    expect((await signupRoom(undefined, NOW)).state).toBe("unknown");
    const db = fakeDb();
    expect((await signupRoom(db, NOW)).state).toBe("unknown");
    relayer(db, (WEI * 9n).toString(), new Date(NOW.getTime() - 31 * 60_000));
    expect((await signupRoom(db, NOW)).state).toBe("unknown");
    relayer(db, 5);
    expect((await signupRoom(db, NOW)).state).toBe("unknown");
    db.raw.run("DROP TABLE ops_flag_changes");
    expect((await signupRoom(db, NOW)).state).toBe("unknown");
  });
});

describe("the notice", () => {
  const open = (room: number): SignupRoom => ({ state: "open", room });
  const join = async (kv: WaitlistKv, n: number) => {
    for (let i = 0; i < n; i++) await joinSignups(kv, `p${i}@example.com`, new Date(NOW.getTime() - (n - i) * 60_000));
  };

  test("who waited longest first, as many as there is room for, and each leaves the list", async () => {
    const kv = fakeKv();
    await join(kv, 5);
    const to: string[] = [];
    const send = async (email: string) => (to.push(email), "sent" as const);
    expect(await noticeSignups(kv, open(2), send, NOW)).toEqual({ sent: 2, failed: 0 });
    expect(to).toEqual(["p0@example.com", "p1@example.com"]);
    expect(keys(kv, "s:")).toHaveLength(3);
    await noticeSignups(kv, open(50), send, NOW);
    await noticeSignups(kv, open(50), send, NOW);
    expect(to).toHaveLength(5);
    expect(new Set(to).size).toBe(5);
  });

  test("the places are for a day: the same balance an hour later invites nobody else", async () => {
    const kv = fakeKv();
    await join(kv, 9);
    let n = 0;
    const send = async () => (n++, "sent" as const);
    const at = (h: number) => new Date(NOW.getTime() + h * 3600_000);
    await noticeSignups(kv, open(3), send, NOW);
    for (const h of [1, 2, 23]) await noticeSignups(kv, open(3), send, at(h));
    expect(n).toBe(3);
    expect(keys(kv, "sr:").join()).not.toContain("example");
    // A top-up makes room for more at once, less the ones already invited.
    await noticeSignups(kv, open(5), send, at(23.5));
    expect(n).toBe(5);
    await noticeSignups(kv, open(3), send, at(24.1));
    expect(n).toBe(6);
  });

  test("one run never writes the same key twice: KV refuses a second write within a second", async () => {
    const kv = fakeKv();
    await join(kv, 12);
    const written = new Set<string>();
    const put = kv.put;
    kv.put = async (key, value, opts) => {
      if (written.has(key)) throw new Error("KV PUT failed: 429 Too Many Requests");
      written.add(key);
      return put(key, value, opts);
    };
    expect(await noticeSignups(kv, open(10), async () => "sent", NOW)).toEqual({ sent: 10, failed: 0 });
    written.clear();
    expect((await noticeSignups(kv, open(10), async () => "sent", new Date(NOW.getTime() + 3600_000))).sent).toBe(0);
  });

  test("an address posted again after its email waits a week for another", async () => {
    const kv = fakeKv();
    let n = 0;
    const send = async () => (n++, "sent" as const);
    await joinSignups(kv, "a@example.com", NOW);
    await noticeSignups(kv, open(9), send, NOW);
    for (let h = 1; h < 30; h++) {
      const at = new Date(NOW.getTime() + h * 3600_000);
      await joinSignups(kv, "a@example.com", at);
      await noticeSignups(kv, open(9), send, at);
    }
    expect(n).toBe(1);
    expect(keys(kv, "s:")).toHaveLength(1);
    const [mark] = keys(kv, "sn:");
    expect(`${mark}${kv.store.get(mark!)}`).not.toContain("example");
    kv.store.delete(mark!); // its week ends
    await noticeSignups(kv, open(9), send, new Date(NOW.getTime() + 200 * 3600_000));
    expect(n).toBe(2);
  });

  test("a delete that fails after the email does not write twice", async () => {
    const kv = fakeKv();
    let n = 0;
    const send = async () => (n++, "sent" as const);
    await joinSignups(kv, "a@example.com", NOW);
    const real = kv.delete;
    kv.delete = async () => {
      throw new Error("kv");
    };
    await noticeSignups(kv, open(9), send, NOW).catch(() => undefined);
    kv.delete = real;
    await noticeSignups(kv, open(9), send, new Date(NOW.getTime() + 3600_000));
    expect(n).toBe(1);
    expect(keys(kv, "s:")).toHaveLength(0);
  });

  test("the key is short for the longest address, and does not carry it", async () => {
    const key = await noticeKey(`${"a".repeat(60)}@${"b".repeat(180)}.com`, NOW.toISOString());
    expect(key.length).toBeLessThanOrEqual(100);
    expect(key).not.toContain("aaaa");
  });

  test("nobody while short, closed or unknown", async () => {
    const kv = fakeKv();
    await join(kv, 2);
    for (const state of ["short", "closed", "unknown"] as const) {
      expect(await noticeSignups(kv, { state }, async () => "sent", NOW)).toEqual({ sent: 0, failed: 0 });
    }
    expect(keys(kv, "s:")).toHaveLength(2);
  });

  test("a refused email stays, waits a day, and does not hold the others", async () => {
    const kv = fakeKv();
    await join(kv, 2);
    let tries = 0;
    const send = async (email: string) => (email.startsWith("p0") ? (tries++, "failed" as const) : ("sent" as const));
    expect(await noticeSignups(kv, open(9), send, NOW)).toEqual({ sent: 1, failed: 1 });
    await noticeSignups(kv, open(9), send, new Date(NOW.getTime() + 3600_000));
    expect(tries).toBe(1);
    await noticeSignups(kv, open(9), send, new Date(NOW.getTime() + 25 * 3600_000));
    expect(tries).toBe(2);
    expect(keys(kv, "s:")).toHaveLength(1);
    await noticeSignups(kv, open(9), send, new Date(NOW.getTime() + 50 * 3600_000));
    await noticeSignups(kv, open(9), send, new Date(NOW.getTime() + 80 * 3600_000));
    expect(tries).toBe(NOTICE_TRIES);
    expect(keys(kv, "s:")).toHaveLength(0);
  });

  test("one run stops at its batch", async () => {
    const kv = fakeKv();
    await join(kv, NOTICE_BATCH + 3);
    expect((await noticeSignups(kv, open(900), async () => "sent", NOW)).sent).toBe(NOTICE_BATCH);
  });

  test("the hourly job: nothing without its template, then its own template and key", async () => {
    const kv = fakeKv();
    const db = fakeDb();
    relayer(db, (WEI * 9n).toString(), new Date());
    await joinSignups(kv, "a@example.com", NOW);
    const run = async (env: Env, cron = "0 * * * *") => {
      const jobs: Promise<unknown>[] = [];
      await worker.scheduled({ cron }, env, { waitUntil: (p) => void jobs.push(p.catch(() => undefined)) });
      await jobs.at(-1);
    };
    const env = { ASSETS, WAITLIST: kv, MAMORU_DB: db, LOOPS_API_KEY: "k", LOOPS_TRANSACTIONAL_ID: "welcome" } as unknown as Env;
    await run(env);
    expect(sent).toEqual([]);
    await run({ ...env, LOOPS_SIGNUPS_ID: "open" });
    expect(sent).toEqual([{ email: "a@example.com", transactionalId: "open", key: await noticeKey("a@example.com", NOW.toISOString()) }]);
    expect(keys(kv, "s:")).toHaveLength(0);
  });

  test("the email says that it is the only one", () => {
    expect(SIGNUPS_OPEN_LINES.join(" ")).toContain("only email");
  });
});

test("the panel shows who waits, escaped, and why nothing goes out", () => {
  const html = mailsSection({
    entries: [], truncated: false, csrf: "t", flash: "", mailReady: true,
    signups: { entries: [{ email: "evil<img>@example.com", at: NOW.toISOString(), note: "pending" }], truncated: false, room: { state: "short" }, notices: false },
  }).html;
  expect(html).toContain("Waiting for sign-ups");
  expect(html).toContain("cannot pay for new accounts");
  expect(html).toContain("no template in Loops yet");
  expect(html).toContain('name="list" value="signups"');
  expect(html).not.toContain("<img>");
});
