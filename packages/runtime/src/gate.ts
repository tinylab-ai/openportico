// The fail-closed origin gate in front of every fetch the browser runtime makes
// (CLAUDE.md §2 "Origin gate", §3.2; spec §3.2 step 4, §5 "Consent before contact",
// "Explicit destinations", "Fail closed").
//
// Rules, in order:
// 1. Same-origin requests pass.
// 2. Requests to the active model router pass, unless the mission budget is spent.
//    The router is the one the visitor chose (spec §4: the caller chooses the router).
//    A partner's origin is never a router, so a key can never reach a partner this way.
// 3. Any other origin must be listed exactly in links.json AND in allowed_peers,
//    or the request is refused with UNVERIFIED_ORIGIN before anything is sent.
// 4. A request to a partner must not carry an Authorization header (the key goes to
//    the router only).
// 5. The duty controller must have said yes to that origin in this page session.
// 6. Partner requests never send cookies and never follow redirects; a response from
//    any other origin is treated as a new, unverified destination.

import { isListedOrigin, type Links } from "./links.ts";

export type GateErrorCode = "UNVERIFIED_ORIGIN" | "CONSENT_DECLINED" | "KEY_TO_PEER" | "BUDGET_EXCEEDED";

export class GateError extends Error {
  readonly code: GateErrorCode;
  readonly origin: string;

  constructor(code: GateErrorCode, origin: string, message: string) {
    super(message);
    this.name = "GateError";
    this.code = code;
    this.origin = origin;
  }
}

export interface ConsentRequest {
  origin: string;
  purpose: string;
}

export interface BlockedEvent {
  code: "UNVERIFIED_ORIGIN";
  origin: string;
  url: string;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface GateOptions {
  selfOrigin: string;
  /** The model router origin(s) the visitor uses now. A function is read on every request. */
  routerOrigin: string | readonly string[] | (() => Iterable<string>);
  links: Links;
  /** Origins allowed now. A function is read on every request, so partners can join live. */
  allowedPeers: readonly string[] | (() => Iterable<string>);
  /** Why Navalu contacts each partner, shown on the consent prompt. */
  purposes?: Readonly<Record<string, string>>;
  /** Ask the duty controller. Anything but a resolved true counts as no. */
  ask: (request: ConsentRequest) => Promise<boolean>;
  onBlocked?: (event: BlockedEvent) => void;
  /** Called once when the router reports the mission budget is spent. */
  onBudgetExceeded?: (detail: string) => void;
  fetch?: FetchLike;
}

export interface Gate {
  fetch: FetchLike;
  /** Whether the duty controller approved this origin in this session. */
  isApproved(origin: string): boolean;
  readonly budgetExceeded: boolean;
}

const DEFAULT_PURPOSE = "Ask this partner agency about consignment NV-031.";

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

function carriesAuthorization(input: RequestInfo | URL, init: RequestInit): boolean {
  if (typeof Request !== "undefined" && input instanceof Request && input.headers.has("authorization")) return true;
  return init.headers !== undefined && new Headers(init.headers).has("authorization");
}

async function budgetDetail(response: Response): Promise<string | null> {
  if (response.status !== 403 || response.headers.get("otari-error-code") !== "budget_exceeded") return null;
  try {
    const body = await response.clone().json();
    if (typeof body?.detail === "string") return body.detail;
  } catch {
    // The header is enough.
  }
  return "The mission budget is spent.";
}

export function createGate(options: GateOptions): Gate {
  // Capture the original fetch now: the gate is then installed as globalThis.fetch,
  // and looking it up at call time would make the gate call itself.
  const original = globalThis.fetch.bind(globalThis);
  const baseFetch: FetchLike = options.fetch ?? original;
  const self = new URL(options.selfOrigin).origin;
  const routers = (): Set<string> => {
    const value = typeof options.routerOrigin === "function" ? options.routerOrigin() : options.routerOrigin;
    const list = typeof value === "string" ? [value] : [...value];
    const out = new Set<string>();
    for (const entry of list) {
      const origin = entry ? originOf(entry) : null;
      if (origin) out.add(origin);
    }
    return out;
  };
  const allowed = (): Set<string> => {
    const peers = typeof options.allowedPeers === "function" ? options.allowedPeers() : options.allowedPeers;
    return new Set([...peers].map((peer) => new URL(peer).origin));
  };
  const approved = new Set<string>();
  const pending = new Map<string, Promise<boolean>>();
  let budgetExceeded = false;

  function block(origin: string, url: string): never {
    options.onBlocked?.({ code: "UNVERIFIED_ORIGIN", origin, url });
    throw new GateError("UNVERIFIED_ORIGIN", origin, `UNVERIFIED_ORIGIN: ${origin} is not a verified partner; nothing was sent.`);
  }

  async function consent(origin: string): Promise<boolean> {
    if (approved.has(origin)) return true;
    let answer = pending.get(origin);
    if (!answer) {
      const purpose = options.purposes?.[origin] ?? DEFAULT_PURPOSE;
      answer = Promise.resolve()
        .then(() => options.ask({ origin, purpose }))
        .then((yes) => yes === true, () => false);
      pending.set(origin, answer);
      answer.finally(() => pending.delete(origin));
    }
    const yes = await answer;
    if (yes) approved.add(origin);
    return yes;
  }

  async function gatedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
    const url = new URL(requestUrl(input), self).href;
    const origin = originOf(url);

    if (origin === null) block(new URL(url).protocol === "data:" ? "null" : url, url);
    if (origin === self) return baseFetch(typeof input === "string" ? url : input, init);

    if (routers().has(origin) && !isListedOrigin(options.links, url)) {
      if (budgetExceeded) {
        throw new GateError("BUDGET_EXCEEDED", origin, "The mission budget is spent; no further model requests are sent.");
      }
      const response = await baseFetch(input, init);
      const detail = await budgetDetail(response);
      if (detail !== null) {
        budgetExceeded = true;
        options.onBudgetExceeded?.(detail);
      }
      return response;
    }

    if (!isListedOrigin(options.links, url) || !allowed().has(origin)) block(origin, url);
    if (carriesAuthorization(input, init)) {
      throw new GateError("KEY_TO_PEER", origin, `Refused to send credentials to ${origin}.`);
    }
    if (!(await consent(origin))) {
      throw new GateError("CONSENT_DECLINED", origin, `The duty controller declined contact with ${origin}.`);
    }

    const method = init.method ?? (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET");
    const headers = init.headers ?? (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined);
    const response = await baseFetch(url, { ...init, method, headers, redirect: "error", credentials: "omit" });
    const landed = response.url ? originOf(response.url) : origin;
    if (landed !== origin) block(landed ?? response.url, response.url);
    return response;
  }

  return {
    fetch: gatedFetch,
    isApproved: (origin) => approved.has(new URL(origin).origin),
    get budgetExceeded() {
      return budgetExceeded;
    },
  };
}
