// Verified partners only (CLAUDE.md §3.2): Navalu's signed registry and each partner's
// signed manifest. All four checks must pass before a partner loads:
//   1. the origin is an exact match in links.json (checked by the caller);
//   2. the origin is in the registry, which verifies against Navalu's pinned key;
//   3. the partner's manifest signature verifies with the key the manifest carries;
//   4. that key's fingerprint matches the registry's entry.

import { fingerprint, utf8, verifyEd25519, type OrgPublicKey } from "./crypto.ts";

export interface RegistryEntry {
  origin: string;
  name: string;
  role: string;
  network: string;
  fingerprint: string;
}

export interface Registry {
  version: 1;
  issuer: string;
  mission: string;
  issued_at: string;
  partners: RegistryEntry[];
}

export type TrustFailure = "BAD_REGISTRY_SIGNATURE" | "NOT_IN_REGISTRY" | "BAD_MANIFEST_SIGNATURE" | "FINGERPRINT_MISMATCH" | "MANIFEST_UNAVAILABLE";

export class TrustError extends Error {
  readonly reason: TrustFailure;

  constructor(reason: TrustFailure, message: string) {
    super(message);
    this.name = "TrustError";
    this.reason = reason;
  }
}

/** Parse and verify registry.json bytes against Navalu's pinned key. */
export async function verifyRegistry(bytes: string, signature: string, navaluKey: OrgPublicKey): Promise<Registry> {
  if (!(await verifyEd25519(navaluKey, utf8(bytes), signature.trim()))) {
    throw new TrustError("BAD_REGISTRY_SIGNATURE", "registry.json is not signed by Navalu's key.");
  }
  const registry = JSON.parse(bytes) as Registry;
  if (registry?.version !== 1 || !Array.isArray(registry.partners)) throw new TrustError("BAD_REGISTRY_SIGNATURE", "registry.json has the wrong shape.");
  return registry;
}

export function registryEntry(registry: Registry, origin: string): RegistryEntry | null {
  return registry.partners.find((p) => p.origin === origin) ?? null;
}

export interface VerifiedManifest {
  entry: RegistryEntry;
  manifest: any;
  orgKey: OrgPublicKey;
  fingerprint: string;
}

/** Checks 3 and 4 on manifest bytes already fetched. */
export async function verifyManifest(entry: RegistryEntry, bytes: string, signature: string): Promise<VerifiedManifest> {
  let manifest: any;
  try {
    manifest = JSON.parse(bytes);
  } catch {
    throw new TrustError("BAD_MANIFEST_SIGNATURE", `${entry.origin} published an unreadable manifest.`);
  }
  const orgKey = manifest?.org_key as OrgPublicKey;
  if (!(await verifyEd25519(orgKey, utf8(bytes), signature.trim()))) {
    throw new TrustError("BAD_MANIFEST_SIGNATURE", `${entry.origin}'s manifest signature does not verify.`);
  }
  const actual = await fingerprint(orgKey);
  if (actual !== entry.fingerprint) {
    throw new TrustError("FINGERPRINT_MISMATCH", `${entry.origin}'s key fingerprint ${actual.slice(0, 12)}... does not match Navalu's registry.`);
  }
  return { entry, manifest, orgKey, fingerprint: actual };
}
