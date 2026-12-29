// The runtime each portico publishes carries no emoji (global rule; CLAUDE.md §9).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EMOJI, VENDOR_RUNTIME, patchRuntime } from "../../scripts/patch-vendor.ts";

function allFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? allFiles(full) : [full];
  });
}

test("the upstream runtime does contain emoji, so the patch is needed", () => {
  assert.ok(allFiles(VENDOR_RUNTIME).some((file) => EMOJI.test(readFileSync(file, "utf8"))));
});

test("the patched runtime has no emoji in any file, the bundle included", () => {
  const out = mkdtempSync(path.join(tmpdir(), "op-runtime-"));
  try {
    const changed = patchRuntime(out);
    assert.ok(changed.includes("ui.js"));
    assert.ok(statSync(path.join(out, "LICENSE.txt")).isFile(), "the licence must ship with the code");
    for (const file of allFiles(out)) {
      const lines = readFileSync(file, "utf8").split("\n");
      const hit = lines.findIndex((line) => EMOJI.test(line));
      assert.equal(hit, -1, `${path.relative(out, file)}:${hit + 1} has an emoji`);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("the consent card keeps its wording without the link emoji", () => {
  const out = mkdtempSync(path.join(tmpdir(), "op-runtime-"));
  try {
    patchRuntime(out);
    const ui = readFileSync(path.join(out, "ui.js"), "utf8");
    assert.match(ui, /ns-consent-title">Contact <b>/);
    assert.match(ui, /"Error: " \+ err\.message/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("the vendored source is left untouched by patching", () => {
  const before = readFileSync(path.join(VENDOR_RUNTIME, "ui.js"), "utf8");
  const out = mkdtempSync(path.join(tmpdir(), "op-runtime-"));
  try {
    patchRuntime(out);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  assert.equal(readFileSync(path.join(VENDOR_RUNTIME, "ui.js"), "utf8"), before);
});
