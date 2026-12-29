// Synthetic passkeys for tests: a P-256 credential that signs WebAuthn assertions the
// way an authenticator does (authenticatorData || SHA-256(clientDataJSON), DER signature).
import { b64url, sha256, utf8 } from "../../packages/runtime/src/crypto.ts";

const subtle = globalThis.crypto.subtle;

function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (bytes: Uint8Array) => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    let v = bytes.slice(i);
    if (v[0] & 0x80) v = Uint8Array.from([0, ...v]);
    return Uint8Array.from([0x02, v.length, ...v]);
  };
  const r = int(raw.slice(0, 32));
  const s = int(raw.slice(32));
  return Uint8Array.from([0x30, r.length + s.length, ...r, ...s]);
}

export interface TestPasskey {
  approver: { role: string; label: string; credential_id: string; public_key_spki: string; alg: number };
  sign(challenge: string, origin: string, flags?: number): Promise<{ credential_id: string; authenticator_data: string; client_data_json: string; signature: string }>;
}

export async function makePasskey(role: string, label: string): Promise<TestPasskey> {
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const spki = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
  const credentialId = b64url(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  return {
    approver: { role, label, credential_id: credentialId, public_key_spki: b64url(spki), alg: -7 },
    async sign(challenge, origin, flags = 0x05) {
      const rpIdHash = await sha256(new URL(origin).hostname);
      const authData = Uint8Array.from([...rpIdHash, flags, 0, 0, 0, 1]);
      const clientData = utf8(JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }));
      const signed = Uint8Array.from([...authData, ...(await sha256(clientData))]);
      const raw = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, signed));
      return { credential_id: credentialId, authenticator_data: b64url(authData), client_data_json: b64url(clientData), signature: b64url(rawToDer(raw)) };
    },
  };
}
