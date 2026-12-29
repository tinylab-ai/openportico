// The cargo Plan and the deterministic validators every plan must pass before anything
// happens (CLAUDE.md §3.1). The planner agent proposes; these rules decide.

import type { LotCheck, ReleaseCheck, ShipData } from "../../site-actions/src/rules.ts";

export type Kind = "medicine" | "water" | "food";
export type SailingSlot = "this_sailing" | "next_sailing";

export interface PlanItem {
  kind: Kind;
  item: string;
  /** MedBridge lot, for medicine. */
  lot_id?: string;
  tonnes: number;
  sailing: SailingSlot;
  source: "medbridge" | "harvestline";
  rationale?: string;
}

export interface Plan {
  consignment_id: string;
  items: PlanItem[];
  rationale: string;
}

/**
 * JSON Schema for the plan, in the subset the browser runtime accepts for site-action
 * inputs (no pattern, additionalProperties only false). Also published as
 * packages/planner-schema/plan.schema.json.
 */
export const PLAN_SCHEMA = {
  type: "object",
  properties: {
    consignment_id: { type: "string", enum: ["NV-031"], description: "The consignment, always NV-031." },
    items: {
      type: "array",
      minItems: 1,
      maxItems: 12,
      description: "One entry per lot or food/water line, medicines first, then water, then food.",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["medicine", "water", "food"] },
          item: { type: "string", enum: ["emergency_health_kit", "water", "rice", "flour", "canned_fish"], description: "emergency_health_kit for medicine, water, or rice for food." },
          lot_id: { type: "string", maxLength: 20, description: "MedBridge lot number, for medicine only." },
          tonnes: { type: "number", minimum: 0, maximum: 30 },
          sailing: { type: "string", enum: ["this_sailing", "next_sailing"] },
          source: { type: "string", enum: ["medbridge", "harvestline"] },
          rationale: { type: "string", maxLength: 200 },
        },
        required: ["kind", "item", "tonnes", "sailing", "source"],
        additionalProperties: false,
      },
    },
    rationale: { type: "string", maxLength: 400, description: "Why the plan is shaped this way." },
  },
  required: ["consignment_id", "items", "rationale"],
  additionalProperties: false,
} as const;

export type Rule = "CAPACITY" | "PRIORITY" | "LOT_RULE" | "DONOR_CONDITION" | "SHAPE";

export interface Violation {
  rule: Rule;
  message: string;
  lot_id?: string;
}

export interface Validation {
  ok: boolean;
  violations: Violation[];
  this_sailing_tonnes: number;
  capacity_tonnes: number;
}

/**
 * What the validators know. Lot and release verdicts are the owners' own answers from
 * this session (MedBridge's check_offer and find_substitute, HarvestLine's
 * check_release), so Navalu never holds a partner's stock data or rules.
 */
export interface Context {
  ship: ShipData;
  priorityOrder: readonly Kind[];
  /** MedBridge's verdict on a lot in this session, if it gave one. */
  lotVerdict(lotId: string): (Pick<LotCheck, "approved" | "rule" | "reason"> & { tonnes?: number }) | undefined;
  /** HarvestLine's verdict on an item in this session, if it gave one. */
  releaseVerdict(item: string): (Pick<ReleaseCheck, "feasible" | "donor_conditions_met" | "reason"> & { tonnes?: number }) | undefined;
  /** Items HarvestLine confirmed in this session, for clearer messages. */
  confirmedItems?(): string[];
}

/** Round to 0.1 t so 14.0 is 14.0, not 13.999999. */
function tenths(value: number): number {
  return Math.round(value * 10) / 10;
}

export function validatePlan(plan: Plan, ctx: Context): Validation {
  const violations: Violation[] = [];
  const items = Array.isArray(plan?.items) ? plan.items : [];
  if (plan?.consignment_id !== "NV-031" || items.length === 0) {
    violations.push({ rule: "SHAPE", message: "A plan needs consignment NV-031 and at least one item." });
  }

  const now = items.filter((i) => i.sailing === "this_sailing");
  const load = tenths(now.reduce((sum, i) => sum + (Number(i.tonnes) || 0), 0));
  if (load > ctx.ship.capacity_tonnes) {
    const excess = tenths(load - ctx.ship.capacity_tonnes);
    const lowest = [...ctx.priorityOrder].reverse().find((k) => now.some((i) => i.kind === k)) ?? "food";
    violations.push({
      rule: "CAPACITY",
      message: `This sailing carries ${load} t, over the ${ctx.ship.capacity_tonnes} t on ${ctx.ship.name}. Move ${excess} t of ${lowest} to next_sailing: lower its this_sailing tonnes by ${excess} and add a separate ${lowest} item of ${excess} t with sailing next_sailing.`,
    });
  }

  // No space left empty while cargo waits: fill this sailing before deferring anything.
  const waiting = items.filter((i) => i.sailing === "next_sailing");
  const free = tenths(ctx.ship.capacity_tonnes - load);
  if (waiting.length && free > 0) {
    violations.push({ rule: "CAPACITY", message: `This sailing has ${free} t free while ${waiting.map((i) => i.item).join(", ")} waits for the next sailing. Move ${free} t from next_sailing to this_sailing.` });
  }

  // Priority: nothing of a lower priority may sail now while higher-priority cargo waits.
  const rank = (k: Kind) => ctx.priorityOrder.indexOf(k);
  const deferredTop = items.filter((i) => i.sailing === "next_sailing").reduce((best, i) => Math.min(best, rank(i.kind)), Infinity);
  for (const item of now) {
    if (rank(item.kind) > deferredTop) {
      violations.push({ rule: "PRIORITY", message: `${item.item} (${item.kind}) sails now while higher-priority cargo waits. Order is ${ctx.priorityOrder.join(", then ")}.` });
      break;
    }
  }

  // Each item must agree with itself: what it is, who supplies it, and (for medicine) its lot.
  const FOOD = ["rice", "flour", "canned_fish"];
  for (const item of items) {
    const where = `${item.item}${item.lot_id ? ` ${item.lot_id}` : ""} (${item.kind})`;
    if (item.kind === "medicine" && (item.item !== "emergency_health_kit" || item.source !== "medbridge")) {
      violations.push({ rule: "SHAPE", lot_id: item.lot_id, message: `${where}: set item to emergency_health_kit and source to medbridge, and keep its MedBridge lot_id.` });
    } else if (item.kind === "water" && (item.item !== "water" || item.source !== "harvestline" || item.lot_id !== undefined)) {
      violations.push({ rule: "SHAPE", message: `${where}: set item to water and source to harvestline, and delete the lot_id field. Lot numbers are only for MedBridge medicine; HarvestLine needs none.` });
    } else if (item.kind === "food" && (!FOOD.includes(item.item) || item.source !== "harvestline" || item.lot_id !== undefined)) {
      violations.push({ rule: "SHAPE", message: `${where}: set item to one of ${FOOD.join(", ")} and source to harvestline, and delete the lot_id field. Lot numbers are only for MedBridge medicine; HarvestLine needs none.` });
    }
  }

  // Quantities: plan exactly what HarvestLine confirmed, across both sailings, and never more.
  for (const name of ctx.confirmedItems?.() ?? []) {
    const verdict = ctx.releaseVerdict(name);
    if (!verdict?.feasible || !verdict.donor_conditions_met || typeof verdict.tonnes !== "number") continue;
    const planned = tenths(items.filter((i) => i.item === name).reduce((sum, i) => sum + (Number(i.tonnes) || 0), 0));
    const confirmed = tenths(verdict.tonnes);
    if (planned > confirmed) {
      violations.push({ rule: "DONOR_CONDITION", message: `The plan has ${planned} t of ${name}, more than the ${confirmed} t HarvestLine confirmed.` });
    } else if (planned < confirmed) {
      const missing = tenths(confirmed - planned);
      violations.push({ rule: "SHAPE", message: `HarvestLine confirmed ${confirmed} t of ${name}; the plan has ${planned} t. Add the other ${missing} t, on next_sailing if this sailing is full.` });
    }
  }

  for (const item of items) {
    if (item.kind === "medicine") {
      if (!item.lot_id) {
        violations.push({ rule: "LOT_RULE", message: `${item.item} needs a MedBridge lot number.` });
        continue;
      }
      const verdict = ctx.lotVerdict(item.lot_id);
      if (!verdict) {
        violations.push({ rule: "LOT_RULE", lot_id: item.lot_id, message: `MedBridge has not approved ${item.lot_id} in this mission. Ask MedBridge to check it first.` });
      } else if (!verdict.approved) {
        violations.push({ rule: "LOT_RULE", lot_id: item.lot_id, message: `${item.lot_id} ${verdict.rule}: ${verdict.reason}` });
      } else if (typeof verdict.tonnes === "number" && tenths(Number(item.tonnes)) !== tenths(verdict.tonnes)) {
        violations.push({ rule: "SHAPE", lot_id: item.lot_id, message: `${item.lot_id} weighs ${tenths(verdict.tonnes)} t according to MedBridge; set its tonnes to ${tenths(verdict.tonnes)}.` });
      }
    } else {
      const verdict = ctx.releaseVerdict(item.item);
      if (!verdict) {
        const confirmed = ctx.confirmedItems?.() ?? [];
        violations.push({ rule: "DONOR_CONDITION", message: `HarvestLine has not confirmed ${item.item} in this mission.${confirmed.length ? ` It confirmed: ${confirmed.join(", ")}. Use one of those item names.` : " Ask HarvestLine first."}` });
      } else if (!verdict.donor_conditions_met) {
        violations.push({ rule: "DONOR_CONDITION", message: verdict.reason });
      }
    }
  }

  return { ok: violations.length === 0, violations, this_sailing_tonnes: load, capacity_tonnes: ctx.ship.capacity_tonnes };
}
