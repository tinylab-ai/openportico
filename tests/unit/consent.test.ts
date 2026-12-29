// Mapping a runtime consent request (by host) to exactly one verified partner.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { buildDirectory } from "../../packages/runtime/src/consent.ts";
import { parseLinks } from "../../packages/runtime/src/links.ts";
import { ORIGINS, PARTNER_IDS, PORTICOS_DIR, readJson } from "../helpers/repo.ts";

const links = parseLinks(readJson(path.join(PORTICOS_DIR, "navalu-neo/links.json")));
const partners = readJson(path.join(PORTICOS_DIR, "navalu-neo/partners.json"));
const manifest = readJson(path.join(PORTICOS_DIR, "navalu-neo/agent-manifest.json"));
const directory = buildDirectory(links, partners, manifest.allowed_peers);

test("every partner in partners.json is verified with its real name and purpose", () => {
  assert.deepEqual(directory.all().map((p) => p.symbol).sort(), [...PARTNER_IDS].sort());
  const medbridge = directory.byHost("op-medbridge.pages.dev");
  assert.equal(medbridge?.name, "MedBridge Relief");
  assert.equal(medbridge?.origin, ORIGINS.porticos.medbridge.prod);
  assert.match(medbridge?.purpose ?? "", /NV-031/);
});

test("the look-alike host and near misses are not partners", () => {
  for (const host of ["op-medbridge-relief.pages.dev", "op-medbridge.pages.dev.evil.test", "medbridge.pages.dev", "op-medbridge.pages.dev:8443", ""]) {
    assert.equal(directory.byHost(host), null, host);
  }
});

test("a partner missing from allowed_peers or links.json is left out", () => {
  const noCoral = buildDirectory(links, partners, manifest.allowed_peers.filter((o: string) => !o.includes("coralline")));
  assert.equal(noCoral.byHost("op-coralline.pages.dev"), null);
  const extra = buildDirectory(links, { ...partners, partners: { ...partners.partners, intruder: { name: "X", role: "Y", purpose: "Z" } } }, manifest.allowed_peers);
  assert.equal(extra.all().some((p) => p.symbol === "intruder"), false);
});

test("purposes are keyed by exact origin for the gate", () => {
  assert.deepEqual(Object.keys(directory.purposes()).sort(), PARTNER_IDS.map((id) => ORIGINS.porticos[id].prod).sort());
});

test("partners.json and links.json describe the same partners", () => {
  assert.deepEqual(Object.keys(partners.partners).sort(), [...links.get("navalu_relief")!.keys()].sort());
});
