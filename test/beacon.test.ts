import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BEACON_SNIPPET } from "../src/beacon";
import { PRIVACY } from "../src/legal-copy";

const root = join(import.meta.dir, "..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");

/** Runs the snippet as a page at `url` would and returns the scripts it added. */
function run(url: string): Array<Record<string, string>> {
  const added: Array<Record<string, string>> = [];
  const document = {
    createElement: () => {
      const el: Record<string, string> = {};
      Object.defineProperty(el, "setAttribute", { value: (name: string, value: string) => void (el[name] = value) });
      return el;
    },
    head: { append: (el: Record<string, string>) => added.push(el) },
  };
  new Function("location", "document", BEACON_SNIPPET)(new URL(url), document);
  return added;
}

describe("visit counter (otto/mamoru-astro#73)", () => {
  test("runs on the public pages of mamoru.lol, once, with the site token", () => {
    for (const path of ["/", "/privacy/", "/deck/", "/?utm_source=x", "/opsec"]) {
      const [s, ...rest] = run(`https://mamoru.lol${path}`);
      expect(rest).toEqual([]);
      expect(s!.type).toBe("module");
      expect(s!.src).toBe("https://static.cloudflareinsights.com/beacon.min.js");
      // The only place the script reads the token from when its tag is a module.
      expect(JSON.parse(s!["data-cf-beacon"]!)).toEqual({ token: expect.stringMatching(/^[0-9a-f]{32}$/), send: { to: "/cdn-cgi/rum" } });
    }
  });

  test("never on /ops, staging, previews or a local build", () => {
    for (const url of ["https://mamoru.lol/ops", "https://mamoru.lol/ops/landing", "https://mamoru.lol/OPS/landing", "https://mamoru.lol/ops/preview-frame/", "https://mamoru-lol-staging.ottodevs.workers.dev/", "http://localhost:8787/"]) {
      expect(run(url)).toEqual([]);
    }
  });

  test("only the public pages ask for it", () => {
    for (const p of ["src/pages/open.astro", "src/pages/deck.astro", "src/components/LegalPage.astro"]) expect(read(p)).toMatch(/<Base [^\n]*\bcounted>/);
    for (const p of ["src/pages/index.astro", "src/pages/404.astro", "src/pages/app/index.astro", "src/pages/app/dashboard.astro", "src/pages/app/onboarding.astro"]) expect(read(p)).not.toContain("counted");
  });

  test("the privacy page says so", () => {
    const text = JSON.stringify(PRIVACY);
    expect(text).toContain("Cloudflare Web Analytics");
    expect(text).not.toContain("no third-party analytics");
  });
});

describe("robots and sitemap", () => {
  test("robots keeps /ops out and names the sitemap", () => {
    const lines = read("public/robots.txt").split("\n");
    expect(lines).toContain("Disallow: /ops");
    expect(lines).toContain("Sitemap: https://mamoru.lol/sitemap.xml");
  });

  test("the sitemap lists the public pages by the address that answers, not /ops or /deck", () => {
    const urls = [...read("public/sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!);
    expect(urls).toEqual(["https://mamoru.lol/", "https://mamoru.lol/updates/", "https://mamoru.lol/terms/", "https://mamoru.lol/privacy/", "https://mamoru.lol/risks/"]);
    for (const u of urls.slice(1)) expect(existsSync(join(root, `src/pages${new URL(u).pathname.replace(/\/$/, "")}.astro`))).toBe(true);
  });
});
