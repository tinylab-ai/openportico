// Org keys and signing for the build (CLAUDE.md §3.2). Private keys never go in the
// repo: production keys live in keys/private/ (gitignored, mode 600); local builds use
// fresh throwaway keys each time.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fingerprint, generateOrgKey, signEd25519, utf8, type OrgKeyPair } from "../packages/runtime/src/crypto.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PRIVATE_DIR = path.join(ROOT, "keys/private");

/** The org key for a portico: stored for prod, throwaway for local. */
export async function orgKey(id: string, env: "prod" | "local"): Promise<OrgKeyPair> {
  if (env === "local") return generateOrgKey();
  const file = path.join(PRIVATE_DIR, `${id}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const pair = await generateOrgKey();
  mkdirSync(PRIVATE_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(pair, null, 2)}\n`, { mode: 0o600 });
  console.log(`Created org key keys/private/${id}.json (keep it secret; it is gitignored)`);
  return pair;
}

export async function sign(pair: OrgKeyPair, text: string): Promise<string> {
  return signEd25519(pair.privateKey, utf8(text));
}

export { fingerprint };
