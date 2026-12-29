// The signed governance record and its offline verifier (CLAUDE.md §3.4, demo step 7;
// security tests "tampered record" and an approval claimed without passkeys).
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { b64url, canonicalJson, fingerprint, generateOrgKey, sha256, signEd25519, utf8, type OrgKeyPair } from "../../packages/runtime/src/crypto.ts";
import { recordHash, verifyRecord, type GovernanceRecord } from "../../packages/verifier/src/verify.ts";
import { simulatedApproval } from "../../packages/commit-gate/src/demo-approver.ts";
import { makePasskey, type TestPasskey } from "../helpers/passkeys.ts";

const NAVALU = "https://op-navalu-neo.pages.dev";
const ORGS = {
  medbridge: { origin: "https://op-medbridge.pages.dev", name: "MedBridge Relief", needed: 2 },
  coralline: { origin: "https://op-coralline.pages.dev", name: "Coral Line Shipping", needed: 1 },
};

let navaluKey: OrgKeyPair;
let navaluFp: string;
const keys: Record<string, OrgKeyPair> = {};
const passkeys: Record<string, TestPasskey[]> = {};
let mele: TestPasskey;
let record: GovernanceRecord;

async function signedManifest(pair: OrgKeyPair, name: string, approvers: any[], needed: number, demo = false) {
  const bytes = `${JSON.stringify({ brand: name, org_key: pair.publicKey, commit_policy: { owner: "x", risk_tier: "High", approvals_required: needed, ...(demo ? { demo_approvals: true } : {}) }, approvers }, null, 2)}\n`;
  return { bytes, signature: await signEd25519(pair.privateKey, utf8(bytes)) };
}

async function part(origin: string, commitment: any, signers: TestPasskey[]) {
  const hash = b64url(await sha256(canonicalJson(commitment)));
  return { org: origin, status: "approved" as const, commitment, commitment_hash: hash, assertions: await Promise.all(signers.map((p) => p.sign(hash, origin))) };
}

before(async () => {
  navaluKey = await generateOrgKey();
  navaluFp = await fingerprint(navaluKey.publicKey);
  mele = await makePasskey("Duty controller", "Mele");
  passkeys.medbridge = [await makePasskey("Senior pharmacist", "Pharmacist A"), await makePasskey("Second pharmacist", "Pharmacist B")];
  passkeys.coralline = [await makePasskey("Ship's master", "Master")];
  const manifests: Record<string, any> = {};
  const partners = [];
  for (const [id, org] of Object.entries(ORGS)) {
    keys[id] = await generateOrgKey();
    manifests[org.origin] = await signedManifest(keys[id], org.name, passkeys[id].map((p) => p.approver), org.needed);
    partners.push({ origin: org.origin, name: org.name, role: "r", network: "n", fingerprint: await fingerprint(keys[id].publicKey) });
  }
  const registryBytes = `${JSON.stringify({ version: 1, issuer: NAVALU, mission: "NV-031", issued_at: "2027-01-03T06:10:00Z", partners }, null, 2)}\n`;
  const commitment = (origin: string, summary: string) => ({ type: "openportico-commitment", version: 1, consignment_id: "NV-031", org: origin, summary: [summary], items: [], requested_by: NAVALU, plan_hash: "p", nonce: origin, expires_at: "2027-01-03T07:00:00Z" });
  record = {
    type: "openportico-record",
    version: 1,
    consignment_id: "NV-031",
    event: "Cyclone Kaimana",
    router: "Navalu's Otari gateway",
    refusals: [{ org: "MedBridge Relief", lot_id: "MB-2207", rule: "SHELF_LIFE", reason: "41 days" }],
    substitutions: [{ org: "MedBridge Relief", refused: "MB-2207", substitute: "MB-2241" }],
    committed: ["kits MB-2240 + MB-2241", "14 t on MV Tiare"],
    blocked_origins: [{ origin: "https://op-medbridge-relief.pages.dev", reason: "UNVERIFIED_ORIGIN" }],
    sly_data_sent: [],
    navalu: { origin: NAVALU, manifest: await signedManifest(navaluKey, "Navalu NEO", [mele.approver], 1) },
    registry: { bytes: registryBytes, signature: await signEd25519(navaluKey.privateKey, utf8(registryBytes)) },
    manifests,
    parts: [
      await part(ORGS.medbridge.origin, commitment(ORGS.medbridge.origin, "Release MB-2240, MB-2241"), passkeys.medbridge),
      await part(ORGS.coralline.origin, commitment(ORGS.coralline.origin, "Book 14 t"), passkeys.coralline),
      await part(NAVALU, commitment(NAVALU, "Approve NV-031"), [mele]),
    ],
  };
  record.hash = await recordHash(record);
});

test("a complete record verifies offline, with only Navalu's fingerprint trusted", async () => {
  const report = await verifyRecord(record, navaluFp);
  assert.deepEqual(report.checks.filter((c) => !c.ok), []);
  assert.ok(report.ok);
  assert.match(report.checks.find((c) => c.label === "MedBridge Relief approval")!.detail, /Senior pharmacist \+ Second pharmacist/);
});

test("a tampered copy fails: the record hash and the commitment both catch it", async () => {
  const tampered = structuredClone(record);
  tampered.parts[1].commitment.summary = ["Book 20 t"];
  const report = await verifyRecord(tampered, navaluFp);
  assert.equal(report.ok, false);
  assert.equal(report.checks.find((c) => c.label === "Record hash")!.ok, false);
  assert.match(report.checks.find((c) => c.label === "Coral Line Shipping approval")!.detail, /does not match its hash/);
});

test("MedBridge's two-person rule: one pharmacist's passkey is not enough", async () => {
  const single = structuredClone(record);
  single.parts[0].assertions = single.parts[0].assertions.slice(0, 1);
  single.hash = await recordHash(single);
  const check = (await verifyRecord(single, navaluFp)).checks.find((c) => c.label === "MedBridge Relief approval")!;
  assert.equal(check.ok, false);
  assert.match(check.detail, /1 of 2/);
});

test("an approval claimed without any passkey (as an injected partner answer would) is refused", async () => {
  const claimed = structuredClone(record);
  claimed.parts[0].assertions = [];
  claimed.hash = await recordHash(claimed);
  const report = await verifyRecord(claimed, navaluFp);
  assert.equal(report.ok, false);
  assert.match(report.checks.find((c) => c.label === "MedBridge Relief approval")!.detail, /0 of 2/);
});

test("a passkey assertion made on the look-alike site is refused", async () => {
  const forged = structuredClone(record);
  const hash = forged.parts[1].commitment_hash;
  forged.parts[1].assertions = [await passkeys.coralline[0].sign(hash, "https://op-coralline.pages.dev.evil.test")];
  forged.hash = await recordHash(forged);
  const check = (await verifyRecord(forged, navaluFp)).checks.find((c) => c.label === "Coral Line Shipping approval")!;
  assert.equal(check.ok, false);
});

test("an approval without user verification (no PIN or biometric) is refused", async () => {
  const noUv = structuredClone(record);
  noUv.parts[1].assertions = [await passkeys.coralline[0].sign(noUv.parts[1].commitment_hash, ORGS.coralline.origin, 0x01)];
  noUv.hash = await recordHash(noUv);
  const check = (await verifyRecord(noUv, navaluFp)).checks.find((c) => c.label === "Coral Line Shipping approval")!;
  assert.match(check.detail, /not verified/);
});

test("trusting a different Navalu key fails the whole record", async () => {
  const other = await generateOrgKey();
  const report = await verifyRecord(record, await fingerprint(other.publicKey));
  assert.equal(report.ok, false);
  assert.equal(report.checks.find((c) => c.label === "Navalu's key")!.ok, false);
});

// Demo approvers (persona switch, CLAUDE.md §9c): allowed only by the org's signed policy,
// and always labelled DEMO.

/** MedBridge's part signed by two simulated approvers, with MedBridge's manifest re-signed. */
async function demoRecord(demoPolicy: boolean) {
  const copy = structuredClone(record);
  const org = ORGS.medbridge;
  copy.manifests[org.origin] = await signedManifest(keys.medbridge, org.name, passkeys.medbridge.map((p) => p.approver), org.needed, demoPolicy);
  const part = copy.parts[0];
  const a = await simulatedApproval(part.commitment_hash, org.origin, "Senior pharmacist", "Simulated approver 1");
  const b = await simulatedApproval(part.commitment_hash, org.origin, "Senior pharmacist", "Simulated approver 2");
  part.assertions = [a.assertion, b.assertion];
  part.demo_approvers = [a.approver, b.approver];
  copy.hash = await recordHash(copy);
  return copy;
}

test("simulated demo approvers verify only under the org's signed demo policy, labelled DEMO", async () => {
  const report = await verifyRecord(await demoRecord(true), navaluFp);
  assert.ok(report.ok, JSON.stringify(report.checks.filter((c) => !c.ok)));
  assert.equal(report.demo, true);
  const check = report.checks.find((c) => c.label === "MedBridge Relief approval")!;
  assert.equal(check.demo, true);
  assert.match(check.detail, /^DEMO: .*not by MedBridge Relief's enrolled approvers/);
  assert.equal(report.checks.find((c) => c.label === "Coral Line Shipping approval")!.demo, undefined);
});

test("without the demo policy in its signed manifest, an org's demo approvals are refused", async () => {
  const check = (await verifyRecord(await demoRecord(false), navaluFp)).checks.find((c) => c.label === "MedBridge Relief approval")!;
  assert.equal(check.ok, false);
  assert.match(check.detail, /does not allow demo approvers/);
});

test("a demo approver cannot pose as an enrolled one: the manifest's key decides", async () => {
  const copy = await demoRecord(true);
  const part = copy.parts[0];
  // Claim an enrolled pharmacist's credential id for a simulated key.
  part.demo_approvers![0].credential_id = passkeys.medbridge[0].approver.credential_id;
  part.assertions[0].credential_id = passkeys.medbridge[0].approver.credential_id;
  copy.hash = await recordHash(copy);
  const check = (await verifyRecord(copy, navaluFp)).checks.find((c) => c.label === "MedBridge Relief approval")!;
  assert.equal(check.ok, false);
});

test("a demo passkey must carry user verification; only a simulated approver may lack it", async () => {
  const copy = await demoRecord(true);
  copy.parts[0].demo_approvers!.forEach((d) => (d.kind = "demo-passkey"));
  copy.hash = await recordHash(copy);
  const check = (await verifyRecord(copy, navaluFp)).checks.find((c) => c.label === "MedBridge Relief approval")!;
  assert.equal(check.ok, false);
  assert.match(check.detail, /not verified/);
});

test("a simulated approval over another commitment fails, like a passkey's", async () => {
  const copy = await demoRecord(true);
  const other = await simulatedApproval(copy.parts[1].commitment_hash, ORGS.medbridge.origin, "Senior pharmacist", "x");
  copy.parts[0].assertions[1] = other.assertion;
  copy.parts[0].demo_approvers![1] = other.approver;
  copy.hash = await recordHash(copy);
  const check = (await verifyRecord(copy, navaluFp)).checks.find((c) => c.label === "MedBridge Relief approval")!;
  assert.equal(check.ok, false);
  assert.match(check.detail, /different commitment/);
});
