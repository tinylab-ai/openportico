// Small WebCrypto helpers shared by the build, Navalu's page and the offline verifier
// (CLAUDE.md §3.2-3.4). Ed25519 for org keys (tested in Node 20+ and Chrome 150).

const subtle = globalThis.crypto.subtle;

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = "";
  for (const byte of view) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(text: string): Uint8Array {
  const base = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base + "=".repeat((4 - (base.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Canonical JSON: sorted keys, no whitespace (CLAUDE.md §3.3). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export async function sha256(data: Uint8Array | string): Promise<Uint8Array> {
  const bytes = typeof data === "string" ? utf8(data) : data;
  return new Uint8Array(await subtle.digest("SHA-256", bytes as BufferSource));
}

export function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  return hex(await sha256(data));
}

export interface OrgPublicKey {
  alg: "Ed25519";
  /** Raw 32-byte public key, base64url. */
  public_key: string;
}

/** SHA-256 of the raw public key, hex: what the registry pins. */
export async function fingerprint(key: OrgPublicKey): Promise<string> {
  return sha256Hex(fromB64url(key.public_key));
}

export async function verifyEd25519(key: OrgPublicKey, data: Uint8Array, signatureB64url: string): Promise<boolean> {
  if (key?.alg !== "Ed25519" || typeof key.public_key !== "string") return false;
  try {
    const imported = await subtle.importKey("raw", fromB64url(key.public_key) as BufferSource, { name: "Ed25519" }, false, ["verify"]);
    return await subtle.verify("Ed25519", imported, fromB64url(signatureB64url) as BufferSource, data as BufferSource);
  } catch {
    return false;
  }
}

export interface OrgKeyPair {
  publicKey: OrgPublicKey;
  /** PKCS#8, base64url. Never published. */
  privateKey: string;
}

export async function generateOrgKey(): Promise<OrgKeyPair> {
  const pair = (await subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const pkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", pair.privateKey));
  return { publicKey: { alg: "Ed25519", public_key: b64url(raw) }, privateKey: b64url(pkcs8) };
}

export async function signEd25519(privateKeyB64url: string, data: Uint8Array): Promise<string> {
  const key = await subtle.importKey("pkcs8", fromB64url(privateKeyB64url) as BufferSource, { name: "Ed25519" }, false, ["sign"]);
  return b64url(await subtle.sign("Ed25519", key, data as BufferSource));
}
