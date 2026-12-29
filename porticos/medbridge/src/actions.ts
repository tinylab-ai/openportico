// MedBridge's shared reads (CLAUDE.md §3.1). They run in a hidden frame on MedBridge's
// own origin, called by Navalu's browser through the runtime's action bridge. Rules run
// here; Navalu's agents get the verdict, never the stock list.
// Bundled to bridge/actions.js by scripts/assemble.ts.
import { medbridge, navalu_essential_medicines } from "../../../fixtures/scenario.json";
import { checkLot, findSubstitute, type MedbridgeData } from "../../../packages/site-actions/src/rules.ts";

// Navalu's origin; scripts/assemble.ts rewrites it for local builds.
const CALLERS = ["https://op-navalu-neo.pages.dev"];
const DATA = medbridge as MedbridgeData;
// Lots MedBridge earmarked for consignment NV-031 (fictional scenario).
const OFFER: Record<string, string[]> = { emergency_health_kit: ["MB-2240", "MB-2207"] };

interface Registry {
  register(definition: object): unknown;
}

export function registerActions(actions: Registry) {
  actions.register({
    name: "check_offer",
    description: "Check the lots MedBridge has set aside for consignment NV-031 against MedBridge's release rules (shelf life of at least 90 days, on Navalu's essential medicines list). Returns each lot with approved or refused, the rule (SHELF_LIFE, NOT_ON_EML) and the reason. Changes nothing.",
    effect: "read",
    availability: "bridge",
    callerOrigins: CALLERS,
    inputSchema: {
      type: "object",
      properties: { item: { type: "string", enum: Object.keys(OFFER), description: "The kind of supply asked for." } },
      required: ["item"],
      additionalProperties: false,
    },
    execute: ({ item }: { item: string }) => ({
      consignment_id: "NV-031",
      lots: (OFFER[item] ?? []).map((lotId) => checkLot(DATA, navalu_essential_medicines, lotId)),
    }),
  });
  actions.register({
    name: "find_substitute",
    description: "Find a substitute lot of the same kit type that passes MedBridge's rules, for a refused lot. Returns one lot number and quantity, never stock levels. Changes nothing.",
    effect: "read",
    availability: "bridge",
    callerOrigins: CALLERS,
    inputSchema: {
      type: "object",
      properties: {
        kit_type: { type: "string", enum: ["emergency_health_kit"], description: "The kit type of the refused lot." },
        min_shelf_life_days: { type: "integer", minimum: 0, maximum: 1000, description: "Days of shelf life needed, at least 90." },
        exclude: { type: "array", items: { type: "string", maxLength: 20 }, maxItems: 10, description: "Lots already offered or refused." },
      },
      required: ["kit_type", "min_shelf_life_days"],
      additionalProperties: false,
    },
    execute: ({ kit_type, min_shelf_life_days, exclude = [] }: { kit_type: string; min_shelf_life_days: number; exclude?: string[] }) =>
      findSubstitute(DATA, navalu_essential_medicines, kit_type, min_shelf_life_days, [...exclude, ...(OFFER[kit_type] ?? [])]),
  });
}
