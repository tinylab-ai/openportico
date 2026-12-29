// Demo approvers, for judges and visitors who are not one of an organisation's enrolled
// people. Allowed only when the organisation's signed manifest says so
// (commit_policy.demo_approvals), and always labelled as demo in the part, the record
// and the verifier. A real deployment sets demo_approvals to false.
//
// Two kinds:
// - "demo-passkey": a passkey the visitor creates on the approval page, on the spot.
//   Real WebAuthn with user verification, but the person is nobody the organisation knows.
// - "simulated": a key made in the browser that signs in the WebAuthn assertion format,
//   with no authenticator and no person verified (the UV flag is never set).

import { b64url, sha256, utf8 } from "../../runtime/src/crypto.ts";
import type { Approver, Assertion } from "./webauthn.ts";

export type DemoKind = "demo-passkey" | "simulated";

export interface DemoApprover extends Approver {
  kind: DemoKind;
}

/** WebCrypto gives ECDSA signatures as raw r||s; WebAuthn assertions carry DER. */
export function rawToDer(raw: Uint8Array): Uint8Array {
  const half = raw.length / 2;
  const integer = (bytes: Uint8Array) => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    let value = bytes.slice(start);
    if (value[0] & 0x80) value = Uint8Array.from([0, ...value]);
    return Uint8Array.from([0x02, value.length, ...value]);
  };
  const r = integer(raw.slice(0, half));
  const s = integer(raw.slice(half));
  return Uint8Array.from([0x30, r.length + s.length, ...r, ...s]);
}

/**
 * A simulated approval over `challenge` (base64url of the commitment hash), in the same
 * shape as a passkey assertion, so the verifier checks it the same way, except that it
 * carries no user verification.
 */
export async function simulatedApproval(challenge: string, origin: string, role: string, label: string): Promise<{ approver: DemoApprover; assertion: Assertion & { approver: string } }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const credentialId = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const rpIdHash = await sha256(new URL(origin).hostname);
  // Flags: user present (0x01) only. Never user verified (0x04): no person was checked.
  const authData = Uint8Array.from([...rpIdHash, 0x01, 0, 0, 0, 0]);
  const clientData = utf8(JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }));
  const signed = Uint8Array.from([...authData, ...(await sha256(clientData))]);
  const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, signed as BufferSource));
  const approver: DemoApprover = { kind: "simulated", role: `${role} (simulated)`, label, credential_id: credentialId, public_key_spki: b64url(spki), alg: -7 };
  return {
    approver,
    assertion: {
      credential_id: credentialId,
      authenticator_data: b64url(authData),
      client_data_json: b64url(clientData),
      signature: b64url(rawToDer(raw)),
      approver: `${approver.role}: ${label}`,
    },
  };
}
