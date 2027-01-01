// The guided replay router: Navalu's no-key demo mode at /api/v1 (packages/demo-router).
// It must answer the runtime's OpenAI-compatible requests without a key, follow the
// NV-031 script, and say plainly that it is not an AI model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GUIDE, handle, replyText } from "../../packages/demo-router/src/replay.ts";

const BASE = "https://op-navalu-neo.pages.dev/api/v1";

function chat(messages: any[], tools: string[], stream = true) {
  return new Request(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "navalu-relief", stream, messages, tools: tools.map((name) => ({ type: "function", function: { name, parameters: {} } })) }),
  });
}

const COORDINATOR = ["medical_liaison", "food_liaison", "cargo_planner"];

test("lists one model and needs no key", async () => {
  const response = await handle(new Request(`${BASE}/models`), 0);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-openportico-router"), "guided-replay");
  assert.equal((await response.json()).data[0].id, "openportico-guided-replay");
});

test("a scenario request starts the flow: the coordinator asks its medical liaison", async () => {
  const response = await handle(chat([{ role: "system", content: "coordinator" }, { role: "user", content: "Plan consignment NV-031." }], COORDINATOR), 0);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const text = await response.text();
  assert.match(text, /"name":"medical_liaison"/);
  assert.match(text, /data: \[DONE\]/);
});

test("anything off the scenario gets the guide, which says it is not an AI model", async () => {
  const response = await handle(chat([{ role: "system", content: "coordinator" }, { role: "user", content: "Hello. Please reply in one short sentence." }], COORDINATOR, false), 0);
  const body = await response.json();
  assert.equal(body.choices[0].message.content, GUIDE);
  assert.match(GUIDE, /no AI model/);
  assert.match(GUIDE, /Otari/);
});

test("non-streamed requests get one completion with the tool call", async () => {
  const body = await (await handle(chat([{ role: "user", content: "Plan NV-031" }], COORDINATOR, false), 0)).json();
  assert.equal(body.choices[0].finish_reason, "tool_calls");
  assert.equal(body.choices[0].message.tool_calls[0].function.name, "medical_liaison");
});

test("bad requests get clear errors", async () => {
  assert.equal((await handle(new Request(`${BASE}/chat/completions`, { method: "POST", body: "{" }), 0)).status, 400);
  assert.equal((await handle(new Request(`${BASE}/embeddings`, { method: "POST", body: "{}" }), 0)).status, 404);
});

test("the coordinator's summary shows a sub-agent's words, not its JSON envelope", () => {
  const wrapped = JSON.stringify({ cruse: 1, text: "Plan shown: 14.0 t on MV Tiare.", presentation: null, source: { agent: "cargo_planner" } });
  assert.equal(replyText(wrapped), "Plan shown: 14.0 t on MV Tiare.");
  assert.equal(replyText("Plain words."), "Plain words.");
  assert.equal(replyText('{"other":1}'), '{"other":1}');
});
