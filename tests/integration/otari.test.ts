// Test 8: Navalu's Otari gateway in front of llamafile (CLAUDE.md §2, §9, §12).
// Needs the stack running: docker compose -f infra/otari/docker-compose.yml up -d
// Keys come from infra/otari/key.env and are never printed.
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../helpers/repo.ts";

const BASE = "http://127.0.0.1:8042/api/v1";
const NAVALU = "http://navalu.localhost:8100";
const LOOKALIKE = "https://op-medbridge-relief.pages.dev";
const MODEL = "navalu-relief";

function loadKeys(): Record<string, string> {
  const file = path.join(ROOT, "infra/otari/key.env");
  if (!existsSync(file)) return {};
  return Object.fromEntries(
    readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]),
  );
}

const keys = loadKeys();
let reachable = false;

before(async () => {
  try {
    reachable = (await fetch(`${BASE}/models`, { headers: { Authorization: `Bearer ${keys.NAVALU_MISSION_KEY}` } })).ok;
  } catch {
    reachable = false;
  }
});

function chat(key: string, body: Record<string, unknown>, origin = NAVALU) {
  return fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ model: MODEL, ...body }),
  });
}

const TOOL = {
  type: "function",
  function: {
    name: "medical_liaison",
    description: "Asks MedBridge Relief which medical supplies can go on this sailing.",
    parameters: { type: "object", properties: { request: { type: "string" } }, required: ["request"] },
  },
};

const TOOL_MESSAGES = [
  { role: "system", content: "You are the relief coordinator. For medicines, call medical_liaison." },
  { role: "user", content: "Which emergency health kits can go on consignment NV-031?" },
];

describe("Otari gateway", { timeout: 600_000 }, () => {
  test("the stack is running and key.env exists", (t) => {
    if (!keys.NAVALU_MISSION_KEY) return t.skip("no infra/otari/key.env; run infra/otari/make-keys.sh");
    assert.ok(reachable, "Otari is not answering on 127.0.0.1:8042; start the compose stack");
  });

  test("the model list offers the navalu-relief policy", async (t) => {
    if (!reachable) return t.skip("stack not running");
    const res = await fetch(`${BASE}/models`, { headers: { Authorization: `Bearer ${keys.NAVALU_MISSION_KEY}` } });
    const ids = (await res.json()).data.map((m: { id: string }) => m.id);
    assert.ok(ids.includes(MODEL), `models: ${ids.join(", ")}`);
  });

  test("a tool call round-trips through Otari to llamafile", async (t) => {
    if (!reachable) return t.skip("stack not running");
    const res = await chat(keys.NAVALU_MISSION_KEY, { messages: TOOL_MESSAGES, tools: [TOOL], max_tokens: 1500 });
    assert.equal(res.status, 200);
    const choice = (await res.json()).choices[0];
    assert.equal(choice.finish_reason, "tool_calls");
    const call = choice.message.tool_calls[0];
    assert.equal(call.function.name, "medical_liaison");
    assert.equal(typeof JSON.parse(call.function.arguments).request, "string");
  });

  test("a streamed tool call arrives whole", async (t) => {
    if (!reachable) return t.skip("stack not running");
    const res = await chat(keys.NAVALU_MISSION_KEY, { messages: TOOL_MESSAGES, tools: [TOOL], max_tokens: 1500, stream: true });
    assert.equal(res.status, 200);
    let name = "";
    let args = "";
    let finish = "";
    for (const line of (await res.text()).split("\n")) {
      if (!line.startsWith("data: {")) continue;
      for (const choice of JSON.parse(line.slice(6)).choices ?? []) {
        for (const tc of choice.delta?.tool_calls ?? []) {
          name += tc.function?.name ?? "";
          args += tc.function?.arguments ?? "";
        }
        finish = choice.finish_reason ?? finish;
      }
    }
    assert.equal(finish, "tool_calls");
    assert.equal(name, "medical_liaison");
    assert.equal(typeof JSON.parse(args).request, "string");
  });

  test("browser preflight passes from Navalu and fails from the look-alike", async (t) => {
    if (!reachable) return t.skip("stack not running");
    const preflight = (origin: string) =>
      fetch(`${BASE}/chat/completions`, {
        method: "OPTIONS",
        headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type" },
      });
    const ok = await preflight(NAVALU);
    assert.equal(ok.headers.get("access-control-allow-origin"), NAVALU);
    const bad = await preflight(LOOKALIKE);
    assert.equal(bad.headers.get("access-control-allow-origin"), null);
  });

  test("the request-limited key stops with a 403 the page can read", async (t) => {
    if (!reachable || !keys.OTARI_BUDGET_TEST_KEY) return t.skip("stack not running or no OTARI_BUDGET_TEST_KEY");
    // The test cap allows 2 requests a minute, so a refusal comes by the third.
    let refused: Response | undefined;
    for (let i = 0; i < 3 && !refused; i++) {
      const res = await chat(keys.OTARI_BUDGET_TEST_KEY, { messages: [{ role: "user", content: "Reply: ok" }], max_tokens: 400 });
      if (res.status === 403) refused = res;
      else await res.arrayBuffer();
    }
    assert.ok(refused, "the cap never tripped");
    assert.equal(refused.headers.get("otari-error-code"), "budget_exceeded");
    assert.equal(refused.headers.get("access-control-allow-origin"), NAVALU);
    assert.match(refused.headers.get("access-control-expose-headers") ?? "", /Otari-Error-Code/i);
    assert.equal((await refused.json()).code, "budget_exceeded");
  });
});
