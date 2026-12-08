import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { OPEN_AT_MS, homeDocument, isOpen } from "../src/open-at";
import { OPEN_COPY } from "../src/open-copy";
import { sealSession } from "../src/ops";
import worker, { type Env } from "../src/worker";

describe("open instant", () => {
  test("flips at 2026-09-27 09:00 JST and not a millisecond before", () => {
    expect(isOpen(OPEN_AT_MS - 1)).toBe(false);
    expect(isOpen(OPEN_AT_MS)).toBe(true);
    expect(homeDocument("/", OPEN_AT_MS - 1)).toBe("teaser");
    expect(homeDocument("/index.html", OPEN_AT_MS - 1)).toBe("teaser");
    expect(homeDocument("/", OPEN_AT_MS)).toBe("site");
    expect(homeDocument("/index.html", OPEN_AT_MS)).toBe("site");
  });

  test("the deck is a plain public asset", () => {
    expect(homeDocument("/deck", OPEN_AT_MS - 1)).toBe("asset");
    expect(homeDocument("/deck/", OPEN_AT_MS)).toBe("asset");
  });

  test("the built site file is never a public path", () => {
    expect(homeDocument("/open", OPEN_AT_MS)).toBe("hidden");
    expect(homeDocument("/open/", OPEN_AT_MS - 1)).toBe("hidden");
    expect(homeDocument("/OPEN/index.html", OPEN_AT_MS)).toBe("hidden");
    expect(homeDocument("/mark-two-stones.png", OPEN_AT_MS)).toBe("asset");
  });

  test("public copy has no dash punctuation", () => {
    const blob = JSON.stringify(OPEN_COPY);
    expect(blob).not.toContain("\u2014");
    expect(blob).not.toContain("\u2013");
    expect(OPEN_COPY.hero.lede).toBe(
      "The principal keeps working. The yield becomes stablecoins.",
    );
    expect(OPEN_COPY.works.moves.map((m) => m.title)).toEqual(["Fund", "Mamoru works", "You save"]);
    expect(OPEN_COPY.spend.heading).toBe("Your yield, in dollars");
    expect(OPEN_COPY.questions.heading).toBe("FAQs");
    expect("split" in OPEN_COPY).toBe(false);
    expect("enter" in OPEN_COPY).toBe(false);
    expect("plain" in OPEN_COPY.works).toBe(false);
    expect(OPEN_COPY.onboard.screens.map((s) => s.title)).toEqual([
      "Fund Mamoru",
      "What's next?",
      "You keep control",
    ]);
    // #59: the deposit card names the token and the network, never ETH.
    expect(OPEN_COPY.onboard.screens[0].body[0]).toBe("Send USDC on Base. Any other token or network won't reach your account.");
    expect(OPEN_COPY.onboard.screens.flatMap((s) => s.body).join(" ")).not.toMatch(/\bETH\b/);
    expect(OPEN_COPY.onboard.screens[1].body[0]).toBe(
      "Yield comes back as USDC and keeps earning. Withdraw part or all of it whenever you want.",
    );
    expect(OPEN_COPY.onboard.screens[2].body).toEqual([
      "No lockups. Your passkey owns the account, and only it can take money out.",
      "Withdraw or stop at any time.",
    ]);
    expect(OPEN_COPY.onboard.screens.every((s) => s.mix === false)).toBe(true);
  });

  test("hero, FAQs and footer", () => {
    expect(`${OPEN_COPY.hero.line1} ${OPEN_COPY.hero.line2}`).toBe("SAVINGS, AUTOMATED");
    expect(OPEN_COPY.questions.items.map((i) => i.q)).not.toContain("How do I reach you?");
    expect(OPEN_COPY.footer.x).toEqual({ handle: "@entermamoru", href: "https://x.com/entermamoru" });
    expect(OPEN_COPY.works.heading).toBe("One simple loop.");
    expect(OPEN_COPY.works.scene.coin).toBe("USDC");
    expect(OPEN_COPY.allocation.heading).toEqual(["Three positions.", "One growing reserve."]);
    expect(OPEN_COPY.allocation.mix.reduce((sum, m) => sum + m.pct, 0)).toBe(100);
    expect(OPEN_COPY.allocation.mix.map((m) => `${m.pct}% ${m.name}`)).toEqual(["25% Growth", "25% Balanced", "50% Stable"]);
    expect(OPEN_COPY.allocation.body).toBe("Capital works. The yield is captured in stablecoins.");
    expect(OPEN_COPY.allocation.note).toBe("Half in stablecoins by rule");
    expect(OPEN_COPY.flow.messages.map((m) => m.lines.join(" "))).toEqual([
      "You bring the capital.",
      "Mamoru puts it all to work.",
      "Yield, captured in stablecoins.",
    ]);
    // the messages follow the 12 s loop in order and never overlap
    OPEN_COPY.flow.messages.forEach((m, i, all) => {
      expect(m.at).toBeLessThan(m.out);
      expect(m.out).toBeLessThanOrEqual(12);
      if (i > 0) expect(m.at).toBeGreaterThanOrEqual(all[i - 1].out);
    });
  });
});

function siteAssets(): Fetcher {
  return {
    fetch: async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === "/app/index.html") {
        return new Response("<!doctype html><title>Mamoru — App</title><h1>APY.</h1>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url.pathname === "/mark-two-stones.png") {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      if (url.pathname === "/open/index.html") {
        return new Response("<!doctype html><html><head></head><body><h1>APY.</h1></body></html>", {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-length": "4",
            "content-encoding": "gzip",
          },
        });
      }
      return new Response("teaser", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  } as unknown as Fetcher;
}

function opsEnv(): Env {
  return {
    ASSETS: siteAssets(),
    GOOGLE_CLIENT_ID: "id",
    OPS_ALLOWED_EMAILS: "ops.one@gmail.com",
    GOOGLE_CLIENT_SECRET: "secret",
    OPS_SESSION_SECRET: "k1",
  };
}

describe("site gate", () => {
  // The preview only exists before the instant; pin the clock so the suite does not expire with it.
  beforeAll(() => setSystemTime(new Date(OPEN_AT_MS - 60_000)));
  afterAll(() => setSystemTime());

  test("strangers and the raw file never see the page", async () => {
    const env = opsEnv();
    const stranger = await worker.fetch(new Request("https://mamoru.lol/ops/landing"), env);
    expect(stranger.status).toBe(302);
    expect(stranger.headers.get("location") ?? "").toContain("https://accounts.google.com/");
    expect(stranger.headers.get("x-robots-tag")).toContain("noindex");
    const absent = await worker.fetch(new Request("https://mamoru.lol/ops/login"), env);
    expect(absent.status).toBe(404);

    const raw = await worker.fetch(new Request("https://mamoru.lol/open"), env);
    expect(raw.status).toBe(404);
    const rawFile = await worker.fetch(new Request("https://mamoru.lol/open/index.html"), env);
    expect(rawFile.status).toBe(404);
  });

  test("an allowlisted session gets the preview, and / stays the teaser until the instant", async () => {
    const env = opsEnv();
    const token = await sealSession("k1", "ops.one@gmail.com");
    const preview = await worker.fetch(
      new Request("https://mamoru.lol/ops/landing", {
        headers: { cookie: `mamoru_list=${token}` },
      }),
      env,
    );
    expect(preview.status).toBe(200);
    expect(preview.headers.get("x-robots-tag")).toContain("noindex");
    expect(preview.headers.get("cache-control")).toBe("no-store, no-transform");
    expect(preview.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=()",
    );
    const html = await preview.text();
    expect(html).toContain("APY.");
    expect(html).toContain("This becomes the front page when the countdown ends.");
    expect(html).toContain('href="/ops"');
    expect(preview.headers.get("content-encoding")).toBeNull();

    const home = await worker.fetch(new Request("https://mamoru.lol/"), env);
    expect(home.status).toBe(200);
    expect(home.headers.get("cache-control")).toContain("no-transform");
    expect(home.headers.get("permissions-policy")).not.toContain("private-aggregation");
    expect(await home.text()).toBe("teaser");

    const icon = await worker.fetch(new Request("https://mamoru.lol/favicon.ico"), env);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toContain("image/png");
  });

  test("a removed address loses the preview", async () => {
    const env = opsEnv();
    const token = await sealSession("k1", "someone@example.com");
    const res = await worker.fetch(
      new Request("https://mamoru.lol/ops/landing", {
        headers: { cookie: `mamoru_list=${token}` },
      }),
      env,
    );
    expect(res.status).toBe(404);
  });
});

describe("hosts", () => {
  test("www is a canonical redirect and /app is not a public path", async () => {
    const env = opsEnv();
    const www = await worker.fetch(new Request("https://www.mamoru.lol/ops/landing"), env);
    expect(www.status).toBe(308);
    expect(www.headers.get("location")).toBe("https://mamoru.lol/ops/landing");

    const slop = await worker.fetch(new Request("https://app.mamoru.lol/app"), env);
    expect(slop.status).toBe(404);
    const apex = await worker.fetch(new Request("https://mamoru.lol/app/onboarding"), env);
    expect(apex.status).toBe(404);
  });

  test("the mockup lives behind the /ops Google allowlist and the app host is not served here", async () => {
    const env = opsEnv();
    const stranger = await worker.fetch(new Request("https://mamoru.lol/ops/app/onboarding"), env);
    expect(stranger.status).toBe(302);
    expect(stranger.headers.get("location") ?? "").toContain("https://accounts.google.com/");

    const token = await sealSession("k1", "ops.one@gmail.com");
    const home = await worker.fetch(
      new Request("https://mamoru.lol/ops/app", { headers: { cookie: `mamoru_list=${token}` } }),
      env,
    );
    expect(home.status).toBe(200);
    expect(home.headers.get("x-robots-tag")).toContain("noindex");
    expect(await home.text()).toContain("Mamoru — App");

    const appHost = await worker.fetch(
      new Request("https://app.mamoru.lol/", { headers: { cookie: `mamoru_list=${token}` } }),
      env,
    );
    expect(appHost.status).toBe(404);
  });

});

describe("home switch at the instant", () => {
  test("/ is marked teaser before and site after, on the server clock", async () => {
    const { setSystemTime } = await import("bun:test");
    const env = opsEnv();
    try {
      setSystemTime(new Date(OPEN_AT_MS - 1000));
      const before = await worker.fetch(new Request("https://mamoru.lol/", { method: "HEAD" }), env);
      expect(before.headers.get("x-mamoru-home")).toBe("teaser");
      expect(before.headers.get("cache-control") ?? "").toContain("no-store");

      setSystemTime(new Date(OPEN_AT_MS));
      const after = await worker.fetch(new Request("https://mamoru.lol/"), env);
      expect(after.status).toBe(200);
      expect(after.headers.get("x-mamoru-home")).toBe("site");
      expect(await after.text()).toContain("<h1>APY.</h1>");

      const gone = await worker.fetch(new Request("https://mamoru.lol/ops/landing"), env);
      expect(gone.status).toBe(404);
      const ops = await worker.fetch(new Request("https://mamoru.lol/ops"), env);
      expect(ops.status).toBe(302);
    } finally {
      setSystemTime();
    }
  });
});
