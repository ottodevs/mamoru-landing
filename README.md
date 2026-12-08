# Mamoru website

Source of [mamoru.lol](https://mamoru.lol), the website of [Mamoru](https://github.com/ottodevs/mamoru): automated, non-custodial savings. It serves the landing page, the deck (`/deck`), the legal pages (`/terms`, `/privacy`, `/risks`) and a private ops console at `/ops` (Google sign-in, allowlist only). The app itself is [app.mamoru.lol](https://app.mamoru.lol), code in [ottodevs/mamoru](https://github.com/ottodevs/mamoru).

Built with [Astro](https://astro.build) and served by a Cloudflare Worker. A push to `main` deploys to mamoru.lol.

## Channels: prod (main) / staging (staging → /ops/preview)

| Channel | Branch | Worker | Reachable at |
|---|---|---|---|
| prod | `main` | `mamoru-lol` | [mamoru.lol](https://mamoru.lol) |
| staging | `staging` | `mamoru-lol-staging` (env `staging`) | `https://mamoru-lol-staging.ottodevs.workers.dev`, previewed at `/ops/preview` on prod |

The staging Worker is workers.dev-only (no custom domain) and is not meant to be
browsed directly: every response is `X-Robots-Tag: noindex`, and anything other
than a plain static asset (css/js/fonts/images) is refused with 403 unless the
request carries the shared `STAGING_PROXY_SECRET` in the
`X-Mamoru-Staging-Secret` header. Only the prod Worker holds that secret.

To see what's on `staging`, sign in at [mamoru.lol/ops](https://mamoru.lol/ops)
(Google, same allowlist as the rest of `/ops`) and open
[mamoru.lol/ops/preview](https://mamoru.lol/ops/preview). Prod proxies the
request to staging over a Service Binding (`STAGING`, falling back to a plain
fetch against `STAGING_URL`/`STAGING_BASE_URL` if the binding is ever
unavailable), and stamps the response with a fixed "STAGING preview · `<sha>` ·
`<deployed at>`" banner. See `src/staging-preview.ts` for the gate, the proxy,
and why it uses a cross-origin `<base href>` instead of rewriting every asset
path (staged CSS/JS/fonts/images load straight from the staging Worker; only
generic build output is reachable that way, nothing from the page itself).

Staging is not bound to `WAITLIST`/`LOOPS_*`/`GOOGLE_*`: a staged build can
never write a real signup, send a real email, or open its own `/ops`.

Pushing `staging` deploys `--env staging` automatically; see
`ops/github-deploy-staging.sh` and `ops/README.md` for the lady-side watcher.

### Disposable previews and reviewer feedback (otto/mamoru-astro#66)

A preview is two documents, both behind the Google gate:

- `/ops/preview[/@<alias>]/<path>`: a trusted **shell** from this Worker. Banner, the session's CSRF token, every
  `/ops/feedback` call, and an `<iframe>` pointing at the frame. It never runs staged code.
- `/ops/preview-frame[/@<alias>]/<path>`: the staged HTML, proxied with `<base href>` and the feedback overlay inline,
  under `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-modals` (no allow-same-origin, no
  allow-top-navigation). The document has an opaque origin: it cannot read `/ops`, the shell, or the CSRF token, and the
  `SameSite=Lax` session cookie is not sent for its requests. It holds only alias, sha and page path.

The overlay (`src/preview-overlay.ts`) draws the picking, box, form and pins, and talks to the shell by `postMessage`
only. The shell (`src/preview-shell.ts`) accepts a message only from its own iframe window, validates shape and bounds,
takes the alias from its own URL, caps note creation (30 per 10 minutes, also enforced per author server side), and
answers the frame with note data for that alias and page. Same-site links inside the frame go through the shell, which
updates the frame and the address bar. Staged code can forge a note message: it can only create notes attributed to the
reviewer looking at it, inside those caps.

Upstream fetches use `redirect: "manual"`: a 3xx is resolved against the full upstream URL, must stay on that origin,
and is mapped (path normalised, query kept) into the frame prefix; anything else is a 502, so the secret header is never
forwarded. Paths are normalised (one leading slash, no backslash) and joined to a fixed origin. Only an allowlist of
upstream headers crosses (content-type, content-language, etag, last-modified, vary, and content-encoding for passthrough
assets); Set-Cookie, Clear-Site-Data, Refresh, Link, CSP and the rest would act on mamoru.lol and are dropped.

The shell reads notes only for the page it knows (the server-validated initial path, then a validated navigate or hello),
never for a path the frame names in a `list` message, and hands the frame notes without the author. Residual: a hostile
page can claim another path of its own alias through hello and read those notes' bodies. Dot segments (also `%2e`) are
refused in hello and navigate. Creating a note is one atomic SQL statement that checks the 30-per-10-minutes cap.

**Aliases run on a separate Worker, with trusted code.** A branch's code can read every secret and binding of the Worker
it runs on, so pull request branches never run on `mamoru-lol-staging`, and never run as a Worker at all: the previews
Worker (`mamoru-lol-previews`, wrangler env `previews`: no bindings, no cron, workers.dev only, its own
`PREVIEWS_PROXY_SECRET`, prod holds the same value) always runs the code and config from `main`; a branch contributes
only its built static assets. A leaked previews secret exposes only other preview builds, never staging or prod.
Aliases are built and uploaded by GitHub Actions, never on a dev or coordinator host (otto/mamoru-astro#68). Push a
branch named `preview/<alias>`:

- `preview-build.yml` (untrusted) runs on that push with a read-only token and no secrets, builds the branch
  (`bun install --frozen-lockfile --ignore-scripts`, `bun run build`) and stores `dist/` as an artifact.
- `preview-upload.yml` (trusted) runs from `main` on `workflow_run`, only for pushes to this repository. It checks out
  `main`, checks the artifact is plain files (no links, under 200 MB, has `index.html`) and runs
  `wrangler versions upload --env previews --assets <artifact> --preview-alias <alias>`: the branch's wrangler.toml and
  `src/` are never read. Its `CLOUDFLARE_API_TOKEN` lives in the GitHub environment `previews`, whose deployment rule
  only allows `main`, so a branch that edits the workflows cannot read it. The artifact is fetched as a zip and
  extracted by a checker (no absolute paths, `..`, links, `_redirects`, `_headers`) before main is checked out, and
  only the current tip of the branch is uploaded, so a rerun cannot bring back an old build.

Accepted staleness (a preview, not a release): a push that lands while an upload runs leaves the alias on the
previous commit until that newer build uploads; a rerun of the same commit can upload the rerun's build of that commit.

Residual risks: anyone who can push a `preview/*` branch controls that build's workflow YAML (keep no repo-level
Actions secrets; the Cloudflare token stays in the environment). A Workers edit token is account-wide, so it reaches
the prod and staging Workers too: give it nothing else, and rotate it if the upload job ever changes.

One-time setup: `wrangler deploy --env previews` from `main` (a fresh Worker refuses `versions upload`), the secret
`PREVIEWS_PROXY_SECRET` with the same value on prod and previews, and in GitHub the `previews` environment (branch
rule `main`, secret `CLOUDFLARE_API_TOKEN` with Workers Scripts edit, variable `CLOUDFLARE_ACCOUNT_ID`).

A branch `preview/pr-66` is seen at `https://mamoru.lol/ops/preview/@pr-66/`; prod fetches `https://pr-66-mamoru-lol-previews.<account>.workers.dev`
(from `PREVIEWS_BASE_URL`). The alias is `[a-z0-9-]{1,40}` (Cloudflare also wants a leading letter); `staging`, `main`,
`prod`, `previews` and `www` are reserved. Plain `/ops/preview/...` means the `staging` deployment. The staging env has
`preview_urls = false`. **Deploy note:** an earlier revision of this branch told people to upload aliases to staging, and
`wrangler versions list` only shows the latest versions, so it cannot prove none did. Rotate `STAGING_PROXY_SECRET`
(same new value on staging and prod) when this ships, unconditionally.

Notes live in D1 `preview_feedback` (`migrations/XXXX_preview_feedback.sql`), the author is the session's address, and
writes need the session CSRF token. Listing: `/ops/preview-feedback`. An agent turning notes into tickets reads
`GET /ops/feedback/export.json` (gated), then marks each note with `POST /ops/feedback/<id>/status`
(`open|resolved|ticketed`, optional `ticketRef`). Without the binding or the table the endpoints answer 503.

## Run it

```bash
bun install
bun run dev        # http://localhost:48301
bun run build      # static output in dist/
```

To exercise `/api/notify` locally, build first, then run the Worker:

```bash
bun run build && bunx wrangler dev
```

## Layout

| Path | What it is |
|---|---|
| `src/pages/open.astro`, `src/open-copy.ts` | The live landing at `/`: hero, how it works, FAQ, footer. All its words are in `open-copy.ts` |
| `src/pages/terms.astro`, `privacy.astro`, `risks.astro` | Legal pages (`LegalPage`, `SiteFooter`) |
| `src/pages/deck.astro` | The deck at `/deck` |
| `src/pages/index.astro` | The coming-soon page of September (countdown, email bar), no longer served at `/` |
| `src/pages/app/*.astro` | UI mockup, private at `/ops/app` (Google, same allowlist). The real app is `ottodevs/mamoru` on app.mamoru.lol |
| `src/components/Countdown.astro`, `EmailBar.astro` | Parts of the old coming-soon page |
| `src/styles/global.css` | Rice paper field, ink, Noto Serif |
| `src/worker.ts` | Assets, `POST /api/notify`, and the private panel at `/ops` |
| `src/ops-infra.ts`, `src/infra-snapshot.ts` | `/ops/money/funding` (was `/ops/infra`): relayer status, Funding per chain, cost per new account; the Ethereum holdings per account are in `src/ops-outside.ts`, shown on `/ops/accounts` (same Google allowlist as `/ops`). Nav (otto/mamoru-astro#35): Pulse, Yield, Accounts, Engine (`/ops/engine`, `/settings`, `/functions`), Money (`/ops/money`, `/funding`); the old `/ops/settings`, `/functions`, `/costs`, `/infra` redirect (301) |
| `src/worker.ts` | Assets, `POST /api/notify`, and the private list at `/ops` |
| `src/staging-preview.ts` | `/ops/preview` shell, `/ops/preview-frame` proxy (and `/@<alias>`) + the staging/previews Workers' self-gate |
| `src/preview-feedback.ts`, `src/preview-shell.ts`, `src/preview-overlay.ts` | Reviewer feedback on previews: API, storage, `/ops/preview-feedback`, the injected overlay |

`POST /api/notify` writes the address into KV `WAITLIST` or it does not say it saved. The list is not a marketing tool. `/ops` is the private panel (secret `LIST_GATE`, not in git). The welcome note sends only when the `EMAIL` binding can send from `notify@mamoru.lol`, and only once. `/ops/infra` reads Base over public RPCs (optional secret `BASE_RPC_URL` tried first), and the same account addresses on Ethereum Mainnet through Multicall3 (optional secret `ETHEREUM_RPC_URLS`, comma separated, tried before the public RPCs) for the separate "Outside Base" figure and the read-only D1 binding `MAMORU_DB` (owned by `ottodevs/mamoru`). Nothing secret lives in this repo.

## Archive

Production serves **one landing (`/`) and one deck (`/deck`)**, nothing else. Each version has a number (landing v2, deck v1.1, ...) that lives only in `/ops/archive`, never on the public page. `/ops/archive` lists the live version of each beside every past one. Each past version is its built page frozen as one HTML file in `public/ops/archive/<id>/index.html` (stylesheet inlined, images and fonts in `public/ops/archive/assets/`), served only behind the `/ops` Google gate with an ARCHIVE bar. The list lives in `src/archive.ts`. To retire a version: add its entry there (id `<kind>-v<version>`, dots as hyphens), run `bun scripts/archive-snapshot.ts <id>` (builds that commit in a throwaway worktree), commit the snapshot, then replace the page in place and move `LIVE` to the new version. A snapshot is never rebuilt once committed.

## Experiments

A/B experiments are declared in `src/experiments.ts` (id, status, weighted variants, goals, optional `winner`/`endedAt`) and served at the edge in `src/exp-rewrite.ts`: HTMLRewriter swaps `data-exp="<id>"` hooks already baked into the static Astro pages, so the build output never changes per variant, only the response does. `/ops/experiments` is a read-only ledger in the ops console; status and winners only ever change by code + deploy.

**Visitor id and consent.** A visitor who never meets an *active* experiment (one running, or one with a winner pinned) gets no identifier at all: no cookie, nothing computed, the response is byte-for-byte what this Worker served before experiments existed. A **pinned winner is no longer an experiment** — it is the page, for everyone, including an opted-out visitor or a bot (no identifier, no events needed), and the response stays publicly cacheable because it is identical for all. A **running experiment with no winner yet** is the opposite: it can differ by visitor (an opted-out visitor reads as control, everyone else gets their bucket), so every response for that path is `Cache-Control: private, no-store` with `Vary: Cookie`, for every visitor, opted out or not — a shared cache can never hand one visitor's variant to another, and can never tell "ineligible" from "eligible" either. `Sec-GPC: 1` and `DNT: 1` are both a full opt-out of being bucketed (control, no cookie, no event) while an experiment is running; simple bots (UA-matched) get the same treatment.

The id itself is a first-party, random, non-identifying 32-byte token in a cookie — `__Host-mamoru_vid`, HttpOnly, SameSite=Lax, Secure, 90 days — **signed** `<id>.<mac>` with HMAC-SHA256 under the `EXP_VISITOR_SECRET` Worker secret (`wrangler secret put EXP_VISITOR_SECRET`, prod only), domain-separated from the beacon nonce derived from the same secret. An unsigned, forged, or secret-mismatched cookie is treated as no cookie at all — a fresh, server-issued id is minted instead — so a client cannot grind ids to land in a chosen bucket. Minting a **brand-new** id is additionally capped per day per coarse network (a salted hash of a /24 or /64 IP prefix, no raw IP ever stored, counter in `WAITLIST` KV), so farming fresh ids to inflate one arm hits a wall; an already-established, validly signed id is never throttled by this.

**Events.** Exposure (once per visitor per experiment per day) is written server-side, at the moment a variant is actually served — this row is the authority. Each goal in the registry is tagged `source: "server"` or `"client"`: `waitlist_submit` is `"server"`, hooked into a genuinely new `/api/notify` save server-side so it can never be spoofed by client input; `open_app_click`/`deck_click` are `"client"`, the only goals the beacon is allowed to record. `POST /api/exp/event` is same-origin only (Origin or Sec-Fetch-Site must say so; both absent is refused), nonce-checked, rate-limited per visitor, and — the real guarantee — only ever records a (experiment, visitor, variant) that already has a matching exposure row: proof the server actually showed that variant, not a recomputation that could disagree after a redeploy changes weights or pins a winner. Land in the additive D1 table `exp_events` (`MAMORU_DB`, same binding `/ops/infra` already reads — see `migrations/0004_experiments.sql` in this repo for the file; the canonical copy to apply lives at `migrations/d1/0004_experiments.sql` in `ottodevs/mamoru`, which owns this database's schema). Every read and write degrades silently when `exp_events` is missing, exactly like `metrics_daily`. The staging channel has no D1 binding at all (by design, see below), so experiment writes there are always a no-op — there is no path by which staging can touch prod's `mamoru` database.

A one-paragraph, publish-ready privacy note for a future `/privacy` page: *"We run small experiments on this site to see which wording works better. If you take part, we store a random id in a cookie on your device — never your IP, never anything that identifies you, never shared with anyone else. If your browser sends Global Privacy Control or Do Not Track, we skip this entirely: no cookie, no record, you simply see the default version."*

## License

[MIT](LICENSE)
