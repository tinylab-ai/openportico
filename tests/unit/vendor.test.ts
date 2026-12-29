// The vendored runtime must stay byte for byte as recorded in VENDOR.sha256.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { ROOT, VENDOR_DIR } from "../helpers/repo.ts";

function listFiles(dir: string, prefix = "."): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    const rel = `${prefix}/${name}`;
    return statSync(full).isDirectory() ? listFiles(full, rel) : [rel];
  });
}

const recorded = new Map(
  readFileSync(path.join(ROOT, "packages/runtime/VENDOR.sha256"), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const [hash, file] = line.split(/\s+/, 2);
      return [file, hash] as const;
    }),
);

test("every vendored file matches its recorded checksum", () => {
  for (const [file, hash] of recorded) {
    const actual = createHash("sha256").update(readFileSync(path.join(VENDOR_DIR, file))).digest("hex");
    assert.equal(actual, hash, `${file} was changed; log the edit in VENDOR.md or restore it`);
  }
});

test("no files were added to or removed from the vendored copy", () => {
  assert.deepEqual(listFiles(VENDOR_DIR).sort(), [...recorded.keys()].sort());
});
