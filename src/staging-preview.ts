/**
 * Staging preview channel.
 *
 * The `staging` branch deploys a second Worker, `mamoru-lol-staging`
 * (wrangler env `staging`), on workers.dev only. It never serves eyeball
 * traffic on its own: every response is noindexed, and any document request
 * must carry STAGING_PROXY_SECRET in the X-Mamoru-Staging-Secret header.
 * This Worker (prod) is the only caller that holds that secret, and it
 * attaches it on every request it proxies in, whether over the STAGING
 * service binding or the STAGING_URL fallback fetch.
 *
 * `/ops/preview` and `/ops/preview/*` sit behind the exact Google session
 * gate `handleOps()` already enforces for `/ops` (see worker.ts), then proxy
 * to staging and rewrite the response:
 *
 *   - Non-HTML (assets) pass through unchanged.
 *   - HTML gets a cross-origin `<base href="https://<staging>.workers.dev/">`
 *     prepended to <head>, so the browser loads the staged build's own
 *     CSS/JS/fonts/images straight from the staging Worker by their
 *     original, unprefixed paths. Rewriting every absolute href/src (and
 *     url() inside CSS) the `staging` branch might ever emit is not robust
 *     to future changes there; <base> sidesteps that entirely.
 *   - A fixed "STAGING preview · <sha> · <deployed at>" banner is appended
 *     to <body> via HTMLRewriter.
 *
 * `/ops/preview/@<alias>/<path>` targets a disposable wrangler preview alias
 * of the staging Worker instead of the `staging` branch's deployment
 * (`https://<alias>-mamoru-lol-staging.<account>.workers.dev`, derived from
 * STAGING_BASE_URL), so a pull request branch can be looked at without
 * touching `staging`. The staging secret travels the same way; the alias
 * version is the same Worker, so its secrets and self-gate are identical.
 * HTML under /ops/preview also gets the feedback overlay (preview-overlay.ts,
 * otto/mamoru-astro#66), loaded from this Worker by an absolute URL because
 * <base> would otherwise point a relative one at staging.
 *
 * Trade-off from the <base> approach: asset requests (css/js/fonts/images)
 * go directly to the staging workers.dev origin and do not carry the
 * secret, so the staging Worker's self-gate exempts plain static-asset
 * paths by extension. Only generic build output is reachable that way,
 * nothing from the page itself (copy, markup, data) — every HTML/document
 * route on staging, including `/`, still requires the secret. Reaching the
 * rendered page at all still requires the prod Google session.
 */

import { OVERLAY_PATH } from "./preview-overlay";
import { esc, sameSecret } from "./text";

export const STAGING_PROXY_HEADER = "x-mamoru-staging-secret";
const SHA_HEADER = "x-mamoru-staging-sha";
const DEPLOYED_HEADER = "x-mamoru-staging-deployed-at";
export const PREVIEW_PREFIX = "/ops/preview";

const ASSET_EXTENSIONS =
  /\.(css|m?js|map|png|jpe?g|webp|gif|avif|svg|ico|woff2?|ttf|otf|json|txt|webmanifest)$/i;

export interface StagingSelfEnv {
  DEPLOY_CHANNEL?: string;
  STAGING_PROXY_SECRET?: string;
  GIT_SHA?: string;
  DEPLOYED_AT?: string;
}

function isStagingChannel(env: StagingSelfEnv): boolean {
  return env.DEPLOY_CHANNEL === "staging";
}

function isStaticAsset(pathname: string): boolean {
  return ASSET_EXTENSIONS.test(pathname);
}

function refused(): Response {
  return new Response("Not found.", {
    status: 403,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}

/**
 * Call first in fetch(), on every deployment. A no-op unless this
 * deployment is the staging channel (DEPLOY_CHANNEL === "staging"); on
 * staging, refuses any document request without the shared secret.
 */
export async function selfGate(request: Request, env: StagingSelfEnv): Promise<Response | null> {
  if (!isStagingChannel(env)) return null;
  const pathname = new URL(request.url).pathname;
  if (isStaticAsset(pathname)) return null;
  const secret = env.STAGING_PROXY_SECRET;
  const provided = request.headers.get(STAGING_PROXY_HEADER) ?? "";
  if (!secret || !(await sameSecret(provided, secret))) return refused();
  return null;
}

/** Marks every response leaving the staging channel. A no-op for prod. */
export function withStagingMeta(response: Response, env: StagingSelfEnv): Response {
  if (!isStagingChannel(env)) return response;
  const headers = new Headers(response.headers);
  headers.set("x-robots-tag", "noindex, nofollow");
  headers.set(SHA_HEADER, env.GIT_SHA || "unknown");
  headers.set(DEPLOYED_HEADER, env.DEPLOYED_AT || "unknown");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function isPreviewPath(pathname: string): boolean {
  return pathname === PREVIEW_PREFIX || pathname.startsWith(`${PREVIEW_PREFIX}/`);
}

/** The OAuth `next` to return to after sign-in, for any preview sub-path. */
export function previewReturnUrl(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return `https://mamoru.lol${trimmed || PREVIEW_PREFIX}`;
}

export interface ProxyEnv {
  STAGING?: Fetcher;
  STAGING_URL?: string;
  STAGING_PROXY_SECRET?: string;
  STAGING_BASE_URL?: string;
}

export const PREVIEW_ALIAS_RE = /^[a-z0-9-]{1,40}$/;

export interface PreviewTarget {
  /** `staging` for the plain /ops/preview, else the wrangler preview alias. */
  alias: string;
  /** Path inside the staged site, always starting with "/", no query. */
  inner: string;
}

/** `/ops/preview/@pr-66/open` -> { alias: "pr-66", inner: "/open" }. A malformed alias is null (the caller answers 404). */
export function parsePreviewTarget(pathname: string): PreviewTarget | null {
  const rest = pathname.slice(PREVIEW_PREFIX.length) || "/";
  if (rest.startsWith("/@")) {
    const slash = rest.indexOf("/", 2);
    const alias = rest.slice(2, slash < 0 ? undefined : slash);
    if (!PREVIEW_ALIAS_RE.test(alias)) return null;
    return { alias, inner: slash < 0 ? "/" : rest.slice(slash) };
  }
  return { alias: "staging", inner: rest };
}

/** Origin of a preview alias of the staging Worker: `https://<alias>-<staging host>`. Null without a usable https base. */
export function aliasOrigin(baseUrl: string | undefined, alias: string): string | null {
  if (!baseUrl || !PREVIEW_ALIAS_RE.test(alias)) return null;
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== "https:") return null;
    return `https://${alias}-${u.host}`;
  } catch {
    return null;
  }
}

async function fetchStaging(env: ProxyEnv, path: string, method: string, alias = "staging"): Promise<Response | null> {
  const secret = env.STAGING_PROXY_SECRET;
  if (!secret) return null;
  const headers = new Headers({ [STAGING_PROXY_HEADER]: secret });
  const init = { method, headers } as RequestInit;
  if (alias !== "staging") {
    const origin = aliasOrigin(env.STAGING_BASE_URL, alias);
    return origin ? fetch(new URL(path, `${origin}/`).toString(), init) : null;
  }
  if (env.STAGING) {
    return env.STAGING.fetch(new URL(path, "https://staging.internal/").toString(), init);
  }
  if (env.STAGING_URL) {
    return fetch(new URL(path, env.STAGING_URL).toString(), init);
  }
  return null;
}

const BANNER_STYLE =
  ".mamoru-staging-banner{position:fixed;left:0;right:0;top:0;z-index:2147483647;" +
  "display:flex;justify-content:center;padding:.4rem .8rem;background:#1c1c1c;" +
  "color:#f4f0e6;font:12px/1.4 -apple-system,Segoe UI,sans-serif;letter-spacing:.02em}";

function injectBase(href: string) {
  return {
    element(el: { prepend: (content: string, opts: { html: boolean }) => void }) {
      el.prepend(`<base href="${href}">`, { html: true });
    },
  };
}

function injectBanner(label: string) {
  return {
    element(el: { append: (content: string, opts: { html: boolean }) => void }) {
      el.append(`<style>${BANNER_STYLE}</style><div class="mamoru-staging-banner">${label}</div>`, {
        html: true,
      });
    },
  };
}

function injectOverlay(origin: string, cfg: { csrf: string; alias: string; sha: string; inner: string }) {
  return {
    element(el: { append: (content: string, opts: { html: boolean }) => void }) {
      el.append(`<script defer src="${esc(origin)}${OVERLAY_PATH}" data-cfg="${esc(JSON.stringify(cfg))}"></script>`, {
        html: true,
      });
    },
  };
}

function unavailable(): Response {
  return new Response("The staging preview is not configured.", {
    status: 503,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}

/**
 * Proxies an already-authenticated, allowlisted request under /ops/preview
 * to the staging Worker. Call only after the same checks `/ops` itself uses
 * (session + isAllowed) have passed.
 */
export async function proxyPreview(
  request: Request,
  env: ProxyEnv,
  url: URL,
  overlay?: { csrf: string },
): Promise<Response> {
  const target = parsePreviewTarget(url.pathname);
  if (!target) return new Response("Not found.", { status: 404, headers: { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } });
  const upstream = await fetchStaging(env, target.inner + url.search, request.method, target.alias);
  if (!upstream) return unavailable();

  const headers = new Headers(upstream.headers);
  headers.set("cache-control", "no-store");
  headers.set("x-robots-tag", "noindex, nofollow");
  headers.delete("content-length");

  const type = headers.get("content-type") || "";
  if (!type.includes("text/html")) {
    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      headers,
    });
  }

  headers.delete("content-encoding");
  if (request.method === "HEAD") {
    return new Response(null, { status: upstream.status, headers });
  }

  const fullSha = upstream.headers.get(SHA_HEADER) || "unknown";
  const sha = fullSha.slice(0, 12);
  const deployedAt = upstream.headers.get(DEPLOYED_HEADER) || "unknown";
  const stagingBase = env.STAGING_BASE_URL || env.STAGING_URL || "/";
  const base = (target.alias !== "staging" && aliasOrigin(env.STAGING_BASE_URL, target.alias)) || stagingBase;
  const label = target.alias === "staging" ? "STAGING preview" : `PREVIEW ${esc(target.alias)}`;
  const rewriter = new HTMLRewriter()
    .on("head", injectBase(base))
    .on("body", injectBanner(`${label} &middot; ${esc(sha)} &middot; ${esc(deployedAt)}`));
  if (overlay) {
    rewriter.on(
      "body",
      injectOverlay(url.origin, { csrf: overlay.csrf, alias: target.alias, sha: fullSha === "unknown" ? "" : fullSha.slice(0, 40), inner: target.inner }),
    );
  }
  return rewriter.transform(new Response(upstream.body, { status: upstream.status, headers }));
}
