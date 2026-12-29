// HarvestLine's shared read (CLAUDE.md §3.1): predicates only, never stock levels.
// Bundled to bridge/actions.js by scripts/assemble.ts.
import { harvestline } from "../../../fixtures/scenario.json";
import { checkRelease, type HarvestlineData } from "../../../packages/site-actions/src/rules.ts";

const CALLERS = ["https://op-navalu-neo.pages.dev"];

interface Registry {
  register(definition: object): unknown;
}

export function registerActions(actions: Registry) {
  actions.register({
    name: "check_release",
    description: "Check whether HarvestLine can release this much food or water for a destination, under its donor conditions. Returns feasible yes or no, whether donor conditions are met, and the ready date. Never returns stock levels. Changes nothing.",
    effect: "read",
    availability: "bridge",
    callerOrigins: CALLERS,
    inputSchema: {
      type: "object",
      properties: {
        item: { type: "string", enum: ["rice", "water", "flour", "canned_fish"], description: "What is asked for." },
        tonnes: { type: "number", minimum: 0, maximum: 100, description: "How many tonnes." },
        destination: { type: "string", enum: ["Navalu"], description: "Where it goes." },
      },
      required: ["item", "tonnes", "destination"],
      additionalProperties: false,
    },
    execute: ({ item, tonnes, destination }: { item: string; tonnes: number; destination: string }) =>
      checkRelease(harvestline as HarvestlineData, item, tonnes, destination),
  });
}
