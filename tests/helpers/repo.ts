// Paths and shared config for tests.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const PORTICOS_DIR = path.join(ROOT, "porticos");
export const VENDOR_DIR = path.join(ROOT, "packages/runtime/vendor/agentify-website");
export const RUNTIME_DIR = path.join(VENDOR_DIR, "runtime");

export type PorticoId = "navalu-neo" | "medbridge" | "harvestline" | "coralline";

export interface PorticoInfo {
  network: string;
  front_man: string;
  prod: string;
  local: string;
}

export interface Origins {
  router: string;
  porticos: Record<PorticoId, PorticoInfo>;
  attacker: { network: string; prod: string; local: string };
}

export const ORIGINS: Origins = JSON.parse(readFileSync(path.join(PORTICOS_DIR, "origins.json"), "utf8"));

export const PORTICO_IDS = Object.keys(ORIGINS.porticos) as PorticoId[];

export const PARTNER_IDS = PORTICO_IDS.filter((id) => id !== "navalu-neo");

// Maps each Navalu link symbol to the portico it names.
export const LINK_SYMBOLS: Record<string, PorticoId> = {
  medbridge: "medbridge",
  harvestline: "harvestline",
  coralline: "coralline",
};

export function readJson<T = any>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8"));
}
