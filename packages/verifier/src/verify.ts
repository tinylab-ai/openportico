// Offline verifier for the OpenPortico governance record (CLAUDE.md §3.4). It trusts only
// Navalu's public key fingerprint, which the caller supplies; everything else is checked
// from the record itself: Navalu's signed registry, each organisation's signed manifest
// and the passkey assertions over each commitment. No network, no trust in TinyLab.

import { b64url, canonicalJson, fingerprint, sha256, sha256Hex, utf8, verifyEd25519 } from "../../runtime/src/crypto.ts";
import { verifyManifest, verifyRegistry, type Registry } from "../../runtime/src/trust.ts";
import { verifyAssertion, type Approver } from "../../commit-gate/src/webauthn.ts";
import type { DemoApprover } from "../../commit-gate/src/demo-approver.ts";

export interface SignedFile {
  bytes: string;
  signature: string;
}

export interface RecordPart {
  org: string;
  status: "approved" | "rejected";
  commitment: any;
  commitment_hash: string;
  assertions: any[];
  approved_at?: string;
  /** Demo approvers' public keys, accepted only under the org's signed demo policy. */
  demo_approvers?: DemoApprover[];
}

export interface GovernanceRecord {
  type: "openportico-record";
  version: 1;
  consignment_id: string;
  event: string;
  router: string;
  refusals: { org: string; lot_id: string; rule: string; reason: string }[];
  substitutions: { org: string; refused: string; substitute: string }[];
  committed: string[];
  blocked_origins: { origin: string; reason: string }[];
  sly_data_sent: string[];
  navalu: { origin: string; manifest: SignedFile };
  registry: SignedFile;
  manifests: Record<string, SignedFile>;
  parts: RecordPart[];
  /** SHA-256 of the canonical record without this field. */
  hash?: string;
}

export interface Check {
  ok: boolean;
  label: string;
  detail: string;
  /** Approved by demo approvers, not the organisation's enrolled people. */
  demo?: boolean;
}

export interface Report {
  ok: boolean;
  checks: Check[];
  hash: string;
  /** True when any approval came from a demo approver. */
  demo: boolean;
}

export async function recordHash(record: GovernanceRecord): Promise<string> {
  const { hash: _ignored, ...rest } = record;
  return sha256Hex(canonicalJson(rest));
}

/**
 * Verify a record. `navaluFingerprint` is the SHA-256 (hex) of Navalu's org key, obtained
 * independently (for example from Navalu's published keys or the verifier page).
 */
export async function verifyRecord(record: GovernanceRecord, navaluFingerprint: string): Promise<Report> {
  const checks: Check[] = [];
  const add = (ok: boolean, label: string, detail: string) => checks.push({ ok, label, detail });

  const hash = await recordHash(record);
  add(hash === record.hash, "Record hash", hash === record.hash ? `SHA-256 ${hash.slice(0, 4)}…${hash.slice(-4)}` : "The record was changed after it was sealed.");

  // Navalu's key: from Navalu's signed manifest in the record, pinned by fingerprint.
  let navaluKey: any = null;
  try {
    const manifest = JSON.parse(record.navalu.manifest.bytes);
    navaluKey = manifest.org_key;
    const fp = await fingerprint(navaluKey);
    const signed = await verifyEd25519(navaluKey, utf8(record.navalu.manifest.bytes), record.navalu.manifest.signature.trim());
    add(fp === navaluFingerprint && signed, "Navalu's key", fp === navaluFingerprint ? `fingerprint ${fp.slice(0, 12)}…, manifest signed` : "Navalu's key does not match the fingerprint you trust.");
  } catch {
    add(false, "Navalu's key", "No readable Navalu manifest in the record.");
  }

  let registry: Registry | null = null;
  try {
    registry = await verifyRegistry(record.registry.bytes, record.registry.signature, navaluKey);
    add(true, "Partner registry", `signed by Navalu · ${registry.partners.map((p) => p.name).join(", ")}`);
  } catch (error) {
    add(false, "Partner registry", (error as Error).message);
  }

  const approverSets = new Map<string, { approvers: any[]; policy: any; name: string }>();
  if (registry) {
    for (const entry of registry.partners) {
      const file = record.manifests[entry.origin];
      if (!file) continue;
      try {
        const verified = await verifyManifest(entry, file.bytes, file.signature);
        approverSets.set(entry.origin, { approvers: verified.manifest.approvers ?? [], policy: verified.manifest.commit_policy, name: entry.name });
        add(true, `${entry.name} manifest`, `signed with the key in Navalu's registry (${verified.fingerprint.slice(0, 12)}…)`);
      } catch (error) {
        add(false, `${entry.name} manifest`, (error as Error).message);
      }
    }
  }
  try {
    const navaluManifest = JSON.parse(record.navalu.manifest.bytes);
    approverSets.set(record.navalu.origin, { approvers: navaluManifest.approvers ?? [], policy: navaluManifest.commit_policy, name: "Navalu NEO" });
  } catch {
    // reported above
  }

  for (const part of record.parts) {
    const org = approverSets.get(part.org);
    const label = `${org?.name ?? part.org} approval`;
    if (!org) {
      add(false, label, "The organisation is not verified by the registry.");
      continue;
    }
    const expectedHash = b64url(await sha256(canonicalJson(part.commitment)));
    if (expectedHash !== part.commitment_hash) {
      add(false, label, "The commitment does not match its hash.");
      continue;
    }
    if (part.status !== "approved") {
      add(false, label, `Not approved (${part.status}).`);
      continue;
    }
    const url = new URL(part.org);
    // Enrolled approvers come only from the signed manifest. Demo approvers count only
    // when that signed manifest allows them, and never under an enrolled credential id.
    const enrolled: Approver[] = org.approvers;
    const demoAllowed = org.policy?.demo_approvals === true;
    const demo = (part.demo_approvers ?? []).filter((d) => !enrolled.some((a) => a.credential_id === d.credential_id));
    if (demo.length && !demoAllowed) {
      add(false, label, `${org.name}'s signed manifest does not allow demo approvers.`);
      continue;
    }
    const expected = { challenge: part.commitment_hash, origin: url.origin, rpId: url.hostname };
    const results = await Promise.all(
      part.assertions.map((a) => {
        const d = demo.find((x) => x.credential_id === a.credential_id);
        return d ? verifyAssertion(a, [d], expected, d.kind !== "simulated") : verifyAssertion(a, enrolled, expected);
      }),
    );
    const good = results.filter((r) => r.ok);
    const distinct = new Set(good.map((r) => r.approver!.credential_id)).size;
    const needed = org.policy?.approvals_required ?? 1;
    const ok = good.length === results.length && distinct >= needed;
    const who = good.map((r) => r.approver!.role).join(" + ") || "nobody";
    const usedDemo = good.some((r) => demo.some((d) => d.credential_id === r.approver!.credential_id));
    const detail = !ok
      ? (results.find((r) => !r.ok)?.reason ?? `${distinct} of ${needed} approvers signed.`)
      : usedDemo
        ? `DEMO: signed by ${who} on ${url.host}, not by ${org.name}'s enrolled approvers (allowed by its signed demo policy)`
        : `passkey signed by ${who} on ${url.host}`;
    checks.push({ ok, label, detail, ...(usedDemo ? { demo: true } : {}) });
  }

  return { ok: checks.every((c) => c.ok), checks, hash, demo: checks.some((c) => c.demo === true) };
}
