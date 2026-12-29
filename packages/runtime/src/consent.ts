// Who a consent prompt is about. The runtime names a partner by host; this maps the
// host back to exactly one verified partner, or to nothing (CLAUDE.md §3.2, §5 step 1).

import { resolvePeer, type Links } from "./links.ts";

export interface PartnerInfo {
  name: string;
  role: string;
  purpose: string;
  /** In the mission from the start; others join live from the partner panel. */
  joined_at_start?: boolean;
}

export interface PartnersDoc {
  version: 1;
  network: string;
  partners: Record<string, PartnerInfo>;
}

export interface VerifiedPartner extends PartnerInfo {
  symbol: string;
  origin: string;
  url: string;
}

export interface Directory {
  /** The verified partner at this host, or null when it is not one. */
  byHost(host: string): VerifiedPartner | null;
  byOrigin(origin: string): VerifiedPartner | null;
  /** origin -> purpose, for the origin gate. */
  purposes(): Record<string, string>;
  all(): VerifiedPartner[];
}

/**
 * A partner is verified when partners.json names it, links.json resolves its symbol,
 * and its origin is in allowed_peers. Anything else is left out.
 */
export function buildDirectory(links: Links, doc: PartnersDoc, allowedPeers: readonly string[]): Directory {
  if (doc?.version !== 1 || typeof doc.partners !== "object" || doc.partners === null) {
    throw new Error('partners.json must be {"version": 1, "network": ..., "partners": {...}}');
  }
  const allowed = new Set(allowedPeers.map((peer) => new URL(peer).origin));
  const verified: VerifiedPartner[] = [];
  for (const [symbol, info] of Object.entries(doc.partners)) {
    let peer;
    try {
      peer = resolvePeer(links, doc.network, symbol);
    } catch {
      continue;
    }
    if (!allowed.has(peer.origin)) continue;
    verified.push({ ...info, symbol, origin: peer.origin, url: peer.url });
  }
  return {
    byHost: (host) => verified.find((p) => new URL(p.origin).host === String(host).toLowerCase()) ?? null,
    byOrigin: (origin) => verified.find((p) => p.origin === origin) ?? null,
    purposes: () => Object.fromEntries(verified.map((p) => [p.origin, p.purpose])),
    all: () => [...verified],
  };
}
