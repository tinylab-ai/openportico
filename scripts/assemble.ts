// Assembles deployable sites into .deploy/<env>/<site>/ (CLAUDE.md §2, §4).
//
//   node scripts/assemble.ts prod    production origins, for Cloudflare Pages
//   node scripts/assemble.ts local   *.localhost origins, for scripts/serve-local.ts
//
// Each portico gets its source files (not src/). Navalu also gets the emoji-free
// runtime (scripts/patch-vendor.ts), the vendored assistant.css and site.js bundled
// from src/site.ts. For local builds every production origin in a text file is
// rewritten to its local origin, so links.json, allowed_peers and the CSP stay in step.

import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { patchRuntime } from "./patch-vendor.ts";
import { fingerprint, orgKey, sign } from "./keys.ts";
import type { OrgKeyPair } from "../packages/runtime/src/crypto.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATES = path.join(ROOT, "packages/runtime/vendor/agentify-website/templates");
const GATE = path.join(ROOT, "packages/commit-gate");

export type Env = "prod" | "local";

interface SiteOrigins {
  prod: string;
  local: string;
}

interface Origins {
  router: string;
  porticos: Record<string, SiteOrigins & { network: string }>;
  attacker: SiteOrigins & { network: string };
}

export interface Site {
  id: string;
  source: string;
  origin: string;
}

const TEXT = /\.(json|html|js|css|txt|hocon|md)$|^_headers$/;

export function loadOrigins(): Origins {
  return JSON.parse(readFileSync(path.join(ROOT, "porticos/origins.json"), "utf8"));
}

export function sites(env: Env, origins = loadOrigins()): Site[] {
  const list = Object.entries(origins.porticos).map(([id, o]) => ({ id, source: path.join(ROOT, "porticos", id), origin: o[env] }));
  list.push({ id: "attacker", source: path.join(ROOT, "fixtures/attacker-site"), origin: origins.attacker[env] });
  return list;
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}

/** Rewrite every production origin to its local one, longest first so prefixes cannot collide. */
function localise(dir: string, origins: Origins) {
  const pairs = [...Object.values(origins.porticos), origins.attacker]
    .map((o) => [o.prod, o.local] as const)
    .sort((a, b) => b[0].length - a[0].length);
  for (const file of filesUnder(dir)) {
    if (!TEXT.test(path.basename(file))) continue;
    const before = readFileSync(file, "utf8");
    let after = before;
    for (const [prod, local] of pairs) after = after.split(prod).join(local);
    if (after !== before) writeFileSync(file, after);
  }
}

/** Where Navalu's Pages Functions go: beside the site folder, never inside it. */
export function functionsDir(outRoot: string): string {
  return path.join(outRoot, "navalu-neo.functions");
}

async function bundle(entry: string, outfile: string, define: Record<string, string> = {}, platform: "browser" | "neutral" = "browser") {
  await build({
    define,
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: "esm",
    target: "es2022",
    platform,
    // The runtime is loaded at run time from ./runtime/, never bundled.
    external: ["./runtime/*"],
    legalComments: "inline",
    logLevel: "warning",
  });
}

/**
 * Sign each portico's manifest with its org key, after merging in the key and any
 * approvers, and sign Navalu's partner registry (CLAUDE.md §3.2, §3.3).
 */
async function signAll(outRoot: string, env: Env, origins: Origins, keys: Map<string, OrgKeyPair>) {
  const partners = JSON.parse(readFileSync(path.join(ROOT, "porticos/navalu-neo/partners.json"), "utf8")).partners;
  const entries = [];
  for (const [id, pair] of keys) {
    const dir = path.join(outRoot, id);
    const file = path.join(dir, "agent-manifest.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    manifest.org_key = pair.publicKey;
    const approversFile = path.join(ROOT, id === "attacker" ? "fixtures/attacker-site" : `porticos/${id}`, "approvers.json");
    if (existsSync(approversFile)) {
      const approvers = JSON.parse(readFileSync(approversFile, "utf8"));
      manifest.commit_policy = approvers.commit_policy;
      manifest.approvers = approvers.approvers;
    }
    // Local test builds only: Chrome virtual-authenticator credentials for the e2e.
    if (env === "local" && process.env.OP_TEST_APPROVERS && manifest.commit_policy) {
      const test = JSON.parse(readFileSync(path.resolve(ROOT, process.env.OP_TEST_APPROVERS), "utf8"))[id] ?? [];
      manifest.approvers = test.map(({ test_private_key_pkcs8: _secret, ...approver }: Record<string, unknown>) => approver);
    }
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    writeFileSync(file, text);
    writeFileSync(path.join(dir, "agent-manifest.sig"), `${await sign(pair, text)}\n`);
    if (id !== "navalu-neo" && id !== "attacker") {
      const info = origins.porticos[id];
      entries.push({ origin: info[env], name: partners[id].name, role: partners[id].role, network: info.network, fingerprint: await fingerprint(pair.publicKey) });
    }
  }
  const registry = {
    version: 1,
    issuer: origins.porticos["navalu-neo"][env],
    mission: "NV-031",
    issued_at: "2027-01-03T06:10:00Z",
    partners: entries,
  };
  const text = `${JSON.stringify(registry, null, 2)}\n`;
  writeFileSync(path.join(outRoot, "navalu-neo/registry.json"), text);
  writeFileSync(path.join(outRoot, "navalu-neo/registry.sig"), `${await sign(keys.get("navalu-neo")!, text)}\n`);
}

export async function assemble(env: Env, outRoot = path.join(ROOT, ".deploy", env)): Promise<Site[]> {
  const origins = loadOrigins();
  rmSync(outRoot, { recursive: true, force: true });
  const list = sites(env, origins);
  const keys = new Map<string, OrgKeyPair>();
  for (const site of list) keys.set(site.id, await orgKey(site.id, env));
  for (const site of list) {
    const out = path.join(outRoot, site.id);
    mkdirSync(out, { recursive: true });
    cpSync(site.source, out, { recursive: true, filter: (src) => path.basename(src) !== "src" || !statSync(src).isDirectory() });
    if (site.id !== "attacker") {
      // Every portico serves the runtime: Navalu's page boots it, and each partner's
      // bridge page (bridge/action-bridge.html) loads runtime/action-bridge.js.
      patchRuntime(path.join(out, "runtime"));
    }
    const partnerActions = path.join(site.source, "src/actions.ts");
    if (existsSync(partnerActions)) {
      await bundle(partnerActions, path.join(out, "bridge/actions.js"));
    }
    if (site.id !== "attacker") {
      // Every organisation serves its own commit gate and approver enrolment page.
      mkdirSync(path.join(out, "bridge"), { recursive: true });
      for (const page of ["commit-gate.html", "enroll.html", "gate.css"]) cpSync(path.join(GATE, "page", page), path.join(out, "bridge", page));
      await bundle(path.join(GATE, "src/gate-page.ts"), path.join(out, "bridge/commit-gate.js"));
      await bundle(path.join(GATE, "src/enroll-page.ts"), path.join(out, "bridge/enroll.js"));
    }
    if (site.id === "navalu-neo") {
      cpSync(path.join(TEMPLATES, "assistant.css"), path.join(out, "assistant.css"));
      // The system design primer, at /primer.html. Navalu's CSP allows no third-party
      // styles or fonts, so the Google Fonts links are dropped; the page's own fallback
      // stacks apply.
      const primer = readFileSync(path.join(ROOT, "docs/openportico_system_design.html"), "utf8");
      const selfContained = primer.replace(/^<link rel="(preconnect|stylesheet)" href="https:\/\/fonts\.(googleapis|gstatic)\.com[^>]*>\n/gm, "");
      if (/fonts\.(googleapis|gstatic)\.com/.test(selfContained)) throw new Error("primer still loads Google Fonts");
      writeFileSync(path.join(out, "primer.html"), selfContained);
      await bundle(path.join(site.source, "src/verify-page.ts"), path.join(out, "verify.js"), {
        __NAVALU_ORG_KEY__: JSON.stringify(keys.get("navalu-neo")!.publicKey),
      });
      await bundle(path.join(site.source, "src/site.ts"), path.join(out, "site.js"), {
        // Navalu's public key, pinned: the page trusts only a registry signed with it.
        __NAVALU_ORG_KEY__: JSON.stringify(keys.get("navalu-neo")!.publicKey),
        __NAVALU_OTARI__: JSON.stringify(origins.router),
      });
    }
    if (site.id === "navalu-neo") {
      // The guided replay router at /api/v1/* (no key, no model). Wrangler finds
      // functions/ in the folder it runs from, so it sits beside the site's files.
      await bundle(path.join(ROOT, "packages/demo-router/src/pages-function.ts"), path.join(functionsDir(outRoot), "functions/api/v1/[[path]].js"), {}, "neutral");
    }
    if (env === "local") localise(out, origins);
  }
  await signAll(outRoot, env, origins, keys);
  return list;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = (process.argv[2] ?? "local") as Env;
  if (env !== "prod" && env !== "local") {
    console.error("Usage: node scripts/assemble.ts prod|local");
    process.exit(2);
  }
  const list = await assemble(env);
  for (const site of list) console.log(`${site.id.padEnd(12)} ${site.origin}  ->  .deploy/${env}/${site.id}`);
  if (!existsSync(path.join(ROOT, ".deploy", env, "navalu-neo/site.js"))) process.exit(1);
}
