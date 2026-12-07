/**
 * Staging preview channel.
 *
 * The `staging` branch deploys a second Worker, `mamoru-lol-staging`
 * (wrangler env `staging`), on workers.dev only. It never serves eyeball
 * traffic on its own: every response is noindexed, and any document request
 * must carry its shared secret in the X-Mamoru-Staging-Secret header. This
 * Worker (prod) is the only caller that holds it, and attaches it on every
 * request it proxies in, over the STAGING service binding or the STAGING_URL
 * fallback fetch. Pull request branches never run on that Worker: aliases live
 * on a separate one, `mamoru-lol-previews` (env `previews`, no bindings), with
 * its own secret, so a hostile branch can leak only other preview builds.
 *
 * A preview is two documents (otto/mamoru-astro#66), both behind the exact
 * Google session gate `handleOps()` enforces for `/ops`:
 *
 *   - `/ops/preview[/@<alias>]/<path>`: a trusted SHELL (preview-shell.ts) with
 *     the banner, the CSRF token and every /ops/feedback call. It never runs
 *     staged code.
 *   - `/ops/preview-frame[/@<alias>]/<path>`: the staged HTML, in an <iframe>
 *     of the shell, under `Content-Security-Policy: sandbox` without
 *     allow-same-origin (an opaque origin: no /ops reads, no session cookie).
 *     HTML gets `<base href=origin>` (the staged build loads its own assets
 *     from its own origin by their unprefixed paths) and the feedback overlay
 *     inline; the overlay talks to the shell by postMessage only.
 *
 * Every upstream fetch uses redirect "manual": a redirect to the same origin
 * becomes a frame path, any other is a 502, so the secret is never forwarded.
 * Paths are joined to a fixed origin by concatenation after normalisation.
 *
 * Asset requests (css/js/fonts/images) go straight to the staging origin and
 * carry no secret, so the staging Worker's self-gate exempts plain static
 * asset paths by extension (and answers them with CORS for the opaque frame).
 * Only generic build output is reachable that way; every HTML/document route,
 * including `/`, still requires the secret.
 */

import { OVERLAY_JS } from "./preview-overlay";
import { esc, sameSecret } from "./text";

export const STAGING_PROXY_HEADER = "x-mamoru-staging-secret";
const SHA_HEADER = "x-mamoru-staging-sha";
const DEPLOYED_HEADER = "x-mamoru-staging-deployed-at";
export const PREVIEW_PREFIX = "/ops/preview";
/** The untrusted half of a preview: staged HTML in a sandboxed frame. `/ops/preview/*` is the trusted shell around it. */
export const FRAME_PREFIX = "/ops/preview-frame";

const ASSET_EXTENSIONS =
  /\.(css|m?js|map|png|jpe?g|webp|gif|avif|svg|ico|woff2?|ttf|otf|json|txt|webmanifest)$/i;

export interface StagingSelfEnv {
  DEPLOY_CHANNEL?: string;
  STAGING_PROXY_SECRET?: string;
  /** Set only on the `mamoru-lol-previews` Worker (otto/mamoru-astro#66): its own secret, never the staging one. */
  PREVIEWS_PROXY_SECRET?: string;
  GIT_SHA?: string;
  DEPLOYED_AT?: string;
}

function isStagingChannel(env: StagingSelfEnv): boolean {
  return env.DEPLOY_CHANNEL === "staging";
}

/**
 * Design explorations under /explore/ (sample data, for Ot and Brais) live on the staging/previews channels only,
 * seen through the gated /ops/preview. Production answers them 404 even if a staging merge ever carries the pages
 * into main, so they can never be public on mamoru.lol.
 */
export function internalOnlyOnProd(pathname: string, env: StagingSelfEnv): boolean {
  if (isStagingChannel(env)) return false;
  // Match on the decoded, slash-collapsed, lowercased form so /%65xplore/, //explore/ or /EXPLORE/ cannot slip past;
  // a path that does not decode is refused too (fail closed).
  let p: string;
  try {
    p = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  p = p.replace(/\\/g, "/").replace(/\/{2,}/g, "/").toLowerCase();
  // Also /explore.html and any other /explore.<ext> sibling the static build might emit.
  return p === "/explore" || p.startsWith("/explore/") || p.startsWith("/explore.");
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
  const secret = env.PREVIEWS_PROXY_SECRET || env.STAGING_PROXY_SECRET;
  const provided = request.headers.get(STAGING_PROXY_HEADER) ?? "";
  if (!secret || !(await sameSecret(provided, secret))) return refused();
  return null;
}

/** Marks every response leaving the staging channel. A no-op for prod. */
export function withStagingMeta(response: Response, env: StagingSelfEnv, request?: Request): Response {
  if (!isStagingChannel(env)) return response;
  const headers = new Headers(response.headers);
  // The preview frame is a sandboxed (opaque-origin) document: its fonts need CORS. Plain build output only.
  if (request && isStaticAsset(new URL(request.url).pathname)) headers.set("access-control-allow-origin", "*");
  headers.set("x-robots-tag", "noindex, nofollow");
  headers.set(SHA_HEADER, env.GIT_SHA || "unknown");
  headers.set(DEPLOYED_HEADER, env.DEPLOYED_AT || "unknown");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function isFramePath(pathname: string): boolean {
  return pathname === FRAME_PREFIX || pathname.startsWith(`${FRAME_PREFIX}/`);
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
  /** The separate `mamoru-lol-previews` Worker (aliases only) and its own secret. */
  PREVIEWS_BASE_URL?: string;
  PREVIEWS_PROXY_SECRET?: string;
}

export const PREVIEW_ALIAS_RE = /^[a-z0-9-]{1,40}$/;
/** Names that are never a preview alias: `staging` is the plain /ops/preview, the rest are channel words. */
export const RESERVED_ALIASES: ReadonlySet<string> = new Set(["staging", "main", "prod", "previews", "www"]);

export function validPreviewAlias(alias: string): boolean {
  return PREVIEW_ALIAS_RE.test(alias) && !RESERVED_ALIASES.has(alias);
}

export interface PreviewTarget {
  /** `staging` for the plain /ops/preview, else the previews Worker's alias. */
  alias: string;
  /** Path inside the staged site: exactly one leading "/", no query. */
  inner: string;
}

/**
 * One leading slash, runs of slashes collapsed, no backslash and no control character: the path is later joined to
 * a fixed origin by concatenation, so it can only ever name a path on that host. Null refuses the request.
 */
export function normalizeInner(raw: string): string | null {
  if (raw.includes("\\") || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  return "/" + raw.replace(/^\/+/, "").replace(/\/{2,}/g, "/");
}

/** `/ops/preview/@pr-66/open` -> { alias: "pr-66", inner: "/open" }. A bad or reserved alias, or a bad path, is null (404). */
export function parsePreviewTarget(pathname: string, prefix: string = PREVIEW_PREFIX): PreviewTarget | null {
  const rest = pathname.slice(prefix.length) || "/";
  if (rest.startsWith("/@")) {
    const slash = rest.indexOf("/", 2);
    const alias = rest.slice(2, slash < 0 ? undefined : slash);
    if (!validPreviewAlias(alias)) return null;
    const inner = normalizeInner(slash < 0 ? "/" : rest.slice(slash));
    return inner ? { alias, inner } : null;
  }
  const inner = normalizeInner(rest);
  return inner ? { alias: "staging", inner } : null;
}

/** Origin of a preview alias: `https://<alias>-<previews host>`. Null without a usable https base or a valid alias. */
export function aliasOrigin(baseUrl: string | undefined, alias: string): string | null {
  if (!baseUrl || !validPreviewAlias(alias)) return null;
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== "https:") return null;
    return `https://${alias}-${u.host}`;
  } catch {
    return null;
  }
}

interface Upstream {
  response: Response;
  /** The full URL that was requested: a redirect's Location is resolved against it. */
  url: string;
  /** The origin the request went to: a redirect is followed only toward this one, and only as a preview path. */
  origin: string;
}

/** Never follows a redirect: the secret header must not leave the upstream it was meant for. */
async function fetchUpstream(env: ProxyEnv, inner: string, search: string, method: string, alias: string): Promise<Upstream | null> {
  const path = inner + search;
  if (alias !== "staging") {
    const secret = env.PREVIEWS_PROXY_SECRET;
    const origin = aliasOrigin(env.PREVIEWS_BASE_URL, alias);
    if (!secret || !origin) return null;
    const init = { method, redirect: "manual", headers: new Headers({ [STAGING_PROXY_HEADER]: secret }) } as RequestInit;
    return { response: await fetch(origin + path, init), origin, url: origin + path };
  }
  const secret = env.STAGING_PROXY_SECRET;
  if (!secret) return null;
  const init = { method, redirect: "manual", headers: new Headers({ [STAGING_PROXY_HEADER]: secret }) } as RequestInit;
  if (env.STAGING) {
    const origin = "https://staging.internal";
    return { response: await env.STAGING.fetch(origin + path, init), origin, url: origin + path };
  }
  if (env.STAGING_URL) {
    let origin: string;
    try {
      origin = new URL(env.STAGING_URL).origin;
    } catch {
      return null;
    }
    return { response: await fetch(origin + path, init), origin, url: origin + path };
  }
  return null;
}

/**
 * What may cross from upstream to the mamoru.lol origin. Everything else (Set-Cookie, Clear-Site-Data, Refresh, Link,
 * Content-Security-Policy*, Permissions-Policy, ...) is dropped: those headers would act on /ops' own origin.
 */
const PASS_HEADERS = ["content-type", "content-language", "etag", "last-modified", "vary"];
const PASS_HEADERS_BODY = [...PASS_HEADERS, "content-encoding"];

export function allowedHeaders(from: Headers, names: readonly string[] = PASS_HEADERS): Headers {
  const out = new Headers();
  for (const name of names) {
    const value = from.get(name);
    if (value !== null) out.set(name, value);
  }
  return out;
}

const NO_STORE = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };

function plain(status: number, text: string): Response {
  return new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", ...NO_STORE } });
}

/**
 * The frame's response header: a sandbox without allow-same-origin gives the staged document an opaque origin, so
 * it cannot read /ops pages, the CSRF token in the shell, or send the session cookie (SameSite=Lax, cross-site).
 * No allow-top-navigation: staged code cannot navigate the shell away either.
 */
export const FRAME_CSP = "sandbox allow-scripts allow-forms allow-popups allow-modals; frame-ancestors 'self'";

function injectBase(href: string) {
  return {
    element(el: { prepend: (content: string, opts: { html: boolean }) => void }) {
      el.prepend(`<base href="${esc(href)}">`, { html: true });
    },
  };
}

/** The overlay rides inline (an opaque-origin document has no cookie to fetch a gated script). Nothing secret in its config. */
function injectOverlay(cfg: { alias: string; sha: string; deployedAt: string; inner: string; search: string }) {
  const js = OVERLAY_JS.replaceAll("</script", "<\\/script");
  return {
    element(el: { append: (content: string, opts: { html: boolean }) => void }) {
      el.append(`<script data-cfg="${esc(JSON.stringify(cfg))}">${js}</script>`, { html: true });
    },
  };
}

function unavailable(): Response {
  return plain(503, "The staging preview is not configured.");
}

/** A 3xx from upstream: to the same origin it becomes a frame path, to anywhere else it is a 502 and is not followed. */
function redirected(up: Upstream, alias: string): Response {
  const location = up.response.headers.get("location");
  if (!location) return plain(502, "Bad upstream redirect.");
  let target: URL;
  try {
    target = new URL(location, up.url);
  } catch {
    return plain(502, "Bad upstream redirect.");
  }
  if (target.origin !== up.origin) return plain(502, "Bad upstream redirect.");
  const inner = normalizeInner(target.pathname);
  if (!inner) return plain(502, "Bad upstream redirect.");
  const seg = alias === "staging" ? "" : `/@${alias}`;
  const headers = new Headers({ location: `${FRAME_PREFIX}${seg}${inner}${target.search}`, ...NO_STORE });
  return new Response(null, { status: up.response.status, headers });
}

/**
 * Proxies an already-authenticated, allowlisted request under /ops/preview-frame to the staging Worker (or, for
 * `/@<alias>/`, the previews Worker) and returns the staged document for the sandboxed frame. Call only after the
 * same checks `/ops` itself uses (session + isAllowed) have passed. The shell (preview-shell.ts) is what a reviewer
 * opens; this is the part that runs untrusted code, so every response carries FRAME_CSP.
 */
export async function proxyPreview(request: Request, env: ProxyEnv, url: URL): Promise<Response> {
  const target = parsePreviewTarget(url.pathname, FRAME_PREFIX);
  if (!target) return plain(404, "Not found.");
  const up = await fetchUpstream(env, target.inner, url.search, request.method, target.alias);
  if (!up) return unavailable();
  const { response: upstream } = up;
  if (upstream.status >= 300 && upstream.status < 400) return redirected(up, target.alias);

  const type = upstream.headers.get("content-type") || "";
  const isHtml = type.includes("text/html");
  // Allowlist, never a copy: a rewritten HTML body is re-encoded by the runtime, so it keeps no content-encoding.
  const headers = allowedHeaders(upstream.headers, isHtml ? PASS_HEADERS : PASS_HEADERS_BODY);
  headers.set("cache-control", "no-store");
  headers.set("x-robots-tag", "noindex, nofollow");
  headers.set("content-security-policy", FRAME_CSP);
  headers.set("x-content-type-options", "nosniff");

  if (!isHtml) {
    return new Response(request.method === "HEAD" ? null : upstream.body, { status: upstream.status, headers });
  }

  if (request.method === "HEAD") return new Response(null, { status: upstream.status, headers });

  const fullSha = upstream.headers.get(SHA_HEADER) || "";
  const deployedAt = upstream.headers.get(DEPLOYED_HEADER) || "";
  const base =
    target.alias === "staging" ? env.STAGING_BASE_URL || env.STAGING_URL || "/" : aliasOrigin(env.PREVIEWS_BASE_URL, target.alias) || "/";
  return new HTMLRewriter()
    .on("head", injectBase(base))
    .on(
      "body",
      injectOverlay({
        alias: target.alias,
        sha: fullSha.slice(0, 40),
        deployedAt: deployedAt.slice(0, 40),
        inner: target.inner,
        search: url.search,
      }),
    )
    .transform(new Response(upstream.body, { status: upstream.status, headers }));
}
