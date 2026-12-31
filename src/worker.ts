/**
 * Assets, the landing waitlist, and the private list.
 * Addresses are stored. They are not logged.
 *
 *   WAITLIST              KV. Required for /api/notify.
 *   GOOGLE_CLIENT_ID      secret. Google OAuth client for /ops.
 *   GOOGLE_CLIENT_SECRET  secret. Same client.
 *   OPS_SESSION_SECRET    secret. Signs the /ops session and OAuth state cookies.
 *   LOOPS_API_KEY         secret. Loops Free API — welcome note send.
 *   LOOPS_TRANSACTIONAL_ID vars. Published Loops transactional template id.
 *   LOOPS_SIGNUPS_ID      vars, optional. The "sign-ups are open" template (src/signups-list.ts). Unset: nobody is written to.
 *   MAMORU_DB             D1. Read-only for accounts, users and account_activity;
 *                         written in metrics_daily (one row per UTC day) and
 *                         in exp_events (see src/exp-store.ts), both additive.
 *   BASE_RPC_URL          secret, optional. Tried before the public Base RPCs.
 *   ETHEREUM_RPC_URLS     secret, optional, comma separated. Tried before the public Ethereum
 *                         RPCs for the outside-Base holdings read (otto/mamoru-astro#31).
 *   EXP_VISITOR_SECRET    secret. Signs the experiment visitor-id cookie and
 *                         derives the beacon nonce (src/exp-visitor.ts,
 *                         src/exp-events.ts). Without it no visitor is ever
 *                         identified: experiments only ever show a pinned
 *                         winner (uniform, no identifier needed) or control.
 *
 * /ops is Google sign-in only, allowlisted by exact email (src/google.ts).
 * Anything without a valid allowlisted session is sent to the root.
 * /ops/landing is that same gate, showing the page that replaces / at OPEN_AT.
 * /ops/app is that same gate, showing the UI mockup. It does not open at OPEN_AT.
 * /ops is the metrics overview; /ops/mails is the list. Every section is one
 * SectionView: a full document normally, a JSON fragment (body only) when the
 * console's router asks with `x-ops-fragment: 1`. The gate is the same for both.
 * /ops/infra is that same gate, showing relayer, cost, and accounts + TVL.
 * /ops/experiments is that same gate, read-only: the A/B ledger declared in
 * src/experiments.ts. Variants are served at serveSite() via src/exp-rewrite.ts;
 * POST /api/exp/event is the client goal beacon (src/exp-events.ts).
 * POST /api/visit adds a page view to the day's totals (src/visits.ts).
 * The cron (hourly, plus 00:05 UTC) upserts today's metrics_daily row.
 * /open is the built file for that page. Browsers never fetch it by path.
 */

import {
  bumpedLimit,
  deleteEntry,
  listEntries,
  readEntry,
  writeEntry,
  type Entry,
  type WaitlistKv,
} from "./list";
import { appCors, joinSignups, noticeKey, noticeSignups, SIGNUP_PREFIX, signupRoom } from "./signups-list";
import {
  authorizeUrl,
  exchangeCode,
  isAllowed,
  pkceChallenge,
  randomToken,
  verifyIdToken,
} from "./google";
import {
  clearOauthCookie,
  clearSessionCookie,
  flashCookie,
  FLASH_COPY,
  fragmentBody,
  gateView,
  mailsSection,
  noticeHtml,
  oauthCookie,
  OPS_SECTIONS,
  openOauthState,
  openSession,
  opsHeaders,
  readFlash,
  renderDocument,
  sealOauthState,
  sealSession,
  type SectionView,
  sessionCookie,
  type Flash,
  withSubnav,
} from "./ops";
import { infraSection } from "./ops-infra";
import { withOutside } from "./ops-outside";
import type { InfraSnapshot } from "./infra-snapshot";
import { cachedInfraSnapshot, loadInfraReading } from "./infra-cache";
import { loadRegistry } from "./registry-load";
import { parseChain, registrySection } from "./ops-registry";
import { computeOwnerReading, loadOwnerReading } from "./owner-invariant";
import { type Held, ownersSection } from "./ops-owners";
import { captureDaily } from "./metrics-store";
import type { D1Db } from "./d1-infra";
import { homeDocument, isOpen } from "./open-at";
import { applyExperiments } from "./exp-rewrite";
import { handleExpEvent, recordWaitlistSubmit } from "./exp-events";
import { loadExperimentReports } from "./exp-report";
import { experimentsSection } from "./ops-experiments";
import { RECOMMENDED_TEMPLATE, settingsSection, type SettingsPage } from "./ops-settings";
import { checkConfirmToken, issueConfirmToken, risksOf } from "./engine-settings-confirm";
import { inEffect, appendVersion, keepUnedited, keptFrom, KEPT_KEYS, maxIdOf, SettingsConflict, SettingsOutcomeUnknown, listTemplates, listVersions, versionById, type Env as SettingsEnv, type TemplateRow } from "./engine-settings-store";
import { DEFAULT_SETTINGS, RECOMMENDED_SETTINGS, bridgeFromForm, canonicalJson, maxPerWeekFromForm, settingsFromForm, validateSettings, withBridge, withMaxPerWeek } from "./engine-settings-model";
import { functionsSection, type FunctionsPage } from "./ops-functions";
import { isOpsFlagName, OPS_FLAGS, OPS_FLAG_NAMES } from "./ops-flags-model";
import { checkFlagConfirmToken, issueFlagConfirmToken } from "./ops-flags-confirm";
import {
  appendFlagChange,
  currentFlagStates,
  FlagConflict,
  FlagOutcomeUnknown,
  listFlagChanges,
  maxIdOf as flagMaxIdOf,
  type FlagChangeRow,
} from "./ops-flags-store";
import { accountsView, costsView, engineView, moreView, pulseSection, yieldView as yieldConsoleView } from "./console-views";
import { capNow, loadAccountCap, loadConsole, parseConsoleEnv } from "./console-data";
import { type CapConfirm } from "./console-views";
import { DEFAULT_CAP_USDC, parseCapInput, usdc } from "./account-cap-model";
import { appendCapOverride, CapConflict, CapOutcomeUnknown, CapTableMissing, newestOverrideOf, resolveAccountKey } from "./account-caps-store";
import { checkCapConfirmToken, issueCapConfirmToken } from "./account-caps-confirm";
import { archiveTarget } from "./archive";
import { CSRF_REFUSED, feedbackSection, handleCreate, handleExport, handleList, handleStatus, listFeedback } from "./preview-feedback";
import { renderShell, shellHeaders } from "./preview-shell";
import { archiveBar, archiveSection } from "./ops-archive";
import { handleLabAsk, handleLabCatalog, handleLabCreateJob, handleLabJobStatus, handleLabRun, handleLabRuns, handleLabThread, handleLabThreads, labSection } from "./ops-lab";
import { handleLabRunner } from "./lab-runner";
import {
  isFramePath,
  isPreviewPath,
  parsePreviewTarget,
  previewReturnUrl,
  internalOnlyOnProd,
  proxyPreview,
  selfGate,
  withStagingMeta,
} from "./staging-preview";
import { esc, normalizeEmail, sameSecret } from "./text";
import { handleVisit, type VisitEnv } from "./visits";

export interface Env {
  /** Worker secret: comma-separated emails allowed into /ops. Unset = nobody. */
  OPS_ALLOWED_EMAILS?: string;
  ASSETS: Fetcher;
  WAITLIST?: WaitlistKv;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  OPS_SESSION_SECRET?: string;
  LOOPS_API_KEY?: string;
  LOOPS_TRANSACTIONAL_ID?: string;
  LOOPS_SIGNUPS_ID?: string;
  MAMORU_DB?: D1Db;
  VISITS_DB?: VisitEnv["VISITS_DB"];
  VISIT_LIMIT?: VisitEnv["VISIT_LIMIT"];
  BASE_RPC_URL?: string;
  ETHEREUM_RPC_URLS?: string;
  MONAD_RPC_URLS?: string;
  EXP_VISITOR_SECRET?: string;
  // Staging preview channel (/ops/preview). See src/staging-preview.ts.
  DEPLOY_CHANNEL?: string;
  STAGING?: Fetcher;
  STAGING_URL?: string;
  STAGING_PROXY_SECRET?: string;
  STAGING_BASE_URL?: string;
  // Separate Worker for pull request aliases (otto/mamoru-astro#66): its own origin and its own secret.
  PREVIEWS_BASE_URL?: string;
  PREVIEWS_PROXY_SECRET?: string;
  GIT_SHA?: string;
  DEPLOYED_AT?: string;
  // otto/mamoru-astro#28 (spec 008 phase 1): signs `/ops/lab/runner/*`. Never read anywhere near the /ops
  // session. Unset → the runner routes answer 503, not "no auth required" (lab-runner-auth.ts fails closed).
  LAB_RUNNER_SECRET?: string;
}

function loopsReady(env: Env): boolean {
  return Boolean(env.LOOPS_API_KEY && env.LOOPS_TRANSACTIONAL_ID);
}

type NotifyInput = { email: string; honey: string; list?: string };

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function clientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip") || "unknown";
}

async function readNotify(request: Request): Promise<NotifyInput | null> {
  const ctype = request.headers.get("content-type") || "";
  try {
    if (ctype.includes("application/json")) {
      const body = (await request.json()) as { email?: unknown; leave_blank?: unknown; list?: unknown };
      return {
        email: String(body.email ?? ""),
        honey: String(body.leave_blank ?? ""),
        list: String(body.list ?? ""),
      };
    }
    if (
      ctype.includes("application/x-www-form-urlencoded") ||
      ctype.includes("multipart/form-data")
    ) {
      const form = await request.formData();
      return {
        email: String(form.get("email") ?? ""),
        honey: String(form.get("leave_blank") ?? ""),
      };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Welcome note via Loops Free transactional API.
 * Template copy lives in Loops (Rowan lines + custody). Worker only triggers send.
 * @see https://loops.so/docs/api-reference/send-transactional-email
 */
async function deliver(
  env: Env,
  email: string,
  transactionalId = env.LOOPS_TRANSACTIONAL_ID,
  idempotencyKey = `mamoru-welcome:${email}`,
): Promise<"sent" | "failed" | "unlinked"> {
  const apiKey = env.LOOPS_API_KEY;
  if (!apiKey || !transactionalId) return "unlinked";
  try {
    const res = await fetch("https://app.loops.so/api/v1/transactional", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        email,
        transactionalId,
        addToAudience: false,
      }),
    });
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as { success?: boolean } | null;
      if (data && data.success === false) {
        console.error("loops_followup_failed", res.status);
        return "failed";
      }
      return "sent";
    }
    // 409 = idempotency replay within 24h → treat as already sent
    if (res.status === 409) return "sent";
    console.error("loops_followup_failed", res.status);
    return "failed";
  } catch {
    console.error("loops_followup_failed", "network");
    return "failed";
  }
}

export type NotifyStatus = "new" | "already";

/**
 * Save once. An address already on the list is left exactly as it is:
 * no rewrite, no second note. The welcome note only goes out when Loops is
 * wired; without it the entry stays "pending" and the signup still counts.
 */
export async function saveAndNote(
  _request: Request,
  env: Env,
  kv: WaitlistKv,
  email: string,
): Promise<NotifyStatus> {
  const existing = await readEntry(kv, email);
  if (existing) return "already";
  const entry: Entry = { email, at: new Date().toISOString(), note: "pending" };
  await writeEntry(kv, entry);
  if (!loopsReady(env)) return "new";
  const result = await deliver(env, email);
  if (result === "unlinked") return "new";
  try {
    await writeEntry(kv, {
      ...entry,
      note: result === "sent" ? "sent" : "failed",
      noteAt: new Date().toISOString(),
    });
  } catch {
    // The address is already saved; a lost note state is not a failed signup.
    console.error("note_state_write_failed");
  }
  return "new";
}

/** Short landing copy per outcome. The email body stays in follow-up.ts. */
export const NOTIFY_COPY = {
  new: "You're in.",
  already: "You're already on the list.",
  failed: "Could not save that. Try again.",
} as const;

function htmlPage(title: string, lines: readonly string[], status = 200): Response {
  const body = lines.map((line) => `<p>${esc(line)}</p>`).join("");
  return new Response(
    `<!DOCTYPE html><html lang="en"><meta charset="utf-8" /><title>${title}</title><body style="background:#F8F5EF;color:#0F0F0E;font-family:Georgia,serif;padding:3rem">${body}<p><a href="/">Back</a></p></body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}

/** The app's form (otto/mamoru#667): its own list, no welcome note, one answer whether or not the address was there. */
async function handleSignupsNotify(request: Request, env: Env, input: NotifyInput): Promise<Response> {
  if (input.honey.trim()) return json({ ok: true });
  const email = normalizeEmail(input.email);
  if (!email) return json({ ok: false, error: "Invalid email" }, 400);
  if (!env.WAITLIST) {
    console.error("waitlist_unbound");
    return json({ ok: false, error: NOTIFY_COPY.failed }, 503);
  }
  if (await bumpedLimit(env.WAITLIST, "rls", clientIp(request), 8)) return json({ ok: false, error: "Try again later" }, 429);
  try {
    await joinSignups(env.WAITLIST, email);
  } catch {
    console.error("waitlist_write_failed");
    return json({ ok: false, error: NOTIFY_COPY.failed }, 503);
  }
  return json({ ok: true });
}

/** `/api/notify`, readable from the app's two hosts and from nowhere else. */
async function notifyRoute(request: Request, env: Env, ctx?: Background): Promise<Response> {
  const cors = appCors(request);
  if (request.method === "OPTIONS" && cors) return new Response(null, { status: 204, headers: cors });
  const response = await handleNotify(request, env, ctx);
  for (const [name, value] of Object.entries(cors ?? {})) response.headers.set(name, value);
  return response;
}

async function handleNotify(request: Request, env: Env, ctx?: Background): Promise<Response> {
  if (request.method !== "POST") {
    return json({ ok: false, error: "Method not allowed" }, 405);
  }
  const input = await readNotify(request);
  const wantsHtml = !(request.headers.get("content-type") || "").includes("json");
  if (!input) {
    return wantsHtml
      ? htmlPage("Mamoru", ["That did not come through."])
      : json({ ok: false, error: "Invalid JSON" }, 400);
  }
  if (input.list === "signups") return handleSignupsNotify(request, env, input);
  if (input.honey.trim()) {
    return wantsHtml ? htmlPage("Mamoru", [NOTIFY_COPY.new]) : json({ ok: true });
  }
  const email = normalizeEmail(input.email);
  if (!email) {
    return wantsHtml
      ? htmlPage("Mamoru", ["Enter an email."], 400)
      : json({ ok: false, error: "Invalid email" }, 400);
  }
  if (!env.WAITLIST) {
    console.error("waitlist_unbound");
    return wantsHtml
      ? htmlPage("Mamoru", [NOTIFY_COPY.failed], 503)
      : json({ ok: false, error: NOTIFY_COPY.failed }, 503);
  }
  if (await bumpedLimit(env.WAITLIST, "rl", clientIp(request), 8)) {
    return wantsHtml
      ? htmlPage("Mamoru", ["Try again later."], 429)
      : json({ ok: false, error: "Try again later" }, 429);
  }
  let status: NotifyStatus;
  try {
    status = await saveAndNote(request, env, env.WAITLIST, email);
  } catch {
    console.error("waitlist_write_failed");
    return wantsHtml
      ? htmlPage("Mamoru", [NOTIFY_COPY.failed], 503)
      : json({ ok: false, error: NOTIFY_COPY.failed }, 503);
  }
  // Server-side only: a genuinely new signup, never client-reported, so this goal cannot be spoofed.
  if (status === "new") recordWaitlistSubmit(request, env, ctx);
  return wantsHtml
    ? htmlPage("Mamoru", [NOTIFY_COPY[status]])
    : json({ ok: true, status });
}

function secureRequest(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
}

function opsResponse(
  html: string,
  cookies: string[] = [],
  status = 200,
  scriptNonce?: string,
): Response {
  const headers = opsHeaders(undefined, scriptNonce ? { scriptNonce } : undefined);
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(html, { status, headers });
}

function redirectOps(request: Request, flash: Flash, cookies: string[], to = "/ops/mails"): Response {
  const headers = opsHeaders();
  headers.set("location", to);
  const secure = secureRequest(request);
  headers.append("set-cookie", flashCookie(flash, secure));
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

const FRAGMENT_HEADER = "x-ops-fragment";

/** True when the console's router is asking for a section body instead of a document. */
function wantsFragment(request: Request): boolean {
  return request.headers.get(FRAGMENT_HEADER) === "1";
}

function fragmentHeaders(): Headers {
  return new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    vary: FRAGMENT_HEADER,
  });
}

/**
 * A fragment request with no session. It carries no data, only the signal the
 * router turns into a real navigation, which then goes through Google.
 */
function fragmentSignIn(): Response {
  const headers = fragmentHeaders();
  headers.set("x-ops-auth", "required");
  return new Response(JSON.stringify({ v: 1, login: true }), { status: 401, headers });
}

/** Puts a notice line right under the page heading of a section. */
function withNotice(view: SectionView, text: string, tone: "plain" | "bad" = "plain"): SectionView {
  const mark = "</header>";
  const at = view.html.indexOf(mark);
  if (at < 0) return { ...view, html: noticeHtml(text, { tone }) + view.html };
  const cut = at + mark.length;
  return { ...view, html: view.html.slice(0, cut) + noticeHtml(text, { tone }) + view.html.slice(cut) };
}

/** Sections a stranger is sent to Google from, and returned to after signing in. */
const SECTION_PATHS = new Set(["/ops", "/ops/yield", "/ops/accounts", "/ops/accounts/owners", "/ops/engine", "/ops/costs", "/ops/more", "/ops/mails", "/ops/infra", "/ops/experiments", "/ops/settings", "/ops/functions", "/ops/archive", "/ops/preview-feedback", "/ops/lab", "/ops/money", "/ops/money/funding", "/ops/money/registry", "/ops/engine/settings", "/ops/engine/functions"]);

/**
 * otto/mamoru-astro#35: Engine (Status, Settings, Functions) and Money (Costs, Funding) replaced five sections.
 * Old GET paths, and anything under them, answer with a redirect to the new place, query kept. POST actions
 * keep answering on their old paths too (POST_ALIASES), so a form rendered before a deploy still works.
 */
const LEGACY_PREFIXES: readonly (readonly [string, string])[] = [
  ["/ops/settings", "/ops/engine/settings"],
  ["/ops/functions", "/ops/engine/functions"],
  ["/ops/costs", "/ops/money"],
  ["/ops/infra", "/ops/money/funding"],
];

export function legacyTarget(pathname: string): string | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  for (const [from, to] of LEGACY_PREFIXES) {
    if (path === from) return to;
    if (path.startsWith(`${from}/`)) return to + path.slice(from.length);
  }
  return null;
}

/** The POST endpoints under their new paths; the handlers below match on the old ones. */
const POST_ALIASES: Readonly<Record<string, string>> = {
  "/ops/engine/settings/apply": "/ops/settings/apply",
  "/ops/engine/settings/rollback": "/ops/settings/rollback",
  "/ops/engine/functions/apply": "/ops/functions/apply",
  "/ops/money/funding/refresh": "/ops/infra/refresh",
};

/** Anyone who is not signed in and allowlisted sees the landing. Nothing else. */
function toRoot(request: Request, cookies: string[] = []): Response {
  const headers = new Headers({
    location: new URL("/", request.url).toString(),
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow",
    "referrer-policy": "no-referrer",
  });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

type Oauth = { clientId: string; clientSecret: string; sessionSecret: string };

function oauthConfig(env: Env): Oauth | null {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.OPS_SESSION_SECRET) {
    return null;
  }
  return {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    sessionSecret: env.OPS_SESSION_SECRET,
  };
}

async function beginGoogle(
  oauth: Oauth,
  secure: boolean,
  host: string,
  redirectUri: string,
  next: string,
): Promise<Response> {
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken(48);
  const sealed = await sealOauthState(oauth.sessionSecret, {
    state,
    nonce,
    verifier,
    next,
  });
  const headers = new Headers({
    location: authorizeUrl({
      clientId: oauth.clientId,
      redirectUri,
      state,
      nonce,
      codeChallenge: await pkceChallenge(verifier),
    }),
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow",
    "referrer-policy": "no-referrer",
  });
  headers.append("set-cookie", oauthCookie(sealed, secure, host));
  return new Response(null, { status: 302, headers });
}

type Background = { waitUntil(work: Promise<unknown>): void };

async function handleOps(request: Request, env: Env, ctx?: Background): Promise<Response> {
  const oauth = oauthConfig(env);
  // Not configured: fail closed. The list is unreachable, the landing is all anyone sees.
  if (!oauth) return toRoot(request);

  const url = new URL(request.url);
  // POST actions answer on their new paths and the old ones; the handlers below match the old.
  const actionPath = request.method === "POST" ? (POST_ALIASES[url.pathname] ?? url.pathname) : url.pathname;
  const secure = secureRequest(request);
  const cookieHeader = request.headers.get("cookie");
  // Must match the URI registered on the Google client byte for byte.
  const callback = new URL("/ops/callback", request.url);
  if (callback.hostname !== "localhost" && callback.hostname !== "127.0.0.1") {
    callback.protocol = "https:";
  }
  const redirectUri = callback.toString();
  const session = await openSession(oauth.sessionSecret, cookieHeader);
  const flash = readFlash(cookieHeader);

  // A section starts Google when there is no session, and returns to that same section.
  // There is no /ops/login. The router's fragment requests get a bare signal instead:
  // a sign-in page is never rendered inside the console.
  const sectionPath = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  if (!session && SECTION_PATHS.has(sectionPath) && request.method === "GET") {
    if (wantsFragment(request)) return fragmentSignIn();
    return beginGoogle(oauth, secure, url.hostname, redirectUri, `https://mamoru.lol${sectionPath}`);
  }
  if (
    !session &&
    (url.pathname === "/ops/landing" || url.pathname === "/ops/landing/") &&
    request.method === "GET"
  ) {
    if (isOpen()) return notFound();
    return beginGoogle(
      oauth,
      secure,
      url.hostname,
      redirectUri,
      "https://mamoru.lol/ops/landing",
    );
  }

  const mock = mockPageAsset(url.pathname);
  if (!session && mock && request.method === "GET") {
    return beginGoogle(oauth, secure, url.hostname, redirectUri, mockReturn(url.pathname));
  }

  // /ops/archive/<id> is a past page. Same gate; Google returns to that page.
  const archived = archiveTarget(url.pathname);
  if (!session && archived?.kind === "page" && request.method === "GET") {
    return beginGoogle(oauth, secure, url.hostname, redirectUri, mockReturn(url.pathname));
  }

  // /ops/preview is the staging channel preview. Same gate as everything else in /ops.
  if (!session && isPreviewPath(url.pathname) && request.method === "GET") {
    return beginGoogle(oauth, secure, url.hostname, redirectUri, previewReturnUrl(url.pathname));
  }

  // Return from Google. Any doubt sends to the root with no session.
  if (url.pathname === "/ops/callback" && request.method === "GET") {
    const clear = [clearOauthCookie(secure, url.hostname)];
    const stored = await openOauthState(oauth.sessionSecret, cookieHeader);
    const code = url.searchParams.get("code") ?? "";
    const state = url.searchParams.get("state") ?? "";
    if (!stored || !code || !state) return toRoot(request, clear);
    if (!(await sameSecret(state, stored.state))) return toRoot(request, clear);
    const idToken = await exchangeCode({
      clientId: oauth.clientId,
      clientSecret: oauth.clientSecret,
      redirectUri,
      code,
      codeVerifier: stored.verifier,
    });
    if (!idToken) return toRoot(request, clear);
    const identity = await verifyIdToken(idToken, oauth.clientId, stored.nonce);
    if (!identity) return toRoot(request, clear);
    if (!isAllowed(identity.email, env.OPS_ALLOWED_EMAILS)) {
      // Only reachable after a completed Google sign-in. It names no section and holds no data.
      const denied = gateView({
        title: "This account does not have access",
        lines: [
          `You signed in with Google as ${identity.email}. That address is not on the list for this console.`,
          "If it should be, ask for it to be added, then sign in again.",
        ],
        link: { href: "/", label: "Back to mamoru.lol" },
      });
      const nonce = randomToken(16);
      return opsResponse(renderDocument(denied, { nonce, chrome: false }), clear, 403, nonce);
    }
    const token = await sealSession(oauth.sessionSecret, identity.email);
    const next = allowedReturn(stored.next);
    const sessionSet = sessionCookie(token, secure, url.hostname);
    if (next) {
      const headers = new Headers({
        location: next,
        "cache-control": "no-store",
        "x-robots-tag": "noindex, nofollow",
        "referrer-policy": "no-referrer",
      });
      for (const item of [...clear, sessionSet]) headers.append("set-cookie", item);
      return new Response(null, { status: 303, headers });
    }
    return redirectOps(request, "", [...clear, sessionSet], "/ops");
  }

  if (!session) return notFound();

  // A stale session whose address was later removed from the allowlist ends here.
  if (!isAllowed(session.email, env.OPS_ALLOWED_EMAILS)) {
    return notFound();
  }

  // Old addresses (otto/mamoru-astro#35): behind the same gate as the new ones, never before it.
  const moved = request.method === "GET" || request.method === "HEAD" ? legacyTarget(url.pathname) : null;
  if (moved) {
    const headers = opsHeaders();
    headers.set("location", moved + url.search);
    return new Response(null, { status: 301, headers });
  }

  if (
    (url.pathname === "/ops/landing" || url.pathname === "/ops/landing/") &&
    request.method === "GET"
  ) {
    if (isOpen()) return notFound();
    return serveSite(request, env, true, ctx);
  }

  if (mock && (request.method === "GET" || request.method === "HEAD")) {
    return serveMock(request, env, mock);
  }

  // The trusted shell of a preview: banner, CSRF token, the feedback calls. It never runs staged code.
  if (isPreviewPath(url.pathname) && (request.method === "GET" || request.method === "HEAD")) {
    const target = parsePreviewTarget(url.pathname);
    if (!target) return notFound();
    // A long query is refused whole, never truncated (a cut signed query would silently change meaning).
    if (url.search.length > 2000) return new Response("Query too long.", { status: 414, headers: { "cache-control": "no-store" } });
    const rest = url.pathname.slice("/ops/preview".length) || "/";
    const nonce = randomToken(16);
    const html = renderShell({ alias: target.alias, csrf: session.csrf, rest, inner: target.inner, search: url.search, nonce });
    return new Response(request.method === "HEAD" ? null : html, { status: 200, headers: shellHeaders(nonce) });
  }
  // The staged document itself, for the shell's sandboxed iframe. Same gate, no CSRF anywhere in it.
  if (isFramePath(url.pathname) && (request.method === "GET" || request.method === "HEAD")) {
    if (url.search.length > 2000) return new Response("Query too long.", { status: 414, headers: { "cache-control": "no-store" } });
    return proxyPreview(request, env, url);
  }

  if (archived && archived.kind !== "list") {
    if (archived.kind === "missing" || (request.method !== "GET" && request.method !== "HEAD")) return notFound();
    return serveArchived(request, env, archived.asset, archived.kind === "page" ? archiveBar(archived.snapshot) : null);
  }

  const fragment = wantsFragment(request);
  const sources = { rpcUrl: env.BASE_RPC_URL, ethRpcUrls: env.ETHEREUM_RPC_URLS, monadRpcUrls: env.MONAD_RPC_URLS, db: env.MAMORU_DB, kv: env.WAITLIST };
  // With ctx, an aged reading is served at once and recomputed behind the response.
  const behind = ctx ? { waitUntil: (work: Promise<unknown>) => ctx.waitUntil(work) } : {};

  /** A section as a full document, or as the JSON fragment the router swaps in. */
  const respond = (view: SectionView, cookies: string[] = []): Response => {
    if (fragment) {
      const headers = fragmentHeaders();
      for (const cookie of cookies) headers.append("set-cookie", cookie);
      return new Response(fragmentBody(withSubnav(view)), { status: view.status ?? 200, headers });
    }
    const nonce = randomToken(16);
    return opsResponse(
      renderDocument(withSubnav(view), { csrf: session.csrf, who: session.email, nonce }),
      cookies,
      view.status ?? 200,
      nonce,
    );
  };
  /** A flash left by a redirect is shown once, on whichever section the reader lands. */
  const flashed = (view: SectionView): Response => {
    if (!flash) return respond(view);
    return respond(withNotice(view, FLASH_COPY[flash], flash === "bad" || flash === "failed" ? "bad" : "plain"), [
      flashCookie("", secure),
    ]);
  };
  // otto/mamoru#130: the filter is read fresh from the query string on every call, never cached — it is cheap
  // (it narrows D1 queries and filters the already-fetched snapshot) and must never serve one reader's
  // env=beta selection to another's default view.

  const infraView = async (fresh: boolean): Promise<SectionView> =>
    infraSection(await loadInfraReading(sources, fresh, undefined, behind), session.csrf);
  const experimentsView = async (): Promise<SectionView> => experimentsSection(await loadExperimentReports(env.MAMORU_DB));
  const mailsView = async (notice: Flash): Promise<SectionView> => {
    if (!env.WAITLIST) {
      return mailsSection({ entries: [], truncated: false, csrf: session.csrf, flash: notice, mailReady: false, connected: false });
    }
    const [{ entries, truncated }, signups, room] = await Promise.all([
      listEntries(env.WAITLIST),
      listEntries(env.WAITLIST, 500, SIGNUP_PREFIX),
      signupRoom(env.MAMORU_DB),
    ]);
    const notices = Boolean(env.LOOPS_API_KEY && env.LOOPS_SIGNUPS_ID);
    return mailsSection({ entries, truncated, csrf: session.csrf, flash: notice, mailReady: loopsReady(env), signups: { ...signups, room, notices } });
  };

  const form = request.method === "POST" ? await request.formData().catch(() => null) : null;
  const csrfOk = form ? await sameSecret(String(form.get("csrf") ?? ""), session.csrf) : false;
  /** After an action: the updated section in place for the router, a redirect with a flash otherwise. */
  const settle = async (to: "/ops" | "/ops/mails" | "/ops/money/funding", outcome: Flash, view: () => Promise<SectionView>): Promise<Response> => {
    if (!fragment) {
      if (!outcome) return new Response(null, { status: 303, headers: { location: to, "cache-control": "no-store" } });
      return redirectOps(request, outcome, [], to);
    }
    if (to === "/ops/mails") return respond(await view());
    const fresh = await view();
    if (!outcome) return respond(fresh);
    return respond(withNotice(fresh, FLASH_COPY[outcome], outcome === "bad" ? "bad" : "plain"));
  };
  /** A wrong CSRF token never runs the action. The router gets a 403 with the section and the reason. */
  const refuse = async (to: "/ops" | "/ops/mails" | "/ops/money/funding", view: () => Promise<SectionView>): Promise<Response> => {
    if (!fragment) return redirectOps(request, "bad", [], to);
    const base = await view();
    return respond({ ...(to === "/ops/mails" ? base : withNotice(base, FLASH_COPY.bad, "bad")), status: 403 });
  };

  if (url.pathname === "/ops/logout" && request.method === "POST") {
    if (!csrfOk) return redirectOps(request, "bad", [], "/ops");
    return toRoot(request, [clearSessionCookie(secure, url.hostname)]);
  }

  if (actionPath === "/ops/infra/refresh" && request.method === "POST") {
    if (!csrfOk) return refuse("/ops/money/funding", () => infraView(false));
    const view = await infraView(true);
    return settle("/ops/money/funding", "", async () => view);
  }

  if (sectionPath === "/ops/money/funding" && request.method === "GET") {
    return flashed(await infraView(url.searchParams.get("fresh") === "1"));
  }

  if (sectionPath === "/ops/money/registry" && request.method === "GET") {
    return flashed(registrySection(await loadRegistry(env), Math.floor(Date.now() / 1000), parseChain(url.searchParams.get("chain"))));
  }

  // ---- signing methods per account and chain (otto/mamoru#487): read only, cached an hour, refresh throttled ----
  if ((sectionPath === "/ops/accounts/owners" && request.method === "GET") || (url.pathname === "/ops/accounts/owners/refresh" && request.method === "POST")) {
    const refresh = request.method === "POST";
    if (refresh && !csrfOk) {
      if (!fragment) return redirectOps(request, "bad", [], "/ops");
      return respond({ section: "owners", title: "Signing methods", html: noticeHtml(FLASH_COPY.bad, { tone: "bad" }), status: 403 });
    }
    const compute = () => computeOwnerReading({ db: env.MAMORU_DB, rpcUrls: { 8453: env.BASE_RPC_URL, 143: env.MONAD_RPC_URLS, 1: env.ETHEREUM_RPC_URLS } });
    const load = await loadOwnerReading(env.WAITLIST, compute, { refresh });
    if (refresh && !fragment) return new Response(null, { status: 303, headers: { location: "/ops/accounts/owners", "cache-control": "no-store" } });
    // The balance column is the Accounts figure: every chain, from the cached infra reading only. Never a scan or a
    // background refresh from here: that would be RPC work outside this page's throttle.
    const held = new Map<string, Held>();
    try {
      const infra = await cachedInfraSnapshot(env.WAITLIST);
      if (infra) for (const a of (await loadConsole(env.MAMORU_DB, "all", new Date(), infra)).accounts) held.set(a.id, { held: a.held, floor: a.floor });
    } catch {
      // No balances: the column says n/a, the owners stand.
    }
    const view = ownersSection(load, held, { csrf: session.csrf, now: Date.now() });
    return respond(load.refusedUntil ? { ...view, status: 429 } : view);
  }

  if (sectionPath === "/ops/experiments" && request.method === "GET") {
    return flashed(await experimentsView());
  }

  // ---- Lab bench (otto/mamoru-astro#28, spec 008 phase 1): one SSR shell, data fetched from the API below ----
  if (sectionPath === "/ops/lab" && request.method === "GET") {
    return flashed(labSection(session.csrf));
  }
  if (url.pathname === "/ops/lab/api/catalog" && request.method === "GET") {
    return handleLabCatalog(env.MAMORU_DB);
  }
  if (url.pathname === "/ops/lab/api/runs" && request.method === "GET") {
    return handleLabRuns(env.MAMORU_DB, url.searchParams.get("window"));
  }
  if (url.pathname.startsWith("/ops/lab/api/run/") && request.method === "GET") {
    return handleLabRun(env.MAMORU_DB, decodeURIComponent(url.pathname.slice("/ops/lab/api/run/".length)));
  }
  if (url.pathname.startsWith("/ops/lab/api/jobs/") && request.method === "GET") {
    return handleLabJobStatus(env.MAMORU_DB, decodeURIComponent(url.pathname.slice("/ops/lab/api/jobs/".length)));
  }
  if (url.pathname === "/ops/lab/api/jobs" && request.method === "POST") {
    if (!csrfOk || !form) {
      return new Response(JSON.stringify({ error: "LAB_CSRF_INVALID" }), {
        status: 403,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    return handleLabCreateJob(env.MAMORU_DB, session.email, {
      windowId: String(form.get("windowId") ?? ""),
      base: String(form.get("base") ?? ""),
      widthTicks: Number(form.get("widthTicks")),
      deposit: Number(form.get("deposit")),
    });
  }

  // ---- "Preguntar al Lab" (otto/mamoru-astro#30, spec 008 phase 2) ----
  if (url.pathname === "/ops/lab/api/threads" && request.method === "GET") {
    return handleLabThreads(env.MAMORU_DB, session.email);
  }
  if (url.pathname.startsWith("/ops/lab/api/threads/") && request.method === "GET") {
    return handleLabThread(env.MAMORU_DB, session.email, decodeURIComponent(url.pathname.slice("/ops/lab/api/threads/".length)));
  }
  if (url.pathname === "/ops/lab/api/ask" && request.method === "POST") {
    if (!csrfOk || !form) {
      return new Response(JSON.stringify({ error: "LAB_CSRF_INVALID" }), {
        status: 403,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    const threadIdField = String(form.get("threadId") ?? "");
    const windowIdField = String(form.get("windowId") ?? "");
    return handleLabAsk(env.MAMORU_DB, session.email, {
      threadId: threadIdField || undefined,
      question: String(form.get("question") ?? ""),
      windowId: windowIdField || undefined,
    });
  }

  // ---- console views (otto/mamoru-astro#24): one model, read fresh per request, scoped by ?env= ----
  let consoleRefreshing = false;
  let consoleSnapshot: InfraSnapshot | null = null;
  const consoleModel = async () => {
    const reading = await loadInfraReading(sources, false, undefined, behind);
    // The relayer figures come from the cached Infra reading: when it is being recomputed, the view says so.
    consoleRefreshing = Boolean(reading.refreshing);
    consoleSnapshot = reading.snapshot;
    return loadConsole(env.MAMORU_DB, parseConsoleEnv(url.searchParams.get("env")), new Date(), reading.snapshot);
  };
  const consoleViews: Record<string, (m: Awaited<ReturnType<typeof consoleModel>>, now: Date) => SectionView> = {
    "/ops": pulseSection,
    "/ops/yield": yieldConsoleView,
    "/ops/accounts": (m, now) => withOutside(accountsView(m, now, { csrf: session.csrf }), consoleSnapshot),
    "/ops/engine": engineView,
    "/ops/money": costsView,
  };
  const consoleRoute = consoleViews[sectionPath];
  if (consoleRoute && request.method === "GET") {
    const model = await consoleModel();
    const rendered = consoleRoute(model, new Date());
    return flashed(consoleRefreshing ? { ...rendered, refreshing: true } : rendered);
  }
  if (sectionPath === "/ops/more" && request.method === "GET") {
    return flashed(moreView(OPS_SECTIONS));
  }

  // ---- a cap per account (otto/mamoru-astro#25, account_cap_overrides from ottodevs/mamoru#109) ----
  if (url.pathname === "/ops/accounts/cap" && request.method === "POST") {
    const accountsPage = async (notice: { text: string; tone: "plain" | "bad" } | null, status: number, confirm?: CapConfirm): Promise<Response> => {
      let view: SectionView;
      try {
        view = accountsView(await consoleModel(), new Date(), { csrf: session.csrf, ...(confirm ? { confirm } : {}) });
      } catch {
        view = { section: "accounts", title: "Accounts", html: "" };
        if (notice) notice = { ...notice, text: `${notice.text} (The page could not be read; reload it.)` };
      }
      return respond({ ...(notice ? withNotice(view, notice.text, notice.tone) : view), status });
    };
    const no = (text: string, status: number) => accountsPage({ text: `Not applied: ${text}`, tone: "bad" }, status);
    if (!csrfOk || !form) return accountsPage({ text: FLASH_COPY.bad, tone: "bad" }, 403);
    const db = env.MAMORU_DB;
    if (!db) return no("the database is not connected.", 503);
    const short = String(form.get("key") ?? "").trim();
    const FAILED = Symbol("read failed");
    const read = <T,>(work: Promise<T>): Promise<T | typeof FAILED> => work.catch(() => FAILED);
    const resolved = await read(resolveAccountKey(db, short));
    if (resolved === FAILED) return no("the accounts could not be read.", 503);
    if (resolved.kind === "none") return no("no account starts with that key.", 400);
    if (resolved.kind === "many") return no(`${resolved.count} accounts start with ${short}; nothing was written.`, 409);
    const accountEnv = resolved.env;
    if (accountEnv !== "prod" && accountEnv !== "beta") return no("that account has no prod or beta environment.", 400);
    const act = String(form.get("action") ?? "");
    if (act !== "set" && act !== "clear") return no("unknown action.", 400);
    const capUsdc = act === "clear" ? null : parseCapInput(String(form.get("cap") ?? ""));
    if (act === "set" && capUsdc === null) return no("the amount must be a whole number of USDC from 1 to 1,000,000.", 400);
    const reason = String(form.get("reason") ?? "").trim();
    if (!reason) return no("say why.", 400);
    // Read fresh on every call: the base id and the confirm token both commit to the newest row of this account, so
    // a row written by anyone after the form or the confirm screen was shown refuses this write.
    const newest = await read(newestOverrideOf(db, resolved.accountKey));
    if (newest === FAILED) return no("the account caps could not be read.", 503);
    if (newest === undefined) return no("the account caps table is not set up on this database yet (ottodevs/mamoru#109).", 503);
    const expectedMaxId = newest?.id ?? 0;
    const base = String(form.get("base") ?? "");
    if (!/^[0-9]{1,16}$/.test(base) || Number(base) !== expectedMaxId) return no("this account's cap changed since the form was shown. Review it again below.", 409);
    const loaded = await read(loadAccountCap(db, resolved.accountKey, accountEnv));
    if (loaded === FAILED) return no("the account's current cap could not be read.", 503);
    const { cap } = loaded;
    const from = capNow(cap);
    const to = capUsdc ?? cap.general?.capUsdc ?? null;
    // More money per account is the risky direction: it needs the token the confirm screen issued for exactly this
    // account, amount and newest row. Unknown on either side counts as a raise.
    if (from === null || to === null || to > from) {
      const secret = env.OPS_SESSION_SECRET ?? "";
      const token = String(form.get("confirm_token") ?? "");
      if (!token || !(await checkCapConfirmToken(secret, session.csrf, token, resolved.accountKey, capUsdc, expectedMaxId))) {
        const lines: string[] = [];
        if (to !== null && to > DEFAULT_CAP_USDC && cap.general && !cap.general.depth)
          lines.push(`This account's engine settings have no depth sizing: the engine will refuse a cap above ${DEFAULT_CAP_USDC} and keep the code default.`);
        else if (to !== null && to > DEFAULT_CAP_USDC) lines.push(`A cap above ${DEFAULT_CAP_USDC} runs only with depth sizing and a target-weights policy; otherwise the engine keeps the code default and says so here.`);
        lines.push("Only approvals signed after this change can use it; the approval the account holds now keeps the limit it was signed for.");
        if (token) lines.unshift("The earlier confirmation is out of date: the cap changed or it expired. Check again.");
        const issued = await issueCapConfirmToken(secret, session.csrf, resolved.accountKey, capUsdc, expectedMaxId);
        return accountsPage(null, 200, { key: resolved.accountKey.slice(0, 8), env: accountEnv, capUsdc, reason, base: expectedMaxId, token: issued, lines, from, to });
      }
    }
    // The write decides the message; the page around it is read afterwards and can never turn a committed write into
    // "Not applied".
    let outcome: { status: number; text: string; tone: "plain" | "bad" };
    try {
      await appendCapOverride(db, { env: accountEnv, accountKey: resolved.accountKey, capUsdc, author: session.email, reason, expectedMaxId });
      const what = capUsdc == null ? `is back on the general cap${cap.general ? ` (${usdc(cap.general.capUsdc)})` : ""}` : `may now run up to ${usdc(capUsdc)}`;
      outcome = { status: 200, tone: "plain", text: `Account ${resolved.accountKey.slice(0, 8)} ${what}. The operator picks it up on its next settings poll, and it only affects approvals signed after it.` };
    } catch (e) {
      if (e instanceof CapConflict) outcome = { status: 409, tone: "bad", text: "Not applied: someone changed this account's cap meanwhile. Review it again below." };
      else if (e instanceof CapTableMissing) outcome = { status: 503, tone: "bad", text: "Not applied: the account caps table is not set up on this database yet (ottodevs/mamoru#109)." };
      else if (e instanceof CapOutcomeUnknown) outcome = { status: 503, tone: "bad", text: "Unknown whether this was written: the database did not say. Check the account's cap below before trying again." };
      else outcome = { status: 400, tone: "bad", text: `Not applied: ${(e as Error).message}.` };
    }
    return accountsPage({ text: outcome.text, tone: outcome.tone }, outcome.status);
  }




  // ---- functions (otto/mamoru-astro#20, migration 0012 in ottodevs/mamoru) ----
  const functionsView = async (over: Partial<Pick<FunctionsPage, "notice" | "confirm">> = {}, status = 200): Promise<SectionView> => {
    const db = env.MAMORU_DB;
    const states = db ? await currentFlagStates(db) : null;
    let history: FlagChangeRow[] = [];
    if (db && states !== null) {
      const perFlag = await Promise.all(OPS_FLAG_NAMES.map((flag) => listFlagChanges(db, flag, 20)));
      history = perFlag
        .flatMap((rows) => rows ?? [])
        .sort((a, b) => b.id - a.id)
        .slice(0, 20);
    }
    return { ...functionsSection({ states, history, csrf: session.csrf, ...over }), status };
  };

  if (sectionPath === "/ops/engine/functions" && request.method === "GET") {
    return flashed(await functionsView());
  }

  if (actionPath === "/ops/functions/apply" && request.method === "POST") {
    if (!csrfOk || !form) return respond(await functionsView({ notice: { text: FLASH_COPY.bad, tone: "bad" } }, 403));
    const db = env.MAMORU_DB;
    if (!db) return respond(await functionsView({}, 503));
    const flagRaw = String(form.get("flag") ?? "");
    if (!isOpsFlagName(flagRaw)) return respond(await functionsView({ notice: { text: "Not applied: that function does not exist.", tone: "bad" } }, 400));
    const flag = flagRaw;
    const enabled = form.get("enabled") === "1";
    const reason = String(form.get("reason") ?? "");
    if (!reason.trim()) return respond(await functionsView({ notice: { text: "Not applied: say why.", tone: "bad" } }, 400));
    // Read fresh on every call, ask included: the confirm token's digest commits to this same value, so a
    // flag changed between asking and confirming invalidates the token and forces a fresh confirm screen —
    // same mechanism as engine-settings-confirm.ts's `inEffect`/`expectedMaxId` pairing.
    const expectedMaxId = await flagMaxIdOf(db, flag);
    if (enabled) {
      const secret = env.OPS_SESSION_SECRET ?? "";
      const token = String(form.get("confirm_token") ?? "");
      if (!token || !(await checkFlagConfirmToken(secret, session.csrf, token, flag, true, expectedMaxId))) {
        const issued = await issueFlagConfirmToken(secret, session.csrf, flag, true, expectedMaxId);
        return respond(await functionsView({ confirm: { flag, reason, token: issued } }));
      }
    }
    let outcome: { status: number; text: string; tone: "plain" | "bad" };
    try {
      await appendFlagChange(db, { flag, enabled, author: session.email, reason, expectedMaxId });
      outcome = { status: 200, tone: "plain", text: `${OPS_FLAGS[flag].label} turned ${enabled ? "on" : "off"}. The operator picks it up within a minute.` };
    } catch (e) {
      if (e instanceof FlagConflict) outcome = { status: 409, tone: "bad", text: "Not applied: someone changed this function meanwhile. Review it again below." };
      else if (e instanceof FlagOutcomeUnknown) outcome = { status: 503, tone: "bad", text: "Unknown whether this was written: the database did not say. Check the history below before trying again." };
      else outcome = { status: 400, tone: "bad", text: `Not applied: ${(e as Error).message}.` };
    }
    return respond(await functionsView({ notice: { text: outcome.text, tone: outcome.tone } }, outcome.status));
  }

  // ---- engine settings (spec 006, otto/mamoru#147) ----
  // The D1 templates with the code's recommended set first. The name is the code's: a D1 row carrying it is dropped.
  const withPresets = (rows: readonly TemplateRow[]): TemplateRow[] => [
    { name: RECOMMENDED_TEMPLATE, settings: RECOMMENDED_SETTINGS, source: "code", note: "Decision of 20 Oct (versions v1 beta, v2 prod)." },
    ...rows.filter((t) => t.name !== RECOMMENDED_TEMPLATE),
  ];
  const settingsView = async (over: Partial<Pick<SettingsPage, "draft" | "notice" | "confirm">> = {}, status = 200): Promise<SectionView> => {
    const db = env.MAMORU_DB;
    const versions = db ? await listVersions(db) : null;
    const stored = db ? await listTemplates(db) : null;
    const templates = stored === null ? null : withPresets(stored);
    const wantEnv: SettingsEnv = url.searchParams.get("env") === "beta" ? "beta" : "prod";
    const wantTemplate = url.searchParams.get("template");
    const fromTemplate = templates?.find((t) => t.name === wantTemplate);
    const activeAll = db && versions ? await inEffect(db) : { prod: { wide: null, canary: null }, beta: { wide: null, canary: null } };
    const active = activeAll[wantEnv].wide;
    const draft = over.draft ?? {
      env: wantEnv,
      // Start from what runs, so a change touches only what the person edits; with nothing written yet, from the
      // code defaults the operator runs, said as such.
      template: fromTemplate?.name ?? active?.template ?? "custom",
      settings: fromTemplate?.settings ?? active?.settings ?? DEFAULT_SETTINGS,
      canary: "",
      reason: "",
    };
    return { ...settingsSection({ versions, templates, active: activeAll, csrf: session.csrf, draft, ...over }), status };
  };

  if (sectionPath === "/ops/engine/settings" && request.method === "GET") {
    return flashed(await settingsView());
  }

  if ((actionPath === "/ops/settings/apply" || actionPath === "/ops/settings/rollback") && request.method === "POST") {
    if (!csrfOk || !form) return respond(await settingsView({ notice: { text: FLASH_COPY.bad, tone: "bad" } }, 403));
    const db = env.MAMORU_DB;
    if (!db) return respond(await settingsView({}, 503));
    const templates = withPresets((await listTemplates(db)) ?? []);
    let draft: SettingsPage["draft"];
    let rollbackOf: number | undefined;
    if (actionPath === "/ops/settings/rollback") {
      const id = Number(form.get("id"));
      const target = Number.isSafeInteger(id) ? await versionById(db, id) : null;
      if (!target) return respond(await settingsView({ notice: { text: "That version does not exist or cannot be read.", tone: "bad" } }, 400));
      rollbackOf = target.id;
      draft = { env: target.env, template: target.template, settings: target.settings, canary: target.accountKeys?.join("\n") ?? "", reason: String(form.get("reason") ?? "") };
    } else {
      const envField: SettingsEnv = form.get("env") === "beta" ? "beta" : "prod";
      draft = { env: envField, template: String(form.get("template") ?? "custom").slice(0, 120), settings: settingsFromForm(form), canary: String(form.get("canary") ?? ""), reason: String(form.get("reason") ?? "") };
      // A rollback confirmed through this form keeps its link only if it is still exactly that version.
      const back = Number(form.get("rollback_of"));
      const target = Number.isSafeInteger(back) && back > 0 ? await versionById(db, back) : null;
      const scope = (keys: readonly string[] | null) => JSON.stringify(keys && keys.length ? [...new Set(keys.map((k) => k.toLowerCase()))].sort() : null);
      const draftKeys = draft.canary.split(/\s+/).map((k) => k.trim()).filter(Boolean);
      if (target && target.env === draft.env && scope(target.accountKeys) === scope(draftKeys) && canonicalJson(target.settings) === canonicalJson(draft.settings)) rollbackOf = back;
      // otto/mamoru-astro#45: the set is checked and confirmed as it will be written. What the form does not carry
      // (re-range, bridge-out) comes from what the targeted accounts run now, and the weekly re-range cap goes into
      // that re-range. The confirm screen carries the result as is (kept_json), so a confirm never merges again. A
      // rollback is written as its target.
      if (!rollbackOf) {
        const weekly = maxPerWeekFromForm(form);
        // otto/mamoru-astro#48: the bridge deadlines, only when the field was edited; otherwise carried as they run.
        const bridgeIn = bridgeFromForm(form);
        const setsBridge = bridgeIn !== undefined && !(bridgeIn.sending === null && bridgeIn.burned === null);
        const keys = draft.canary.split(/\s+/).map((k) => k.trim()).filter(Boolean);
        let base: ReturnType<typeof keptFrom>;
        try {
          base = keptFrom((await inEffect(db))[draft.env], keys.length ? keys : null, { carried: [...KEPT_KEYS.filter((k) => k in draft.settings), ...(setsBridge ? ["bridge"] : [])], ownMaxPerWeek: weekly !== undefined });
        } catch (e) {
          return respond(await settingsView({ draft, notice: { text: `Not applied: ${(e as Error).message}.`, tone: "bad" } }, 400));
        }
        draft = { ...draft, settings: keepUnedited(withBridge(withMaxPerWeek(draft.settings, weekly, "rerange" in draft.settings ? draft.settings.rerange : base?.rerange), bridgeIn, base), base) };
        // An edited template is recorded as such, never under the name of a preset it no longer matches: compared as
        // that preset would be written (with what it does not carry kept), so the first POST and the confirm agree.
        // A name this code already wrote ("custom (from X)") comes back from the confirm screen and is kept as it is.
        const named = templates.find((t) => t.name === draft.template);
        const alreadyCustom = draft.template === "custom" || draft.template.startsWith("custom (from ");
        if (!alreadyCustom && (!named || canonicalJson(keepUnedited(named.settings, base)) !== canonicalJson(draft.settings))) draft = { ...draft, template: named ? `custom (from ${named.name})`.slice(0, 120) : "custom" };
      }
    }
    const errors = validateSettings(draft.settings);
    if (errors.length) return respond(await settingsView({ draft, notice: { text: `Not applied: ${errors.join("; ")}.`, tone: "bad" } }, 400));
    if (!draft.reason.trim()) return respond(await settingsView({ draft, notice: { text: "Not applied: say why.", tone: "bad" } }, 400));
    const accountKeys = draft.canary.split(/\s+/).map((k) => k.trim()).filter(Boolean);
    // Risky against what each affected account runs now; a risky change needs the token the confirm screen issued
    // for exactly this change, this session and the versions in effect then.
    // Read before the versions in effect: if anything is written after this, the guarded insert refuses.
    const expectedMaxId = await maxIdOf(db, draft.env);
    const now = (await inEffect(db))[draft.env];
    const change = { env: draft.env, accountKeys: accountKeys.length ? accountKeys : null, template: draft.template, settings: draft.settings, rollbackOf: rollbackOf ?? null };
    const risks = risksOf(change, now, DEFAULT_SETTINGS);
    if (risks.length) {
      const secret = env.OPS_SESSION_SECRET ?? "";
      const token = String(form.get("confirm_token") ?? "");
      if (!token || !(await checkConfirmToken(secret, session.csrf, token, change, now))) {
        const issued = await issueConfirmToken(secret, session.csrf, change, now);
        return respond(await settingsView({ draft, confirm: { risks, draft, token: issued, ...(rollbackOf ? { rollbackOf } : {}) } }));
      }
    }
    // The write decides the message; the page around it is read afterwards and can never turn a committed write
    // into "Not applied".
    let outcome: { status: number; text: string; tone: "plain" | "bad"; keepDraft: boolean };
    try {
      const id = await appendVersion(db, { env: draft.env, accountKeys: accountKeys.length ? accountKeys : null, template: draft.template, settings: draft.settings, author: session.email, reason: draft.reason, rollbackOf: rollbackOf ?? null, expectedMaxId });
      outcome = { status: 200, tone: "plain", keepDraft: false, text: `Version ${id} written for ${draft.env}${accountKeys.length ? ` (canary, ${accountKeys.length} account(s))` : ""}. The operator applies it within a minute.` };
    } catch (e) {
      if (e instanceof SettingsConflict) outcome = { status: 409, tone: "bad", keepDraft: true, text: "Not applied: someone changed the settings of this environment meanwhile. Review the change again against what is in effect now." };
      else if (e instanceof SettingsOutcomeUnknown) outcome = { status: 503, tone: "bad", keepDraft: false, text: "Unknown whether this was written: the database did not say. Check the history below before submitting anything again." };
      else outcome = { status: 400, tone: "bad", keepDraft: true, text: `Not applied: ${(e as Error).message}.` };
    }
    try {
      return respond(await settingsView({ ...(outcome.keepDraft ? { draft } : {}), notice: { text: outcome.text, tone: outcome.tone } }, outcome.status));
    } catch {
      return respond({ section: "settings", title: "Engine settings", html: noticeHtml(`${outcome.text} (The page could not be read; reload it.)`, { tone: outcome.tone }), status: outcome.status });
    }
  }

  // ---- Preview feedback (otto/mamoru-astro#66): notes pinned to staged previews, behind this same gate ----
  const fields = (): Record<string, string> => {
    const out: Record<string, string> = {};
    if (form) for (const [k, v] of form.entries()) if (typeof v === "string") out[k] = v;
    return out;
  };
  if (sectionPath === "/ops/preview-feedback" && request.method === "GET") {
    return flashed(feedbackSection(env.MAMORU_DB ? await listFeedback(env.MAMORU_DB) : null, session.csrf));
  }
  if (sectionPath === "/ops/feedback" && request.method === "GET") {
    return handleList(env.MAMORU_DB, url.searchParams.get("alias") ?? "", url.searchParams.get("path") ?? "");
  }
  if (url.pathname === "/ops/feedback/export.json" && request.method === "GET") {
    return handleExport(env.MAMORU_DB);
  }
  if (sectionPath === "/ops/feedback" && request.method === "POST") {
    if (!csrfOk) return CSRF_REFUSED();
    return handleCreate(env.MAMORU_DB, session.email, fields());
  }
  const statusMatch = /^\/ops\/feedback\/([^/]+)\/status$/.exec(url.pathname);
  if (statusMatch && request.method === "POST") {
    if (!csrfOk) return CSRF_REFUSED();
    const f = fields();
    const res = await handleStatus(env.MAMORU_DB, statusMatch[1] ?? "", f);
    if (f.back === "1" && res.ok) return new Response(null, { status: 303, headers: { location: "/ops/preview-feedback", "cache-control": "no-store" } });
    return res;
  }

  if (sectionPath === "/ops/archive" && request.method === "GET") {
    return flashed(archiveSection());
  }

  if (url.pathname === "/ops/metrics/snapshot" && request.method === "POST") {
    if (!csrfOk) return refuse("/ops", async () => pulseSection(await consoleModel(), new Date()));
    // Without D1 there is no row to write; the Infra cache is still refreshed.
    const outcome = await captureDaily(sources);
    if (!outcome.snapshot) await loadInfraReading(sources, true);
    return settle("/ops", "", async () => pulseSection(await consoleModel(), new Date()));
  }


  if (url.pathname === "/ops/remove" && request.method === "POST") {
    if (!csrfOk) return refuse("/ops/mails", () => mailsView("bad"));
    if (!env.WAITLIST) return respond(await mailsView(""));
    const email = normalizeEmail(String(form?.get("email") ?? ""));
    if (email && form?.get("list") === "signups") await deleteEntry(env.WAITLIST, email, SIGNUP_PREFIX);
    else if (email) await deleteEntry(env.WAITLIST, email);
    return settle("/ops/mails", "removed", () => mailsView("removed"));
  }

  if (url.pathname === "/ops/send" && request.method === "POST") {
    if (!csrfOk) return refuse("/ops/mails", () => mailsView("bad"));
    if (!env.WAITLIST) return respond(await mailsView(""));
    if (!loopsReady(env)) return settle("/ops/mails", "waiting", () => mailsView("waiting"));
    const { entries } = await listEntries(env.WAITLIST);
    let failed = false;
    let sent = 0;
    for (const entry of entries) {
      if (entry.note === "sent" || sent >= 25) continue;
      const result = await deliver(env, entry.email);
      if (result === "sent") {
        sent += 1;
        await writeEntry(env.WAITLIST, {
          ...entry,
          note: "sent",
          noteAt: new Date().toISOString(),
        });
      } else if (result === "failed") {
        failed = true;
        await writeEntry(env.WAITLIST, {
          ...entry,
          note: "failed",
          noteAt: new Date().toISOString(),
        });
      }
    }
    const outcome: Flash = failed ? "failed" : sent ? "sent" : "waiting";
    return settle("/ops/mails", outcome, () => mailsView(outcome));
  }

  if (sectionPath === "/ops/mails" && request.method === "GET") {
    const view = await mailsView(flash);
    return respond(view, flash ? [flashCookie("", secure)] : []);
  }

  return notFound();
}

const PREVIEW_STYLE =
  ".mamoru-preview{padding-bottom:3.25rem}" +
  ".mamoru-preview-bar{position:fixed;left:0;right:0;bottom:0;z-index:4;display:flex;justify-content:space-between;gap:1rem;flex-wrap:wrap;padding:.7rem 1.25rem;background:#f4f0e6;color:#0f0f0e;border-top:1px solid #d9d2c3;font:16px/1.4 Georgia,serif}" +
  ".mamoru-preview-bar a{color:#2f5d50}";

const PREVIEW_BAR =
  '<div class="mamoru-preview-bar"><span>Preview. This becomes the front page when the countdown ends.</span><a href="/ops">Back to ops</a></div>';

function notFound(): Response {
  return new Response("Not found.", {
    status: 404,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}

/**
 * HTML only. `no-transform` stops Cloudflare from injecting the Web Analytics
 * beacon. A short Permissions-Policy keeps the browser from appending feature
 * names it no longer understands.
 */
function finish(response: Response): Response {
  const type = response.headers.get("content-type") || "";
  if (!type.includes("text/html")) return response;
  const headers = new Headers(response.headers);
  const cache = headers.get("cache-control") ?? "no-store";
  if (!/\bno-transform\b/i.test(cache)) {
    headers.set("cache-control", `${cache}, no-transform`);
  }
  if (!headers.has("permissions-policy")) {
    headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function serveMark(request: Request, env: Env): Promise<Response> {
  const assetUrl = new URL("/mark-two-stones.png", request.url);
  const asset = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET" }));
  const type = asset.headers.get("content-type") || "";
  if (!asset.ok || !type.startsWith("image/")) return notFound();
  const headers = new Headers(asset.headers);
  headers.set("content-type", type);
  headers.set("cache-control", "public, max-age=86400");
  if (request.method === "HEAD") return new Response(null, { status: 200, headers });
  return new Response(asset.body, { status: 200, headers });
}

/**
 * True only for a verified, allowlisted /ops session — the same check
 * handleOps() itself requires before it ever reaches a section. Since `/`
 * is the real public homepage once OPEN_AT has passed, this is what lets a
 * signed-in operator force the QA override there; a stranger never has one.
 */
async function hasOpsSession(request: Request, env: Env): Promise<boolean> {
  const oauth = oauthConfig(env);
  if (!oauth) return false;
  const session = await openSession(oauth.sessionSecret, request.headers.get("cookie"));
  return Boolean(session && isAllowed(session.email, env.OPS_ALLOWED_EMAILS));
}

/**
 * The post-countdown page. Preview adds a private bar and noindex.
 * Before either, experiment variants are applied at the edge (see
 * src/exp-rewrite.ts). The QA override (`?exp=<id>:<variant>`) is allowed in
 * preview (always behind the /ops Google gate), on the staging channel's own
 * public "/" (staging exists precisely to look at something before it is
 * real), and — since this same function serves the real public "/" once
 * OPEN_AT has passed — for a request carrying a verified, allowlisted /ops
 * session even there. A stranger gets none of that: assignment, not override.
 */
async function serveSite(request: Request, env: Env, preview: boolean, ctx?: Background): Promise<Response> {
  const assetUrl = new URL("/open/index.html", request.url);
  const asset = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET" }));
  if (!asset.ok) return notFound();
  const baseHeaders = new Headers(asset.headers);
  baseHeaders.set("content-type", "text/html; charset=utf-8");
  baseHeaders.set("x-content-type-options", "nosniff");
  baseHeaders.set("referrer-policy", "strict-origin-when-cross-origin");
  baseHeaders.delete("content-length");

  // The page is held in memory so that a failure anywhere in the experiment path (KV, D1, the
  // session check, the rewriter) still serves the plain page: experiments never take the site down.
  const page = await asset.arrayBuffer();
  const plain = () => new Response(page, { status: asset.status, headers: baseHeaders });
  let expResponse: Response;
  try {
    const qaAllowed = preview || env.DEPLOY_CHANNEL === "staging" || (await hasOpsSession(request, env));
    expResponse = await applyExperiments(plain(), request, "/", {
      qaAllowed,
      db: env.MAMORU_DB,
      ctx,
      secret: env.EXP_VISITOR_SECRET,
      kv: env.WAITLIST,
    });
  } catch (e) {
    console.error("experiments_failed", e instanceof Error ? e.message : String(e));
    expResponse = plain();
  }
  const headers = new Headers(expResponse.headers);

  if (preview) {
    headers.set("cache-control", "no-store");
    headers.set("x-robots-tag", "noindex, nofollow");
    headers.delete("content-encoding");
    let html = await expResponse.text();
    const style = `<style>${PREVIEW_STYLE}</style>`;
    html = html.includes("</head>")
      ? html.replace("</head>", `${style}</head>`)
      : style + html;
    if (html.includes("<body>")) {
      html = html.replace("<body>", `<body class="mamoru-preview">${PREVIEW_BAR}`);
    } else if (/<body\s[^>]*>/i.test(html)) {
      html = html.replace(/<body\s[^>]*>/i, (tag) => `${tag}${PREVIEW_BAR}`);
    } else {
      html = PREVIEW_BAR + html;
    }
    if (request.method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    return new Response(html, { status: 200, headers });
  }
  // applyExperiments only adds Vary when a running experiment can differ by visitor; otherwise this stays publicly cacheable.
  if (!headers.has("vary")) {
    headers.set("cache-control", "public, max-age=0, must-revalidate");
  }
  if (request.method === "HEAD") {
    return new Response(null, { status: expResponse.status, headers });
  }
  return new Response(expResponse.body, { status: expResponse.status, headers });
}

const APP_HOST = "app.mamoru.lol";

const RETURN_TO = new Set([
  "https://mamoru.lol/ops",
  "https://mamoru.lol/ops/yield",
  "https://mamoru.lol/ops/mails",
  "https://mamoru.lol/ops/infra",
  "https://mamoru.lol/ops/money",
  "https://mamoru.lol/ops/money/funding",
  "https://mamoru.lol/ops/money/registry",
  "https://mamoru.lol/ops/engine/settings",
  "https://mamoru.lol/ops/engine/functions",
  "https://mamoru.lol/ops/experiments",
  "https://mamoru.lol/ops/functions",
  "https://mamoru.lol/ops/lab",
  "https://mamoru.lol/ops/landing",
  "https://mamoru.lol/ops/app",
  "https://mamoru.lol/ops/app/onboarding",
  "https://mamoru.lol/ops/app/dashboard",
]);

function allowedReturn(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.startsWith("https://mamoru.lol/ops/preview")) return raw;
  if (!RETURN_TO.has(raw)) return null;
  if (raw === "https://mamoru.lol/ops/landing" && isOpen()) return null;
  return raw;
}

/** The UI mockup, kept private under /ops/app for design iteration. */
function mockPageAsset(pathname: string): string | null {
  const path = pathname.replace(/\/+$/, "");
  if (path === "/ops/app") return "/app/index.html";
  if (path === "/ops/app/onboarding") return "/app/onboarding/index.html";
  if (path === "/ops/app/dashboard") return "/app/dashboard/index.html";
  return null;
}

function mockReturn(pathname: string): string {
  return `https://mamoru.lol${pathname.replace(/\/+$/, "")}`;
}

async function serveMock(request: Request, env: Env, assetPath: string): Promise<Response> {
  const assetUrl = new URL(assetPath, request.url);
  const asset = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET" }));
  if (!asset.ok) return notFound();
  const headers = new Headers(asset.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.delete("content-length");
  headers.set("cache-control", "no-store");
  headers.set("x-robots-tag", "noindex, nofollow");
  if (request.method === "HEAD") return new Response(null, { status: 200, headers });
  return new Response(asset.body, { status: 200, headers });
}

/**
 * A past page or one of its files from /ops/archive (src/archive.ts). Call only behind the session
 * gate. Pages get the archive bar so a snapshot is never taken for the live site.
 */
async function serveArchived(request: Request, env: Env, assetPath: string, bar: string | null): Promise<Response> {
  const asset = await env.ASSETS.fetch(new Request(new URL(assetPath, request.url).toString(), { method: "GET" }));
  if (!asset.ok) return notFound();
  const headers = new Headers(asset.headers);
  headers.delete("content-length");
  headers.set("cache-control", "no-store");
  headers.set("x-robots-tag", "noindex, nofollow");
  headers.set("referrer-policy", "no-referrer");
  if (bar) headers.set("content-type", "text/html; charset=utf-8");
  if (request.method === "HEAD") return new Response(null, { status: 200, headers });
  if (!bar) return new Response(asset.body, { status: 200, headers });
  headers.delete("content-encoding");
  return new HTMLRewriter()
    .on("body", {
      element(el: { append: (content: string, opts: { html: boolean }) => void }) {
        el.append(bar, { html: true });
      },
    })
    .transform(new Response(asset.body, { status: 200, headers }));
}

export default {
  async fetch(request: Request, env: Env, ctx?: Background): Promise<Response> {
    const blocked = await selfGate(request, env);
    if (blocked) return blocked;
    if (internalOnlyOnProd(new URL(request.url).pathname, env)) {
      // Same shape as any other 404 here: through finish/withStagingMeta, and no body on HEAD.
      const nf = notFound();
      const res = request.method === "HEAD" ? new Response(null, { status: 404, headers: nf.headers }) : nf;
      return withStagingMeta(finish(res), env, request);
    }
    return withStagingMeta(finish(await dispatch(request, env, ctx)), env, request);
  },

  /** Cron: upserts today's metrics_daily row. The 00:05 UTC run also settles yesterday's DAU. */
  async scheduled(event: { cron: string }, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    const sources = { rpcUrl: env.BASE_RPC_URL, ethRpcUrls: env.ETHEREUM_RPC_URLS, monadRpcUrls: env.MONAD_RPC_URLS, db: env.MAMORU_DB, kv: env.WAITLIST };
    ctx.waitUntil(
      captureDaily(sources, { settleYesterday: event.cron === "5 0 * * *" }).then((outcome) => {
        if (!outcome.ok && outcome.reason !== "no-db") console.error("metrics_capture_failed", outcome.reason);
      }),
    );
    if (event.cron === "0 * * * *") ctx.waitUntil(tellSignups(env));
  },
};

/** otto/mamoru#667: while sign-ups are open, whoever waits for them hears about it, once. Off until the template exists. */
async function tellSignups(env: Env): Promise<void> {
  const template = env.LOOPS_SIGNUPS_ID;
  if (!env.WAITLIST || !env.LOOPS_API_KEY || !template) return;
  try {
    const done = await noticeSignups(env.WAITLIST, await signupRoom(env.MAMORU_DB), async (email, at) => deliver(env, email, template, await noticeKey(email, at)));
    if (done.sent || done.failed) console.log("signups_notice", done.sent, done.failed);
  } catch {
    console.error("signups_notice_failed");
  }
}

async function dispatch(request: Request, env: Env, ctx?: Background): Promise<Response> {
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const path = url.pathname;
    const lower = path.toLowerCase();

    if (host === "www.mamoru.lol") {
      const dest = new URL(request.url);
      dest.protocol = "https:";
      dest.hostname = "mamoru.lol";
      return Response.redirect(dest.toString(), 308);
    }

    if (lower === "/favicon.ico" && (request.method === "GET" || request.method === "HEAD")) {
      return serveMark(request, env);
    }

    // /app does not exist. Not on the apex, not on the app host.
    if (lower === "/app" || lower.startsWith("/app/")) return notFound();

    // app.mamoru.lol belongs to the mamoru-app Worker. Nothing here answers it.
    if (host === APP_HOST) return notFound();

    // otto/mamoru-astro#28: the Lab runner API is HMAC-signed, never session-gated — it must never pass through
    // handleOps (which fails closed to the Google flow when GOOGLE_* is unset, and otherwise requires a
    // session cookie). A request here with only a session cookie and no signature is refused by lab-runner-auth.ts,
    // not treated as authenticated.
    if (lower.startsWith("/ops/lab/runner/")) {
      return handleLabRunner(request, env);
    }

    if (path === "/ops" || path.startsWith("/ops/")) {
      return handleOps(request, env, ctx);
    }

    if (path === "/api/notify") return notifyRoute(request, env, ctx);

    if (path === "/api/exp/event") return handleExpEvent(request, env, ctx);

    if (path === "/api/visit") return handleVisit(request, env, ctx);

    const doc = homeDocument(path);
    if (doc === "hidden") return notFound();
    if (doc === "site" && (request.method === "GET" || request.method === "HEAD")) {
      return markHome(await serveSite(request, env, false, ctx), "site");
    }
    const asset = await env.ASSETS.fetch(request);
    return doc === "teaser" ? markHome(asset, "teaser", true) : asset;
}

/** Tells the countdown which page / serves right now, so it reloads on the server's clock. */
function markHome(response: Response, doc: "site" | "teaser", noStore = false): Response {
  const headers = new Headers(response.headers);
  headers.set("x-mamoru-home", doc);
  if (noStore) headers.set("cache-control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
