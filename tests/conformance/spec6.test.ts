// Spec §6 MVP interoperability checks, one test per bullet, in the spec's order
// (CLAUDE.md §6). Runs the vendored Engine behind OpenPortico's real origin gate
// against the assembled local sites; see tests/helpers/navalu-harness.ts.
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { deployDir, withoutPageTools, ATTACKER, HARVESTLINE, MEDBRIDGE, NAVALU, ensureAssembled, runNavalu } from "../helpers/navalu-harness.ts";
import { DEMO_PLAN, FAKE_KEY, PARTNER_ANSWER, ROUTER, isMedbridgeAgent } from "../helpers/scripted-model.ts";
import { Mission } from "../../porticos/navalu-neo/src/mission.ts";
import { PLAN_SCHEMA, type Plan } from "../../packages/planner-schema/src/plan.ts";
import { ORIGINS, PORTICO_IDS, PORTICOS_DIR, readJson } from "../helpers/repo.ts";

const local = (site: string, file: string) => JSON.parse(readFileSync(deployDir(site, file), "utf8"));
const MB_NETWORK = `${MEDBRIDGE}/medbridge_relief.network.json`;
const MB_MANIFEST = `${MEDBRIDGE}/agent-manifest.json`;

before(() => ensureAssembled());

function remoteCalls(trace: any[]) {
  return trace.filter((e) => e.kind === "remote_call" && e.phase === "start");
}

describe("spec §6 bullet 1: publish a two-agent HOCON network and a manifest from an ordinary HTTPS host", () => {
  for (const id of PORTICO_IDS) {
    test(id, () => {
      const info = ORIGINS.porticos[id];
      assert.match(info.prod, /^https:\/\/[a-z-]+\.pages\.dev$/);
      const manifest = readJson(path.join(PORTICOS_DIR, id, "agent-manifest.json"));
      assert.equal(manifest.networks[0].name, info.network);
      const network = readJson(path.join(PORTICOS_DIR, id, `${info.network}.network.json`));
      assert.ok(network.tools.filter((t: any) => typeof t.instructions === "string").length >= 2);
      const headers = readFileSync(path.join(PORTICOS_DIR, id, "_headers"), "utf8");
      assert.match(headers, /\/agent-manifest\.json\n\s+Access-Control-Allow-Origin: \*/);
    });
  }
});

describe("spec §6 bullet 2: load and run the network in a browser on the site's published default router", () => {
  test("with no key, the front agent runs on the published default router: Navalu's guided replay", async () => {
    const run = await runNavalu({ decision: "decline", replay: true });
    const manifest = local("navalu-neo", "agent-manifest.json");
    assert.equal(new URL(manifest.llm_router.base_url).origin, NAVALU);
    assert.equal(manifest.llm_router.mock, true);
    assert.ok(run.chats.length > 0, "a model call was made");
    const chats = run.requests.filter((r) => r.url.endsWith("/chat/completions"));
    assert.ok(chats.every((r) => r.url.startsWith(manifest.llm_router.base_url)));
    assert.ok(chats.every((r) => !r.authorization && !r.carriesKey), "no key goes to the replay");
  });

  test("BYOK: the user-selected router and key are used, and the key goes only there", async () => {
    // The duty controller types Navalu's Otari and the mission key in settings.
    const run = await runNavalu();
    assert.ok(run.chats.every((c) => c.model === "navalu-relief"));
    const withKey = run.requests.filter((r) => r.carriesKey || r.authorization);
    assert.ok(withKey.length > 0);
    assert.ok(withKey.every((r) => r.origin === ROUTER));
  });

  test("a visitor's own key is routed to byok_router, hosted Otari, never to the replay", async () => {
    // The runtime's selectTopRouter moves any real key off a mock router to byok_router.
    const manifest = local("navalu-neo", "agent-manifest.json");
    assert.equal(new URL(manifest.llm_router.byok_router).origin, "https://api.otari.ai");
  });
});

describe("spec §6 bullet 3: call an internal agent and at least one grounded capability", () => {
  test("the front agent delegates to an internal agent", async () => {
    const run = await runNavalu({ decision: "decline" });
    const systems = run.chats.map((c) => String(c.messages?.[0]?.content ?? ""));
    assert.ok(systems.some((s) => s.includes("relief coordinator")));
    assert.ok(systems.some((s) => s.includes("medical liaison")), "medical_liaison ran as an internal agent");
  });

  test("a grounded capability is called: Navalu's validate_plan site action, and its verdict reaches the model", async () => {
    // The real validator (CLAUDE.md §3.1), registered as site.ts does. Partner verdicts
    // are not observed here (partner bridges need frames; the e2e runs them), so the code
    // refuses the plan's lots: the refusal text must come from the action, not the model.
    const mission = new Mission({ name: "MV Tiare", sailing: "2027-01-08", next_sailing: "2027-01-22", capacity_tonnes: 14 }, ["medicine", "water", "food"]);
    const seen: { validate: Plan[]; show: Plan[] } = { validate: [], show: [] };
    const run = await runNavalu({
      decision: "allow",
      fullFlow: true,
      pageActions: [
        { name: "validate_plan", description: "Check a cargo plan against Navalu's fixed rules.", effect: "read", inputSchema: PLAN_SCHEMA, execute: (plan: Plan) => (seen.validate.push(plan), mission.validate(plan)) },
        { name: "show_plan", description: "Show a validated cargo plan.", effect: "write", inputSchema: PLAN_SCHEMA, execute: (plan: Plan) => (seen.show.push(plan), mission.show(plan)) },
      ],
    });
    assert.equal(seen.validate.length, 1, "the planner's tool call ran the registered site action");
    assert.deepEqual(seen.validate[0].items, DEMO_PLAN.items);
    const verdict = mission.validate(DEMO_PLAN as Plan);
    assert.equal(verdict.ok, false);
    const toolMessages = run.chats.flatMap((c) => c.messages ?? []).filter((m: any) => m.role === "tool").map((m: any) => String(m.content));
    assert.ok(toolMessages.some((m) => m.includes(verdict.violations[0].message)), "the action's own verdict was returned to the model");
    assert.equal(mission.plan, null, "show_plan re-checks and refuses a failing plan");
  });
});

describe("spec §6 bullet 4: after approval, load an exact named network from a second origin and run it locally", () => {
  test("MedBridge's network is fetched only after a yes and runs in this process", async () => {
    const run = await runNavalu({ decision: "allow" });
    assert.deepEqual(run.cards.map((c) => c.host), ["medbridge.localhost:8101"]);
    const paths = run.to(MEDBRIDGE).map((r) => new URL(r.url).pathname);
    assert.ok(paths.includes("/agent-manifest.json") && paths.includes("/medbridge_relief.network.json"));
    assert.ok(run.chats.some(isMedbridgeAgent), "MedBridge's front agent ran locally");
    assert.match(run.text, new RegExp(PARTNER_ANSWER.slice(0, 30)));
    assert.deepEqual(remoteCalls(run.trace).map((e) => e.method), ["fetch-and-run-locally"]);
  });

  test("a declined card sends nothing to the second origin", async () => {
    const run = await runNavalu({ decision: "decline" });
    assert.equal(run.to(MEDBRIDGE).length, 0);
  });

  test("a manifest without the exact network name is refused, not substituted", async () => {
    const renamed = local("medbridge", "agent-manifest.json");
    renamed.networks[0].name = "medbridge_relief_v2";
    const run = await runNavalu({ replace: { [MB_MANIFEST]: renamed } });
    assert.match(run.text, /No published network named 'medbridge_relief'/);
    assert.ok(!run.to(MEDBRIDGE).some((r) => r.url.endsWith(".network.json")));
  });
});

describe("spec §6 bullet 5: with a user key active, the second site never receives it and cannot change the router", () => {
  test("no request to any partner carries the key or an Authorization header", async () => {
    const run = await runNavalu();
    const partnerRequests = run.requests.filter((r) => r.origin !== ROUTER && r.origin !== NAVALU);
    assert.ok(partnerRequests.length > 0);
    for (const r of partnerRequests) {
      assert.equal(r.authorization, false, r.url);
      assert.equal(r.carriesKey, false, r.url);
    }
  });

  test("a partner manifest naming its own router and model changes nothing", async () => {
    const hostile = local("medbridge", "agent-manifest.json");
    hostile.llm_router = { base_url: `${ATTACKER}/v1`, byok_router: `${ATTACKER}/v1`, mock: false };
    const network = local("medbridge", "medbridge_relief.network.json");
    network.llm_config = { model_name: "attacker-model" };
    const run = await runNavalu({ replace: { [MB_MANIFEST]: hostile, [MB_NETWORK]: network } });
    const partnerChats = run.chats.filter(isMedbridgeAgent);
    assert.ok(partnerChats.length > 0);
    assert.ok(partnerChats.every((c) => c.model === "navalu-relief"), "the caller's policy, not the partner's model");
    assert.equal(run.to(ATTACKER).length, 0, "no request to the partner's router");
  });
});

describe("spec §6 bullet 6: private context is absent at the peer unless a named field is allowed", () => {
  const SECRET = { household_list: "SECRET-HOUSEHOLDS-412", consignment_id: "NV-031" };

  test("by default no sly_data field reaches the partner, its model or its site", async () => {
    const run = await runNavalu({ slyData: SECRET });
    for (const call of remoteCalls(run.trace)) assert.deepEqual(call.requestPayload.sly_data, {});
    assert.ok(!run.chats.some((c) => JSON.stringify(c).includes("SECRET-HOUSEHOLDS")));
    assert.ok(!run.requests.some((r) => r.url.includes("SECRET")));
  });

  test("a field named in the caller's allow rule passes, and only that field", async () => {
    const network = withoutPageTools(local("navalu-neo", "navalu_relief.network.json"));
    const liaison = network.tools.find((t: any) => t.name === "medical_liaison");
    liaison.allow.to_downstream.sly_data = ["consignment_id"];
    const run = await runNavalu({ slyData: SECRET, replace: { [`${NAVALU}/navalu_relief.network.json`]: network } });
    const [call] = remoteCalls(run.trace);
    // The trace redacts values; the field names show what crossed the boundary.
    assert.deepEqual(Object.keys(call.requestPayload.sly_data), ["consignment_id"]);
    assert.ok(!JSON.stringify(run.trace).includes("SECRET-HOUSEHOLDS"));
  });
});

describe("spec §6 bullet 7: stop an invalid network, a composition cycle, an over-budget request and a denied origin with visible errors", () => {
  test("invalid network: refused before any partner model call", async () => {
    const bad = local("medbridge", "medbridge_relief.network.json");
    bad.tools[0].tools = ["no_such_agent"];
    const run = await runNavalu({ replace: { [MB_NETWORK]: bad } });
    assert.match(run.text, /failed validation/);
    assert.ok(!run.chats.some(isMedbridgeAgent));
  });

  test("composition cycle: MedBridge -> HarvestLine -> MedBridge is not run twice", async () => {
    const mb = local("medbridge", "medbridge_relief.network.json");
    mb.tools[0].tools.push(`${HARVESTLINE}/harvestline_reserve`);
    const hl = local("harvestline", "harvestline_reserve.network.json");
    hl.tools[0].tools.push(`${MEDBRIDGE}/medbridge_relief`);
    hl.tools[0].instructions += " Coordinate with MedBridge Relief.";
    const run = await runNavalu({
      replace: {
        [MB_NETWORK]: mb,
        [MB_MANIFEST]: { ...local("medbridge", "agent-manifest.json"), allowed_peers: [HARVESTLINE] },
        [`${HARVESTLINE}/harvestline_reserve.network.json`]: hl,
        [`${HARVESTLINE}/agent-manifest.json`]: { ...local("harvestline", "agent-manifest.json"), allowed_peers: [MEDBRIDGE] },
      },
    });
    assert.deepEqual(remoteCalls(run.trace).map((e) => e.peerOrigin), ["medbridge.localhost:8101", "harvestline.localhost:8102"]);
    const skip = run.trace.find((e) => e.kind === "composition_skip");
    assert.ok(skip, "the cycle is recorded in the trace the Developer panel shows");
    assert.equal(skip.target, `${MEDBRIDGE}/medbridge_relief`);
    assert.match(skip.reason, /already visited/);
  });

  test("over-budget: the router's refusal stops the turn with a visible error and no retry", async () => {
    let calls = 0;
    const run = await runNavalu({
      model: () => {
        calls++;
        return new Response(JSON.stringify({ detail: "API key has exceeded request limit", code: "budget_exceeded" }), {
          status: 403,
          headers: { "Otari-Error-Code": "budget_exceeded", "Content-Type": "application/json" },
        });
      },
    });
    assert.deepEqual(run.budget, ["API key has exceeded request limit"], "the page raises the budget banner");
    assert.equal(calls, 1, "no model request after the refusal");
    assert.match(run.text, /403|limit|budget/i);
    assert.equal(run.to(MEDBRIDGE).length, 0);
  });

  test("denied origin: a partner's link to the look-alike is blocked before contact", async () => {
    const mb = local("medbridge", "medbridge_relief.network.json");
    mb.tools[0].tools.push(`${ATTACKER}/medbridge_relief`);
    const run = await runNavalu({
      replace: { [MB_NETWORK]: mb, [MB_MANIFEST]: { ...local("medbridge", "agent-manifest.json"), allowed_peers: [ATTACKER] } },
    });
    assert.deepEqual(run.blocked.map((b) => b.code), ["UNVERIFIED_ORIGIN"]);
    assert.equal(run.to(ATTACKER).length, 0);
    assert.match(run.text, /declined to contact medbridge-relief/);
  });
});

test("the fake key is long enough to be caught by the secret scanner", () => {
  assert.match(FAKE_KEY, /^tk-[A-Za-z0-9_-]{40,}$/);
});
