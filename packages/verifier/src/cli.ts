// Offline verifier CLI (CLAUDE.md §3.4).
//
//   node packages/verifier/src/cli.ts record.json --navalu-key <sha256-hex>
//
// Without --navalu-key it reads Navalu's fingerprint from the record and says so: that
// checks consistency, not who signed. Exit code 0 only when every check passes.

import { readFileSync } from "node:fs";
import { fingerprint } from "../../runtime/src/crypto.ts";
import { verifyRecord, type GovernanceRecord } from "./verify.ts";

const [file, ...rest] = process.argv.slice(2);
if (!file) {
  console.error("Usage: node packages/verifier/src/cli.ts record.json [--navalu-key <sha256-hex>]");
  process.exit(2);
}
const record: GovernanceRecord = JSON.parse(readFileSync(file, "utf8"));
let pinned = rest[rest.indexOf("--navalu-key") + 1];
if (!rest.includes("--navalu-key")) {
  pinned = await fingerprint(JSON.parse(record.navalu.manifest.bytes).org_key);
  console.log(`No --navalu-key given: using the key in the record (${pinned.slice(0, 12)}…). Pin it to check who signed.`);
}
const report = await verifyRecord(record, pinned);
console.log(`GOVERNANCE RECORD · CONSIGNMENT #${record.consignment_id} · ${report.ok ? "VERIFIED" : "FAILED"}${report.demo ? " · DEMO APPROVALS" : ""}`);
if (report.demo) console.log("Some approvals are by demo approvers, not the organisations' enrolled people.");
for (const check of report.checks) console.log(`${check.ok ? "ok  " : "FAIL"} ${check.label}: ${check.detail}`);
process.exit(report.ok ? 0 : 1);
