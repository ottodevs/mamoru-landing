import { describe, expect, test } from "bun:test";
import { CUSTODY_LINE, FOLLOW_UP_LINES, FOLLOW_UP_TEXT, followUpHtml } from "../src/follow-up";
import { isAllowed } from "../src/google";
import { emailKey } from "../src/list";
import { maskEmail, openSession, renderList, sealSession } from "../src/ops";
import { esc, normalizeEmail } from "../src/text";

describe("follow-up", () => {
  test("keeps Rowan's lines and the custody sentence", () => {
    for (const line of FOLLOW_UP_LINES) {
      expect(FOLLOW_UP_TEXT).toContain(line);
    }
    expect(FOLLOW_UP_TEXT).toContain(CUSTODY_LINE);
    expect(FOLLOW_UP_TEXT).not.toContain("Impermanent");
    const html = followUpHtml(true);
    expect(html).toContain("cid:mamoru-mark");
    expect(html).toContain(CUSTODY_LINE);
    expect(html).toContain("Welcome to Mamoru.");
  });
});

describe("addresses", () => {
  test("rejects a header break", () => {
    expect(normalizeEmail("a@b.co")).toBe("a@b.co");
    expect(normalizeEmail("  A@B.CO ")).toBe("a@b.co");
    expect(normalizeEmail("a@b.co\nBcc: x@y.z")).toBeNull();
    expect(normalizeEmail("not-an-email")).toBeNull();
  });

  test("does not use the address as the key", async () => {
    const key = await emailKey("person@example.com");
    expect(key.startsWith("e:")).toBe(true);
    expect(key).not.toContain("person@example.com");
    expect(key).not.toContain("@");
  });

  test("escapes the list", () => {
    const html = renderList({
      entries: [
        {
          email: `evil<img>@example.com`,
          at: "2026-09-25T00:00:00.000Z",
          note: "pending",
        },
      ],
      truncated: false,
      csrf: `tok"en`,
      flash: "",
      mailReady: false,
    });
    expect(html).toContain(esc(`evil<img>@example.com`));
    expect(html).toContain(esc(maskEmail(`evil<img>@example.com`)));
    expect(html).toContain("Reveal addresses");
    expect(html).not.toContain("<img>@example.com");
    expect(html).toContain("tok&quot;en");
    expect(html).not.toContain("Enviar las que faltan");
    expect(html).toContain("<h1>Mails</h1>");
    expect(html).toContain('rel="icon" href="/mark-two-stones.png"');
    expect(html).not.toContain('href="/ops/landing"');
    expect(html).not.toContain("La lista");
  });
});

describe("ops gate", () => {
  test("allowlist is exact and case-insensitive", () => {
    const list = "ops.one@gmail.com, Ops.Two@example.org";
    expect(isAllowed("ops.one@gmail.com", list)).toBe(true);
    expect(isAllowed("opsone@gmail.com", list)).toBe(true);
    expect(isAllowed("Ops.One@googlemail.com ", list)).toBe(true);
    expect(isAllowed("ops.two@example.org", list)).toBe(true);
    expect(isAllowed("opstwo@example.org", list)).toBe(false);
    expect(isAllowed("ops.one+x@gmail.com", list)).toBe(false);
    expect(isAllowed("someone@example.com", list)).toBe(false);
    expect(isAllowed("", list)).toBe(false);
    expect(isAllowed("ops.one@gmail.com", undefined)).toBe(false);
    expect(isAllowed("ops.one@gmail.com", "")).toBe(false);
  });

  test("session round-trips and rejects a bad signature", async () => {
    const token = await sealSession("k1", "ops.one@gmail.com");
    const ok = await openSession("k1", `mamoru_list=${token}`);
    expect(ok?.email).toBe("ops.one@gmail.com");
    expect(ok?.csrf).toBeTruthy();
    expect(await openSession("k2", `mamoru_list=${token}`)).toBeNull();
    expect(await openSession("k1", `mamoru_list=${token}x`)).toBeNull();
  });
});
