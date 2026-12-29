// Approver enrolment: creates a passkey for this organisation's own origin and gives the
// approver a small JSON file with the credential's public key. scripts/import-approvers.ts
// adds it to the organisation's approvers.json; the next build signs it into the
// organisation's manifest, so anyone can verify that person's approvals offline.

import { b64url } from "../../runtime/src/crypto.ts";

const $ = <T extends HTMLElement>(selector: string) => document.querySelector(selector) as T;

async function enroll() {
  const role = ($("#role") as HTMLSelectElement).value;
  const label = ($("#label") as HTMLInputElement).value.trim() || role;
  const out = $("#gate-status");
  out.textContent = "Creating the passkey...";
  try {
    const credential = (await navigator.credentials.create({
      publicKey: {
        rp: { name: `OpenPortico ${location.host}` },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: label, displayName: `${label} (${role})` },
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
    if (!credential) throw new Error("No passkey was created.");
    const response = credential.response as AuthenticatorAttestationResponse;
    const spki = response.getPublicKey();
    if (!spki) throw new Error("This browser did not return the public key.");
    const entry = {
      origin: location.origin,
      role,
      label,
      credential_id: b64url(credential.rawId),
      public_key_spki: b64url(spki),
      alg: response.getPublicKeyAlgorithm(),
      enrolled_at: new Date().toISOString(),
    };
    const text = JSON.stringify(entry, null, 2);
    $("#result").textContent = text;
    const link = $("#download") as HTMLAnchorElement;
    link.href = URL.createObjectURL(new Blob([text + "\n"], { type: "application/json" }));
    link.download = `approver-${location.hostname.split(".")[0]}-${label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.json`;
    link.hidden = false;
    out.textContent = "Passkey created. Download the file and run scripts/import-approvers.ts on it.";
    out.dataset.kind = "ok";
  } catch (error) {
    out.textContent = `Not enrolled: ${(error as Error).message}`;
    out.dataset.kind = "error";
  }
}

$("#org").textContent = location.host;
$("#enroll").addEventListener("click", () => void enroll());
