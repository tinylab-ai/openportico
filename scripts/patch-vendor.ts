// Copies the vendored runtime and replaces its emoji with text marks, so no portico
// ships pictographic emoji (global rule; CLAUDE.md §9). The vendored copy itself stays
// byte for byte upstream; this patch is applied to the copy each portico publishes.
//
// Every rule states how many times it must match. If upstream changes a line, the
// count is off and the patch fails instead of silently missing an emoji.
//
// Usage: node scripts/patch-vendor.ts <out-dir>

import { cpSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const VENDOR_RUNTIME = path.join(ROOT, "packages/runtime/vendor/agentify-website/runtime");

interface Rule {
  /** File name inside runtime/, or "*" for every .js and .mjs file. */
  file: string;
  find: string;
  replace: string;
  /** Exact number of matches expected across the files the rule covers. */
  count: number;
}

// Order matters: the emoji-presentation warning sign goes before the plain one.
export const RULES: readonly Rule[] = [
  { file: "ui.js", find: "⚠️ ", replace: "Error: ", count: 4 },
  { file: "ui.js", find: "⚠ ", replace: "Warning: ", count: 3 },
  { file: "ui.js", find: "\u{1F517} Contact", replace: "Contact", count: 1 },
  { file: "ui.js", find: '"\u{1F517}"', replace: '"↗"', count: 1 },
  { file: "ui.js", find: '"\u{1F9ED}"', replace: '"◆"', count: 1 },
  { file: "ui.js", find: '"\u{1F3E2}"', replace: '"■"', count: 4 },
  { file: "ui.js", find: '"\u{1F310}"', replace: '"○"', count: 2 },
  { file: "ui.js", find: '"▶ start"', replace: '"▸ start"', count: 1 },
  { file: "ui.js", find: '"⚙"', replace: '"▪"', count: 1 },
  { file: "*", find: "⚙ ", replace: "", count: 20 },
];

/**
 * Characters that render, or may render, as colour emoji. Arrows (U+2190 to U+21FF),
 * the check mark U+2713 and the multiplication cross U+2715 are typographic marks and
 * allowed.
 */
export const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{2712}\u{2714}\u{2716}-\u{27BF}\u{2B00}-\u{2BFF}\u{2300}-\u{23FF}\u{25B6}\u{25C0}\u{3030}\u{303D}\u{3297}\u{3299}️‍]/u;

function scriptFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => /\.(m?js)$/.test(name) && statSync(path.join(dir, name)).isFile())
    .sort();
}

function countOf(text: string, find: string): number {
  return text.split(find).length - 1;
}

/**
 * Files the browser never loads. They stay in the vendored copy for developers but are
 * not published. LICENSE.txt is always published with the code (Apache-2.0).
 */
export const UNPUBLISHED = ["README.md"];

/** Copy runtime/ to outDir and apply RULES. Returns the files it changed. */
export function patchRuntime(outDir: string, srcDir = VENDOR_RUNTIME): string[] {
  cpSync(srcDir, outDir, { recursive: true });
  for (const name of UNPUBLISHED) rmSync(path.join(outDir, name), { force: true });
  const files = scriptFiles(outDir);
  const texts = new Map(files.map((name) => [name, readFileSync(path.join(outDir, name), "utf8")]));
  for (const rule of RULES) {
    const covered = rule.file === "*" ? files : [rule.file];
    const found = covered.reduce((sum, name) => sum + countOf(texts.get(name) ?? "", rule.find), 0);
    if (found !== rule.count) {
      throw new Error(`patch-vendor: expected ${rule.count} of ${JSON.stringify(rule.find)} in ${rule.file}, found ${found}. Upstream changed; update RULES.`);
    }
    for (const name of covered) texts.set(name, (texts.get(name) ?? "").split(rule.find).join(rule.replace));
  }
  const changed: string[] = [];
  for (const [name, text] of texts) {
    const line = text.split("\n").findIndex((l) => EMOJI.test(l));
    if (line >= 0) throw new Error(`patch-vendor: ${name}:${line + 1} still has an emoji. Add a rule.`);
    if (text !== readFileSync(path.join(srcDir, name), "utf8")) {
      writeFileSync(path.join(outDir, name), text);
      changed.push(name);
    }
  }
  return changed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = process.argv[2];
  if (!out) {
    console.error("Usage: node scripts/patch-vendor.ts <out-dir>");
    process.exit(2);
  }
  console.log(`Patched ${patchRuntime(path.resolve(out)).join(", ")}`);
}
