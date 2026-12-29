// Deploys .deploy/prod/<site>/ to Cloudflare Pages, one project per origin
// (CLAUDE.md §1, §2), then checks each live origin serves the right files.
//
//   node scripts/deploy.ts            show what would be deployed (no changes)
//   node scripts/deploy.ts --confirm  create missing projects and deploy
//
// A Pages project's subdomain is its name only when that name is free; otherwise
// Cloudflare adds a suffix. The live check catches that: every origin in
// porticos/origins.json must serve its own manifest, or the deploy fails.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assemble, functionsDir, sites, type Site } from "./assemble.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WRANGLER = ["-y", "wrangler@4"];

function projectName(site: Site): string {
  return new URL(site.origin).hostname.replace(/\.pages\.dev$/, "");
}

function wrangler(args: string[], allowFail = false, cwd = ROOT): string {
  try {
    return execFileSync("npx", [...WRANGLER, ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
    });
  } catch (error) {
    if (allowFail) return String((error as { stderr?: string }).stderr ?? "");
    throw error;
  }
}

/** The manifest each origin must serve, read from the assembled build. */
function expectedBrand(site: Site): string {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, ".deploy/prod", site.id, "agent-manifest.json"), "utf8"));
  return manifest.networks[0].name;
}

async function checkLive(site: Site): Promise<string | null> {
  const url = `${site.origin}/agent-manifest.json`;
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return `${url}: HTTP ${response.status}`;
    const manifest = await response.json();
    if (manifest.networks?.[0]?.name !== expectedBrand(site)) return `${url}: serves another site's manifest`;
    const cors = response.headers.get("access-control-allow-origin");
    if (cors !== "*") return `${url}: Access-Control-Allow-Origin is ${cors}`;
    // Only the public artifacts may be cross-origin readable (CLAUDE.md §2).
    if (site.id === "navalu-neo") {
      // The guided replay must answer without a key, or keyless visitors get nothing.
      const models = await fetch(`${site.origin}/api/v1/models`, { cache: "no-store" });
      if (!models.ok || models.headers.get("x-openportico-router") !== "guided-replay") return `${site.origin}/api/v1/models: the guided replay router is not answering (HTTP ${models.status})`;
    }
    const page = await fetch(`${site.origin}/`, { cache: "no-store" });
    if (site.id !== "attacker" && page.headers.get("access-control-allow-origin") !== null) {
      return `${site.origin}/: CORS is open on the page; _headers must detach the platform default`;
    }
    return null;
  } catch (error) {
    return `${url}: ${(error as Error).message}`;
  }
}

async function main() {
  const confirm = process.argv.includes("--confirm");
  await assemble("prod");
  const list = sites("prod");
  for (const site of list) console.log(`${projectName(site).padEnd(22)} <- .deploy/prod/${site.id}   (${site.origin})`);
  if (!confirm) {
    console.log("\nDry run. Re-run with --confirm to create the projects and deploy.");
    return;
  }
  const existing = wrangler(["pages", "project", "list", "--json"], true);
  for (const site of list) {
    const name = projectName(site);
    // Run from the site's folder: from the repo root, wrangler's app detection sees an
    // npm workspace and refuses.
    const dir = path.join(ROOT, ".deploy/prod", site.id);
    if (!existing.includes(`"${name}"`)) {
      console.log(`Creating Pages project ${name}`);
      // --force: create a classic Pages project (<name>.pages.dev), not a Workers app.
      // Only needed at creation; later commands go to Pages directly.
      wrangler(["pages", "project", "create", name, "--production-branch", "main", "--force"], false, dir);
    }
    console.log(`Deploying ${site.id} to ${name}`);
    // Navalu also deploys its Pages Functions (the guided replay router at /api/v1/*):
    // wrangler reads functions/ from the folder it runs in.
    const fnDir = functionsDir(path.join(ROOT, ".deploy/prod"));
    const out = site.id === "navalu-neo"
      ? wrangler(["pages", "deploy", dir, "--project-name", name, "--branch", "main", "--commit-dirty=true"], false, fnDir)
      : wrangler(["pages", "deploy", ".", "--project-name", name, "--branch", "main", "--commit-dirty=true"], false, dir);
    const preview = out.match(/https:\/\/[a-z0-9.-]+\.pages\.dev/)?.[0];
    if (preview) console.log(`  deployment: ${preview}`);
  }
  // Production aliases can take a few seconds to switch over.
  const problems: string[] = [];
  for (const site of list) {
    let problem: string | null = "not checked";
    for (let attempt = 0; attempt < 12 && problem; attempt++) {
      problem = await checkLive(site);
      if (problem) await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    console.log(`${problem ? "FAIL" : "ok  "} ${site.origin}${problem ? `  ${problem}` : ""}`);
    if (problem) problems.push(problem);
  }
  if (problems.length) {
    console.error("\nA live origin does not serve its own site. If Cloudflare added a suffix to a project name, pick a free name in porticos/origins.json, rebuild and redeploy.");
    process.exit(1);
  }
}

await main();
