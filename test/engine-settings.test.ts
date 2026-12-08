import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { D1Db } from "../src/d1-infra";
import { BOUNDS, DEFAULT_SETTINGS, bridgeFromForm, bridgeStuckAfterOf, canonicalJson, maxPerWeekFromForm, pctOf, riskyChanges, settingsFromForm, validateSettings, withBridge, withMaxPerWeek, type EngineSettings } from "../src/engine-settings-model";
import { appendVersion, listVersions, maxIdOf, SettingsConflict, type NewVersion } from "../src/engine-settings-store";
import { sealSession } from "../src/ops";
import worker, { type Env } from "../src/worker";

/** The tables of migration 0011 in ottodevs/mamoru, so these tests run without that repo. */
const SCHEMA = `
CREATE TABLE engine_settings_templates (name TEXT PRIMARY KEY, settings_json TEXT NOT NULL, source TEXT NOT NULL, note TEXT, author TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE engine_settings_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, env TEXT NOT NULL CHECK (env IN ('prod','beta')), account_keys_json TEXT, template TEXT NOT NULL, settings_json TEXT NOT NULL, settings_hash TEXT NOT NULL, author TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL, rollback_of INTEGER);
INSERT INTO engine_settings_templates VALUES ('conservador-live-v2 (today)', '{"capUsdc":null,"depth":null,"guard":{"btc":{"fallBps":700,"volBps":8000},"enabled":false,"eth":{"fallBps":900,"volBps":10000}}}', 'seed', null, 'migration', '2026-10-16T00:00:00Z');
INSERT INTO engine_settings_templates VALUES ('conservador + depth 30/500/5, cap 1000', '{"capUsdc":1000,"depth":{"impactBps":30,"shareBps":500,"stablesImpactBps":5},"guard":{"btc":{"fallBps":700,"volBps":8000},"enabled":false,"eth":{"fallBps":900,"volBps":10000}}}', 'seed', null, 'migration', '2026-10-16T00:00:00Z');
`;

function memoryDb(withSchema = true): D1Db & { raw: Database } {
  const db = new Database(":memory:");
  if (withSchema) db.exec(SCHEMA);
  const stmt = (sql: string, values: unknown[] = []): any => ({
    bind: (...v: unknown[]) => stmt(sql, v),
    first: async () => (db.query(sql).get(...(values as never[])) as unknown) ?? null,
    all: async () => ({ results: db.query(sql).all(...(values as never[])), success: true }),
    run: async () => db.query(sql).run(...(values as never[])),
  });
  return { raw: db, prepare: (sql: string) => stmt(sql) };
}

/** A version written as another writer would: against the env's newest id at that moment. */
async function seed(db: D1Db, v: NewVersion): Promise<number> {
  return appendVersion(db, { ...v, expectedMaxId: await maxIdOf(db, v.env) });
}

const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36";

async function opsEnv(db: D1Db | undefined) {
  const env: Env = {
    ASSETS: { fetch: async () => new Response("asset") } as unknown as Fetcher,
    GOOGLE_CLIENT_ID: "id",
    OPS_ALLOWED_EMAILS: "ops.one@gmail.com",
    GOOGLE_CLIENT_SECRET: "secret",
    OPS_SESSION_SECRET: "k1",
    ...(db ? { MAMORU_DB: db } : {}),
  };
  const sealed = await sealSession("k1", "ops.one@gmail.com");
  return { env, cookie: `mamoru_list=${sealed}` };
}

const get = (path: string, cookie: string) => new Request(`https://mamoru.lol${path}`, { headers: { "user-agent": BROWSER_UA, cookie } });
const post = (path: string, body: URLSearchParams, cookie: string) =>
  new Request(`https://mamoru.lol${path}`, { method: "POST", headers: { "user-agent": BROWSER_UA, cookie, "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
const csrfOf = (html: string) => html.match(/name="csrf" value="([^"]+)"/)![1]!;

function formFor(s: EngineSettings, extra: Record<string, string>): URLSearchParams {
  return new URLSearchParams({
    env: "prod",
    template: "t",
    ...(s.depth ? { depth_on: "1", depth_impact_pct: pctOf(s.depth.impactBps), depth_share_pct: pctOf(s.depth.shareBps), depth_stables_pct: s.depth.stablesImpactBps === undefined ? "" : pctOf(s.depth.stablesImpactBps) } : {}),
    cap: s.capUsdc === null ? "" : String(s.capUsdc),
    ...(s.guard.enabled ? { guard_on: "1" } : {}),
    btc_fall_pct: pctOf(s.guard.btc.fallBps),
    btc_vol_pct: pctOf(s.guard.btc.volBps),
    eth_fall_pct: pctOf(s.guard.eth.fallBps),
    eth_vol_pct: pctOf(s.guard.eth.volBps),
    ...(s.minEntry ? { min_entry_on: "1", min_entry_gas: String(s.minEntry.gasMultiple) } : {}),
    reason: "test",
    ...extra,
  });
}

/** Submits the confirm screen exactly as the browser would: every hidden field it rendered. */
function confirmBodyOf(html: string): URLSearchParams {
  return new URLSearchParams([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)" \/>/g)].map((m) => [m[1]!, m[2]!.replace(/&amp;/g, "&").replace(/&quot;/g, '"')]));
}

const DEPTH: EngineSettings = { ...DEFAULT_SETTINGS, depth: { impactBps: 30, shareBps: 500, stablesImpactBps: 5 }, capUsdc: 1000 };

describe("engine settings model (copy of packages/policy/src/engine-settings.ts)", () => {
  test("bounds and defaults are pinned to the operator's", () => {
    expect(BOUNDS).toEqual({
      impactBps: { min: 1, max: 500 },
      shareBps: { min: 1, max: 5000 },
      stablesImpactBps: { min: 1, max: 500 },
      capUsdc: { min: 1, max: 1_000_000 },
      fallBps: { min: 100, max: 3000 },
      volBps: { min: 1000, max: 50_000 },
      gasMultiple: { min: 1, max: 50 },
      edgeBufferTicks: { min: 0, max: 1000 },
      minDwellSeconds: { min: 0, max: 86_400 },
      horizonSeconds: { min: 3_600, max: 604_800 },
      lvrWeightBps: { min: 0, max: 20_000 },
      maxPerWeek: { min: 1, max: 50 },
      edgeBufferBps: { min: 0, max: 10_000 },
      maxWaitSeconds: { min: 1_800, max: 604_800 },
      stuckAfterMin: { min: 20, max: 1440 },
    });
    expect(canonicalJson(DEFAULT_SETTINGS)).toBe('{"capUsdc":null,"depth":null,"guard":{"btc":{"fallBps":700,"volBps":8000},"enabled":false,"eth":{"fallBps":900,"volBps":10000}}}');
  });

  test("validation, risky lines and form parsing", () => {
    expect(validateSettings(DEPTH)).toEqual([]);
    expect(validateSettings({ ...DEFAULT_SETTINGS, capUsdc: 1000 })).toContain("capUsdc above 100 needs depth sizing");
    expect(riskyChanges(DEFAULT_SETTINGS, DEPTH)).toEqual(["cap per account rises from 100 to 1000 USDC"]);
    const f = new FormData();
    for (const [k, v] of formFor(DEPTH, {})) f.set(k, v);
    expect(settingsFromForm(f)).toEqual(DEPTH);
    f.set("cap", "12.5");
    expect(validateSettings(settingsFromForm(f)).join()).toContain("capUsdc must be a whole number");
  });

  // otto/mamoru#195: the gas multiple of the smallest entry.
  test("minEntry: off by default and left out of the JSON, round-trips through the form, lowering it is risky", () => {
    const on: EngineSettings = { ...DEPTH, minEntry: { gasMultiple: 5 } };
    expect(validateSettings(on)).toEqual([]);
    expect(validateSettings({ ...on, minEntry: { gasMultiple: 51 } })).toEqual(["minEntry.gasMultiple must be a whole number from 1 to 50"]);
    const f = new FormData();
    for (const [k, v] of formFor(on, {})) f.set(k, v);
    expect(settingsFromForm(f)).toEqual(on);
    f.delete("min_entry_on");
    expect(canonicalJson(settingsFromForm(f))).not.toContain("minEntry");
    expect(riskyChanges(on, DEPTH)).toEqual(["smaller entries go through, where gas is a larger share of what they place"]);
    expect(riskyChanges(DEPTH, on)).toEqual([]);
  });
});

describe("/ops/settings (spec 006)", () => {
  test("without the tables it says so and the operator runs the defaults", async () => {
    const { env, cookie } = await opsEnv(memoryDb(false));
    const html = await (await worker.fetch(get("/ops/engine/settings", cookie), env)).text();
    expect(html).toContain("not set up in D1 yet");
  });

  test("a wrong CSRF token never writes", async () => {
    const db = memoryDb();
    const { env, cookie } = await opsEnv(db);
    const res = await worker.fetch(post("/ops/settings/apply", formFor(DEPTH, { csrf: "wrong", confirm: "1" }), cookie), env);
    expect(res.status).toBe(403);
    expect(await listVersions(db)).toEqual([]);
  });

  test("a risky change asks again; the confirmed one is written with author and reason", async () => {
    const db = memoryDb();
    const { env, cookie } = await opsEnv(db);
    const page = await (await worker.fetch(get("/ops/engine/settings", cookie), env)).text();
    const csrf = csrfOf(page);
    const first = await (await worker.fetch(post("/ops/settings/apply", formFor(DEPTH, { csrf }), cookie), env)).text();
    expect(first).toContain("Confirm this change");
    expect(first).toContain("cap per account rises from 100 to 1000 USDC");
    expect(await listVersions(db)).toEqual([]);
    const done = await (await worker.fetch(post("/ops/settings/apply", confirmBodyOf(first), cookie), env)).text();
    expect(done).toContain("Version 1 written for prod");
    const [v] = (await listVersions(db))!;
    expect(v!.settings).toEqual(DEPTH);
    expect(v!.author).toBe("ops.one@gmail.com");
    expect(v!.reason).toBe("test");
  });

  test("out-of-bounds values are refused before anything is written", async () => {
    const db = memoryDb();
    const { env, cookie } = await opsEnv(db);
    const csrf = csrfOf(await (await worker.fetch(get("/ops/engine/settings", cookie), env)).text());
    const res = await worker.fetch(post("/ops/settings/apply", formFor({ ...DEPTH, capUsdc: 2_000_000 }, { csrf, confirm: "1" }), cookie), env);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Not applied");
    expect(await listVersions(db)).toEqual([]);
  });

  test("rollback writes a new, higher version that copies the old one; turning the guard off needs a confirm", async () => {
    const db = memoryDb();
    await seed(db, { env: "prod", accountKeys: null, template: "a", settings: DEFAULT_SETTINGS, author: "x", reason: "r" });
    await seed(db, { env: "prod", accountKeys: null, template: "b", settings: { ...DEFAULT_SETTINGS, guard: { ...DEFAULT_SETTINGS.guard, enabled: true } }, author: "x", reason: "r" });
    const { env, cookie } = await opsEnv(db);
    const csrf = csrfOf(await (await worker.fetch(get("/ops/engine/settings", cookie), env)).text());
    const ask = await (await worker.fetch(post("/ops/settings/rollback", new URLSearchParams({ csrf, id: "1", reason: "back" }), cookie), env)).text();
    expect(ask).toContain("the fall guard turns off");
    const confirmBody = new URLSearchParams([...ask.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)" \/>/g)].map((m) => [m[1]!, m[2]!.replace(/&amp;/g, "&")]));
    const done = await (await worker.fetch(post("/ops/settings/apply", confirmBody, cookie), env)).text();
    expect(done).toContain("Version 3 written for prod");
    const versions = (await listVersions(db))!;
    expect(versions.map((v) => [v.id, v.rollbackOf])).toEqual([[3, 1], [2, null], [1, null]]);
    expect(versions[0]!.settings).toEqual(DEFAULT_SETTINGS);
  });
});

describe("/ops/settings review fixes (spec 006)", () => {
  test("dropping the stables value is a risky change; an edited preset is not recorded under the preset's name", async () => {
    const db = memoryDb();
    await seed(db, { env: "prod", accountKeys: null, template: "conservador + depth 30/500/5, cap 1000", settings: DEPTH, author: "x", reason: "r" });
    const { env, cookie } = await opsEnv(db);
    const csrf = csrfOf(await (await worker.fetch(get("/ops/engine/settings", cookie), env)).text());
    const loose: EngineSettings = { ...DEPTH, depth: { impactBps: 30, shareBps: 500 } };
    const ask = await (await worker.fetch(post("/ops/settings/apply", formFor(loose, { csrf, template: "conservador + depth 30/500/5, cap 1000" }), cookie), env)).text();
    expect(ask).toContain("stables entries may move the pool price more");
    await worker.fetch(post("/ops/settings/apply", confirmBodyOf(ask), cookie), env);
    expect((await listVersions(db))![0]!.template).toBe("custom (from conservador + depth 30/500/5, cap 1000)");
  });

  test("a rollback_of that does not match the submitted settings is not recorded", async () => {
    const db = memoryDb();
    await seed(db, { env: "prod", accountKeys: null, template: "a", settings: DEFAULT_SETTINGS, author: "x", reason: "r" });
    const { env, cookie } = await opsEnv(db);
    const csrf = csrfOf(await (await worker.fetch(get("/ops/engine/settings", cookie), env)).text());
    await worker.fetch(post("/ops/settings/apply", formFor(DEPTH, { csrf, confirm: "1", rollback_of: "1" }), cookie), env);
    expect((await listVersions(db))![0]!.rollbackOf).toBeNull();
  });

  test("the version in effect is found even behind a long history of the other env", async () => {
    const db = memoryDb();
    await seed(db, { env: "prod", accountKeys: null, template: "prod-wide", settings: DEFAULT_SETTINGS, author: "x", reason: "r" });
    for (let i = 0; i < 60; i++) await seed(db, { env: "beta", accountKeys: null, template: `b${i}`, settings: DEFAULT_SETTINGS, author: "x", reason: "r" });
    const { env, cookie } = await opsEnv(db);
    const html = await (await worker.fetch(get("/ops/engine/settings", cookie), env)).text();
    expect(html).toContain("prod-wide");
  });
});

describe("/ops/settings review round 2 (spec 006)", () => {
  const KEY_A = "11111111-aaaa-4bbb-8ccc-000000000001";

  test("an edited preset keeps its lineage through the confirm screen", async () => {
    const db = memoryDb();
    const { env, cookie } = await opsEnv(db);
    const csrf = csrfOf(await (await worker.fetch(get("/ops/engine/settings", cookie), env)).text());
    const edited: EngineSettings = { ...DEPTH, capUsdc: 2000 };
    const ask = await (await worker.fetch(post("/ops/settings/apply", formFor(edited, { csrf, template: "conservador + depth 30/500/5, cap 1000" }), cookie), env)).text();
    const confirmBody = new URLSearchParams([...ask.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)" \/>/g)].map((m) => [m[1]!, m[2]!.replace(/&amp;/g, "&")]));
    await worker.fetch(post("/ops/settings/apply", confirmBody, cookie), env);
    expect((await listVersions(db))![0]!.template).toBe("custom (from conservador + depth 30/500/5, cap 1000)");
  });

  test("a rollback link is kept only for the same scope", async () => {
    const db = memoryDb();
    await seed(db, { env: "prod", accountKeys: [KEY_A], template: "c", settings: DEFAULT_SETTINGS, author: "x", reason: "r" });
    const { env, cookie } = await opsEnv(db);
    const csrf = csrfOf(await (await worker.fetch(get("/ops/engine/settings", cookie), env)).text());
    await worker.fetch(post("/ops/settings/apply", formFor(DEFAULT_SETTINGS, { csrf, confirm: "1", rollback_of: "1" }), cookie), env);
    expect((await listVersions(db))![0]!.rollbackOf).toBeNull();
    await worker.fetch(post("/ops/settings/apply", formFor(DEFAULT_SETTINGS, { csrf, confirm: "1", rollback_of: "1", canary: KEY_A.toUpperCase() }), cookie), env);
    expect((await listVersions(db))![0]!.rollbackOf).toBe(1);
  });

  test("the live canary is shown even behind a long history, and only the newest one", async () => {
    const db = memoryDb();
    await seed(db, { env: "prod", accountKeys: null, template: "wide", settings: DEFAULT_SETTINGS, author: "x", reason: "r" });
    await seed(db, { env: "prod", accountKeys: [KEY_A], template: "old-canary", settings: DEFAULT_SETTINGS, author: "x", reason: "r" });
    await seed(db, { env: "prod", accountKeys: [KEY_A], template: "live-canary", settings: DEFAULT_SETTINGS, author: "x", reason: "r" });
    for (let i = 0; i < 60; i++) await seed(db, { env: "beta", accountKeys: null, template: `b${i}`, settings: DEFAULT_SETTINGS, author: "x", reason: "r" });
    const { env, cookie } = await opsEnv(db);
    const html = await (await worker.fetch(get("/ops/engine/settings", cookie), env)).text();
    const inEffect = html.slice(html.indexOf('id="set-active"'), html.indexOf('id="set-edit"'));
    expect(inEffect).toContain("live-canary");
    expect(inEffect).not.toContain("old-canary");
  });

  test("a POST before migration 0011 answers with a notice, not a 500", async () => {
    const { env, cookie } = await opsEnv(memoryDb(false));
    const csrf = csrfOf(await (await worker.fetch(get("/ops/engine/settings", cookie), env)).text().catch(() => 'name="csrf" value="x"'));
    const res = await worker.fetch(post("/ops/settings/apply", formFor(DEPTH, { csrf, confirm: "1" }), cookie), env);
    expect(res.status).not.toBe(500);
  });
});

describe('/ops/settings confirm token (spec 006, Sol review)', () => {
  const KEY_A = '11111111-aaaa-4bbb-8ccc-000000000001'
  const KEY_B = '11111111-aaaa-4bbb-8ccc-000000000002'

  test('confirm=1 on the first POST never writes a risky change', async () => {
    const db = memoryDb()
    const { env, cookie } = await opsEnv(db)
    const csrf = csrfOf(await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text())
    const html = await (await worker.fetch(post('/ops/settings/apply', formFor(DEPTH, { csrf, confirm: '1' }), cookie), env)).text()
    expect(html).toContain('Confirm this change')
    expect(await listVersions(db)).toEqual([])
  })

  test('a token issued for one change does not confirm another, nor survives a change in what is in effect', async () => {
    const db = memoryDb()
    const { env, cookie } = await opsEnv(db)
    const csrf = csrfOf(await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text())
    const ask = await (await worker.fetch(post('/ops/settings/apply', formFor(DEPTH, { csrf }), cookie), env)).text()
    const body = confirmBodyOf(ask)
    const bigger = new URLSearchParams(body)
    bigger.set('cap', '5000')
    await worker.fetch(post('/ops/settings/apply', bigger, cookie), env)
    expect(await listVersions(db)).toEqual([])
    await seed(db, { env: 'prod', accountKeys: null, template: 'meanwhile', settings: DEFAULT_SETTINGS, author: 'y', reason: 'r' })
    const res = await (await worker.fetch(post('/ops/settings/apply', body, cookie), env)).text()
    expect(res).toContain('Confirm this change')
    expect((await listVersions(db))!.map((v) => v.template)).toEqual(['meanwhile'])
  })

  test('a canary is compared with what its accounts run now, and accounts leaving the old canary are counted', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'wide', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r' })
    await seed(db, { env: 'prod', accountKeys: [KEY_A, KEY_B], template: 'old canary', settings: DEPTH, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const csrf = csrfOf(await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text())
    // New canary on A only, with today's defaults: A turns depth sizing off (it ran the old canary), and B leaves the
    // old canary for the wide version, which turns depth sizing off for B too. Both are named; nothing is written yet.
    const ask = await (await worker.fetch(post('/ops/settings/apply', formFor(DEFAULT_SETTINGS, { csrf, canary: KEY_A }), cookie), env)).text()
    expect(ask).toContain('depth sizing turns off (canary accounts already in the current canary)')
    expect(ask).toContain('depth sizing turns off (accounts leaving the current canary)')
    expect((await listVersions(db))!.map((v) => v.template)).toEqual(['old canary', 'wide'])
    // A cap raise on an account outside every canary is compared with the wide version.
    const KEY_C = '11111111-aaaa-4bbb-8ccc-000000000003'
    const ask2 = await (await worker.fetch(post('/ops/settings/apply', formFor(DEPTH, { csrf, canary: KEY_C }), cookie), env)).text()
    expect(ask2).toContain('cap per account rises from 100 to 1000 USDC (canary accounts)')
  })
})

describe('/ops/settings writes are atomic against what was checked (spec 006, Sol round 3)', () => {
  test('the guarded insert refuses when the env moved after the check', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'a', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r' })
    const checked = await maxIdOf(db, 'prod')
    await seed(db, { env: 'prod', accountKeys: null, template: 'other writer', settings: DEFAULT_SETTINGS, author: 'y', reason: 'r' })
    await expect(appendVersion(db, { env: 'prod', accountKeys: null, template: 'late', settings: DEPTH, author: 'x', reason: 'r', expectedMaxId: checked })).rejects.toBeInstanceOf(SettingsConflict)
    expect((await listVersions(db))!.map((v) => v.template)).toEqual(['other writer', 'a'])
    // A write in the other env does not block this one.
    await seed(db, { env: 'beta', accountKeys: null, template: 'beta', settings: DEFAULT_SETTINGS, author: 'z', reason: 'r' })
    expect(await appendVersion(db, { env: 'prod', accountKeys: null, template: 'now', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r', expectedMaxId: await maxIdOf(db, 'prod') })).toBeGreaterThan(0)
  })

  test('a non-risky change raced by another writer is not written and asks for review (409)', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'cap 1000', settings: DEPTH, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const csrf = csrfOf(await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text())
    // 1000 -> 500 needs no confirm; another writer lowers it to 50 between our check and our insert.
    const orig = db.prepare.bind(db)
    let raced = false
    db.prepare = ((sql: string) => {
      if (!raced && sql.startsWith('INSERT INTO engine_settings_versions')) {
        raced = true
        db.raw.query(`INSERT INTO engine_settings_versions (env, account_keys_json, template, settings_json, settings_hash, author, reason, created_at, rollback_of) VALUES ('prod', NULL, 'cap 50', ?, 'h', 'y', 'r', '2026-10-17T00:00:00Z', NULL)`).run(JSON.stringify({ ...DEPTH, capUsdc: 50 }))
      }
      return orig(sql)
    }) as typeof db.prepare
    const res = await worker.fetch(post('/ops/settings/apply', formFor({ ...DEPTH, capUsdc: 500 }, { csrf }), cookie), env)
    expect(res.status).toBe(409)
    expect(await res.text()).toContain('changed the settings of this environment meanwhile')
    expect((await listVersions(db))!.map((v) => v.template)).toEqual(['cap 50', 'cap 1000'])
  })
})

test('two writes by the same author, same settings and millisecond to different canaries: only the first wins (Sol round 4)', async () => {
  const db = memoryDb()
  const at = new Date('2026-10-17T01:00:00.000Z')
  const expected = await maxIdOf(db, 'prod')
  const base = { env: 'prod' as const, template: 't', settings: DEPTH, author: 'same@x', reason: 'r', expectedMaxId: expected }
  const a = await appendVersion(db, { ...base, accountKeys: ['11111111-aaaa-4bbb-8ccc-00000000000a'] }, at)
  expect(a).toBe(1)
  await expect(appendVersion(db, { ...base, accountKeys: ['11111111-aaaa-4bbb-8ccc-00000000000b'] }, at)).rejects.toBeInstanceOf(SettingsConflict)
  expect((await listVersions(db))!.length).toBe(1)
})

test('a write whose outcome the database does not report is never claimed as written (Sol round 5)', async () => {
  const db = memoryDb()
  const orig = db.prepare.bind(db)
  db.prepare = ((sql: string) => {
    const st = orig(sql)
    if (!sql.startsWith('INSERT INTO engine_settings_versions')) return st
    const bindOrig = st.bind
    return { ...st, bind: (...v: unknown[]) => ({ ...bindOrig(...v), run: async () => { await bindOrig(...v).run(); return {} } }) }
  }) as typeof db.prepare
  await expect(appendVersion(db, { env: 'prod', accountKeys: null, template: 't', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r', expectedMaxId: 0 })).rejects.toThrow('did not say whether')
})

test('a successful write returns its own id from the insert, without a second read (Sol round 5)', async () => {
  const db = memoryDb()
  const id = await appendVersion(db, { env: 'beta', accountKeys: null, template: 't', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r', expectedMaxId: 0 })
  expect(id).toBe(1)
})

describe('concurrent writers: property over every interleaving (spec 006, Sol round 6)', () => {
  const KA = '11111111-aaaa-4bbb-8ccc-0000000000aa'
  const KB = '11111111-aaaa-4bbb-8ccc-0000000000bb'
  type Scope = 'wide' | 'canaryA' | 'canaryB'
  const keysOf = (s: Scope) => (s === 'wide' ? null : s === 'canaryA' ? [KA] : [KB])
  const raceAt = ['before', 'between', 'after'] as const
  const scopes: Scope[] = ['wide', 'canaryA', 'canaryB']
  const cases: { aScope: Scope; risky: boolean; bScope: Scope; when: (typeof raceAt)[number] }[] = []
  for (const aScope of scopes) for (const risky of [true, false]) for (const bScope of scopes) for (const when of raceAt) cases.push({ aScope, risky, bScope, when })

  /** What runs before version `id`: the env-wide version and the live canary, from the rows below it. */
  function stateBelow(rows: { id: number; accountKeys: string[] | null; settings: EngineSettings }[], id: number) {
    const below = rows.filter((r) => r.id < id).sort((a, b) => b.id - a.id)
    const wide = below.find((r) => r.accountKeys === null) ?? null
    const canary = below.find((r) => r.accountKeys !== null && (!wide || r.id > wide.id)) ?? null
    return { wide, canary } as never
  }

  test.each(cases)('A %o', async ({ aScope, risky, bScope, when }) => {
    const { risksOf } = await import('../src/engine-settings-confirm')
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'base', settings: DEPTH, author: 'seed', reason: 'r' })
    const bWrite = () => seed(db, { env: 'prod', accountKeys: keysOf(bScope), template: 'B', settings: { ...DEPTH, capUsdc: 50 }, author: 'b@x', reason: 'r' })
    if (when === 'before') await bWrite()
    const aSettings: EngineSettings = { ...DEPTH, capUsdc: risky ? 2000 : 500 }
    const { env, cookie } = await opsEnv(db)
    const csrf = csrfOf(await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text())
    // B lands between A's last check and A's insert: injected just before A's INSERT runs.
    if (when === 'between') {
      const orig = db.prepare.bind(db)
      let done = false
      db.prepare = ((sql: string) => {
        if (!done && sql.startsWith('INSERT INTO engine_settings_versions')) {
          done = true
          db.prepare = orig
          db.raw.query(`INSERT INTO engine_settings_versions (env, account_keys_json, template, settings_json, settings_hash, author, reason, created_at, rollback_of) VALUES ('prod', ?, 'B', ?, 'h', 'b@x', 'r', '2026-10-17T00:00:00Z', NULL)`).run(keysOf(bScope) ? JSON.stringify(keysOf(bScope)) : null, canonicalJson({ ...DEPTH, capUsdc: 50 }))
        }
        return orig(sql)
      }) as typeof db.prepare
    }
    const form = formFor(aSettings, { csrf, ...(keysOf(aScope) ? { canary: keysOf(aScope)!.join('\n') } : {}) })
    let res = await worker.fetch(post('/ops/settings/apply', form, cookie), env)
    let html = await res.text()
    let confirmedAt: number | null = null
    if (html.includes('Confirm this change')) {
      confirmedAt = (await maxIdOf(db, 'prod'))
      res = await worker.fetch(post('/ops/settings/apply', confirmBodyOf(html), cookie), env)
      html = await res.text()
    }
    if (when === 'after') await bWrite()

    const rows = (await listVersions(db, 500))!
    const mine = rows.filter((r) => r.author === 'ops.one@gmail.com')
    const written = /Version (\d+) written/.exec(html)
    // Every response reports exactly what was committed.
    if (written) {
      expect(mine.map((r) => r.id)).toEqual([Number(written[1])])
      expect(canonicalJson(mine[0]!.settings)).toBe(canonicalJson(aSettings))
    } else {
      expect(mine).toEqual([])
      expect(html).toMatch(/Not applied|Confirm this change|Unknown whether/)
    }
    // No unconfirmed risky change is ever committed: a committed row is either not risky against what ran just
    // before it, or it was confirmed against exactly that state.
    for (const r of mine) {
      const change = { env: 'prod' as const, accountKeys: r.accountKeys, template: r.template, settings: r.settings, rollbackOf: r.rollbackOf }
      const risks = risksOf(change, stateBelow(rows, r.id), DEFAULT_SETTINGS)
      if (risks.length) {
        expect(confirmedAt).not.toBeNull()
        expect(Math.max(0, ...rows.filter((x) => x.id < r.id).map((x) => x.id))).toBe(confirmedAt!)
      }
    }
  })
})

describe("settings form units (otto/mamoru-astro#22)", () => {
  const parse = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ depth_on: "1", depth_impact_pct: "0.3", depth_share_pct: "5", depth_stables_pct: "0,05", cap: "1,000", btc_fall_pct: "7", btc_vol_pct: "80", eth_fall_pct: "9", eth_vol_pct: "100", ...o })) f.set(k, v);
    return settingsFromForm(f);
  };
  test("percent and grouped USDC read back to basis points and whole USDC", () => {
    expect(parse({})).toEqual(DEPTH);
    expect(parse({ cap: "1 000 000" }).capUsdc).toBe(1_000_000);
    expect(parse({ cap: "1,00,000" }).capUsdc).toBeNaN();
    expect(parse({ depth_impact_pct: "0.333" }).depth!.impactBps).toBeNaN();
  });
  test("a page from before the percent fields is refused, never read as percent", () => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ depth_on: "1", depth_impact: "30", depth_share: "500", cap: "1000", btc_fall: "700", btc_vol: "8000", eth_fall: "900", eth_vol: "10000" })) f.set(k, v);
    expect(validateSettings(settingsFromForm(f)).length).toBeGreaterThan(0);
  });
  test("smallest entry needs its switch on", () => {
    expect(parse({ min_entry_gas: "5" }).minEntry).toBeUndefined();
    expect(parse({ min_entry_on: "1", min_entry_gas: "5" }).minEntry).toEqual({ gasMultiple: 5 });
  });
});

describe('/ops never drops settings it has no field for (otto/mamoru#218)', () => {
  const LAZY = { mode: 'lazy', edgeBufferTicks: 100, minDwellSeconds: 1800, horizonSeconds: 86_400, lvrWeightBps: 10_000 }
  const WITH_LAZY = { ...DEFAULT_SETTINGS, capUsdc: 1000, depth: { impactBps: 30, shareBps: 500 }, rerange: LAZY } as unknown as EngineSettings
  const stored = async (db: D1Db) => (await listVersions(db))!.find((v) => v.env === 'prod')!.settings as unknown as Record<string, unknown>

  test('a form write keeps the lazy re-range of the version in effect', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'lazy', settings: WITH_LAZY, author: 'x', reason: 'r' })
    // The form has no rerange field: its settings come without the key.
    await seed(db, { env: 'prod', accountKeys: null, template: 'custom', settings: { ...DEFAULT_SETTINGS, capUsdc: 900, depth: { impactBps: 30, shareBps: 500 } }, author: 'x', reason: 'cap' })
    const s = await stored(db)
    expect(s.capUsdc).toBe(900)
    expect(s.rerange).toEqual(LAZY)
  })

  test('a canary edit keeps what its accounts run: the canary in effect when they are all in it, else env-wide', async () => {
    const db = memoryDb()
    const A = '11111111-aaaa-4bbb-8ccc-00000000000a'
    const B = '11111111-aaaa-4bbb-8ccc-00000000000b'
    const EAGER2 = { mode: 'eager', maxPerWeek: 2 }
    await seed(db, { env: 'prod', accountKeys: null, template: 'wide lazy', settings: WITH_LAZY, author: 'x', reason: 'r' })
    await seed(db, { env: 'prod', accountKeys: [A], template: 'canary eager', settings: { ...DEFAULT_SETTINGS, rerange: EAGER2 } as unknown as EngineSettings, author: 'x', reason: 'r' })
    await seed(db, { env: 'prod', accountKeys: [A], template: 'canary edit', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r' })
    const newest = async () => (await listVersions(db))![0].settings as unknown as Record<string, unknown>
    expect((await newest()).rerange).toEqual(EAGER2)
    // A and B run different hidden settings (canary eager vs env-wide lazy): one version cannot keep both.
    await expect(seed(db, { env: 'prod', accountKeys: [A, B], template: 'wider canary', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r' })).rejects.toThrow('different re-range')
    // Accounts outside the canary keep the env-wide setting.
    await seed(db, { env: 'prod', accountKeys: [B], template: 'other canary', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r' })
    expect((await newest()).rerange).toEqual(LAZY)
  })

  test('only the same env is a source, and a rollback writes its target as is', async () => {
    const db = memoryDb()
    const plain = await seed(db, { env: 'prod', accountKeys: null, template: 'plain', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r' })
    await seed(db, { env: 'beta', accountKeys: null, template: 'lazy beta', settings: WITH_LAZY, author: 'x', reason: 'r' })
    await seed(db, { env: 'prod', accountKeys: null, template: 'form', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r' })
    expect((await stored(db)).rerange).toBeUndefined()
    await seed(db, { env: 'prod', accountKeys: null, template: 'lazy', settings: WITH_LAZY, author: 'x', reason: 'r' })
    await seed(db, { env: 'prod', accountKeys: null, template: 'plain', settings: DEFAULT_SETTINGS, author: 'x', reason: 'back', rollbackOf: plain })
    expect((await stored(db)).rerange).toBeUndefined()
  })
})

describe('re-ranges per week from /ops (otto/mamoru-astro#45, D13)', () => {
  const LAZY = { mode: 'lazy', edgeBufferTicks: 100, minDwellSeconds: 1800, horizonSeconds: 86_400, lvrWeightBps: 10_000 }
  const WITH_LAZY = { ...DEFAULT_SETTINGS, rerange: LAZY } as unknown as EngineSettings
  const newest = async (db: D1Db) => (await listVersions(db))![0]!.settings as unknown as Record<string, unknown>
  const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f }

  test('the form field: absent on an old page, off, a number, a typo', () => {
    expect(maxPerWeekFromForm(form({}))).toBeUndefined()
    expect(maxPerWeekFromForm(form({ rerange_field: '1' }))).toBeNull()
    expect(maxPerWeekFromForm(form({ rerange_field: '1', rerange_cap_on: '1', rerange_max_week: '2' }))).toBe(2)
    expect(maxPerWeekFromForm(form({ rerange_field: '1', rerange_cap_on: '1', rerange_max_week: '2.5' }))).toBeNaN()
    expect(maxPerWeekFromForm(form({ rerange_field: '1', rerange_cap_on: '1', rerange_max_week: '' }))).toBeNaN()
  })

  test('the cap goes into what runs: lazy parameters kept, eager default when none, off removes only the cap', () => {
    expect(withMaxPerWeek(DEFAULT_SETTINGS, 2, LAZY as EngineSettings['rerange']).rerange).toEqual({ ...LAZY, maxPerWeek: 2 })
    expect(withMaxPerWeek(DEFAULT_SETTINGS, 2, undefined).rerange).toEqual({ mode: 'eager', maxPerWeek: 2 })
    expect(withMaxPerWeek(DEFAULT_SETTINGS, null, { ...LAZY, maxPerWeek: 2 } as EngineSettings['rerange']).rerange).toEqual(LAZY)
    expect('rerange' in withMaxPerWeek(DEFAULT_SETTINGS, null, undefined)).toBe(false)
    expect(withMaxPerWeek(DEFAULT_SETTINGS, undefined, LAZY as EngineSettings['rerange'])).toBe(DEFAULT_SETTINGS)
  })

  test('bounds as the operator (1 to 50), and raising or removing it is risky; adding or lowering it is not', () => {
    expect(BOUNDS.maxPerWeek).toEqual({ min: 1, max: 50 })
    for (const n of [0, 51, 2.5, Number.NaN]) expect(validateSettings({ ...DEFAULT_SETTINGS, rerange: { mode: 'eager', maxPerWeek: n } })).toContain('rerange.maxPerWeek must be a whole number from 1 to 50')
    expect(validateSettings({ ...DEFAULT_SETTINGS, rerange: { mode: 'eager', maxPerWeek: 2 } })).toEqual([])
    const at = (n?: number): EngineSettings => ({ ...DEFAULT_SETTINGS, rerange: n === undefined ? { mode: 'eager' } : { mode: 'eager', maxPerWeek: n } })
    expect(riskyChanges(at(), at(2))).toEqual([])
    expect(riskyChanges(at(3), at(2))).toEqual([])
    expect(riskyChanges(at(2), at(4))).toEqual(['more re-ranges per week are allowed'])
    expect(riskyChanges(at(2), at())).toEqual(['more re-ranges per week are allowed'])
    // As the operator: a set without the cap removes it (the worker fills what the form does not carry first).
    expect(riskyChanges(at(2), DEFAULT_SETTINGS)).toEqual(['more re-ranges per week are allowed'])
    // Validation as the operator's: mode, lazy numbers, unknown keys, bridgeOut.
    expect(validateSettings({ ...DEFAULT_SETTINGS, rerange: { mode: 'lazy' } })).toContain('rerange.edgeBufferTicks must be a whole number from 0 to 1000')
    expect(validateSettings({ ...DEFAULT_SETTINGS, rerange: { mode: 'fast', maxPerWeek: 2 } })).toContain("rerange.mode must be 'eager' or 'lazy'")
    expect(validateSettings({ ...DEFAULT_SETTINGS, rerange: { mode: 'eager', foo: 1 } })).toContain('unknown rerange setting foo')
    expect(validateSettings({ ...DEFAULT_SETTINGS, rerange: { ...LAZY, maxWaitSeconds: 1800, minDwellSeconds: 3600 } })).toContain('rerange.maxWaitSeconds must be at least rerange.minDwellSeconds')
    expect(validateSettings({ ...DEFAULT_SETTINGS, bridgeOut: { enabled: 'yes' } as never })).toContain('bridgeOut must be { enabled: true | false }')
    expect(validateSettings({ ...DEFAULT_SETTINGS, rerange: { ...LAZY, maxPerWeek: 2, costTest: 'veto' }, bridgeOut: { enabled: true } })).toEqual([])
  })

  test('set from the page: written into the lazy setting in effect, removed only after the confirm screen', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'lazy', settings: WITH_LAZY, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const page = await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text()
    expect(page).toContain('name="rerange_field" value="1"')
    expect(page).toContain('Now no cap')
    const csrf = csrfOf(page)
    // Adding the cap is not risky: written at once.
    const on = await (await worker.fetch(post('/ops/settings/apply', formFor(DEFAULT_SETTINGS, { csrf, rerange_field: '1', rerange_cap_on: '1', rerange_max_week: '2' }), cookie), env)).text()
    expect(on).not.toContain('Confirm this change')
    expect((await newest(db)).rerange).toEqual({ ...LAZY, maxPerWeek: 2 })
    expect(on).toContain('At most 2 a week per pool')
    // A page without the field (rendered before it existed) leaves it as it runs.
    await worker.fetch(post('/ops/settings/apply', formFor({ ...DEFAULT_SETTINGS, capUsdc: 90 }, { csrf }), cookie), env)
    expect((await newest(db)).capUsdc).toBe(90)
    expect((await newest(db)).rerange).toEqual({ ...LAZY, maxPerWeek: 2 })
    // Switching it off asks first, and the confirm screen carries the field through.
    const ask = await (await worker.fetch(post('/ops/settings/apply', formFor({ ...DEFAULT_SETTINGS, capUsdc: 90 }, { csrf, rerange_field: '1' }), cookie), env)).text()
    expect(ask).toContain('Confirm this change')
    expect(ask).toContain('more re-ranges per week are allowed')
    expect((await newest(db)).rerange).toEqual({ ...LAZY, maxPerWeek: 2 })
    await worker.fetch(post('/ops/settings/apply', confirmBodyOf(ask), cookie), env)
    expect((await newest(db)).rerange).toEqual(LAZY)
  })
})

describe('re-ranges per week: confirm round trip, rollbacks, canaries (PR #47 review r1)', () => {
  const LAZY = { mode: 'lazy', edgeBufferTicks: 100, minDwellSeconds: 1800, horizonSeconds: 86_400, lvrWeightBps: 10_000 }
  const newest = async (db: D1Db) => (await listVersions(db))![0]!
  const A = '11111111-aaaa-4bbb-8ccc-00000000000a'
  const B = '11111111-aaaa-4bbb-8ccc-00000000000b'
  const page = async (env: Env, cookie: string) => csrfOf(await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text())

  test('P0: confirming a risky rollback writes the target as is, re-range included', async () => {
    const db = memoryDb()
    const v1 = await seed(db, { env: 'prod', accountKeys: null, template: 'v1', settings: { ...DEFAULT_SETTINGS, capUsdc: 100 }, author: 'x', reason: 'r' })
    await seed(db, { env: 'prod', accountKeys: null, template: 'v2', settings: { ...DEFAULT_SETTINGS, capUsdc: 50, rerange: { ...LAZY, maxPerWeek: 2 } }, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const csrf = await page(env, cookie)
    const ask = await (await worker.fetch(post('/ops/settings/rollback', new URLSearchParams({ csrf, id: String(v1), reason: 'back' }), cookie), env)).text()
    expect(ask).toContain('Confirm this change')
    expect(ask).toContain('more re-ranges per week are allowed')
    await worker.fetch(post('/ops/settings/apply', confirmBodyOf(ask), cookie), env)
    const v = await newest(db)
    expect(v.rollbackOf).toBe(v1)
    expect(v.settings).toEqual({ ...DEFAULT_SETTINGS, capUsdc: 100 })
  })

  test('P1: a stale page with a risky change keeps the weekly cap through the confirm screen', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'v', settings: { ...DEPTH, capUsdc: 50, rerange: { ...LAZY, maxPerWeek: 2 } }, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const csrf = await page(env, cookie)
    // No rerange_field: a page rendered before #45. Raising the cap is risky.
    const ask = await (await worker.fetch(post('/ops/settings/apply', formFor({ ...DEPTH, capUsdc: 100 }, { csrf }), cookie), env)).text()
    expect(ask).toContain('Confirm this change')
    expect(ask).not.toContain('more re-ranges per week are allowed')
    await worker.fetch(post('/ops/settings/apply', confirmBodyOf(ask), cookie), env)
    const v = await newest(db)
    expect(v.settings.capUsdc).toBe(100)
    expect(v.settings.rerange).toEqual({ ...LAZY, maxPerWeek: 2 })
  })

  test('P1: removing a canary cap from an env-wide write is risky for the canary accounts', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'wide', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r' })
    await seed(db, { env: 'prod', accountKeys: [A], template: 'canary', settings: { ...DEFAULT_SETTINGS, rerange: { mode: 'eager', maxPerWeek: 2 } }, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const csrf = await page(env, cookie)
    const ask = await (await worker.fetch(post('/ops/settings/apply', formFor(DEFAULT_SETTINGS, { csrf, rerange_field: '1' }), cookie), env)).text()
    expect(ask).toContain('more re-ranges per week are allowed (accounts of the current canary)')
  })

  test('P1: accounts that differ only in the weekly cap (or eager vs none) can share a canary that sets it', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'wide', settings: { ...DEFAULT_SETTINGS, rerange: { ...LAZY, maxPerWeek: 2 } }, author: 'x', reason: 'r' })
    await seed(db, { env: 'prod', accountKeys: [A], template: 'canary', settings: { ...DEFAULT_SETTINGS, rerange: { ...LAZY, maxPerWeek: 4 } }, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const csrf = await page(env, cookie)
    // 3 a week is more than B runs (2): it asks first, for B only.
    const ask = await (await worker.fetch(post('/ops/settings/apply', formFor(DEFAULT_SETTINGS, { csrf, canary: `${A}\n${B}`, rerange_field: '1', rerange_cap_on: '1', rerange_max_week: '3' }), cookie), env)).text()
    expect(ask).toContain('more re-ranges per week are allowed (canary accounts)')
    expect(ask).not.toContain('already in the current canary')
    await worker.fetch(post('/ops/settings/apply', confirmBodyOf(ask), cookie), env)
    const v = await newest(db)
    expect(v.accountKeys).toEqual([A, B])
    expect(v.settings.rerange).toEqual({ ...LAZY, maxPerWeek: 3 })
    // Without the field, the same canary still refuses: the accounts run different caps and nothing says which.
    const db2 = memoryDb()
    await seed(db2, { env: 'prod', accountKeys: null, template: 'wide', settings: { ...DEFAULT_SETTINGS, rerange: { ...LAZY, maxPerWeek: 2 } }, author: 'x', reason: 'r' })
    await seed(db2, { env: 'prod', accountKeys: [A], template: 'canary', settings: { ...DEFAULT_SETTINGS, rerange: { ...LAZY, maxPerWeek: 4 } }, author: 'x', reason: 'r' })
    const o2 = await opsEnv(db2)
    const html = await (await worker.fetch(post('/ops/settings/apply', formFor(DEFAULT_SETTINGS, { csrf: await page(o2.env, o2.cookie), canary: `${A}\n${B}` }), o2.cookie), o2.env)).text()
    expect(html).toContain('different re-range')
    // A bare eager re-range is the same as none.
    const db3 = memoryDb()
    await seed(db3, { env: 'prod', accountKeys: null, template: 'wide', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r' })
    await seed(db3, { env: 'prod', accountKeys: [A], template: 'canary', settings: { ...DEFAULT_SETTINGS, rerange: { mode: 'eager' } }, author: 'x', reason: 'r' })
    await seed(db3, { env: 'prod', accountKeys: [A, B], template: 'both', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r' })
    expect((await newest(db3)).accountKeys).toEqual([A, B])
  })

  test('the confirm screen carries re-range and bridge-out as checked; a tampered copy fails the token', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'v', settings: { ...DEFAULT_SETTINGS, rerange: { ...LAZY, maxPerWeek: 2 }, bridgeOut: { enabled: true } }, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const csrf = await page(env, cookie)
    const ask = await (await worker.fetch(post('/ops/settings/apply', formFor(DEPTH, { csrf, rerange_field: '1', rerange_cap_on: '1', rerange_max_week: '2' }), cookie), env)).text()
    const body = confirmBodyOf(ask)
    expect(JSON.parse(body.get('kept_json')!)).toEqual({ bridgeOut: { enabled: true }, rerange: { ...LAZY, maxPerWeek: 2 } })
    const tampered = new URLSearchParams(body)
    tampered.set('kept_json', JSON.stringify({ rerange: { ...LAZY, maxPerWeek: 50 }, bridgeOut: { enabled: true } }))
    await worker.fetch(post('/ops/settings/apply', tampered, cookie), env)
    expect((await listVersions(db))!.length).toBe(1)
    await worker.fetch(post('/ops/settings/apply', body, cookie), env)
    const v = await newest(db)
    expect(v.settings).toEqual({ ...DEPTH, rerange: { ...LAZY, maxPerWeek: 2 }, bridgeOut: { enabled: true } })
  })
})

describe('re-ranges per week: template names (PR #47 review r2)', () => {
  const LAZY = { mode: 'lazy', edgeBufferTicks: 100, minDwellSeconds: 1800, horizonSeconds: 86_400, lvrWeightBps: 10_000 }
  const newest = async (db: D1Db) => (await listVersions(db))![0]!
  const T = 'conservador + depth 30/500/5, cap 1000'
  const TSET: EngineSettings = { ...DEFAULT_SETTINGS, capUsdc: 1000, depth: { impactBps: 30, shareBps: 500, stablesImpactBps: 5 } }

  test('a preset with only the weekly cap changed is recorded as custom (from it)', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'v', settings: { ...TSET, rerange: LAZY }, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const csrf = csrfOf(await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text())
    await worker.fetch(post('/ops/settings/apply', formFor(TSET, { csrf, template: T, rerange_field: '1', rerange_cap_on: '1', rerange_max_week: '2' }), cookie), env)
    const v = await newest(db)
    expect(v.settings.rerange).toEqual({ ...LAZY, maxPerWeek: 2 })
    expect(v.template).toBe(`custom (from ${T})`)
  })

  test('an unedited preset keeps its name, and a risky one confirms at the first click when re-range is kept', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'v', settings: { ...DEFAULT_SETTINGS, capUsdc: 100, rerange: LAZY, bridgeOut: { enabled: true } }, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const csrf = csrfOf(await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text())
    // Cap 100 -> 1000 is risky; the field says what runs (no cap).
    const ask = await (await worker.fetch(post('/ops/settings/apply', formFor(TSET, { csrf, template: T, rerange_field: '1' }), cookie), env)).text()
    expect(ask).toContain('Confirm this change')
    await worker.fetch(post('/ops/settings/apply', confirmBodyOf(ask), cookie), env)
    const v = await newest(db)
    expect(v.template).toBe(T)
    expect(v.settings).toEqual({ ...TSET, rerange: LAZY, bridgeOut: { enabled: true } })
  })
})

describe('bridge to Monad: flag stuck after (otto/mamoru-astro#48, leg B2 of otto/mamoru#245)', () => {
  const LAZY = { mode: 'lazy', edgeBufferTicks: 100, minDwellSeconds: 1800, horizonSeconds: 86_400, lvrWeightBps: 10_000 }
  const br = (sending: number, burned: number) => ({ stuckAfterMin: { sending, burned } })
  const WITH_BRIDGE = { ...DEFAULT_SETTINGS, rerange: LAZY, bridge: br(25, 40) } as unknown as EngineSettings
  const WITH_LAZY = { ...DEFAULT_SETTINGS, rerange: LAZY } as unknown as EngineSettings
  const newest = async (db: D1Db) => (await listVersions(db))![0]!.settings as unknown as Record<string, unknown>
  const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f }
  const field = (sending: string, burned: string, init = ',') => ({ bridge_field: '1', bridge_init: init, bridge_sending: sending, bridge_burned: burned })

  test('bounds as the operator (20 to 1440, whole numbers); versions that hold bridge pass; unknown keys do not', () => {
    expect(BOUNDS.stuckAfterMin).toEqual({ min: 20, max: 1440 })
    expect(validateSettings({ ...DEFAULT_SETTINGS, bridge: br(30, 45) })).toEqual([])
    expect(validateSettings({ ...DEFAULT_SETTINGS, bridge: br(20, 1440) })).toEqual([])
    for (const n of [19, 1441, 30.5, Number.NaN]) {
      expect(validateSettings({ ...DEFAULT_SETTINGS, bridge: br(n, 45) })).toContain('bridge.stuckAfterMin.sending must be a whole number from 20 to 1440')
      expect(validateSettings({ ...DEFAULT_SETTINGS, bridge: br(30, n) })).toContain('bridge.stuckAfterMin.burned must be a whole number from 20 to 1440')
    }
    const bad = (b: unknown) => validateSettings({ ...DEFAULT_SETTINGS, bridge: b } as unknown as EngineSettings)
    expect(bad({ stuckAfterMin: { sending: 30 } })).toContain('bridge.stuckAfterMin.burned must be a whole number from 20 to 1440')
    expect(bad({ stuckAfterMin: { sending: 30, burned: 45, other: 1 } })).toEqual(['bridge must be { stuckAfterMin: { sending, burned } }'])
    expect(bad({ stuckAfterMin: br(30, 45).stuckAfterMin, extra: 1 })).toEqual(['bridge must be { stuckAfterMin: { sending, burned } }'])
    expect(bad(null)).toEqual(['bridge must be { stuckAfterMin: { sending, burned } }'])
  })

  test('the deadlines in force are clamped per field, absent is 30 and 45', () => {
    expect(bridgeStuckAfterOf(DEFAULT_SETTINGS)).toEqual({ sending: 30, burned: 45 })
    expect(bridgeStuckAfterOf({ ...DEFAULT_SETTINGS, bridge: br(25, 40) })).toEqual({ sending: 25, burned: 40 })
    expect(bridgeStuckAfterOf({ ...DEFAULT_SETTINGS, bridge: br(5, 40) })).toEqual({ sending: 30, burned: 40 })
  })

  test('raising either deadline, or leaving it absent above a lower one, is risky; lowering or adding a lower one is not', () => {
    const at = (b?: ReturnType<typeof br>): EngineSettings => ({ ...DEFAULT_SETTINGS, ...(b ? { bridge: b } : {}) })
    const line = ['a stuck bridge to Monad is flagged and paged later']
    expect(riskyChanges(at(), at(br(30, 45)))).toEqual([])
    expect(riskyChanges(at(), at(br(25, 40)))).toEqual([])
    expect(riskyChanges(at(), at(br(31, 45)))).toEqual(line)
    expect(riskyChanges(at(), at(br(30, 46)))).toEqual(line)
    expect(riskyChanges(at(br(25, 40)), at(br(30, 40)))).toEqual(line)
    expect(riskyChanges(at(br(25, 40)), at())).toEqual(line)
    expect(riskyChanges(at(br(60, 90)), at())).toEqual([])
    expect(riskyChanges(at(br(25, 40)), at(br(20, 40)))).toEqual([])
  })

  test('the form field: absent on an old page, untouched, blank, numbers, a typo', () => {
    expect(bridgeFromForm(form({}))).toBeUndefined()
    expect(bridgeFromForm(form(field('', '')))).toBeUndefined()
    expect(bridgeFromForm(form(field('25', '40', '25,40')))).toBeUndefined()
    expect(bridgeFromForm(form({ ...field('25', '40'), kept_carried: '1' }))).toBeUndefined()
    expect(bridgeFromForm(form(field('', '', '25,40')))).toEqual({ sending: null, burned: null })
    expect(bridgeFromForm(form(field('60', '', ',')))).toEqual({ sending: 60, burned: null })
    expect(bridgeFromForm(form(field('3.5', 'x')))).toEqual({ sending: Number.NaN, burned: Number.NaN })
  })

  test('withBridge: never invents the key, one blank field takes the default, blank over a running key writes the default', () => {
    expect(withBridge(DEFAULT_SETTINGS, undefined, WITH_BRIDGE)).toBe(DEFAULT_SETTINGS)
    expect(withBridge(DEFAULT_SETTINGS, { sending: null, burned: null }, null)).toBe(DEFAULT_SETTINGS)
    expect(withBridge(DEFAULT_SETTINGS, { sending: null, burned: null }, WITH_LAZY)).toBe(DEFAULT_SETTINGS)
    expect(withBridge(DEFAULT_SETTINGS, { sending: 60, burned: null }, null).bridge).toEqual(br(60, 45))
    expect(withBridge(DEFAULT_SETTINGS, { sending: null, burned: null }, WITH_BRIDGE).bridge).toEqual(br(30, 45))
  })

  test('the store keeps bridge as it runs, absent included, when a form write does not carry it', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'bridge', settings: WITH_BRIDGE, author: 'x', reason: 'r' })
    await seed(db, { env: 'prod', accountKeys: null, template: 'custom', settings: { ...DEFAULT_SETTINGS, capUsdc: 90 }, author: 'x', reason: 'cap' })
    expect((await newest(db)).bridge).toEqual(br(25, 40))
    const db2 = memoryDb()
    await seed(db2, { env: 'prod', accountKeys: null, template: 'lazy', settings: WITH_LAZY, author: 'x', reason: 'r' })
    await seed(db2, { env: 'prod', accountKeys: null, template: 'custom', settings: { ...DEFAULT_SETTINGS, capUsdc: 90 }, author: 'x', reason: 'cap' })
    expect('bridge' in (await newest(db2))).toBe(false)
  })

  test('on the page: placeholders show the defaults; an edit elsewhere carries bridge as it runs; lowering needs no confirm', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'lazy', settings: WITH_LAZY, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const page = await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text()
    expect(page).toContain('Bridge to Monad: flag stuck after')
    expect(page).toContain('name="bridge_field" value="1"')
    expect(page).toContain('name="bridge_init" value=","')
    expect(page).toContain('placeholder="30 (default)"')
    expect(page).toContain('placeholder="45 (default)"')
    expect(page).toContain('Now 30 min (default)')
    const csrf = csrfOf(page)
    // Left as the page showed it (blank): a cap-only edit writes no bridge key at all.
    await worker.fetch(post('/ops/settings/apply', formFor({ ...DEFAULT_SETTINGS, capUsdc: 90 }, { csrf, ...field('', '') }), cookie), env)
    expect((await newest(db)).capUsdc).toBe(90)
    expect('bridge' in (await newest(db))).toBe(false)
    expect((await newest(db)).rerange).toEqual(LAZY)
    // An old page, with no group: also no bridge key.
    await worker.fetch(post('/ops/settings/apply', formFor({ ...DEFAULT_SETTINGS, capUsdc: 80 }, { csrf }), cookie), env)
    expect('bridge' in (await newest(db))).toBe(false)
    // Lower than the defaults: written at once, both fields (one blank takes its default).
    const low = await (await worker.fetch(post('/ops/settings/apply', formFor({ ...DEFAULT_SETTINGS, capUsdc: 80 }, { csrf, ...field('25', '') }), cookie), env)).text()
    expect(low).not.toContain('Confirm this change')
    expect((await newest(db)).bridge).toEqual(br(25, 45))
    expect((await newest(db)).rerange).toEqual(LAZY)
    expect(low).toContain('25 min sending, 45 min burned')
  })

  test('a page left open never overwrites a deadline set meanwhile; raising asks first and the confirm carries it', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'bridge', settings: WITH_BRIDGE, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const page = await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text()
    expect(page).toContain('name="bridge_init" value="25,40"')
    expect(page).toContain('value="25"')
    const csrf = csrfOf(page)
    // Someone else raises it after the page was rendered; this page's fields still hold 25 and 40 (untouched).
    await seed(db, { env: 'prod', accountKeys: null, template: 'other', settings: { ...WITH_BRIDGE, bridge: br(35, 50) } as EngineSettings, author: 'y', reason: 'later' })
    await worker.fetch(post('/ops/settings/apply', formFor({ ...DEFAULT_SETTINGS, capUsdc: 90 }, { csrf, ...field('25', '40', '25,40') }), cookie), env)
    expect((await newest(db)).capUsdc).toBe(90)
    expect((await newest(db)).bridge).toEqual(br(35, 50))
    // Raising burned from the 50 that runs: asks first, nothing written yet.
    const before = (await listVersions(db))!.length
    const ask = await (await worker.fetch(post('/ops/settings/apply', formFor({ ...DEFAULT_SETTINGS, capUsdc: 90 }, { csrf, ...field('35', '60', '35,50') }), cookie), env)).text()
    expect(ask).toContain('Confirm this change')
    expect(ask).toContain('a stuck bridge to Monad is flagged and paged later')
    expect((await listVersions(db))!.length).toBe(before)
    await worker.fetch(post('/ops/settings/apply', confirmBodyOf(ask), cookie), env)
    expect((await newest(db)).bridge).toEqual(br(35, 60))
    expect((await newest(db)).rerange).toEqual(LAZY)
    expect((await listVersions(db))![0]!.template).toContain('custom')
  })

  test('absent and raised above the default: confirm first; out of bounds is refused', async () => {
    const db = memoryDb()
    await seed(db, { env: 'prod', accountKeys: null, template: 'plain', settings: DEFAULT_SETTINGS, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const csrf = csrfOf(await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text())
    const ask = await (await worker.fetch(post('/ops/settings/apply', formFor(DEFAULT_SETTINGS, { csrf, ...field('60', '') }), cookie), env)).text()
    expect(ask).toContain('Confirm this change')
    expect('bridge' in (await newest(db))).toBe(false)
    await worker.fetch(post('/ops/settings/apply', confirmBodyOf(ask), cookie), env)
    expect((await newest(db)).bridge).toEqual(br(60, 45))
    const bad = await (await worker.fetch(post('/ops/settings/apply', formFor(DEFAULT_SETTINGS, { csrf, ...field('19', '45', '60,45') }), cookie), env)).text()
    expect(bad).toContain('bridge.stuckAfterMin.sending must be a whole number from 20 to 1440')
    expect((await newest(db)).bridge).toEqual(br(60, 45))
  })

  test('the template name is decided on the set as written: a bridge-only edit is custom, an untouched group keeps the preset name', async () => {
    const db = memoryDb()
    db.raw.exec(`INSERT INTO engine_settings_templates VALUES ('plain', '${canonicalJson(DEFAULT_SETTINGS)}', 'seed', null, 'm', '2026-10-16T00:00:00Z')`)
    await seed(db, { env: 'prod', accountKeys: null, template: 'bridge', settings: WITH_BRIDGE, author: 'x', reason: 'r' })
    const { env, cookie } = await opsEnv(db)
    const csrf = csrfOf(await (await worker.fetch(get('/ops/engine/settings', cookie), env)).text())
    // The preset says nothing about bridge: untouched, it keeps what runs and stays "plain".
    await worker.fetch(post('/ops/settings/apply', formFor(DEFAULT_SETTINGS, { csrf, template: 'plain', ...field('25', '40', '25,40') }), cookie), env)
    expect((await listVersions(db))![0]!.template).toBe('plain')
    expect((await newest(db)).bridge).toEqual(br(25, 40))
    // Editing the group makes it custom.
    await worker.fetch(post('/ops/settings/apply', formFor(DEFAULT_SETTINGS, { csrf, template: 'plain', ...field('22', '40', '25,40') }), cookie), env)
    expect((await listVersions(db))![0]!.template).toBe('custom (from plain)')
    expect((await newest(db)).bridge).toEqual(br(22, 40))
  })
})
