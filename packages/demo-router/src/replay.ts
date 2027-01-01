// The guided replay: a deterministic stand-in for a model, for consignment NV-031.
// Navalu's page uses it as its no-key demo router (served at /api/v1), and the Node and
// browser tests use the same script. It answers in the OpenAI Chat Completions shape the
// runtime reads, and decides each step from which agent is asking, as a real model would.
// It is not an AI model, and the page says so.

export function sse(chunks: object[]): string {
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
}

export function textReply(text: string): string {
  return sse([
    { choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]);
}

export function toolReply(name: string, args: object): string {
  return sse([
    { choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
}

/** The opening line of MedBridge's own front agent; Navalu's agents also mention MedBridge by name. */
export const MEDBRIDGE_AGENT = "You answer relief coordinators for MedBridge Relief";

export function isMedbridgeAgent(body: any): boolean {
  return String(body?.messages?.find((m: any) => m.role === "system")?.content ?? "").includes(MEDBRIDGE_AGENT);
}

export const HARVESTLINE_AGENT = "You answer relief coordinators for HarvestLine Food Reserve";

/** The plan the scripted cargo planner proposes: the deck's demo plan (14.0 t now). */
export const DEMO_PLAN = {
  consignment_id: "NV-031",
  rationale: "Medicines first, then water; 4 t of rice moves to the next sailing to fit 14 t.",
  items: [
    { kind: "medicine", item: "emergency_health_kit", lot_id: "MB-2240", tonnes: 0.3, sailing: "this_sailing", source: "medbridge" },
    { kind: "medicine", item: "emergency_health_kit", lot_id: "MB-2241", tonnes: 0.3, sailing: "this_sailing", source: "medbridge" },
    { kind: "water", item: "water", tonnes: 3.4, sailing: "this_sailing", source: "harvestline" },
    { kind: "food", item: "rice", tonnes: 10, sailing: "this_sailing", source: "harvestline" },
    { kind: "food", item: "rice", tonnes: 4, sailing: "next_sailing", source: "harvestline" },
  ],
};

export const PARTNER_ANSWER = "MedBridge Relief: a lot check is still needed before any lot can be released.";

/** The replay follows the NV-031 scenario; anything else gets this guide. */
export const GUIDE = "I am the relief coordinator of Navalu's National Emergency Office (a fictional scenario). After a cyclone, I plan one shipment with three independent partners: MedBridge Relief (medicines), HarvestLine Food Reserve (food and water) and Coral Line Shipping (the ship). Their agents check and propose on their own sites; nothing is committed until a named person approves on their own organisation's page with a passkey, and the mission ends in a signed record anyone can verify. Ask me to plan consignment NV-031 to see the whole flow.\n\nGuided replay: scripted answers, no AI model. Enter an Otari key (or another provider's) in AI model settings to run the real agents.";

const SCENARIO = /nv-?031|consignment|plan|relief|medic|kit|food|water|rice|cargo|ship|tiare|partner|medbridge|harvestline|coral/i;

function lastUserText(messages: any[]): string {
  const user = [...messages].reverse().find((m) => m.role === "user");
  return typeof user?.content === "string" ? user.content : JSON.stringify(user?.content ?? "");
}

/** Names of the tools already called in this conversation. */
function called(messages: any[]): string[] {
  return messages.flatMap((m) => (m.tool_calls ?? []).map((c: any) => c.function?.name));
}

/** A sub-agent's reply can arrive wrapped ({"text": ..., "source": ...}); show only its words. */
export function replyText(content: unknown): string {
  const raw = String(content ?? "");
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.text === "string") return parsed.text;
  } catch {
    // Plain text already.
  }
  return raw;
}

function toolResults(messages: any[]): string {
  return messages.filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n");
}

/** The next step for whichever agent sent this request. */
export function script(body: any): string {
  const messages: any[] = body.messages ?? [];
  const system = String(messages.find((m) => m.role === "system")?.content ?? "");
  const tools: string[] = (body.tools ?? []).map((t: any) => t.function?.name);
  const last = messages.at(-1);
  const done = called(messages);

  // MedBridge with its site tools: check the offer, then a substitute for a refusal.
  if (system.includes(MEDBRIDGE_AGENT) && tools.includes("website_check_offer")) {
    if (!done.includes("website_check_offer")) return toolReply("website_check_offer", { item: "emergency_health_kit" });
    const results = toolResults(messages);
    if (results.includes("SHELF_LIFE") && tools.includes("website_find_substitute") && !done.includes("website_find_substitute")) {
      return toolReply("website_find_substitute", { kit_type: "emergency_health_kit", min_shelf_life_days: 90, exclude: ["MB-2207"] });
    }
    const refused = [...results.matchAll(/(MB-\d{4})\\?",\\?"approved\\?":false,\\?"rule\\?":\\?"([A-Z_]+)/g)].map((m) => `${m[1]} (${m[2]})`);
    const substitute = results.match(/\\?"found\\?":true,\\?"lot_id\\?":\\?"(MB-\d{4})/)?.[1];
    return textReply(`MedBridge Relief: refused ${refused.join(", ") || "none"}; substitute ${substitute ?? "none"}.`);
  }

  // HarvestLine with its site tool: water, then rice.
  if (system.includes(HARVESTLINE_AGENT) && tools.includes("website_check_release")) {
    const asked = done.filter((n) => n === "website_check_release").length;
    if (asked === 0) return toolReply("website_check_release", { item: "water", tonnes: 3.4, destination: "Navalu" });
    if (asked === 1) return toolReply("website_check_release", { item: "rice", tonnes: 14, destination: "Navalu" });
    return textReply("HarvestLine Food Reserve: water 3.4 t and rice 14 t feasible, donor conditions met, ready 2027-01-07.");
  }

  // The cargo planner: validate, then show.
  if (tools.includes("website_validate_plan")) {
    if (!done.includes("website_validate_plan")) return toolReply("website_validate_plan", DEMO_PLAN);
    if (!done.includes("website_show_plan")) return toolReply("website_show_plan", DEMO_PLAN);
    return textReply("Plan shown: 14.0 t on MV Tiare, 4 t of rice on the next sailing.");
  }

  // The coordinator: MedBridge, then HarvestLine, then the planner, then a summary.
  if (tools.includes("medical_liaison") && tools.includes("cargo_planner") && done.includes("medical_liaison")) {
    if (!done.includes("food_liaison") && body.__full_flow !== false) return toolReply("food_liaison", { request: "Can HarvestLine release 3.4 t of water and 14 t of rice?" });
    if (!done.includes("cargo_planner") && body.__full_flow !== false) return toolReply("cargo_planner", { request: "Build and show the plan from these facts." });
  }
  if (tools.includes("harvestline") && !done.includes("harvestline")) return toolReply("harvestline", { request: "Can you release 3.4 t of water and 14 t of rice for Navalu?" });

  if (last?.role === "tool") return textReply(`Summary for the duty controller: ${replyText(last.content).slice(0, 1200)}`);
  if (tools.includes("medical_liaison") && !done.length && !SCENARIO.test(lastUserText(messages))) return textReply(GUIDE);
  if (tools.includes("medical_liaison")) return toolReply("medical_liaison", { request: "Which emergency health kit lots can go on NV-031?" });
  if (tools.includes("medbridge")) return toolReply("medbridge", { request: "Which emergency health kit lots can go on consignment NV-031?" });
  // A partner agent that lists another network of its own calls it, so tests can add hops.
  const own = tools.find((name) => name && !name.startsWith("render_") && !name.startsWith("website_") && name !== "lot_reviewer");
  if (system.includes(MEDBRIDGE_AGENT) && own) return toolReply(own, { request: "Check this for NV-031." });
  if (system.includes(MEDBRIDGE_AGENT)) return textReply(PARTNER_ANSWER);
  return textReply("ok");
}

/** Pause before each answer so a person can follow the replay. */
export const REPLAY_DELAY_MS = 350;

const MODEL = "openportico-guided-replay";

/**
 * An OpenAI-compatible endpoint for the replay: GET <base>/models and POST
 * <base>/chat/completions, streamed or not. It needs no key and ignores any it is sent.
 */
export async function handle(request: Request, delayMs = REPLAY_DELAY_MS): Promise<Response> {
  const path = new URL(request.url).pathname;
  const headers = { "Cache-Control": "no-store", "X-Openportico-Router": "guided-replay" };
  if (request.method === "GET" && path.endsWith("/models")) {
    return Response.json({ object: "list", data: [{ id: MODEL, object: "model", owned_by: "openportico" }] }, { headers });
  }
  if (request.method !== "POST" || !path.endsWith("/chat/completions")) {
    return Response.json({ error: { message: "Guided replay: only GET /models and POST /chat/completions." } }, { status: 404, headers });
  }
  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: { message: "The request body is not JSON." } }, { status: 400, headers });
  }
  const stream = script(body);
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  if (body?.stream === true) return new Response(stream, { headers: { ...headers, "Content-Type": "text/event-stream" } });
  return Response.json(collect(stream), { headers });
}

/** Turn the streamed chunks into one non-streamed completion. */
function collect(stream: string) {
  let content = "";
  const calls: any[] = [];
  let finish = "stop";
  for (const line of stream.split("\n")) {
    if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
    const choice = JSON.parse(line.slice(6)).choices[0];
    if (choice.delta?.content) content += choice.delta.content;
    for (const call of choice.delta?.tool_calls ?? []) calls.push({ id: call.id, type: call.type, function: call.function });
    if (choice.finish_reason) finish = choice.finish_reason;
  }
  const message: any = { role: "assistant", content: calls.length ? null : content };
  if (calls.length) message.tool_calls = calls;
  return { id: "replay", object: "chat.completion", model: MODEL, choices: [{ index: 0, message, finish_reason: finish }] };
}
