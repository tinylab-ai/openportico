// The record verifier page: the same offline checks as packages/verifier/src/cli.ts.
import { fingerprint, type OrgPublicKey } from "../../../packages/runtime/src/crypto.ts";
import { verifyRecord, type GovernanceRecord } from "../../../packages/verifier/src/verify.ts";

declare const __NAVALU_ORG_KEY__: OrgPublicKey;

const $ = <T extends HTMLElement>(selector: string) => document.querySelector(selector) as T;
let loaded: GovernanceRecord | null = null;

async function show(record: GovernanceRecord, label: string) {
  const report = await verifyRecord(record, ($("#fp") as HTMLInputElement).value.trim());
  const status = $("#gate-status");
  status.textContent = `${label}: ${report.ok ? "VERIFIED" : "FAILED"} · consignment #${record.consignment_id}${report.ok && report.demo ? " · DEMO approvals, not the organisations' enrolled people" : ""}`;
  status.dataset.kind = report.ok ? "ok" : "error";
  const list = $("#checks");
  list.replaceChildren();
  for (const check of report.checks) {
    const li = document.createElement("li");
    li.textContent = `${check.ok ? "✓" : "✕"} ${check.label}: ${check.detail}`;
    li.style.color = !check.ok ? "var(--bad)" : check.demo ? "var(--warn-ink)" : "var(--ok)";
    list.append(li);
  }
}

async function main() {
  ($("#fp") as HTMLInputElement).value = await fingerprint(__NAVALU_ORG_KEY__);
  $("#file").addEventListener("change", async (event) => {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    loaded = JSON.parse(await file.text());
    ($("#tamper") as HTMLButtonElement).disabled = false;
    await show(loaded!, "Original");
  });
  $("#tamper").addEventListener("click", async () => {
    if (!loaded) return;
    const copy = structuredClone(loaded);
    // Change one fact after sealing: 10 t of food becomes 12 t.
    copy.committed = copy.committed.map((line) => line.replace(/\b10 t food\b/, "12 t food"));
    const coral = copy.parts.find((p) => p.commitment?.idempotency_key);
    if (coral) coral.commitment.summary = coral.commitment.summary.map((s: string) => s.replace(/Book [\d.]+ t/, "Book 16.0 t"));
    await show(copy, "Tampered copy");
  });
  try {
    const last = sessionStorage.getItem("op-last-record");
    if (last) {
      loaded = JSON.parse(last);
      ($("#tamper") as HTMLButtonElement).disabled = false;
      await show(loaded!, "Record from this session");
    }
  } catch {
    // Load the downloaded file instead.
  }
}

void main();
