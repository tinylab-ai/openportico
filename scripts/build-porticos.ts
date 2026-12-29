// Builds each portico's <network>.network.json and discovery files from its HOCON,
// using the vendored build script so the output is exactly what the runtime loads.
//
// Usage:
//   node scripts/build-porticos.ts           write the generated files
//   node scripts/build-porticos.ts --check   fail if any generated file is stale

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VENDOR = path.join(ROOT, "packages/runtime/vendor/agentify-website");
const PORTICOS = path.join(ROOT, "porticos");

/**
 * Build warnings OpenPortico accepts on purpose. Anything else fails the build.
 * - link_slots and allowed_peers: Navalu names partners by symbol and resolves them
 *   through links.json, behind the origin gate (CLAUDE.md §9, spike S1).
 * - partner_rules: Navalu's rules speak to a duty controller, not a site visitor.
 * - cruse: partner replies return to Navalu as text, so partners render no UI.
 */
export const ACCEPTED_WARNINGS: readonly RegExp[] = [
  /^link_slots makes the chat ask the visitor for a URL/,
  /^Manifest: allowed_peers lists https:\/\/op-[a-z-]+\.pages\.dev, but no agent calls a network or MCP server there\.$/,
  /^partner_rules differs from templates\/network\.hocon\./,
  /^No "cruse" block\./,
];

interface Origins {
  porticos: Record<string, { network: string }>;
}

export interface BuildResult {
  id: string;
  warnings: string[];
  unexpected: string[];
}

export function buildPortico(id: string, network: string, check: boolean): BuildResult {
  const dir = path.join(PORTICOS, id);
  const args = [
    path.join(VENDOR, "scripts/build_network.mjs"),
    path.join(dir, `${network}.hocon`),
    "--manifest", path.join(dir, "agent-manifest.json"),
    "--runtime", path.join(VENDOR, "runtime"),
  ];
  if (check) args.push("--check");
  const output = execFileSync(process.execPath, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const warnings = output.split("\n").filter((l) => l.startsWith("WARNING: ")).map((l) => l.slice(9));
  return { id, warnings, unexpected: warnings.filter((w) => !ACCEPTED_WARNINGS.some((re) => re.test(w))) };
}

export function buildAll(check: boolean): BuildResult[] {
  const origins: Origins = JSON.parse(readFileSync(path.join(PORTICOS, "origins.json"), "utf8"));
  return Object.entries(origins.porticos).map(([id, info]) => buildPortico(id, info.network, check));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const check = process.argv.includes("--check");
  let failed = false;
  try {
    for (const result of buildAll(check)) {
      console.log(`${result.id}: ok (${result.warnings.length} accepted warnings)`);
      for (const w of result.unexpected) {
        console.error(`${result.id}: unexpected warning: ${w}`);
        failed = true;
      }
    }
  } catch (error) {
    const e = error as { stdout?: string; message: string };
    console.error(e.stdout || e.message);
    failed = true;
  }
  process.exit(failed ? 1 : 0);
}
