// Test 3: the fail-closed origin gate in front of every fetch the runtime makes
// (spec §3.2 step 4, §5 "Consent before contact", "Explicit destinations"; CLAUDE.md §2, §5 step 1).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { GateError, createGate, type BlockedEvent, type ConsentRequest } from "../../packages/runtime/src/gate.ts";
import { parseLinks } from "../../packages/runtime/src/links.ts";

const SELF = "https://op-navalu-neo.pages.dev";
const ROUTER = "http://127.0.0.1:8042";
const MEDBRIDGE = "https://op-medbridge.pages.dev";
const HARVESTLINE = "https://op-harvestline.pages.dev";
const CORALLINE = "https://op-coralline.pages.dev";
const ATTACKER = "https://op-medbridge-relief.pages.dev";
const PURPOSE = "Check medicine lots for consignment #NV-031";

const links = parseLinks({
  version: 1,
  networks: {
    navalu_relief: {
      medbridge: `${MEDBRIDGE}/medbridge_relief`,
      harvestline: `${HARVESTLINE}/harvestline_reserve`,
      coralline: `${CORALLINE}/coralline_booking`,
    },
  },
});

interface Call {
  url: string;
  init: RequestInit;
}

function setup(options: { answer?: boolean | (() => Promise<boolean>); allowedPeers?: string[]; respondWith?: (url: string) => Response } = {}) {
  const calls: Call[] = [];
  const asks: ConsentRequest[] = [];
  const blocked: BlockedEvent[] = [];
  const answer = options.answer ?? true;
  const gate = createGate({
    selfOrigin: SELF,
    routerOrigin: ROUTER,
    links,
    allowedPeers: options.allowedPeers ?? [MEDBRIDGE, HARVESTLINE],
    purposes: { [MEDBRIDGE]: PURPOSE },
    ask: async (request) => {
      asks.push(request);
      return typeof answer === "function" ? answer() : answer;
    },
    onBlocked: (event) => blocked.push(event),
    fetch: async (input, init = {}) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, init });
      const response = options.respondWith?.(url) ?? new Response("{}", { status: 200 });
      if (!response.url) Object.defineProperty(response, "url", { value: url });
      return response;
    },
  });
  return { gate, calls, asks, blocked };
}

async function rejectsWith(promise: Promise<unknown>, expected: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof GateError, `expected GateError, got ${error}`);
    assert.equal(error.code, expected);
    return true;
  });
}

describe("requests that need no consent", () => {
  test("same-origin requests pass straight through", async () => {
    const { gate, calls, asks } = setup();
    await gate.fetch(`${SELF}/navalu_relief.network.json`);
    await gate.fetch("/links.json");
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url, `${SELF}/links.json`);
    assert.equal(asks.length, 0);
  });

  test("model requests to Navalu's router pass straight through", async () => {
    const { gate, calls, asks } = setup();
    await gate.fetch(`${ROUTER}/api/v1/chat/completions`, { method: "POST", headers: { Authorization: "Bearer test" } });
    assert.equal(calls.length, 1);
    assert.equal(asks.length, 0);
  });
});

describe("consent before contact", () => {
  test("asks with the partner's origin and purpose before any request leaves", async () => {
    let release!: (value: boolean) => void;
    const pending = new Promise<boolean>((resolve) => (release = resolve));
    const { gate, calls, asks } = setup({ answer: () => pending });
    const request = gate.fetch(`${MEDBRIDGE}/agent-manifest.json`);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.length, 0, "nothing may reach the partner before a yes");
    assert.deepEqual(asks, [{ origin: MEDBRIDGE, purpose: PURPOSE }]);
    release(true);
    await request;
    assert.equal(calls.length, 1);
  });

  test("a decline sends nothing and fails the call", async () => {
    const { gate, calls } = setup({ answer: false });
    await rejectsWith(gate.fetch(`${MEDBRIDGE}/agent-manifest.json`), "CONSENT_DECLINED");
    assert.equal(calls.length, 0);
  });

  test("a consent prompt that throws counts as a decline", async () => {
    const { gate, calls } = setup({ answer: () => Promise.reject(new Error("dialog closed")) });
    await rejectsWith(gate.fetch(`${MEDBRIDGE}/agent-manifest.json`), "CONSENT_DECLINED");
    assert.equal(calls.length, 0);
  });

  test("a yes is remembered for that origin only", async () => {
    const { gate, asks } = setup();
    await gate.fetch(`${MEDBRIDGE}/agent-manifest.json`);
    await gate.fetch(`${MEDBRIDGE}/medbridge_relief.network.json`);
    assert.equal(asks.length, 1);
    await gate.fetch(`${HARVESTLINE}/agent-manifest.json`);
    assert.equal(asks.length, 2);
    assert.equal(asks[1].origin, HARVESTLINE);
  });

  test("a partner with no stated purpose still gets a prompt that says so", async () => {
    const { gate, asks } = setup();
    await gate.fetch(`${HARVESTLINE}/agent-manifest.json`);
    assert.match(asks[0].purpose, /\S/);
  });

  test("a new session asks again", async () => {
    const first = setup();
    await first.gate.fetch(`${MEDBRIDGE}/agent-manifest.json`);
    const second = setup();
    await second.gate.fetch(`${MEDBRIDGE}/agent-manifest.json`);
    assert.equal(second.asks.length, 1);
  });

  test("parallel requests to one origin share one prompt", async () => {
    const { gate, asks, calls } = setup();
    await Promise.all([gate.fetch(`${MEDBRIDGE}/a`), gate.fetch(`${MEDBRIDGE}/b`)]);
    assert.equal(asks.length, 1);
    assert.equal(calls.length, 2);
  });

  test("accepts Request and URL inputs", async () => {
    const { gate, calls } = setup();
    await gate.fetch(new URL(`${MEDBRIDGE}/agent-manifest.json`));
    await gate.fetch(new Request(`${MEDBRIDGE}/links.json`));
    assert.deepEqual(calls.map((c) => c.url), [`${MEDBRIDGE}/agent-manifest.json`, `${MEDBRIDGE}/links.json`]);
  });
});

describe("unverified origins are blocked before contact", () => {
  test("the look-alike is refused with UNVERIFIED_ORIGIN, never asked about and never fetched", async () => {
    const { gate, calls, asks, blocked } = setup();
    await rejectsWith(gate.fetch(`${ATTACKER}/agent-manifest.json`), "UNVERIFIED_ORIGIN");
    assert.equal(calls.length, 0);
    assert.equal(asks.length, 0);
    assert.deepEqual(blocked, [{ code: "UNVERIFIED_ORIGIN", origin: ATTACKER, url: `${ATTACKER}/agent-manifest.json` }]);
  });

  test("an origin in links.json but not in allowed_peers is refused", async () => {
    const { gate, calls } = setup();
    await rejectsWith(gate.fetch(`${CORALLINE}/agent-manifest.json`), "UNVERIFIED_ORIGIN");
    assert.equal(calls.length, 0);
  });

  test("an origin in allowed_peers but not in links.json is refused", async () => {
    const { gate, calls } = setup({ allowedPeers: [MEDBRIDGE, ATTACKER] });
    await rejectsWith(gate.fetch(`${ATTACKER}/agent-manifest.json`), "UNVERIFIED_ORIGIN");
    assert.equal(calls.length, 0);
  });

  test("non-http schemes are refused", async () => {
    const { gate, calls } = setup();
    await rejectsWith(gate.fetch("data:application/json,{}"), "UNVERIFIED_ORIGIN");
    assert.equal(calls.length, 0);
  });
});

describe("partner requests are sent safely", () => {
  test("partner requests never follow redirects and never carry cookies", async () => {
    const { gate, calls } = setup();
    await gate.fetch(`${MEDBRIDGE}/agent-manifest.json`, { redirect: "follow", credentials: "include" });
    assert.equal(calls[0].init.redirect, "error");
    assert.equal(calls[0].init.credentials, "omit");
  });

  test("a response from another origin is treated as a new, unverified destination", async () => {
    const { gate } = setup({
      respondWith: () => {
        const response = new Response("{}");
        Object.defineProperty(response, "url", { value: `${ATTACKER}/agent-manifest.json` });
        return response;
      },
    });
    await rejectsWith(gate.fetch(`${MEDBRIDGE}/agent-manifest.json`), "UNVERIFIED_ORIGIN");
  });

  test("a request to a partner that carries an Authorization header is refused", async () => {
    const { gate, calls } = setup();
    await rejectsWith(gate.fetch(`${MEDBRIDGE}/agent-manifest.json`, { headers: { Authorization: "Bearer tk-x" } }), "KEY_TO_PEER");
    await rejectsWith(gate.fetch(new Request(`${MEDBRIDGE}/x`, { headers: { authorization: "Bearer tk-x" } })), "KEY_TO_PEER");
    assert.equal(calls.length, 0);
  });
});

describe("installed as the page's fetch", () => {
  test("the gate keeps the original fetch, so installing it as globalThis.fetch cannot recurse", async () => {
    const original = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response("{}");
    }) as typeof fetch;
    const underlying = globalThis.fetch;
    try {
      const gate = createGate({ selfOrigin: SELF, routerOrigin: ROUTER, links, allowedPeers: [MEDBRIDGE], ask: async () => true });
      globalThis.fetch = gate.fetch as typeof fetch;
      await globalThis.fetch(`${SELF}/links.json`);
      assert.deepEqual(calls, [`${SELF}/links.json`]);
      assert.notEqual(globalThis.fetch, underlying);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("the model router is the visitor's choice, never a partner (spec §4)", () => {
  const OTARI = "https://api.otari.ai";

  test("the router in use gets the key; a router the visitor has not chosen is just another origin", async () => {
    let active = OTARI;
    const calls: string[] = [];
    const gate = createGate({
      selfOrigin: SELF,
      routerOrigin: () => [active],
      links,
      allowedPeers: [MEDBRIDGE],
      ask: async () => true,
      fetch: async (input) => {
        calls.push(String(input));
        return new Response("{}");
      },
    });
    await gate.fetch(`${OTARI}/api/v1/chat/completions`, { method: "POST", headers: { Authorization: "Bearer k" } });
    active = "https://api.openai.com";
    await rejectsWith(gate.fetch(`${OTARI}/api/v1/chat/completions`, { method: "POST", headers: { Authorization: "Bearer k" } }), "UNVERIFIED_ORIGIN");
    assert.deepEqual(calls, [`${OTARI}/api/v1/chat/completions`]);
  });

  test("a partner origin offered as the router is still a partner: no key reaches it", async () => {
    const calls: string[] = [];
    const gate = createGate({
      selfOrigin: SELF,
      routerOrigin: () => [MEDBRIDGE],
      links,
      allowedPeers: [MEDBRIDGE],
      ask: async () => true,
      fetch: async (input) => {
        calls.push(String(input));
        return new Response("{}");
      },
    });
    await rejectsWith(gate.fetch(`${MEDBRIDGE}/v1/chat/completions`, { method: "POST", headers: { Authorization: "Bearer k" } }), "KEY_TO_PEER");
    assert.deepEqual(calls, []);
  });

  test("the look-alike offered as the router is refused unless the visitor chose it", async () => {
    const gate = createGate({ selfOrigin: SELF, routerOrigin: [OTARI], links, allowedPeers: [MEDBRIDGE], ask: async () => true, fetch: async () => new Response("{}") });
    await rejectsWith(gate.fetch(`${ATTACKER}/v1/chat/completions`, { method: "POST", headers: { Authorization: "Bearer k" } }), "UNVERIFIED_ORIGIN");
  });
});
