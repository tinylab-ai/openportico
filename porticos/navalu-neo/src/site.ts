// Navalu NEO page script: installs the origin gate, verifies Navalu's signed partner
// registry, then boots the vendored runtime and the mission panel
// (CLAUDE.md §2 "Origin gate", §3.1-3.4, §5; §9 spikes S1 and S4).
// Bundled to site.js by scripts/assemble.ts. Uses no innerHTML (Trusted Types CSP).

import { buildDirectory, type Directory, type PartnersDoc, type VerifiedPartner } from "../../../packages/runtime/src/consent.ts";
import type { OrgPublicKey } from "../../../packages/runtime/src/crypto.ts";
import { createGate, type BlockedEvent } from "../../../packages/runtime/src/gate.ts";
import { parseLinks } from "../../../packages/runtime/src/links.ts";
import { TrustError, registryEntry, verifyManifest, verifyRegistry, type Registry } from "../../../packages/runtime/src/trust.ts";
import { PLAN_SCHEMA, type Plan } from "../../../packages/planner-schema/src/plan.ts";
import { Mission, type Receipt } from "./mission.ts";
import { MissionPanel, type SignedFile } from "./panel.ts";

declare const __NAVALU_ORG_KEY__: OrgPublicKey;
/** Navalu's own Otari gateway (porticos/origins.json "router"), used by the duty controller. */
declare const __NAVALU_OTARI__: string;

/**
 * Model routers a visitor may pick in the AI model settings (the runtime's provider list,
 * and the sign-in hosts of its Connect buttons). The router actually in use is added at
 * run time; the visitor may also type any OpenAI-compatible address (spec §4).
 */
const PROVIDER_ROUTERS = [
  "https://api.otari.ai",
  "https://eu.api.otari.ai",
  "https://otari.ai",
  "https://generativelanguage.googleapis.com",
  "https://api.groq.com",
  "https://openrouter.ai",
  "https://api.openai.com",
  "https://api.anthropic.com",
];

type Decision = "allow" | "always" | "decline";

interface RuntimeConsentInfo {
  kind: string;
  peerLabel: string;
  peerOrigin: string; // a host, such as op-medbridge.pages.dev
  requestText?: string;
}

const SITE_BASE = new URL("./", import.meta.url).href;
const SHIP = { name: "MV Tiare", sailing: "2027-01-08", next_sailing: "2027-01-22", capacity_tonnes: 14 };

/** Origins the duty controller allowed for the whole session ("always"): no more cards. */
const sessionApproved = new Set<string>();
/**
 * Origins with at least one approved contact this session. The card itself is asked per
 * call by the runtime (engine.onConsent); this set is the gate's backstop, so no fetch
 * reaches an origin the duty controller has never approved.
 */
const everApproved = new Set<string>();
/** Signed manifests fetched while verifying partners, for the governance record. */
const manifests: Record<string, SignedFile> = {};

const mission = new Mission(SHIP, ["medicine", "water", "food"]);
// site-actions.js registers validate_plan and show_plan against this mission when the
// runtime boots, so the published action module is the one that declares them.
(globalThis as any).openporticoNavalu = {
  planSchema: PLAN_SCHEMA,
  validate: (plan: Plan) => mission.validate(plan),
  show: (plan: Plan) => mission.show(plan),
};
/** The booted engine, once the runtime has loaded; its userRouter is the router in use. */
let engineRef: any = null;

function activeRouter(): { baseUrl: string; mock: boolean } | null {
  const router = engineRef?.userRouter;
  return router?.baseUrl ? { baseUrl: String(router.baseUrl), mock: router.mock === true } : null;
}

/** The router the visitor typed in the settings panel (the runtime keeps it per tab). */
function typedRouter(): string {
  try {
    return sessionStorage.getItem("nsweb-byok-router") ?? "";
  } catch {
    return "";
  }
}

function describeRouter(): string {
  const router = activeRouter();
  if (!router) return "No model router in use";
  const origin = (() => {
    try {
      return new URL(router.baseUrl).origin;
    } catch {
      return router.baseUrl;
    }
  })();
  if (router.mock) return `Guided replay (scripted answers, no AI model) · ${router.baseUrl}`;
  if (origin === __NAVALU_OTARI__) return `Navalu's Otari gateway · navalu-relief policy (llamafile on-site, cloud failover) · ${router.baseUrl}`;
  if (/^https:\/\/(eu\.)?api\.otari\.ai$/.test(origin)) return `Otari (hosted), the visitor's own key · ${router.baseUrl}`;
  return `The visitor's own router and key · ${origin}`;
}

function showMode() {
  const box = document.querySelector<HTMLElement>("#op-mode");
  if (!box) return;
  const router = activeRouter();
  box.hidden = !router?.mock;
  if (router?.mock) {
    box.replaceChildren(
      el("strong", undefined, "Guided replay: scripted answers, no AI model."),
      el("span", undefined, " Everything else is real: partner sites, consent, rule checks and approvals. To run the real agents, open AI model settings and enter an Otari key (or another provider's). Your key goes from this browser to that provider only."),
    );
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function banner(kind: "blocked" | "budget" | "info", title: string, detail: string) {
  const box = document.querySelector<HTMLElement>("#op-banner");
  if (!box) return;
  box.replaceChildren(el("strong", undefined, title), el("span", undefined, ` ${detail}`));
  box.dataset.kind = kind;
  box.hidden = false;
}

function showBlocked(event: BlockedEvent) {
  const origin = event.origin.includes("://") ? event.origin : `https://${event.origin}`;
  try {
    mission.block(new URL(origin).origin);
  } catch {
    // Not a URL; the banner still shows it.
  }
  banner("blocked", "UNVERIFIED_ORIGIN", `${event.origin} is not a verified partner of the Navalu National Emergency Office. Nothing was loaded from it.`);
}

/**
 * The consent card: who, where, why and the exact request, before any contact.
 * "Allow for this session" is the explicit relaxation spec §3.2 step 4 requires.
 */
function askCard(partner: VerifiedPartner, requestText: string): Promise<Decision> {
  const messages = document.querySelector("#ns-msgs") ?? document.querySelector("#agent-app") ?? document.body;
  return new Promise((resolve) => {
    const card = el("div", "ns-msg bot ns-consent op-consent");
    card.setAttribute("role", "group");
    const title = el("div", "ns-consent-title", `Contact ${partner.name}?`);
    title.tabIndex = -1;
    card.setAttribute("aria-label", title.textContent ?? "");
    const facts = el("dl", "op-consent-facts");
    for (const [label, value] of [
      ["Organisation", `${partner.name} (${partner.role})`],
      ["Site", partner.origin],
      ["Purpose", partner.purpose],
      ["Request", requestText ? requestText.slice(0, 280) : "Load their published agent network"],
    ]) {
      facts.append(el("dt", undefined, label), el("dd", undefined, value));
    }
    const note = el("p", "op-consent-note", "Their agents run in this browser on Navalu's model. They never receive Navalu's key, and nothing is committed until a named person approves it on their site.");
    const actions = el("div", "ns-consent-actions");
    const choices: [Decision, string, string][] = [
      ["allow", "Allow once", ""],
      ["always", "Allow for this session", ""],
      ["decline", "Decline", "ghost"],
    ];
    for (const [decision, label, extra] of choices) {
      const b = el("button", extra || undefined, label);
      b.type = "button";
      b.dataset.d = decision;
      b.addEventListener("click", () => {
        actions.replaceWith(el("div", "ns-consent-done", decision === "decline" ? "Declined" : decision === "always" ? "Allowed for this session" : "Allowed once"));
        resolve(decision);
      }, { once: true });
      actions.append(b);
    }
    card.append(title, facts, note, actions);
    messages.append(card);
    card.scrollIntoView({ block: "nearest" });
    title.focus();
  });
}

async function loadText(name: string, base = SITE_BASE): Promise<string> {
  const response = await fetch(new URL(name, base), { cache: "no-store" });
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  return response.text();
}

/** A partner's public files could not be read: a network fault, not an identity failure. */
class Unreachable extends Error {}

/**
 * Reads a partner's public, read-only file, retrying twice on a network error or a
 * server error. Only reads are retried; a write is never repeated (spec §3.1).
 */
async function loadPartnerFile(name: string, base: string): Promise<string> {
  let last = "";
  for (const wait of [0, 400, 1200]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    let response: Response;
    try {
      response = await fetch(new URL(name, base), { cache: "no-store" });
    } catch (error) {
      if (!(error instanceof TypeError)) throw error; // A gate refusal is final.
      last = error.message;
      continue;
    }
    if (response.ok) return response.text();
    if (response.status < 500) throw new Error(`${name}: HTTP ${response.status}`);
    last = `HTTP ${response.status}`;
  }
  throw new Unreachable(`${new URL(base).origin} could not be reached (${last}). Nothing was loaded from it; check the connection and try again.`);
}

export async function start() {
  const status = document.querySelector("#assistant-status");
  try {
    const [manifestText, linksText, partnersText, registryText, registrySig, ownSig] = await Promise.all([
      loadText("agent-manifest.json"),
      loadText("links.json"),
      loadText("partners.json"),
      loadText("registry.json"),
      loadText("registry.sig"),
      loadText("agent-manifest.sig"),
    ]);
    const manifest = JSON.parse(manifestText);
    const partnersDoc = JSON.parse(partnersText) as PartnersDoc;
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) || location.hostname.endsWith(".localhost");
    const links = parseLinks(JSON.parse(linksText), { allowLoopbackHttp: loopback });
    const directory: Directory = buildDirectory(links, partnersDoc, manifest.allowed_peers ?? []);

    // Navalu's own pinned key verifies the registry: the host nation decides who joins.
    let registry: Registry | null = null;
    try {
      registry = await verifyRegistry(registryText, registrySig, __NAVALU_ORG_KEY__);
    } catch (error) {
      banner("blocked", "REGISTRY NOT VERIFIED", `${(error as Error).message} No partner will be contacted.`);
    }

    for (const p of directory.all()) {
      const listed = registry ? registryEntry(registry, p.origin) : null;
      if (!listed) continue;
      mission.partners.set(p.origin, { symbol: p.symbol, name: p.name, role: p.role, origin: p.origin, status: partnersDoc.partners[p.symbol]?.joined_at_start ? "active" : "available" });
    }

    const gate = createGate({
      selfOrigin: location.origin,
      // The router the visitor uses: the replay (same origin), Navalu's own Otari, or a
      // provider they chose. Never a partner: the gate checks that too.
      routerOrigin: () => [__NAVALU_OTARI__, manifest.llm_router.byok_router, ...PROVIDER_ROUTERS, activeRouter()?.baseUrl ?? "", typedRouter()],
      links,
      // Only partners in this mission (or being verified at the operator's request), so a
      // partner joins the gate when it joins.
      allowedPeers: () => mission.contactablePartners(),
      purposes: directory.purposes(),
      // Backstop: no contact with an origin that has never had a yes from a person.
      ask: async ({ origin }) => sessionApproved.has(origin) || everApproved.has(origin),
      onBlocked: showBlocked,
      onBudgetExceeded: (detail) =>
        banner("budget", "Mission budget reached.", `${detail} The coordinator has stopped and sends no further model requests.`),
    });
    // Install before the runtime loads, so every runtime fetch goes through the gate.
    globalThis.fetch = gate.fetch;

    /** Checks 3 and 4: the partner's signed manifest against Navalu's registry. */
    async function verifyPartner(origin: string): Promise<string> {
      const entry = registry && registryEntry(registry, origin);
      if (!entry) throw new TrustError("NOT_IN_REGISTRY", `${origin} is not in Navalu's signed registry.`);
      if (manifests[origin]) return (await verifyManifest(entry, manifests[origin].bytes, manifests[origin].signature)).fingerprint;
      everApproved.add(origin);
      const [bytes, signature] = await Promise.all([loadPartnerFile("agent-manifest.json", `${origin}/`), loadPartnerFile("agent-manifest.sig", `${origin}/`)]);
      const verified = await verifyManifest(entry, bytes, signature);
      manifests[origin] = { bytes, signature };
      const partner = mission.partners.get(origin);
      if (partner) partner.fingerprint = verified.fingerprint;
      return verified.fingerprint;
    }

    async function decide(host: string, requestText: string): Promise<Decision> {
      const partner = directory.byHost(host);
      const member = partner ? mission.partners.get(partner.origin) : undefined;
      if (!partner || !member) {
        // Blocked before the card: the duty controller is never asked about a look-alike.
        showBlocked({ code: "UNVERIFIED_ORIGIN", origin: host, url: host });
        return "decline";
      }
      if (member.status !== "active") {
        banner("info", `${partner.name} has not joined this mission yet.`, "Add it under Mission partners to include it.");
        return "decline";
      }
      let decision: Decision = "allow";
      if (!sessionApproved.has(partner.origin)) decision = await askCard(partner, requestText);
      if (decision === "decline") return "decline";
      try {
        await verifyPartner(partner.origin);
      } catch (error) {
        if (error instanceof Unreachable) {
          banner("info", `${partner.name} could not be reached.`, error.message);
          return "decline";
        }
        showBlocked({ code: "UNVERIFIED_ORIGIN", origin: partner.origin, url: partner.origin });
        banner("blocked", "UNVERIFIED_ORIGIN", `${partner.origin}: ${(error as Error).message} Nothing beyond its manifest was loaded.`);
        return "decline";
      }
      if (decision === "always") sessionApproved.add(partner.origin);
      everApproved.add(partner.origin);
      mission.changed();
      return "allow";
    }

    /** The partner panel's "Add partner": all four checks, failing before any fetch. */
    async function addPartner(url: string) {
      const steps: [string, boolean][] = [];
      let origin: string;
      try {
        origin = new URL(url).origin;
      } catch {
        return { ok: false, steps, message: "Enter a full https:// address." };
      }
      const partner = directory.byOrigin(origin);
      steps.push(["Exact origin in Navalu's links.json", Boolean(partner)]);
      const listed = registry ? registryEntry(registry, origin) : null;
      if (partner) steps.push(["Listed in Navalu's signed registry", Boolean(listed)]);
      if (!partner || !listed) {
        showBlocked({ code: "UNVERIFIED_ORIGIN", origin, url: origin });
        return { ok: false, steps, message: `UNVERIFIED_ORIGIN: ${origin} is blocked. Nothing was fetched from it.` };
      }
      const member = mission.partners.get(origin)!;
      member.status = "verifying";
      mission.changed();
      try {
        const fp = await verifyPartner(origin);
        steps.push(["Manifest signature verifies", true], [`Key fingerprint matches the registry (${fp.slice(0, 12)}…)`, true]);
        member.status = "active";
        mission.changed();
        return { ok: true, steps, message: `${member.name} joined the mission.` };
      } catch (error) {
        member.status = "available";
        steps.push([(error as Error).message, false]);
        if (error instanceof Unreachable) {
          mission.changed();
          return { ok: false, steps, message: `${member.name} could not be reached. Nothing was loaded; try again.` };
        }
        showBlocked({ code: "UNVERIFIED_ORIGIN", origin, url: origin });
        return { ok: false, steps, message: `UNVERIFIED_ORIGIN: ${origin} is blocked.` };
      }
    }

    const { boot } = await import(new URL("runtime/index.js", SITE_BASE).href);
    const booted = await boot("#agent-app", {
      originUrl: SITE_BASE.replace(/\/$/, ""),
      sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", SITE_BASE).href,
    });
    const engine = booted.engine;
    engineRef = engine;
    // Never let the chat ask for a partner URL: that prompt would add any origin the
    // visitor types to the allowed peers (CLAUDE.md §9, spike S1).
    engine.onLinkRequired = null;
    engine.onConsent = (info: RuntimeConsentInfo) => decide(info.peerOrigin, info.requestText ?? "");

    // Record each verified partner's verdicts: the validators check plans against what
    // the owners themselves decided, and the record lists refusals and substitutions.
    const execute = engine.actions.execute.bind(engine.actions);
    engine.actions.execute = async (plan: unknown, confirm: unknown, invocationId: unknown) => {
      const receipts: Receipt[] | null = await execute(plan, confirm, invocationId);
      for (const receipt of receipts ?? []) {
        const origin = (() => {
          try {
            return new URL(receipt.action).origin;
          } catch {
            return "";
          }
        })();
        const member = mission.partners.get(origin);
        if (member && member.status === "active") mission.observe(origin, member.name, [receipt]);
      }
      return receipts;
    };

    const slyDataSent = () => {
      const keys = new Set<string>();
      for (const ev of engine.trace.events ?? []) {
        if (ev.kind === "remote_call" && ev.phase === "start") for (const k of Object.keys(ev.requestPayload?.sly_data ?? {})) keys.add(k);
      }
      return [...keys];
    };
    const panelRoot = document.querySelector<HTMLElement>("#op-mission");
    if (panelRoot) {
      new MissionPanel(panelRoot, {
        mission,
        navalu: { origin: location.origin, name: "Navalu NEO" },
        addPartner,
        signedFiles: () => ({ navalu: { bytes: manifestText, signature: ownSig }, registry: { bytes: registryText, signature: registrySig }, manifests: { ...manifests } }),
        slyDataSent,
        routerLine: describeRouter,
      });
    }
    showMode();
    if (status) status.textContent = "Coordinator ready. Partners are contacted only after you allow it.";
    return engine;
  } catch (error) {
    if (status) status.textContent = "The coordinator could not load. The page still works without it.";
    console.error("Navalu coordinator startup failed", error);
    return null;
  }
}

void start();
