// Offline verification of a WebAuthn assertion against an approver's published public
// key (CLAUDE.md §3.3): no server, no trust in TinyLab. The challenge is the SHA-256 of
// the canonical commitment JSON, so the signature covers exactly what the person saw.

import { fromB64url, sha256 } from "../../runtime/src/crypto.ts";

const subtle = globalThis.crypto.subtle;

export interface Approver {
  role: string;
  label: string;
  credential_id: string;
  /** SubjectPublicKeyInfo DER, base64url (PublicKeyCredential response.getPublicKey()). */
  public_key_spki: string;
  /** COSE algorithm: -7 ES256, -8 EdDSA, -257 RS256. */
  alg: number;
}

export interface Assertion {
  credential_id: string;
  authenticator_data: string;
  client_data_json: string;
  signature: string;
}

export interface Expected {
  challenge: string; // base64url of the commitment hash
  origin: string;
  rpId: string;
}

export interface AssertionCheck {
  ok: boolean;
  reason?: string;
  approver?: Approver;
}

/** ECDSA signatures from authenticators are DER; WebCrypto wants raw r||s. */
export function derToRaw(der: Uint8Array, size = 32): Uint8Array {
  if (der[0] !== 0x30) throw new Error("not a DER sequence");
  let offset = 2;
  const read = () => {
    if (der[offset] !== 0x02) throw new Error("not a DER integer");
    const length = der[offset + 1];
    let value = der.slice(offset + 2, offset + 2 + length);
    offset += 2 + length;
    while (value.length > size && value[0] === 0) value = value.slice(1);
    const out = new Uint8Array(size);
    out.set(value, size - value.length);
    return out;
  };
  const r = read();
  const s = read();
  const raw = new Uint8Array(size * 2);
  raw.set(r, 0);
  raw.set(s, size);
  return raw;
}

async function importKey(approver: Approver): Promise<{ key: CryptoKey; params: AlgorithmIdentifier | EcdsaParams }> {
  const spki = fromB64url(approver.public_key_spki) as BufferSource;
  if (approver.alg === -7) {
    return { key: await subtle.importKey("spki", spki, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]), params: { name: "ECDSA", hash: "SHA-256" } };
  }
  if (approver.alg === -8) {
    return { key: await subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]), params: { name: "Ed25519" } };
  }
  if (approver.alg === -257) {
    return { key: await subtle.importKey("spki", spki, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]), params: { name: "RSASSA-PKCS1-v1_5" } };
  }
  throw new Error(`unsupported COSE algorithm ${approver.alg}`);
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * `requireUserVerification` is false only for a simulated demo approver, which never
 * claims a verified person (packages/commit-gate/src/demo-approver.ts).
 */
export async function verifyAssertion(assertion: Assertion, approvers: readonly Approver[], expected: Expected, requireUserVerification = true): Promise<AssertionCheck> {
  const approver = approvers.find((a) => a.credential_id === assertion.credential_id);
  if (!approver) return { ok: false, reason: "The credential is not an approver listed in the organisation's signed manifest." };
  try {
    const clientDataBytes = fromB64url(assertion.client_data_json);
    const clientData = JSON.parse(new TextDecoder().decode(clientDataBytes));
    if (clientData.type !== "webauthn.get") return { ok: false, reason: "Not an authentication assertion." };
    if (clientData.challenge !== expected.challenge) return { ok: false, reason: "The passkey signed a different commitment." };
    if (clientData.origin !== expected.origin) return { ok: false, reason: `Signed on ${clientData.origin}, not on ${expected.origin}.` };
    const authData = fromB64url(assertion.authenticator_data);
    if (!equal(authData.slice(0, 32), await sha256(expected.rpId))) return { ok: false, reason: "Signed for a different site." };
    const flags = authData[32];
    if (!(flags & 0x01)) return { ok: false, reason: "No user presence." };
    if (requireUserVerification && !(flags & 0x04)) return { ok: false, reason: "The approver was not verified (no PIN or biometric)." };
    const signed = new Uint8Array(authData.length + 32);
    signed.set(authData, 0);
    signed.set(await sha256(clientDataBytes), authData.length);
    const { key, params } = await importKey(approver);
    let signature = fromB64url(assertion.signature);
    if (approver.alg === -7) signature = derToRaw(signature);
    const ok = await subtle.verify(params, key, signature as BufferSource, signed as BufferSource);
    return ok ? { ok: true, approver } : { ok: false, reason: "The passkey signature does not verify." };
  } catch (error) {
    return { ok: false, reason: `Unreadable assertion: ${(error as Error).message}` };
  }
}
