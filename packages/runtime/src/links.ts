// Publisher-owned peer-network links (spec §3.3) and exact-origin matching
// (spec §3.2 step 5; CLAUDE.md §3.2). Fails closed: anything unexpected is an error.

export type LinkErrorCode = "INVALID_LINKS" | "UNRESOLVED_LINK";

export class LinkError extends Error {
  readonly code: LinkErrorCode;

  constructor(code: LinkErrorCode, message: string) {
    super(message);
    this.name = "LinkError";
    this.code = code;
  }
}

/** network name -> symbol -> exact peer-network URL */
export type Links = ReadonlyMap<string, ReadonlyMap<string, string>>;

export interface ParseOptions {
  /** Accept http:// on loopback hosts, for local development only. */
  allowLoopbackHttp?: boolean;
}

export interface ResolvedPeer {
  /** The exact peer-network URL from links.json. */
  url: string;
  origin: string;
  /** The folder that holds the peer's agent-manifest.json. */
  base: string;
  networkName: string;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "127.0.0.1" || hostname === "[::1]";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkPeerUrl(raw: string, options: ParseOptions): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new LinkError("INVALID_LINKS", `Not a URL: ${raw}`);
  }
  const httpAllowed = options.allowLoopbackHttp === true && isLoopbackHost(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && httpAllowed)) {
    throw new LinkError("INVALID_LINKS", `Peer URLs must use https: ${raw}`);
  }
  if (url.username || url.password || raw.includes("@")) {
    throw new LinkError("INVALID_LINKS", `Peer URLs must not carry credentials: ${raw}`);
  }
  if (url.search || url.hash || raw.includes("?") || raw.includes("#")) {
    throw new LinkError("INVALID_LINKS", `Peer URLs must not have a query or fragment: ${raw}`);
  }
  const name = url.pathname.split("/").pop();
  if (!name) {
    throw new LinkError("INVALID_LINKS", `Peer URL names no network: ${raw}`);
  }
  return url;
}

/** Validate a links.json document. */
export function parseLinks(doc: unknown, options: ParseOptions = {}): Links {
  if (!isPlainObject(doc) || doc.version !== 1 || !isPlainObject(doc.networks)) {
    throw new LinkError("INVALID_LINKS", 'links.json must be {"version": 1, "networks": {...}}');
  }
  const networks = new Map<string, Map<string, string>>();
  for (const [network, symbols] of Object.entries(doc.networks)) {
    if (!isPlainObject(symbols)) {
      throw new LinkError("INVALID_LINKS", `Links for ${network} must be an object of symbol to URL`);
    }
    const map = new Map<string, string>();
    for (const [symbol, target] of Object.entries(symbols)) {
      if (typeof target !== "string") {
        throw new LinkError("INVALID_LINKS", `Link ${network}.${symbol} must be a URL string`);
      }
      checkPeerUrl(target, options);
      map.set(symbol, target);
    }
    networks.set(network, map);
  }
  return networks;
}

/** Resolve one symbol of one network. Exact names only; no fallback. */
export function resolvePeer(links: Links, network: string, symbol: string): ResolvedPeer {
  const target = links.get(network)?.get(symbol);
  if (target === undefined) {
    throw new LinkError("UNRESOLVED_LINK", `No link named '${symbol}' for network '${network}' in links.json`);
  }
  const url = new URL(target);
  const segments = url.pathname.split("/");
  const networkName = segments.pop() as string;
  return {
    url: target,
    origin: url.origin,
    base: `${url.origin}${segments.join("/")}`,
    networkName,
  };
}

/** Every origin links.json names, once each. */
export function listedOrigins(links: Links): string[] {
  const origins = new Set<string>();
  for (const symbols of links.values()) {
    for (const target of symbols.values()) origins.add(new URL(target).origin);
  }
  return [...origins];
}

/**
 * Whether a URL's origin is exactly one links.json names. The comparison is on the
 * origin the browser computes, so case and default ports collapse; userinfo, other
 * schemes, other ports, trailing dots and look-alike hosts do not match.
 */
export function isListedOrigin(links: Links, candidate: string): boolean {
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  return listedOrigins(links).includes(url.origin);
}
