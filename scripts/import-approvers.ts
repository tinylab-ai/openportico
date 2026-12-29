// Adds downloaded approver files (from /bridge/enroll.html) to each organisation's
// porticos/<id>/approvers.json. The next build signs them into that org's manifest.
//
//   node scripts/import-approvers.ts ~/Downloads/approver-*.json

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const origins = JSON.parse(readFileSync(path.join(ROOT, "porticos/origins.json"), "utf8"));

const files = process.argv.slice(2);
if (!files.length) {
  console.error("Usage: node scripts/import-approvers.ts approver-*.json");
  process.exit(2);
}
for (const file of files) {
  const entry = JSON.parse(readFileSync(file, "utf8"));
  const id = Object.keys(origins.porticos).find((key) => origins.porticos[key].prod === entry.origin);
  if (!id) {
    console.error(`${file}: ${entry.origin} is not a production portico origin; enrol on the live site.`);
    process.exitCode = 1;
    continue;
  }
  for (const field of ["credential_id", "public_key_spki", "alg", "role", "label"]) {
    if (entry[field] === undefined || entry[field] === "") throw new Error(`${file}: missing ${field}`);
  }
  const target = path.join(ROOT, "porticos", id, "approvers.json");
  const doc = existsSync(target) ? JSON.parse(readFileSync(target, "utf8")) : { approvers: [] };
  doc.approvers = doc.approvers.filter((a: any) => a.credential_id !== entry.credential_id);
  doc.approvers.push({ role: entry.role, label: entry.label, credential_id: entry.credential_id, public_key_spki: entry.public_key_spki, alg: entry.alg });
  writeFileSync(target, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`${id}: ${entry.role} "${entry.label}" added (${doc.approvers.length} approver(s)).`);
}
