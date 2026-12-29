// Coral Line's shared read: whether cargo fits a sailing. Bookings are not an agent
// action: they are made on Coral Line's approval page by the ship's master.
// Bundled to bridge/actions.js by scripts/assemble.ts.
import { ship } from "../../../fixtures/scenario.json";
import { quoteSpace, type ShipData } from "../../../packages/site-actions/src/rules.ts";

const CALLERS = ["https://op-navalu-neo.pages.dev"];

interface Registry {
  register(definition: object): unknown;
}

export function registerActions(actions: Registry) {
  actions.register({
    name: "quote_space",
    description: "Check whether this many tonnes of cargo fit on the next MV Tiare sailing, and when the sailing after it leaves. Changes nothing; booking is done by the ship's master.",
    effect: "read",
    availability: "bridge",
    callerOrigins: CALLERS,
    inputSchema: {
      type: "object",
      properties: { tonnes: { type: "number", minimum: 0, maximum: 100, description: "Total cargo in tonnes." } },
      required: ["tonnes"],
      additionalProperties: false,
    },
    execute: ({ tonnes }: { tonnes: number }) => quoteSpace(ship as ShipData, tonnes),
  });
}
