// Runs Navalu's real network in Node: the vendored Engine, behind OpenPortico's real
// origin gate, against the assembled local sites (.deploy/local) served through a stub
// fetch, with the scripted model on Navalu's Otari (the duty controller's router, with
// the mission key) or, with `replay`, on the site's published no-key replay router at
// <Navalu>/api/v1. Nothing leaves the process.
// Modelled on agentic-web's tests/linking/example_web.mjs, trimmed to what we use.

import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildDirectory } from "../../packages/runtime/src/consent.ts";
import { createGate, type BlockedEvent } from "../../packages/runtime/src/gate.ts";
import { parseLinks } from "../../packages/runtime/src/links.ts";
import { assemble, sites } from "../../scripts/assemble.ts";
import { FAKE_KEY, ROUTER, script } from "./scripted-model.ts";
import { RUNTIME_DIR } from "./repo.ts";

// Each test process builds into its own folder, so parallel test files cannot race.
const DEPLOY = mkdtempSync(path.join(tmpdir(), "op-deploy-local-"));

/** The assembled local sites this process serves. */
export function deployDir(site = "", file = ""): string {
  return path.join(DEPLOY, site, file);
}
export const NAVALU = "http://navalu.localhost:8100";
export const MEDBRIDGE = "http://medbridge.localhost:8101";
export const HARVESTLINE = "http://harvestline.localhost:8102";
export const CORALLINE = "http://coralline.localhost:8103";
export const ATTACKER = "http://medbridge-relief.localhost:8109";

const { Engine } = await import(pathToFileURL(path.join(RUNTIME_DIR, "engine.js")).href);

export interface SeenRequest {
  url: string;
  origin: string;
  /** Flags only: header values are never recorded. */
  authorization: boolean;
  carriesKey: boolean;
  /** The fetch credentials mode the runtime or gate asked for. */
  credentials: RequestCredentials | undefined;
}

export interface Card {
  host: string;
  requestText: string;
}

export interface RunOptions {
  /** The duty controller's answer on every consent card. */
  decision?: "allow" | "always" | "decline";
  /** URL -> JSON served instead of the file on disk. */
  replace?: Record<string, unknown>;
  /** URL -> where that URL "redirects" to: the response claims the target as its url. */
  redirect?: Record<string, string>;
  /** Replace the scripted model for chat requests. */
  model?: (body: any) => Response | string;
  slyData?: Record<string, unknown>;
  message?: string;
  /** Let the scripted coordinator continue to HarvestLine and the planner. */
  fullFlow?: boolean;
  /** No key: run on the manifest's default router, the guided replay at /api/v1. */
  replay?: boolean;
  /**
   * Navalu's page actions, registered as site.ts does after the runtime boots. When set,
   * Navalu's manifest keeps its "actions" (without the module, which Node cannot import
   * over HTTP) and its network keeps the website_* tools.
   */
  pageActions?: Array<Record<string, unknown> & { name: string; execute: (input: any) => unknown }>;
}

export interface Run {
  result: { text?: string; error?: unknown } | any;
  text: string;
  cards: Card[];
  requests: SeenRequest[];
  chats: any[];
  blocked: BlockedEvent[];
  budget: string[];
  trace: any[];
  to(origin: string): SeenRequest[];
}

let assembled: Promise<unknown> | null = null;

/** Build .deploy/local once per test process. */
export function ensureAssembled(): Promise<unknown> {
  assembled ??= assemble("local", DEPLOY);
  return assembled;
}

function siteFolders(): Map<string, string> {
  return new Map(sites("local").map((s) => [new URL(s.origin).origin, path.join(DEPLOY, s.id)]));
}

function headerHas(headers: HeadersInit | undefined, name: string): boolean {
  return headers !== undefined && new Headers(headers).has(name);
}

function headerValues(headers: HeadersInit | undefined): string {
  return headers === undefined ? "" : [...new Headers(headers).values()].join("\n");
}

/** Navalu's network without website_* tools and their toolbox agents. */
export function withoutPageTools(network: any): any {
  const copy = structuredClone(network);
  copy.tools = copy.tools.filter((t: any) => !(typeof t.name === "string" && t.name.startsWith("website_")));
  for (const agent of copy.tools) if (Array.isArray(agent.tools)) agent.tools = agent.tools.filter((t: unknown) => !(typeof t === "string" && t.startsWith("website_")));
  return copy;
}

const TYPES: Record<string, string> = { ".json": "application/json", ".html": "text/html", ".js": "text/javascript" };

export async function runNavalu(options: RunOptions = {}): Promise<Run> {
  await ensureAssembled();
  const folders = siteFolders();
  const requests: SeenRequest[] = [];
  const chats: any[] = [];
  const cards: Card[] = [];
  const blocked: BlockedEvent[] = [];
  const budget: string[] = [];

  const web = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    requests.push({
      url: url.href,
      origin: url.origin,
      authorization: headerHas(init.headers, "authorization"),
      carriesKey: headerValues(init.headers).includes(FAKE_KEY) || String(init.body ?? "").includes(FAKE_KEY),
      credentials: init.credentials,
    });
    if (url.origin === ROUTER || (url.origin === NAVALU && url.pathname.startsWith("/api/v1/"))) {
      if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "navalu-relief" }] });
      if (url.pathname.endsWith("/chat/completions")) {
        const body = JSON.parse(String(init.body));
        chats.push(body);
        const answer = options.model ? options.model(body) : script({ ...body, __full_flow: options.fullFlow ?? false });
        return typeof answer === "string" ? new Response(answer, { headers: { "Content-Type": "text/event-stream" } }) : answer;
      }
      return new Response("not found", { status: 404 });
    }
    const partnerManifest = url.pathname === "/agent-manifest.json" && url.origin !== NAVALU;
    // Every served response claims its final URL, which a redirect test can change.
    const landed = (response: Response) => {
      Object.defineProperty(response, "url", { value: options.redirect?.[url.href] ?? url.href });
      return response;
    };
    if (options.replace && url.href in options.replace) {
      const value: any = options.replace[url.href];
      if (partnerManifest && value && typeof value === "object") {
        const { actions: _dropped, ...rest } = value;
        return landed(Response.json(rest));
      }
      return landed(Response.json(value));
    }
    // Node cannot import Navalu's page-action module over HTTP: serve Navalu's manifest
    // without "actions" and its network without the page tools. The e2e covers them.
    if (url.origin === NAVALU && !(options.replace && url.href in options.replace)) {
      if (url.pathname === "/agent-manifest.json") {
        const manifest = JSON.parse(readFileSync(path.join(folders.get(NAVALU)!, "agent-manifest.json"), "utf8"));
        if (options.pageActions) delete manifest.actions.module;
        else delete manifest.actions;
        return landed(Response.json(manifest));
      }
      if (url.pathname === "/navalu_relief.network.json") {
        const network = JSON.parse(readFileSync(path.join(folders.get(NAVALU)!, "navalu_relief.network.json"), "utf8"));
        return landed(Response.json(options.pageActions ? network : withoutPageTools(network)));
      }
    }
    // Node has no frames, so partner bridges cannot load here: serve partner manifests
    // without "actions", as agentic-web's linking tests do. The bridge runs in the e2e.
    if (partnerManifest && folders.has(url.origin)) {
      const manifest = JSON.parse(readFileSync(path.join(folders.get(url.origin)!, "agent-manifest.json"), "utf8"));
      delete manifest.actions;
      return landed(Response.json(manifest));
    }
    const folder = folders.get(url.origin);
    const file = folder ? path.join(folder, decodeURIComponent(url.pathname)) : "";
    if (!folder || !file.startsWith(folder) || !existsSync(file)) return new Response("not found", { status: 404 });
    return landed(new Response(readFileSync(file), { headers: { "Content-Type": TYPES[path.extname(file)] ?? "text/plain" } }));
  };

  const navaluDir = folders.get(NAVALU)!;
  const manifest = JSON.parse(readFileSync(path.join(navaluDir, "agent-manifest.json"), "utf8"));
  const links = parseLinks(JSON.parse(readFileSync(path.join(navaluDir, "links.json"), "utf8")), { allowLoopbackHttp: true });
  const directory = buildDirectory(links, JSON.parse(readFileSync(path.join(navaluDir, "partners.json"), "utf8")), manifest.allowed_peers);
  const approved = new Set<string>();
  const gate = createGate({
    selfOrigin: NAVALU,
    routerOrigin: ROUTER,
    links,
    allowedPeers: manifest.allowed_peers,
    purposes: directory.purposes(),
    ask: async ({ origin }) => approved.has(origin),
    onBlocked: (event) => blocked.push(event),
    onBudgetExceeded: (detail) => budget.push(detail),
    fetch: web,
  });

  const saved = { fetch: globalThis.fetch, location: Object.getOwnPropertyDescriptor(globalThis, "location") };
  globalThis.fetch = gate.fetch as typeof fetch;
  // The runtime loads a site's own actions only on that site's origin: Navalu's page.
  if (options.pageActions) Object.defineProperty(globalThis, "location", { value: new URL(`${NAVALU}/`), configurable: true });
  try {
    // With a key, the router is the one typed in settings (Navalu's Otari), as the duty
    // controller does; without one, the manifest's default router (the replay).
    const engine = options.replay ? new Engine({ originUrl: NAVALU }) : new Engine({ originUrl: NAVALU, byokKey: FAKE_KEY, routerOverride: `${ROUTER}/api/v1` });
    // As site.ts does: no partner-URL prompt, and the card decides by verified host.
    engine.onLinkRequired = null;
    engine.onConsent = async (info: { peerOrigin: string; requestText?: string }) => {
      cards.push({ host: info.peerOrigin, requestText: info.requestText ?? "" });
      const partner = directory.byHost(info.peerOrigin);
      if (!partner) {
        blocked.push({ code: "UNVERIFIED_ORIGIN", origin: info.peerOrigin, url: info.peerOrigin });
        return "decline";
      }
      const decision = options.decision ?? "allow";
      if (decision !== "decline") approved.add(partner.origin);
      return decision === "decline" ? "decline" : "allow";
    };
    if (options.slyData) engine.slyData = { ...options.slyData };
    if (options.pageActions) {
      await engine.loadTop();
      for (const definition of options.pageActions) engine.actions.register({ base: engine.top.base, network: engine.top.network.name }, definition);
    }
    let result: any;
    try {
      result = await engine.runTurn(options.message ?? "Which emergency health kits can go on NV-031?", options.slyData ? { slyData: options.slyData } : undefined);
    } catch (error) {
      result = { error };
    }
    const text = typeof result?.text === "string" ? result.text : String(result?.error?.message ?? result?.error ?? "");
    return {
      result,
      text,
      cards,
      requests,
      chats,
      blocked,
      budget,
      trace: engine.trace.events ?? [],
      to: (origin) => requests.filter((r) => r.origin === origin),
    };
  } finally {
    globalThis.fetch = saved.fetch;
    if (options.pageActions) {
      if (saved.location) Object.defineProperty(globalThis, "location", saved.location);
      else delete (globalThis as { location?: unknown }).location;
    }
  }
}
