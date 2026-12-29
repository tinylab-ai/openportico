// Test 4: the mission budget stops the negotiation with a visible error and no retry
// (CLAUDE.md §2 "Mission spending cap", §6 "Budget"; spec §6 bullet 7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { GateError, createGate } from "../../packages/runtime/src/gate.ts";
import { parseLinks } from "../../packages/runtime/src/links.ts";

const SELF = "https://op-navalu-neo.pages.dev";
const ROUTER = "http://127.0.0.1:8042";
const links = parseLinks({ version: 1, networks: { navalu_relief: { medbridge: "https://op-medbridge.pages.dev/medbridge_relief" } } });

function refusal(): Response {
  return new Response(JSON.stringify({ detail: "API key has exceeded request limit", code: "budget_exceeded" }), {
    status: 403,
    headers: { "Otari-Error-Code": "budget_exceeded", "Content-Type": "application/json" },
  });
}

function setup(respond: () => Response) {
  let calls = 0;
  const exhausted: string[] = [];
  const gate = createGate({
    selfOrigin: SELF,
    routerOrigin: ROUTER,
    links,
    allowedPeers: ["https://op-medbridge.pages.dev"],
    ask: async () => true,
    onBudgetExceeded: (detail) => exhausted.push(detail),
    fetch: async () => {
      calls++;
      return respond();
    },
  });
  return { gate, exhausted, calls: () => calls };
}

const CHAT = `${ROUTER}/api/v1/chat/completions`;

test("a budget refusal from the router raises the mission-budget alarm once", async () => {
  const { gate, exhausted } = setup(refusal);
  const res = await gate.fetch(CHAT, { method: "POST" });
  assert.equal(res.status, 403, "the runtime still sees the refusal and reports it as an error");
  assert.deepEqual(exhausted, ["API key has exceeded request limit"]);
});

test("after a budget refusal, no further model request leaves the page", async () => {
  const { gate, calls } = setup(refusal);
  await gate.fetch(CHAT, { method: "POST" });
  await assert.rejects(gate.fetch(CHAT, { method: "POST" }), (error: unknown) => {
    assert.ok(error instanceof GateError);
    assert.equal(error.code, "BUDGET_EXCEEDED");
    return true;
  });
  assert.equal(calls(), 1, "the gate must not retry or let the runtime retry");
});

test("the header alone is enough when the body is not JSON", async () => {
  const { gate, exhausted } = setup(() => new Response("forbidden", { status: 403, headers: { "Otari-Error-Code": "budget_exceeded" } }));
  await gate.fetch(CHAT, { method: "POST" });
  assert.equal(exhausted.length, 1);
});

test("other router errors do not trip the budget alarm", async () => {
  for (const response of [
    () => new Response("{}", { status: 403, headers: { "Otari-Error-Code": "model_not_allowed" } }),
    () => new Response("{}", { status: 401 }),
    () => new Response("{}", { status: 429 }),
    () => new Response("{}", { status: 200 }),
  ]) {
    const { gate, exhausted, calls } = setup(response);
    await gate.fetch(CHAT, { method: "POST" });
    await gate.fetch(CHAT, { method: "POST" });
    assert.equal(exhausted.length, 0);
    assert.equal(calls(), 2);
  }
});

test("a budget code from a partner origin is ignored; only Navalu's router counts", async () => {
  const { gate, exhausted } = setup(refusal);
  await gate.fetch("https://op-medbridge.pages.dev/agent-manifest.json");
  assert.equal(exhausted.length, 0);
});
