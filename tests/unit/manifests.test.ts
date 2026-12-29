// Test 1: every portico publishes a spec-conforming manifest and network (spec §2.1, §3.3).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPortico } from "../../scripts/build-porticos.ts";
import { ORIGINS, PARTNER_IDS, PORTICO_IDS, PORTICOS_DIR, RUNTIME_DIR, VENDOR_DIR, readJson } from "../helpers/repo.ts";

const { parseHocon } = await import(path.join(RUNTIME_DIR, "hocon.js"));
const { AgentNetwork, validateNetwork } = await import(path.join(RUNTIME_DIR, "kernel.js"));

const MAX_BYTES = 50 * 1024;
const BUILD = path.join(VENDOR_DIR, "scripts/build_network.mjs");
const SECRET_PATTERN = /otk_[A-Za-z0-9]|sk-or-v1-|sk-proj-|sk-ant-|\btk-[A-Za-z0-9_-]{40,}|BEGIN [A-Z ]*PRIVATE KEY/;
// Public artifacts that other origins fetch; only these get CORS headers.
const PUBLIC_ARTIFACTS = ["/agent-manifest.json", "/agent-manifest.sig", "/links.json", "/registry.json", "/registry.sig"];

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}

function buildInto(dir: string, network: string) {
  execFileSync(process.execPath, [BUILD, path.join(dir, `${network}.hocon`), "--manifest", path.join(dir, "agent-manifest.json"), "--runtime", RUNTIME_DIR], { stdio: "pipe" });
}

for (const id of PORTICO_IDS) {
  const info = ORIGINS.porticos[id];
  const dir = path.join(PORTICOS_DIR, id);
  const manifestPath = path.join(dir, "agent-manifest.json");
  const networkPath = path.join(dir, `${info.network}.network.json`);

  describe(`portico ${id}`, () => {
    test("manifest names one network with name, front_man and hocon", () => {
      const manifest = readJson(manifestPath);
      assert.equal(manifest.networks.length, 1);
      const [entry] = manifest.networks;
      assert.equal(entry.name, info.network);
      assert.equal(entry.front_man, info.front_man);
      assert.equal(entry.hocon, `./${info.network}.network.json`);
      assert.ok(existsSync(networkPath), `${entry.hocon} is missing`);
    });

    test("manifest is closed to unlisted peers; only Navalu publishes a replay router", () => {
      const manifest = readJson(manifestPath);
      assert.equal(manifest.peer_policy?.mode, "closed");
      assert.ok(Array.isArray(manifest.allowed_peers));
      // A peer's llm_router is ignored by callers (spec §4); Navalu's default is its replay.
      assert.equal(manifest.llm_router?.mock, id === "navalu-neo");
      assert.equal(manifest.deployment?.mode, "static");
    });

    test("network parses, validates and has a front agent plus at least one other agent", () => {
      const config = readJson(networkPath);
      const network = new AgentNetwork(config, info.network);
      const { errors } = validateNetwork(network);
      assert.deepEqual(errors, []);
      assert.equal(network.findFrontMan(), info.front_man);
      const agents = (config.tools || []).filter((t: any) => typeof t.instructions === "string");
      assert.ok(agents.length >= 2, "spec §6 bullet 1 needs a two-agent network");
      const names = agents.map((t: any) => t.name);
      assert.equal(new Set(names).size, names.length, "duplicate agent names");
    });

    test("published JSON matches what the build makes from the HOCON", () => {
      const scratch = mkdtempSync(path.join(tmpdir(), `op-${id}-`));
      try {
        cpSync(dir, scratch, { recursive: true });
        buildInto(scratch, info.network);
        assert.deepEqual(readJson(path.join(scratch, path.basename(networkPath))), readJson(networkPath), "run the build: network JSON drifted from HOCON");
        assert.ok(parseHocon(readFileSync(path.join(dir, `${info.network}.hocon`), "utf8")).tools.length > 0);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });

    test("the vendored build accepts the network in check mode, with only accepted warnings", () => {
      const result = buildPortico(id, info.network, true);
      assert.deepEqual(result.unexpected, []);
    });

    test("every published file is under 50 KB and holds no secret", () => {
      const files = filesUnder(dir);
      assert.ok(files.length >= 5, "expected manifest, HOCON, network JSON, index.html and _headers");
      for (const file of files) {
        const rel = path.relative(dir, file);
        assert.ok(statSync(file).size <= MAX_BYTES, `${rel} is over 50 KB`);
        assert.doesNotMatch(readFileSync(file, "utf8"), SECRET_PATTERN, `${rel} looks like it holds a secret`);
      }
    });

    test("links.json is published with CORS, so callers never hit a cross-origin 404", () => {
      const links = readJson(path.join(dir, "links.json"));
      assert.equal(links.version, 1);
      assert.ok(info.network in links.networks);
      const blocks = parseHeaders(readFileSync(path.join(dir, "_headers"), "utf8"));
      const block = blocks.find((b) => b.route === "/links.json");
      assert.ok(block?.headers.some((h) => /^access-control-allow-origin: \*$/i.test(h)));
    });

    test("manifest is at the site base, not .well-known", () => {
      assert.ok(!existsSync(path.join(dir, ".well-known/agent-manifest.json")));
    });

    test("_headers opens CORS on public artifacts only", () => {
      const allowed = [...PUBLIC_ARTIFACTS, `/${info.network}.network.json`];
      const blocks = parseHeaders(readFileSync(path.join(dir, "_headers"), "utf8"));
      const opened = blocks.filter((b) => b.headers.some((h) => /^access-control-allow-origin:/i.test(h))).map((b) => b.route);
      assert.ok(opened.includes("/agent-manifest.json") && opened.includes(`/${info.network}.network.json`), "manifest and network need CORS");
      for (const route of opened) assert.ok(allowed.includes(route), `CORS opened on ${route}`);
    });
  });
}

function parseHeaders(text: string): { route: string; headers: string[] }[] {
  const blocks: { route: string; headers: string[] }[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (/^\s/.test(line)) blocks.at(-1)?.headers.push(line.trim());
    else blocks.push({ route: line.trim(), headers: [] });
  }
  return blocks;
}


describe("navalu-neo links", () => {
  const navalu = ORIGINS.porticos["navalu-neo"];
  const dir = path.join(PORTICOS_DIR, "navalu-neo");

  test("links.json maps each partner symbol to its exact production network URL", () => {
    const links = readJson(path.join(dir, "links.json"));
    assert.equal(links.version, 1);
    const expected = Object.fromEntries(
      PARTNER_IDS.map((id) => [id, `${ORIGINS.porticos[id].prod}/${ORIGINS.porticos[id].network}`]),
    );
    assert.deepEqual(links.networks[navalu.network], expected);
  });

  test("the network declares a link slot for every symbol, and nothing else", () => {
    const config = readJson(path.join(dir, `${navalu.network}.network.json`));
    assert.deepEqual(Object.keys(config.link_slots || {}).sort(), [...PARTNER_IDS].sort());
  });

  test("allowed_peers is exactly the linked partner origins", () => {
    const manifest = readJson(path.join(dir, "agent-manifest.json"));
    assert.deepEqual([...manifest.allowed_peers].sort(), PARTNER_IDS.map((id) => ORIGINS.porticos[id].prod).sort());
  });

  test("Navalu's default router is its own guided replay; a visitor's key goes to hosted Otari", () => {
    const manifest = readJson(path.join(dir, "agent-manifest.json"));
    assert.equal(manifest.llm_router.base_url, `${ORIGINS.porticos["navalu-neo"].prod}/api/v1`);
    assert.equal(manifest.llm_router.mock, true);
    assert.equal(manifest.llm_router.byok_router, "https://api.otari.ai/api/v1");
  });

  test("Navalu's CSP still pins frames to the partner bridges and keeps its own Otari reachable", () => {
    const headers = readFileSync(path.join(dir, "_headers"), "utf8");
    assert.match(headers, /connect-src 'self' https: http:\/\/127\.0\.0\.1:8042 https:\/\/op-medbridge\.pages\.dev https:\/\/op-harvestline\.pages\.dev https:\/\/op-coralline\.pages\.dev;/);
    assert.match(headers, /frame-src https:\/\/op-medbridge\.pages\.dev https:\/\/op-harvestline\.pages\.dev https:\/\/op-coralline\.pages\.dev;/);
  });
});

describe("partner porticos", () => {
  for (const id of PARTNER_IDS) {
    test(`${id} contacts no other origin`, () => {
      const manifest = readJson(path.join(PORTICOS_DIR, id, "agent-manifest.json"));
      assert.deepEqual(manifest.allowed_peers, []);
    });
  }
});
