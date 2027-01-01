# CLAUDE.md — OpenPortico design brief

OpenPortico is an open-source reference implementation, by TinyLab.ai, of independent organisations coordinating through AI agents on the open web, with people committing every decision. It began as TinyLab.ai's entry to Cognizant's Open Agentic Web Challenge. This file is the technical brief: code comments cite its section numbers (for example "CLAUDE.md §3.2"). It is also read by coding agents working on the repo.

- **Spec:** Open Agentic Web *Minimum Viable Specification*, **MVP Profile 0.3 (18 Nov 2026)**, Cognizant AI Lab, at `cognizant-ai-labs/agentic-web/docs/worldwide_agentic_web_mvp_spec.md` (checked at commit `8ed7a3d`, 14 Dec 2026). Re-read the spec before relying on any section number quoted here.
- **Reference runtime:** `cognizant-ai-lab/nsdeploy` (org without the "s"). We vendor the edited copy at `cognizant-ai-labs/agentic-web/skills/agentify-website/runtime/` (Apache-2.0), byte for byte, at a pinned commit recorded in `packages/runtime/VENDOR.md`.
- **Introduction:** `README.md`; the system design primer is `docs/openportico_system_design.html`.

**Thesis:** *Agents propose. People decide.* Each organisation publishes a static portico, which is one Unit of Governance (after WEF × Cognizant, 2026). Partner agents run on the caller's model, so every commitment is made by a person, on the owning organisation's own site, and signed.

---

## 1. Scenario (all fictional)

Cyclone Kaimana has hit the **Navalu** northern atolls. It is day 3. One ship, the MV Tiare, sails to the atolls in the next two weeks. Consignment **#NV-031**.

| Portico | Origin | Role | Human who commits |
|---|---|---|---|
| Navalu National Emergency Office | `op-navalu-neo.pages.dev` | Caller and orchestrator; host nation leads; keeps the **signed partner registry** | Mele, duty controller (final say) |
| MedBridge Relief | `op-medbridge.pages.dev` | Medical-supply NGO | Senior pharmacist |
| HarvestLine Food Reserve | `op-harvestline.pages.dev` | Regional food reserve | Warehouse manager |
| Coral Line Shipping | `op-coralline.pages.dev` | Inter-island shipping line; joins live in step 4 | Ship's master |
| *(attacker)* | `op-medbridge-relief.pages.dev` | Look-alike site; must be blocked | — |

All origins use the `op-` prefix (decided 2026-12-16): `coralline.pages.dev` is taken and `medbridge.pages.dev` probably is. Local dev uses distinct `*.localhost` hostnames per portico so the runtime's loopback key cookie never crosses porticos.

| Portico | Network (peer URL path) | Front agent |
|---|---|---|
| navalu-neo | `navalu_relief` | `relief_coordinator` |
| medbridge | `medbridge_relief` | `medbridge_desk` |
| harvestline | `harvestline_reserve` | `reserve_desk` |
| coralline | `coralline_booking` | `booking_desk` |

**Scenario data** (keep consistent everywhere: UI, fixtures, record, tests):

- **Medicine lots:**
  - MB-2207: refused, 41 days of shelf life (`SHELF_LIFE`).
  - MB-2213: refused, not on Navalu's essential medicines list (`NOT_ON_EML`).
  - MB-2240: approved, 3 emergency health kits.
  - **MB-2241: substitute** proposed by agents for MB-2207.
- **Cargo:** 14 t of space on MV Tiare. Medicines load first. Food is **10 t now, 4 t on the next sailing**.
- **Network drop:** the satellite link drops during the Coral Line booking. The status must come back as `UNKNOWN` and the system must not retry.

---

## 2. Architecture

```
Navalu browser (caller runtime, nsDeploy-style)
 ├─ loads own network: relief_coordinator (front) → medical_liaison, food_liaison, cargo_planner
 ├─ loads partner networks (after consent + registry check) from medbridge / harvestline / coralline
 ├─ LLM calls → Navalu's self-hosted Mozilla Otari gateway (scoped key, mission budget)
 │               └─ any-llm → llamafile on office hardware (primary) · cloud model (failover)
 ├─ partner site actions (deterministic, typed, on the partner's own site)
 └─ commit gate: popup/bridge to partner origin → passkey-signed approval → returns signed receipt part
```

- **Static first.** Every portico is static HTTPS (Cloudflare Pages; an S3 + CloudFront mirror is optional). Each portico publishes:
  - `agent-manifest.json` at the **site base** (spec §3.2 step 1, §3.3). A peer network is addressed as `https://<origin>/<network_name>`; the runtime strips the last path segment and fetches `agent-manifest.json` from what remains. `.well-known/nsdeploy/` files are optional discovery metadata only; we do not publish a `.well-known/agent-manifest.json`.
  - Manifest fields: each `networks[]` entry has `name`, `front_man`, `hocon` (path to the resolved network). Top level: `llm_router`, `allowed_peers`, `peer_policy` (`mode: "closed"`), plus optional `actions`, `linking`, `brand`.
  - `<network>.network.json`, the resolved, data-only Neuro SAN network (the spec's naming convention). HOCON (`<network>.hocon`) is the authored source; CI fails if the two drift.
  - Site-action modules.
  - `bridge/commit-gate` page (built on the reference runtime's popup/iframe action bridge; cross-site actions are a spec §7 extension).
  - Org public keys.
  - The caller also publishes `links.json`: `{"version":1,"networks":{"navalu_relief":{"medbridge":"https://op-medbridge.pages.dev/medbridge_relief", ...}}}`. It is publisher-owned; runtime overrides live in browser storage and never rewrite it (§3.3).
- **CORS:** `Access-Control-Allow-Origin` only on public artifacts (manifest, network, `links.json`, `registry.json`, keys). Never on `bridge/` or site-action modules.
- **Model choice.** The caller chooses the router; partners' model names are only hints, and a peer manifest's `llm_router` is ignored (spec §4 "Router-only disclosure"). **Mozilla alignment:** local models sit *behind* Otari (llamafile via any-llm). The browser never calls localhost model servers directly.
- **Routers (changed 2026-12-18, see §9c):** Navalu's manifest `llm_router.base_url` is its own **guided replay** at `/api/v1` (`mock: true`, scripted answers, no AI model, no key), and `byok_router` is hosted Otari. A visitor's key goes from their browser to the router they choose (Otari first, or any OpenAI-compatible endpoint). The duty controller types Navalu's own Otari (`http://127.0.0.1:8042/api/v1`) and the scoped mission key in the settings panel. No key is ever committed; `infra/otari/key.env` is gitignored.
- **Confidential logic** stays on the owner's origin as site actions or an MCP endpoint. Published instructions are public by design.
- **Mission spending cap:** Otari budget `mission-nv031` as the `ceiling` of the mission key. Local models are priced at $0, so the cap **must** use `request_limit` / `token_limit`, not `max_budget`. Otari refuses with 403 and `Otari-Error-Code: budget_exceeded`. Over-budget must fail with a visible error, as in spec §6 bullet 7.
- **Origin gate:** `packages/runtime` installs a fail-closed `guardedFetch` before the vendored runtime loads. The model router in use (the visitor's choice) passes; a partner origin is never treated as a router. Any other cross-origin request is refused with `UNVERIFIED_ORIGIN` unless the origin exactly matches `links.json`, is in `allowed_peers`, and has session consent. M2 adds the registry and signature checks to the same gate. The vendored runtime is not edited; any unavoidable edit is logged in `packages/runtime/VENDOR.md`.

---

## 3. Security, trust and safety requirements

### 3.1 A real negotiation moment (AI earns its place)

- Add a `cargo_planner` agent that produces a **Plan** object matching `schemas/plan.schema.json`. A plan holds items, the lot for each, priority, which sailing it goes on, and a rationale.
- MedBridge exposes the site action `find_substitute({kit_type, min_shelf_life_days})`. It returns `{lot_id, qty, shelf_life_ok: true}` and never returns raw stock.
- **Deterministic validators** check every plan before anything happens:
  - capacity is at or below 14 t;
  - priority order is medicine, then water, then food;
  - every lot passes the owner's rules;
  - donor conditions are met.
- If a plan fails, it goes back to the planner with the reason. Allow at most 3 rounds. After that, stop and show the error.
- **Demo:** step 2 refuses MB-2207, then the agents propose MB-2241. Step 3 moves medicines first and 4 t of food to the next sailing.

### 3.2 Verified partners only (look-alike blocked)

- Navalu publishes `registry.json`: the approved responders' origins plus their org public-key fingerprints. It is **signed with Navalu's org key**. The host nation decides who joins.
- Spec fit: the core profile requires no central registry, and signatures are a §7 extension ("Versioning integrity"). The registry is a **caller-side trust policy** (allowed by §3.2 step 4) layered on top of `allowed_peers` and `peer_policy: closed`, never a replacement for them.
- Every manifest carries a detached signature (`agent-manifest.sig`) made with the publishing org's key.
- Before loading a partner, all four checks must pass:
  - the origin is an exact match in `links.json`;
  - the origin is in the signed registry;
  - the manifest signature verifies;
  - the fingerprint matches the registry.
- If any check fails, block the load with `UNVERIFIED_ORIGIN` and a red banner. Nothing from that origin is fetched beyond the manifest.
- **Keys:** use Ed25519 through WebCrypto, falling back to ECDSA P-256 where Ed25519 is unavailable. Org private keys never go in the repo. Use CI secrets or offline signing via `scripts/sign-manifest.ts`.
- **Prompt injection:**
  - Partner agents get only the tools and `sly_data` fields they are explicitly granted.
  - Every agent output is checked against a JSON schema before any action runs.
  - A malicious-partner fixture tries to exfiltrate data and to force a commit. Both attempts must fail in CI.

### 3.3 Passkey sign-off: what you see is what you sign

- Each partner's `bridge/commit-gate` page renders the commitment in canonical JSON (sorted keys, no whitespace) as a human-readable summary.
- The WebAuthn challenge is `SHA-256(canonical commitment JSON)`. The approver signs with a passkey (`navigator.credentials.get`, `userVerification: "required"`).
- The approvers' credential public keys are listed in the org's manifest, so anyone can verify the assertion offline. No server is needed.
- **Risk tier "High" requires two approvers** at MedBridge (a two-person rule).
- **Commit tokens:**
  - single use;
  - carry an expiry and a nonce;
  - bound to `consignment_id`;
  - each booking also carries an **idempotency key**, which is how an `UNKNOWN` outcome is resolved safely.

### 3.4 Signed governance record

- The record is a chain of parts. Each organisation signs its own part with its org key and attaches the passkey assertions.
- `packages/verifier/` is a tiny open verifier (CLI and web page) that checks the whole record **offline, without trusting TinyLab**.
- Record fields: event, router, refusals, substitutions, commitments, signers, blocked origins, `sly_data` fields sent out, and the hash.
- The record must be mappable to IATI (aid transparency) and HXL tags. Keep that mapping as a documented function, not a runtime dependency.

### 3.5 Disaster-grade operation

- llamafile on local hardware keeps planning running during a link outage. Approvals queue and are sent when the link returns.
- Approval pages are mobile-first and large-type, with strings ready for localisation.
- Never store beneficiary data in any portico or in the record. It stays at Navalu, and only predicates are shared.

---

## 4. Repo layout

```
openportico/
├ porticos/
│  ├ navalu-neo/      manifest, network.json, links.json, registry.json(+sig), UI
│  ├ medbridge/       manifest(+sig), network.json, site-actions, bridge/commit-gate
│  ├ harvestline/
│  ├ coralline/
│  └ _template/       generator source for new partners (5× scale target)
├ packages/
│  ├ runtime/         browser runtime glue: consent, registry check, budgets, unknown-outcome
│  ├ commit-gate/     WebAuthn approval page + token/idempotency logic
│  ├ site-actions/    typed deterministic rules (shelf life, EML, earmark, capacity)
│  ├ planner-schema/  plan.schema.json + validators
│  └ verifier/        offline record verifier (CLI + page)
├ fixtures/           scenario data (lots, cargo, attacker origin, injection payloads)
├ tests/
│  ├ conformance/     spec §6 checks 1–7
│  ├ security/        look-alike, injection, replay, double-booking, tampered record
│  └ e2e/             Playwright: the 7 demo steps, run headless in CI
├ infra/
│  └ otari/           docker-compose (Otari + llamafile), config template; key.env gitignored
├ scripts/            sign-manifest.ts, new-partner.ts, deploy.sh, hocon-to-json.ts, serve-local.ts
├ CLAUDE.md
└ README.md
```

---

## 5. Demo steps

| # | On screen | Must be true in code |
|---|---|---|
| 1 | Consent prompt on navalu-neo | Partner network loads only after an explicit yes, with origin and purpose shown. Consent is asked before each third-party contact; a remembered yes is per origin and for this session only; a redirect to another origin is a new destination (spec §3.2 step 4, §5) |
| 2 | MB-2207 refused, substitute MB-2241 proposed | `SHELF_LIFE` rule on MedBridge's site; `find_substitute` action; plan re-validated |
| 3 | Medicines first; 4 t of food to the next sailing | Planner proposal passes the validators; HarvestLine returns only predicates |
| 4 | Coral Line joins; look-alike blocked | New signed manifest goes live; `medbridge-relief.pages.dev` blocked with `UNVERIFIED_ORIGIN` |
| 5 | Link drop, status `UNKNOWN` | No automatic retry (spec §3.1 "Report outcomes accurately": the browser runtime MUST NOT repeat a write whose outcome is unknown); the idempotency key resolves it after the master confirms |
| 6 | Passkey sign-off | WebAuthn challenge equals the commitment hash; two approvers at MedBridge |
| 7 | Signed record | The verifier passes offline; a tampered copy fails |

---

## 6. Testing and quality gates (CI blocks merge)

- **Unit tests** for every site-action rule and every plan validator, including boundary cases (shelf life 89/90/91 days, capacity 14.0/14.1 t).
- **Conformance:** spec §6 checks 1–7, one test each. §6 is an unnumbered list; "check N" means the Nth bullet:
  1. publish a two-agent network and manifest from an ordinary HTTPS host;
  2. load and run it in a browser on the site's default router (and the BYOK path if offered);
  3. call an internal agent and at least one grounded capability (MCP or a registered local site action);
  4. after approval, load an exact named network from a second origin and run it locally;
  5. with a user key active, the second site never receives it and cannot change the router;
  6. private context is absent at the peer unless a named field is allowed;
  7. stop an invalid network, a composition cycle, an over-budget request and a denied origin with visible errors.
- **Security:**
  - look-alike origin;
  - bad manifest signature;
  - registry fingerprint mismatch;
  - prompt-injection fixture (exfiltration and forced commit);
  - replayed commit token;
  - expired token;
  - double booking after `UNKNOWN`;
  - tampered record.
- **E2E:** Playwright runs the 7 demo steps against local builds of all four porticos plus the attacker site.
- **Evals:** a 20-scenario planner eval (varied stock, capacity and expiry). Pass means every final plan satisfies the validators within 3 rounds. Track the pass rate.
- **Budget:** a test that the Otari mission cap stops the negotiation with a visible error.

---

## 7. Scaling (5× partners in 6 months)

- **New partners** come from `porticos/_template` via `scripts/new-partner.ts` (keys, manifest, signature, registry entry). Conformance and security tests run per origin automatically.
- **Registry updates** are a signed PR to `registry.json`. Keep a per-partner key-rotation procedure documented here as it is built.
- **Keep payloads small:** manifest and network files under 50 KB each, so slow links still work.
- **KnitWeb** (`knitweb.pages.dev`, TinyLab's earlier entry) is reused as the trace and manifest debugger, for observable execution.

---

## 9. Open items to verify early

Status as of 2026-12-16 (docs and code checked; hands-on items marked).

- **Spike S3, browser → Otari (tested 2026-12-16): works, no proxy.** `cors_inference_origins` answers the preflight from `http://navalu.localhost:8100` and `https://op-navalu-neo.pages.dev`, and gives the look-alike no `Access-Control-Allow-Origin`. **Chrome Local Network Access (tested live 2026-12-16):** the public `https://op-navalu-neo.pages.dev` page needs the user's one-time local-network permission to reach Otari on `127.0.0.1`. Without it Chrome blocks the request ("Permission was denied for this request to access the `loopback` address space") and the coordinator shows a clear connection error. With it granted, the full flow works on the real model. **For the demo recording:** open the live page in a normal Chrome window on the Otari machine and click Allow on Chrome's prompt once, before recording.
- **Spike S2, llamafile through Otari (tested 2026-12-16): works.** Plain chat, real streaming, and tool calls (streamed and not) all pass via the `navalu-relief` policy and any-llm's `llamafile` provider, even though that provider declares no streaming. A tool call takes about 0.5 s on the 4090. gpt-oss reasons before answering: a small `max_tokens` can be used up by reasoning with empty content. The runtime sends none, so this only matters for hand-written calls.
- **Mission budget (tested 2026-12-16): works.** A request-limited key gets `403`, `Otari-Error-Code: budget_exceeded`, with the header exposed to the page and the code repeated in the JSON body. `tests/integration/otari.test.ts` checks all of this against the running stack.
- **WebCrypto Ed25519: works** in Node 20.20 and headless Chrome 150 (keygen + 64-byte signature). Re-check if the recording browser differs.
- **pages.dev projects (deployed 2026-12-16):** all five `op-*` names were free and are live on the TinyLab Cloudflare account. `npm run deploy -- --confirm` builds, deploys and checks every origin. Wrangler 4 now routes `pages project create` to Workers; the script passes `--force` at creation only, to get classic Pages and the exact `<name>.pages.dev`, and runs wrangler from each site folder because it refuses an npm workspace root.
- **Cloudflare Pages adds `Access-Control-Allow-Origin: *` to every response by default.** Each `_headers` detaches it on `/*` (`! Access-Control-Allow-Origin`) and adds it back on the public artifacts only. `scripts/serve-local.ts` mimics this, and the deploy check fails if CORS is open on a page. Partners publish an empty `links.json` with CORS, because the runtime fetches it from every partner.
- **Licence:** agentic-web repo root is Apache-2.0, like the runtime folder.
- **Spike S1, symbolic links (answered from source, `engine.js` `resolveLink`):** supported. The network must declare each symbol under `link_slots` (`kernel.js` treats an unknown tool name as a link only if it is a slot). The runtime fetches `<base>/links.json`, merges it into the network's links, and resolves a symbol from those first, then from localStorage (`nsdeploy-link-v1::...`). The vendored build warns on `link_slots` because of the visitor-URL prompt below. We accept that warning on purpose: symbols let one network serve both the local and production origins, with a per-environment `links.json`. Two behaviours our gate must neutralise:
  - If a symbol is unresolved and the page sets `onLinkRequired`, the runtime asks the visitor for a URL and **adds that origin to `runtimeAllowedPeers`**, bypassing `allowed_peers`. It also matches network names loosely there (lowercase alphanumerics, or the only network on the site), not exactly as §3.2 step 5 requires. **Navalu must not set `onLinkRequired`**, so an unresolved symbol throws.
  - A localStorage link is trusted once stored. `guardedFetch` re-checks every origin against the published `links.json`, so a poisoned stored link is still blocked.

- **Spike S4, runtime hook points (answered from source):** `boot()` returns `{ engine, trace, actions }`. After boot, Navalu sets `engine.onLinkRequired = null` (the stock `mountApp` always sets it, `ui.js:926`) and replaces `engine.onConsent` with OpenPortico's own card, which shows the purpose. `engine.onConsent` returns `"allow" | "always" | "decline"`; `"always"` lasts until page reload. Budget errors are caught in `guardedFetch` on the router response, so no runtime edit is needed.
- **Emoji in the stock UI:** the vendored `ui.js` renders pictographic emoji (U+1F9ED, U+1F3E2, U+1F310, U+1F517 and the emoji-presentation warning sign U+26A0 U+FE0F) in the consent card, the partner map and error messages. That breaks the no-emoji rule, so the vendored runtime cannot ship as-is. Done (2026-12-16): `scripts/patch-vendor.ts` patches the copy each portico publishes, never the vendored source, with exact match counts per rule; see `packages/runtime/VENDOR.md`. The gear U+2699 and play triangle U+25B6 were removed too, since they can render as colour emoji. Arrows, U+2713 and U+2715 stay.

- **Portico build:** `npm run build:networks` runs the vendored `build_network.mjs` on each HOCON; `npm run check:networks` fails on stale output or an unexpected warning. Accepted warnings are listed in `scripts/build-porticos.ts` (`ACCEPTED_WARNINGS`).
- **CSP as a third layer:** Navalu's `_headers` CSP limits `connect-src` and `frame-src` to Navalu, its Otari and the three partner origins, so the browser itself refuses the look-alike even if the gate failed. Local builds must rewrite these origins along with `links.json` and `allowed_peers`.
- **M1 partner networks:** a front desk plus one reviewer agent each, no site actions yet. They state their release rules and say a check is still needed rather than inventing results; the site actions arrive in M2.

- **Navalu page (built 2026-12-16):** `porticos/navalu-neo/src/site.ts`, bundled to `site.js` by `scripts/assemble.ts`. It installs the gate as `globalThis.fetch` before loading the runtime, sets `engine.onLinkRequired = null`, and replaces `engine.onConsent` with OpenPortico's card (organisation, site, purpose, request; "Allow once", "Allow for this session", "Decline"). A look-alike host is blocked before any card. Partner names and purposes come from `porticos/navalu-neo/partners.json`, keyed by link symbol. The gate captures the original `fetch` when it is created; looking it up at call time recursed once it was installed (caught by the e2e test, now a unit test).
- **Builds:** `npm run assemble prod|local` writes `.deploy/<env>/<site>/` (gitignored), with the patched runtime and, for local, every origin rewritten. `npm run serve:local` serves each site on its own `*.localhost` origin and applies its `_headers`, as Cloudflare Pages does.

- **Conformance harness:** `tests/helpers/navalu-harness.ts` runs the vendored `Engine` in Node behind the real gate, against the assembled local sites, with the shared scripted model (`tests/helpers/scripted-model.ts`). Each test process assembles into its own temp folder. Spec §6 bullet 2 is met with BYOK for the credential only: the gate allows Navalu's Otari as the sole router.

## 9b. M2/M3 demo build (2026-12-16, branch m2/demo)

- **Partner site actions** (`porticos/<partner>/src/actions.ts`, rules in `packages/site-actions`): MedBridge `check_offer` + `find_substitute`, HarvestLine `check_release` (predicates only), Coral Line `quote_space`. They run in each partner's bridge frame on its own origin (`bridge/actions.js`, bundled at assembly). `bridge/*` has its own CSP, framable by Navalu only. Chrome partitions a framed partner's storage, so booking state lives in the Coral Line approval window, not the bridge.
- **Navalu's actions module (changed 2027-01-01):** `porticos/navalu-neo/site-actions.js` declares `validate_plan` and `show_plan` (descriptions, effects, plan schema); `site.ts` publishes the mission as `globalThis.openporticoNavalu` before `boot()`, and the module runs the actions against it. It was an empty stub before, which judges reading the ACTIONS MODULE would have seen as no actions.
- **Judges' walkthrough:** `porticos/navalu-neo/judges.html` (served at `/judges`), linked from the main page and the write-up: the seven steps with no key, plus links to the verifier, primer, agent files and repo.
- **Owner verdicts:** `site.ts` wraps `engine.actions.execute` and records verified partners' receipts. `validate_plan` checks plans against those verdicts (fail closed), never against a copy of partner data. Max 3 rounds.
- **Trust:** org keys are Ed25519. Production keys are in `keys/private/` (gitignored, mode 600, created on the first prod build); local builds use throwaway keys. Manifests carry `org_key`, `commit_policy` and `approvers`, and are signed at assembly (`agent-manifest.sig`). Navalu signs `registry.json`. Navalu's public key is pinned in `site.js` and `verify.js`.
- **Commit gate** (`packages/commit-gate`): `/bridge/commit-gate.html` on every origin (fields after the Unit of Governance: accountable owner, what is approved, authorization envelope, intervention, risk tier, requested by), postMessage protocol origin-checked both ways, single-use nonce, expiry, two-person rule at MedBridge, booking ledger by idempotency key. `/bridge/enroll.html` creates approver passkeys; `scripts/import-approvers.ts` merges them into `porticos/<id>/approvers.json`.
- **Record and verifier** (`packages/verifier`): an offline check of registry, manifests, every passkey assertion (ES256/EdDSA/RS256, challenge, origin, rpId, UV), approval counts and record hash. CLI: `node packages/verifier/src/cli.ts record.json --navalu-key <fp>`. Page: `/verify.html` on Navalu.
- **Real-model fixes:** the coordinator must hand off to `cargo_planner`; the planner has no Coral Line link; CRUSE is off for Navalu; plan item names are an enum. gpt-oss-20b reaches the 14.0 t plan in 3 of 3 local runs and on the live site (29–39 s).
- **Demo capture needs approver enrolment first** (passkeys are per origin and per person); see the runbook below.

### Demo capture runbook

1. **Enrol** on each live origin, in Chrome on the 4090 (VNC), at `https://op-<org>.pages.dev/bridge/enroll.html`: MedBridge twice (senior pharmacist, second pharmacist), HarvestLine (warehouse manager), Coral Line (ship's master), Navalu (Mele, duty controller). Each download is an `approver-*.json` file.
2. `node scripts/import-approvers.ts ~/Downloads/approver-*.json`, then `npm run deploy -- --confirm`. The manifests are re-signed with the approvers.
3. Open `https://op-navalu-neo.pages.dev`. In AI model settings enter Provider URL `http://127.0.0.1:8042/api/v1` and the mission key (without them the page runs the guided replay), allow Chrome's local-network prompt, click **New chat**, then record. Use the enrolled approvers on each gate: pick "Enrolled approver" (since 2027-01-01 the switch preselects "Demo - simulated approver", so judges can approve on any device).
4. **Beats:**
   - Type the prompt and click "Allow for this session" on the MedBridge, then HarvestLine cards.
   - The plan appears in Mission NV-031 → Cargo plan.
   - Add `https://op-coralline.pages.dev`, then `https://op-medbridge-relief.pages.dev` (red banner).
   - Approvals: MedBridge (2 passkeys), HarvestLine.
   - Tick "Simulate satellite link drop", click Book, approve in the Coral Line window, see UNKNOWN and "Retry blocked", untick, click "Check status", see CONFIRMED.
   - Click "Approve as duty controller", then the record appears. Click "Open verifier", then "Try a tampered copy".

## 9c. No-key access: the guided replay (decided 2026-12-18)

- **Stage 1 check:** the organisers' `conformance/check_site.mjs` (agentic-web) runs on the exact submitted URL. Submit `https://op-navalu-neo.pages.dev/` (it serves the manifest). Before the fix it failed M4 `manifest.router` and P1 `page.runs`: the only router was loopback Otari, which judges cannot reach.
- **No-key guided replay:** `packages/demo-router` answers the runtime's OpenAI-compatible requests from the scripted NV-031 run (the same script the tests use). Served at Navalu's `/api/v1` by a Cloudflare Pages Function (`functions/` is bundled beside the site by `scripts/assemble.ts`) and by `scripts/serve-local.ts`. The browser still runs the published networks, partner site actions, consent, validators and approvals; only the model's answers are scripted. The page labels it "Guided replay: scripted answers, no AI model" and points to an Otari key; the record's ROUTER line says which router ran. Off-scenario messages get a short guide reply.
- **Bring your own key, Otari first:** the vendored settings panel already recognises Otari (`otk_`), Google, Groq, OpenRouter, OpenAI and Anthropic keys and fills in their routers; any other OpenAI-compatible URL can be typed. The gate allows the router in use (and the known provider hosts), never a partner origin. CSP `connect-src` allows `https:` for that reason; `frame-src` stays exact, and the gate remains the partner boundary.
- **Persona switch on every approval page:** "Enrolled approver" (the org's signed approvers), "Demo approver: create a passkey now" (real WebAuthn, made on the spot) and "Demo - simulated approver" (a browser-made key in the WebAuthn assertion format, never claiming user verification). Demo approvers are accepted only because each org's **signed** manifest says `commit_policy.demo_approvals: true`; their public keys travel in the part (`demo_approvers`), and the verifier marks such checks DEMO (`report.demo`). A real deployment sets `demo_approvals` to false. MedBridge's two-person rule still needs two distinct demo approvers.
- **Keep live** 11 to at least 18 Jan. Pages Functions use the Workers free quota (100k requests a day); the replay costs nothing per request.

## 10. Tooling (M1 decision)

- Node 24 LTS, npm workspaces. Packages in TypeScript using erasable syntax only, so Node runs them directly.
- Tests with `node:test`; e2e with Playwright. esbuild bundles `packages/runtime` into each portico.
- Porticos are plain static HTML with no framework.

## 12. Inference (decided 2026-12-16)

- **Local model:** `gpt-oss-20b` (Apache-2.0), using Mozilla's own build `gpt-oss-20b-mxfp4.llamafile` from `huggingface.co/mozilla-ai/llamafile_0.10` (llamafile 0.10.7). About 12 GB of weights on the RTX 4090 (24 GB), which leaves room for a long multi-agent context. Strong tool calling.
- **Why this one:** Apache-2.0 and packaged by Mozilla, so the whole stack is open, from the gateway to the weights. Backup if tool calling disappoints: `gemma-4-26B-A4B-it-MXFP4_MOE.llamafile` (Apache-2.0, 19 GB, same catalogue).
- **Gateway:** `infra/otari/` runs Otari 0.76.0 and llamafile in Docker; only Otari can reach llamafile. llamafile 0.10 model files do not bundle the CUDA backend: Mozilla's `ggml-cuda.so` sits next to the model, and the llamafile image is Debian trixie with gcc (glibc 2.38+, and Cosmopolitan's native-library loader needs a C compiler). Details and pinned hashes: `infra/otari/README.md`. Networks ask for the routing policy `navalu-relief`, not a model, so the model behind it can change without touching any network.
- **Cloud option:** add a cloud provider to Navalu's Otari (key in `key.env`) and list it under the policy's `on_failure`. That keeps one gateway, the mission budget and the trace. Otari fails over only before the first response byte, never mid tool-loop. A visitor can also point the settings panel at hosted otari.ai with their own key, but that bypasses Navalu's mission budget.
- **Weights:** never committed (`*.llamafile`, `*.gguf` and `infra/otari/models/` are gitignored).

## Conventions

- Write every significant change to this file.
- No emoji anywhere: UI text, code, comments, docs, commit messages. Typographic marks (arrows, ✓) are fine.
- All names, places and figures in the scenario are fictional. Label the site "fictional scenario".
- Never commit keys, env files or model weights.
