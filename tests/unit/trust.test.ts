// Signed manifests and Navalu's signed registry (CLAUDE.md §3.2; security tests "bad
// manifest signature" and "registry fingerprint mismatch").
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateOrgKey, signEd25519, utf8 } from "../../packages/runtime/src/crypto.ts";
import { TrustError, registryEntry, verifyManifest, verifyRegistry, type Registry } from "../../packages/runtime/src/trust.ts";
import { assemble } from "../../scripts/assemble.ts";

const OUT = mkdtempSync(path.join(tmpdir(), "op-trust-"));
const read = (site: string, file: string) => readFileSync(path.join(OUT, site, file), "utf8");
let registry: Registry;
let navaluKey: any;

before(async () => {
  await assemble("local", OUT);
  navaluKey = JSON.parse(read("navalu-neo", "agent-manifest.json")).org_key;
  registry = await verifyRegistry(read("navalu-neo", "registry.json"), read("navalu-neo", "registry.sig"), navaluKey);
});

async function rejects(promise: Promise<unknown>, reason: string) {
  await assert.rejects(promise, (e: unknown) => e instanceof TrustError && e.reason === reason);
}

test("the registry verifies with Navalu's key and lists the three partners", () => {
  assert.deepEqual(registry.partners.map((p) => p.name), ["MedBridge Relief", "HarvestLine Food Reserve", "Coral Line Shipping"]);
});

test("every partner's signed manifest verifies against its registry fingerprint", async () => {
  for (const [site, origin] of [["medbridge", "http://medbridge.localhost:8101"], ["harvestline", "http://harvestline.localhost:8102"], ["coralline", "http://coralline.localhost:8103"]]) {
    const entry = registryEntry(registry, origin)!;
    const verified = await verifyManifest(entry, read(site, "agent-manifest.json"), read(site, "agent-manifest.sig"));
    assert.equal(verified.fingerprint, entry.fingerprint);
  }
});

test("the look-alike is not in the registry", () => {
  assert.equal(registryEntry(registry, "http://medbridge-relief.localhost:8109"), null);
});

test("a registry signed by any other key is refused", async () => {
  const other = await generateOrgKey();
  await rejects(verifyRegistry(read("navalu-neo", "registry.json"), read("navalu-neo", "registry.sig"), other.publicKey), "BAD_REGISTRY_SIGNATURE");
  const edited = read("navalu-neo", "registry.json").replace("Coral Line Shipping", "Coral Line Shippinq");
  await rejects(verifyRegistry(edited, read("navalu-neo", "registry.sig"), navaluKey), "BAD_REGISTRY_SIGNATURE");
});

test("a tampered manifest fails its signature", async () => {
  const entry = registryEntry(registry, "http://medbridge.localhost:8101")!;
  const tampered = read("medbridge", "agent-manifest.json").replace('"MedBridge Relief"', '"MedBridge Relief "');
  await rejects(verifyManifest(entry, tampered, read("medbridge", "agent-manifest.sig")), "BAD_MANIFEST_SIGNATURE");
});

test("a manifest re-signed with another key fails the fingerprint check", async () => {
  const entry = registryEntry(registry, "http://medbridge.localhost:8101")!;
  const attacker = await generateOrgKey();
  const manifest = JSON.parse(read("medbridge", "agent-manifest.json"));
  manifest.org_key = attacker.publicKey;
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  const sig = await signEd25519(attacker.privateKey, utf8(text));
  await rejects(verifyManifest(entry, text, sig), "FINGERPRINT_MISMATCH");
});
