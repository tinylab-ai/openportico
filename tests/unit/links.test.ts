// Test 2: links.json parsing and exact-origin matching (spec §3.2 step 5, §3.3; CLAUDE.md §3.2).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { LinkError, isListedOrigin, listedOrigins, parseLinks, resolvePeer } from "../../packages/runtime/src/links.ts";
import { ORIGINS, PARTNER_IDS, PORTICOS_DIR, readJson } from "../helpers/repo.ts";

const NETWORK = "navalu_relief";
const MEDBRIDGE = "https://op-medbridge.pages.dev";
const links = parseLinks({
  version: 1,
  networks: {
    [NETWORK]: {
      medbridge: `${MEDBRIDGE}/medbridge_relief`,
      harvestline: "https://op-harvestline.pages.dev/harvestline_reserve",
    },
  },
});

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof LinkError, `expected LinkError, got ${error}`);
    return error.code;
  }
  assert.fail("expected a LinkError");
}

describe("parseLinks", () => {
  test("rejects a document that is not version 1", () => {
    assert.equal(code(() => parseLinks({ version: 2, networks: {} })), "INVALID_LINKS");
  });

  test("rejects networks that are not an object of symbol to URL", () => {
    assert.equal(code(() => parseLinks({ version: 1, networks: [] })), "INVALID_LINKS");
    assert.equal(code(() => parseLinks({ version: 1, networks: { n: { a: 42 } } })), "INVALID_LINKS");
  });

  test("rejects non-http URLs, URLs with credentials and URLs with no network name", () => {
    for (const bad of [
      "javascript:alert(1)",
      "ftp://op-medbridge.pages.dev/medbridge_relief",
      "https://user:pass@op-medbridge.pages.dev/medbridge_relief",
      "https://evil.test@op-medbridge.pages.dev/medbridge_relief",
      "https://op-medbridge.pages.dev/",
      "https://op-medbridge.pages.dev/medbridge_relief?x=1",
      "https://op-medbridge.pages.dev/medbridge_relief#frag",
      "not a url",
    ]) {
      assert.equal(code(() => parseLinks({ version: 1, networks: { n: { s: bad } } })), "INVALID_LINKS", bad);
    }
  });

  test("allows loopback http only for local development", () => {
    const local = { version: 1, networks: { n: { s: "http://medbridge.localhost:8101/medbridge_relief" } } };
    assert.equal(code(() => parseLinks(local)), "INVALID_LINKS");
    assert.ok(parseLinks(local, { allowLoopbackHttp: true }));
    const remoteHttp = { version: 1, networks: { n: { s: "http://op-medbridge.pages.dev/medbridge_relief" } } };
    assert.equal(code(() => parseLinks(remoteHttp, { allowLoopbackHttp: true })), "INVALID_LINKS");
  });
});

describe("resolvePeer", () => {
  test("resolves a symbol to its exact network URL, site base and name", () => {
    assert.deepEqual(resolvePeer(links, NETWORK, "medbridge"), {
      url: `${MEDBRIDGE}/medbridge_relief`,
      origin: MEDBRIDGE,
      base: MEDBRIDGE,
      networkName: "medbridge_relief",
    });
  });

  test("an unknown symbol or network fails with no fallback", () => {
    assert.equal(code(() => resolvePeer(links, NETWORK, "medbridge_relief")), "UNRESOLVED_LINK");
    assert.equal(code(() => resolvePeer(links, NETWORK, "MedBridge")), "UNRESOLVED_LINK");
    assert.equal(code(() => resolvePeer(links, "other_network", "medbridge")), "UNRESOLVED_LINK");
  });
});

describe("isListedOrigin", () => {
  test("accepts the exact listed origin", () => {
    assert.equal(isListedOrigin(links, MEDBRIDGE), true);
    assert.equal(isListedOrigin(links, `${MEDBRIDGE}/medbridge_relief.network.json`), true);
  });

  test("treats spellings of the same origin as that origin", () => {
    // Hosts are case-insensitive and :443 is https's default; the browser sends the same Origin.
    assert.equal(isListedOrigin(links, "https://OP-MEDBRIDGE.pages.dev"), true);
    assert.equal(isListedOrigin(links, "https://op-medbridge.pages.dev:443/agent-manifest.json"), true);
  });

  test("rejects look-alikes and origin tricks", () => {
    for (const bad of [
      "https://op-medbridge-relief.pages.dev",
      "https://op-medbridge.pages.dev.evil.test",
      "https://op-medbridge.pages.dev@evil.test",
      "https://evil.test@op-medbridge.pages.dev",
      "http://op-medbridge.pages.dev",
      "https://op-medbridge.pages.dev:8443",
      "https://op-medbridge.pages.dev.",
      "https://оp-medbridge.pages.dev", // Cyrillic o
      "https://medbridge.pages.dev",
      "https://pages.dev",
      "data:text/plain,hi",
      "",
      "not a url",
    ]) {
      assert.equal(isListedOrigin(links, bad), false, bad);
    }
  });

  test("listedOrigins gives each linked origin once", () => {
    assert.deepEqual(listedOrigins(links).sort(), [MEDBRIDGE, "https://op-harvestline.pages.dev"].sort());
  });
});

test("Navalu's published links.json parses and resolves every partner", () => {
  const published = parseLinks(readJson(path.join(PORTICOS_DIR, "navalu-neo/links.json")));
  for (const id of PARTNER_IDS) {
    const info = ORIGINS.porticos[id];
    const peer = resolvePeer(published, NETWORK, id);
    assert.equal(peer.origin, info.prod);
    assert.equal(peer.networkName, info.network);
  }
  assert.equal(isListedOrigin(published, ORIGINS.attacker.prod), false);
});
