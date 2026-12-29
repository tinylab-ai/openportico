// Site-action rules and plan validators, with the boundary cases CLAUDE.md §6 names.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { checkLot, checkRelease, findSubstitute, quoteSpace } from "../../packages/site-actions/src/rules.ts";
import { validatePlan, type Context, type Plan } from "../../packages/planner-schema/src/plan.ts";
import { ROOT, readJson } from "../helpers/repo.ts";

const S = readJson(path.join(ROOT, "fixtures/scenario.json"));
const EML: string[] = S.navalu_essential_medicines;

describe("MedBridge lot rules", () => {
  test("the scenario lots: 2207 SHELF_LIFE, 2213 NOT_ON_EML, 2240 approved", () => {
    assert.equal(checkLot(S.medbridge, EML, "MB-2207").rule, "SHELF_LIFE");
    assert.match(checkLot(S.medbridge, EML, "MB-2207").reason, /41 days/);
    assert.equal(checkLot(S.medbridge, EML, "MB-2213").rule, "NOT_ON_EML");
    assert.equal(checkLot(S.medbridge, EML, "MB-2240").approved, true);
    assert.equal(checkLot(S.medbridge, EML, "MB-9999").rule, "UNKNOWN_LOT");
  });

  test("shelf life boundary: 89 refused, 90 and 91 approved", () => {
    for (const [days, ok] of [[89, false], [90, true], [91, true]] as const) {
      const data = { ...S.medbridge, lots: [{ lot_id: "X", item: "emergency_health_kit", kind: "medicine", qty: 1, tonnes: 0.1, shelf_life_days: days }] };
      assert.equal(checkLot(data, EML, "X").approved, ok, `${days} days`);
    }
  });

  test("find_substitute proposes MB-2241 for MB-2207 and never returns stock levels", () => {
    const sub = findSubstitute(S.medbridge, EML, "emergency_health_kit", 90, ["MB-2207", "MB-2240"]);
    assert.deepEqual(sub, { found: true, lot_id: "MB-2241", qty: 3, tonnes: 0.3, shelf_life_ok: true });
    assert.equal(findSubstitute(S.medbridge, EML, "emergency_health_kit", 90, ["MB-2240", "MB-2241"]).found, false);
  });
});

describe("HarvestLine release predicates", () => {
  test("rice and water for Navalu meet the donor conditions; stock levels never leave", () => {
    const rice = checkRelease(S.harvestline, "rice", 10, "Navalu");
    assert.equal(rice.feasible, true);
    assert.equal(rice.donor_conditions_met, true);
    assert.ok(!("stock_tonnes" in rice) && !JSON.stringify(rice).includes("22"));
  });

  test("an item outside the grant fails the donor condition", () => {
    const flour = checkRelease(S.harvestline, "flour", 1, "Navalu");
    assert.equal(flour.donor_conditions_met, false);
    assert.equal(flour.feasible, false);
  });
});

describe("Coral Line space", () => {
  test("capacity boundary: 14.0 t fits, 14.1 t does not", () => {
    assert.equal(quoteSpace(S.ship, 14.0).fits, true);
    assert.equal(quoteSpace(S.ship, 14.1).fits, false);
  });
});

// The owners' verdicts, as MedBridge and HarvestLine would return them in a session.
const ctx: Context = {
  ship: S.ship,
  priorityOrder: S.priority_order,
  lotVerdict: (lotId) => checkLot(S.medbridge, EML, lotId),
  releaseVerdict: (item) => checkRelease(S.harvestline, item, 1, "Navalu"),
};

const GOOD: Plan = {
  consignment_id: "NV-031",
  rationale: "Medicines first, then water; 4 t of rice waits for the next sailing.",
  items: [
    { kind: "medicine", item: "emergency_health_kit", lot_id: "MB-2240", tonnes: 0.3, sailing: "this_sailing", source: "medbridge" },
    { kind: "medicine", item: "emergency_health_kit", lot_id: "MB-2241", tonnes: 0.3, sailing: "this_sailing", source: "medbridge" },
    { kind: "water", item: "water", tonnes: 3.4, sailing: "this_sailing", source: "harvestline" },
    { kind: "food", item: "rice", tonnes: 10, sailing: "this_sailing", source: "harvestline" },
    { kind: "food", item: "rice", tonnes: 4, sailing: "next_sailing", source: "harvestline" },
  ],
};

describe("plan validators", () => {
  test("the demo plan passes: 14.0 t this sailing, medicines first, 4 t of food next", () => {
    const v = validatePlan(GOOD, ctx);
    assert.deepEqual(v.violations, []);
    assert.equal(v.this_sailing_tonnes, 14);
  });

  test("14.1 t this sailing fails CAPACITY", () => {
    const plan = structuredClone(GOOD);
    plan.items[3].tonnes = 10.1;
    assert.deepEqual(validatePlan(plan, ctx).violations.map((x) => x.rule), ["CAPACITY"]);
  });

  test("all 14 t of rice now fails CAPACITY", () => {
    const plan = structuredClone(GOOD);
    plan.items = plan.items.slice(0, 4);
    plan.items[3].tonnes = 14;
    assert.ok(validatePlan(plan, ctx).violations.some((x) => x.rule === "CAPACITY"));
  });

  test("food now while water waits fails PRIORITY", () => {
    const plan = structuredClone(GOOD);
    plan.items[2].sailing = "next_sailing";
    assert.ok(validatePlan(plan, ctx).violations.some((x) => x.rule === "PRIORITY"));
  });

  test("MB-2207 in the plan fails LOT_RULE with SHELF_LIFE", () => {
    const plan = structuredClone(GOOD);
    plan.items[1].lot_id = "MB-2207";
    const v = validatePlan(plan, ctx).violations;
    assert.equal(v[0].rule, "LOT_RULE");
    assert.match(v[0].message, /MB-2207 SHELF_LIFE/);
  });

  test("a lot MedBridge never ruled on fails closed", () => {
    const plan = structuredClone(GOOD);
    const silent: Context = { ...ctx, lotVerdict: () => undefined };
    assert.match(validatePlan(plan, silent).violations[0].message, /has not approved MB-2240/);
  });

  test("an item outside the donor grant fails DONOR_CONDITION", () => {
    const plan = structuredClone(GOOD);
    plan.items[3].item = "flour";
    assert.ok(validatePlan(plan, ctx).violations.some((x) => x.rule === "DONOR_CONDITION"));
  });
});

// Found on the real model (storyboard run, 2026-12-28): health kits labelled "water", and
// water sourced from MedBridge with no lot, put "lot undefined" on MedBridge's approval page.
describe("plan validators: each item agrees with itself, and quantities match the owner", () => {
  const confirmed: Context = {
    ...ctx,
    releaseVerdict: (item) => checkRelease(S.harvestline, item, item === "water" ? 3.4 : 14, "Navalu"),
    confirmedItems: () => ["water", "rice"],
  };
  const rules = (plan: Plan, c = confirmed) => validatePlan(plan, c).violations.map((v) => v.rule);

  test("the demo plan passes when HarvestLine confirmed 3.4 t of water and 14 t of rice", () => {
    assert.deepEqual(validatePlan(GOOD, confirmed).violations, []);
  });

  test("the plan the real model produced is refused, with a reason it can fix", () => {
    const plan = structuredClone(GOOD);
    plan.items[0].item = "water";
    plan.items[1].item = "water";
    plan.items[2].source = "medbridge";
    plan.items.pop();
    const v = validatePlan(plan, confirmed).violations;
    assert.ok(v.some((x) => x.rule === "SHAPE" && /MB-2240.*set item to emergency_health_kit/.test(x.message)));
    assert.ok(v.some((x) => x.rule === "SHAPE" && /set item to water and source to harvestline, and delete the lot_id field/.test(x.message)));
    assert.ok(v.some((x) => /confirmed 14 t of rice; the plan has 10 t\. Add the other 4 t, on next_sailing/.test(x.message)));
  });

  test("medicine without a health kit, water or food with a lot, and food from MedBridge are refused", () => {
    const kit = structuredClone(GOOD); kit.items[0].item = "rice";
    const wet = structuredClone(GOOD); wet.items[2].lot_id = "MB-2240";
    const food = structuredClone(GOOD); food.items[3].source = "medbridge";
    const blank = structuredClone(GOOD); blank.items[3].lot_id = "";
    for (const plan of [kit, wet, food, blank]) assert.ok(rules(plan).includes("SHAPE"));
  });

  test("planning more than the owner confirmed is refused", () => {
    const plan = structuredClone(GOOD);
    plan.items[4].tonnes = 5;
    assert.ok(validatePlan(plan, confirmed).violations.some((x) => /more than the 14 t HarvestLine confirmed/.test(x.message)));
  });

  test("a plan that drops the next sailing's rice is refused: every confirmed tonne is planned", () => {
    const plan = structuredClone(GOOD);
    plan.items.pop();
    assert.deepEqual(rules(plan), ["SHAPE"]);
  });
});

// Also from the real model: rice split 9.7 + 4.3 t (space left empty while food waits) or
// lot weights changed, so the plan on camera no longer said "4 t of food next sailing".
describe("plan validators: fill the ship before deferring, and use the owner's weights", () => {
  const confirmed: Context = {
    ...ctx,
    releaseVerdict: (item) => checkRelease(S.harvestline, item, item === "water" ? 3.4 : 14, "Navalu"),
    confirmedItems: () => ["water", "rice"],
  };

  test("leaving 0.3 t free while 4.3 t of rice waits is refused, with the amount to move", () => {
    const plan = structuredClone(GOOD);
    plan.items[3].tonnes = 9.7;
    plan.items[4].tonnes = 4.3;
    const v = validatePlan(plan, confirmed).violations;
    assert.ok(v.some((x) => x.rule === "CAPACITY" && /0\.3 t free while rice waits.*Move 0\.3 t from next_sailing to this_sailing/.test(x.message)));
  });

  test("an under-full ship with nothing waiting is fine", () => {
    const plan = structuredClone(GOOD);
    plan.items.pop();
    plan.items[3].tonnes = 9;
    assert.ok(!validatePlan(plan, ctx).violations.some((x) => x.rule === "CAPACITY"));
  });

  test("a lot's weight must match MedBridge's own figure", () => {
    const plan = structuredClone(GOOD);
    plan.items[0].tonnes = 0.6;
    plan.items[3].tonnes = 9.7;
    assert.ok(validatePlan(plan, confirmed).violations.some((x) => /MB-2240 weighs 0\.3 t according to MedBridge; set its tonnes to 0\.3/.test(x.message)));
  });

  test("with every rule, the one valid split is 14.0 t now and 4 t of rice next", () => {
    assert.deepEqual(validatePlan(GOOD, confirmed).violations, []);
    for (const [now, next] of [[9.7, 4.3], [10.3, 3.7], [9, 5]]) {
      const plan = structuredClone(GOOD);
      plan.items[3].tonnes = now;
      plan.items[4].tonnes = next;
      assert.equal(validatePlan(plan, confirmed).ok, false, `${now} + ${next}`);
    }
  });
});
