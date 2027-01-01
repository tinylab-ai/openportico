// The commit gate: the approval page each organisation serves on its own origin at
// /bridge/commit-gate.html (CLAUDE.md §3.3; deck slide 9, after the WEF x Cognizant
// Unit of Governance). Agents may propose; only a named person approves, here, with a
// passkey over the SHA-256 of the canonical commitment.
//
// Protocol with Navalu's page (window.postMessage, origin-checked both ways):
//   gate -> opener  {type: "op-gate-ready"}
//   opener -> gate  {type: "op-commit-request", commitment}
//   gate -> opener  {type: "op-commit-result", part}
//   opener -> gate  {type: "op-status", idempotency_key}
//   gate -> opener  {type: "op-status-result", idempotency_key, status, part?}

import { b64url, canonicalJson, sha256 } from "../../runtime/src/crypto.ts";
import { simulatedApproval, type DemoApprover } from "./demo-approver.ts";
import type { Approver } from "./webauthn.ts";

// Navalu's origin, the only requester; scripts/assemble.ts rewrites it for local builds.
const REQUESTER = "https://op-navalu-neo.pages.dev";
const NONCES = "op-gate-used-nonces";
const LEDGER = "op-gate-bookings";

interface Policy {
  owner: string;
  risk_tier: string;
  approvals_required: number;
  /** The organisation allows labelled demo approvers (judges, visitors). */
  demo_approvals?: boolean;
}

/** Who approves this step: the persona switch (CLAUDE.md §9c). */
type Persona = "enrolled" | "demo-passkey" | "simulated";

interface Manifest {
  brand?: string;
  commit_policy?: Policy;
  approvers?: Approver[];
}

const $ = <T extends HTMLElement>(selector: string) => document.querySelector(selector) as T;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function load<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Without storage the gate still works; replay protection then lasts for this window.
  }
}

function send(message: object) {
  window.opener?.postMessage(message, REQUESTER);
}

function status(text: string, kind = "") {
  const box = $("#gate-status");
  box.textContent = text;
  box.dataset.kind = kind;
}

async function readManifest(): Promise<Manifest> {
  const response = await fetch(new URL("../agent-manifest.json", import.meta.url), { cache: "no-store" });
  return response.json();
}

function fields(rows: [string, string | string[]][]) {
  const list = el("dl", undefined, "gate-fields");
  for (const [label, value] of rows) {
    const dd = el("dd");
    for (const line of Array.isArray(value) ? value : [value]) dd.append(el("div", line));
    list.append(el("dt", label), dd);
  }
  return list;
}

/** The persona switch: shown when the organisation's signed policy allows demo approvers. */
function personaSwitch(manifest: Manifest) {
  const box = $("#gate-persona");
  const enrolled = (manifest.approvers ?? []).length > 0;
  const passkeys = typeof PublicKeyCredential !== "undefined";
  const options: [Persona, string, string, boolean][] = [
    ["enrolled", "Enrolled approver", enrolled ? `${manifest.commit_policy!.owner}, with their passkey.` : "Nobody is enrolled on this site yet.", enrolled],
    ["demo-passkey", "Demo approver: create a passkey now", "For judges and visitors. A real passkey, made on this page; you are not one of this organisation's people.", passkeys],
    ["simulated", "Demo - simulated approver", "No passkey: a key made in this browser signs. No person is verified.", true],
  ];
  // Visitors and judges are not this organisation's people, so the demo approver that
  // works on any device is preselected. An enrolled approver picks "Enrolled approver".
  const selected: Persona = "simulated";
  box.replaceChildren(el("legend", "Approve as"));
  for (const [value, title, note, enabled] of options) {
    const label = el("label", undefined, "gate-persona-option");
    const input = el("input");
    input.type = "radio";
    input.name = "persona";
    input.value = value;
    input.disabled = !enabled;
    input.checked = value === selected;
    label.append(input, el("strong", ` ${title}`), el("span", ` ${note}`, "gate-persona-note"));
    box.append(label);
  }
  box.append(el("p", "Demo approvals are labelled DEMO in the record and the verifier.", "gate-persona-note"));
  box.hidden = false;
}

function persona(): Persona {
  return ((document.querySelector("input[name=persona]:checked") as HTMLInputElement | null)?.value as Persona) ?? "enrolled";
}

function passkeyAssertion(credential: PublicKeyCredential, approver: string) {
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    credential_id: b64url(credential.rawId),
    authenticator_data: b64url(response.authenticatorData),
    client_data_json: b64url(response.clientDataJSON),
    signature: b64url(response.signature),
    approver,
  };
}

/** A demo approver makes a passkey on this page, then signs the commitment with it. */
async function demoPasskey(hash: Uint8Array, owner: string, n: number): Promise<{ approver: DemoApprover; assertion: any }> {
  const label = `Demo approver ${n}`;
  const created = (await navigator.credentials.create({
    publicKey: {
      rp: { name: `OpenPortico demo ${location.host}` },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: `${label} ${new Date().toISOString().slice(0, 16)}`, displayName: `${label} (demo)` },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -8 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      attestation: "none",
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null;
  if (!created) throw new Error("No passkey was created.");
  const attestation = created.response as AuthenticatorAttestationResponse;
  const spki = attestation.getPublicKey();
  if (!spki) throw new Error("This browser did not return the passkey's public key. Use the simulated option.");
  const approver: DemoApprover = { kind: "demo-passkey", role: `${owner} (demo)`, label, credential_id: b64url(created.rawId), public_key_spki: b64url(spki), alg: attestation.getPublicKeyAlgorithm() };
  status("Passkey created. Now sign the commitment with it.");
  const credential = (await navigator.credentials.get({
    publicKey: { challenge: hash as BufferSource, allowCredentials: [{ type: "public-key", id: created.rawId }], userVerification: "required", timeout: 120_000 },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error("No passkey was used.");
  return { approver, assertion: passkeyAssertion(credential, `${approver.role}: ${label}`) };
}

async function approve(commitment: any, manifest: Manifest, hash: Uint8Array): Promise<{ assertions: any[]; demo: DemoApprover[] }> {
  const policy = manifest.commit_policy!;
  const approvers = manifest.approvers ?? [];
  const assertions: any[] = [];
  const demo: DemoApprover[] = [];
  const button = $("#gate-approve") as HTMLButtonElement;
  while (assertions.length < policy.approvals_required) {
    const remaining = approvers.filter((a) => !assertions.some((x) => x.credential_id === a.credential_id));
    const step = policy.approvals_required > 1 ? ` (${assertions.length + 1} of ${policy.approvals_required})` : "";
    button.textContent = `Approve${step}`;
    await new Promise<void>((resolve) => button.addEventListener("click", () => resolve(), { once: true }));
    button.disabled = true;
    const who = policy.demo_approvals ? persona() : "enrolled";
    try {
      if (who === "enrolled") {
        if (!remaining.length) throw new Error("No other enrolled approver is left on this site.");
        status("Waiting for the passkey...");
        const credential = (await navigator.credentials.get({
          publicKey: {
            challenge: hash as BufferSource,
            allowCredentials: remaining.map((a) => ({ type: "public-key" as const, id: fromId(a.credential_id) as BufferSource })),
            userVerification: "required",
            timeout: 120_000,
          },
        })) as PublicKeyCredential | null;
        if (!credential) throw new Error("No passkey was used.");
        const approver = approvers.find((a) => a.credential_id === b64url(credential.rawId));
        assertions.push(passkeyAssertion(credential, approver ? `${approver.role}: ${approver.label}` : "unknown"));
      } else if (who === "demo-passkey") {
        status("Create a demo passkey for this site...");
        const { approver, assertion } = await demoPasskey(hash, policy.owner, demo.length + 1);
        demo.push(approver);
        assertions.push(assertion);
      } else {
        const { approver, assertion } = await simulatedApproval(b64url(hash), location.origin, policy.owner, `Simulated approver ${demo.length + 1}`);
        demo.push(approver);
        assertions.push(assertion);
      }
      status(`${assertions.length} of ${policy.approvals_required} approvals signed${who === "enrolled" ? "" : " (demo)"}.`, "ok");
    } catch (error) {
      status(`Not approved: ${(error as Error).message}${who === "demo-passkey" ? " You can choose the simulated option instead." : ""}`, "error");
    } finally {
      button.disabled = false;
    }
  }
  return { assertions, demo };
}

function fromId(id: string): Uint8Array {
  const base = id.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base + "=".repeat((4 - (base.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

async function handleRequest(commitment: any, manifest: Manifest) {
  const policy = manifest.commit_policy;
  const ledger = load<Record<string, any>>(LEDGER, {});

  // One booking per idempotency key: a repeated request gets the first answer back.
  if (commitment.idempotency_key && ledger[commitment.idempotency_key]?.part) {
    status("Already booked once. Returning the existing booking, not booking again.", "ok");
    send({ type: "op-commit-result", part: ledger[commitment.idempotency_key].part });
    return;
  }

  const problems: string[] = [];
  if (commitment?.org !== location.origin) problems.push("This commitment is for another organisation.");
  if (commitment?.requested_by !== REQUESTER) problems.push("Requested by an unknown site.");
  if (!(Date.parse(commitment?.expires_at) > Date.now())) problems.push("This request has expired.");
  const used: string[] = load(NONCES, []);
  if (used.includes(commitment?.nonce)) problems.push("This request was already used (single-use token).");
  if (!policy || (!(manifest.approvers ?? []).length && !policy.demo_approvals)) problems.push("No approvers are enrolled for this site. Enrol at bridge/enroll.html.");

  const canonical = canonicalJson(commitment);
  const hash = await sha256(canonical);
  const hashText = b64url(hash);
  const body = $("#gate-body");
  body.replaceChildren(
    fields([
      ["Accountable owner", `${policy?.owner ?? "Not set"}, ${manifest.brand ?? location.host}`],
      ["Approval page", `${location.origin}${location.pathname}`],
      ["What is being approved", commitment?.summary ?? []],
      ["Authorization envelope", "Agents may propose, but never commit."],
      ["Enforceable intervention", "Approve with a passkey, change or reject, only on this site."],
      ["Risk tier", policy ? `${policy.risk_tier}${policy.approvals_required > 1 ? ` · ${policy.approvals_required} approvers required` : ""}` : "Not set"],
      ["Requested by", location.origin === REQUESTER ? `${REQUESTER} (this office)` : `${REQUESTER} · in Navalu's signed registry`],
      ["Commitment hash", `SHA-256 ${hashText.slice(0, 10)}…${hashText.slice(-4)}`],
    ]),
  );
  const details = el("details");
  details.append(el("summary", "Exact commitment (canonical JSON)"), el("pre", canonical));
  body.append(details);

  if (problems.length) {
    status(problems.join(" "), "error");
    ($("#gate-approve") as HTMLButtonElement).disabled = true;
    return;
  }
  if (commitment.idempotency_key) {
    ledger[commitment.idempotency_key] = { status: "PENDING", requested_at: new Date().toISOString() };
    save(LEDGER, ledger);
  }
  if (policy!.demo_approvals) personaSwitch(manifest);
  $("#gate-actions").hidden = false;
  status(policy!.demo_approvals ? "Check the commitment, choose who approves, then approve." : "Check the commitment, then approve with your passkey.");

  $("#gate-reject").addEventListener("click", () => {
    save(NONCES, [...used, commitment.nonce]);
    const part = { org: location.origin, status: "rejected", commitment, commitment_hash: hashText, assertions: [], reason: "Rejected by the approver." };
    if (commitment.idempotency_key) save(LEDGER, { ...load(LEDGER, {}), [commitment.idempotency_key]: { status: "REJECTED", part } });
    send({ type: "op-commit-result", part });
    status("Rejected. Nothing was committed.", "error");
    $("#gate-actions").hidden = true;
  }, { once: true });

  const { assertions, demo } = await approve(commitment, manifest, hash);
  save(NONCES, [...load<string[]>(NONCES, []), commitment.nonce]);
  const part = { org: location.origin, status: "approved", commitment, commitment_hash: hashText, assertions, approved_at: new Date().toISOString(), ...(demo.length ? { demo_approvers: demo } : {}) };
  $("#gate-persona").hidden = true;
  if (commitment.idempotency_key) save(LEDGER, { ...load(LEDGER, {}), [commitment.idempotency_key]: { status: "CONFIRMED", part } });
  send({ type: "op-commit-result", part });
  $("#gate-actions").hidden = true;
  status(commitment.idempotency_key ? "Booked once. Navalu receives the confirmation when its link is up." : "Approved and signed. You can close this window.", "ok");
}

async function main() {
  const manifest = await readManifest();
  $("#gate-org").textContent = manifest.brand ?? location.host;
  document.title = `${manifest.brand ?? location.host}: approval`;
  window.addEventListener("message", (event) => {
    if (event.origin !== REQUESTER || event.source !== window.opener) return;
    const data = event.data ?? {};
    if (data.type === "op-commit-request") void handleRequest(data.commitment, manifest);
    if (data.type === "op-status") {
      const entry = load<Record<string, any>>(LEDGER, {})[data.idempotency_key];
      send({ type: "op-status-result", idempotency_key: data.idempotency_key, status: entry?.status ?? "NOT_FOUND", part: entry?.part });
    }
  });
  if (!window.opener) status("Open this page from Navalu's coordinator.", "error");
  else send({ type: "op-gate-ready" });
}

void main();
