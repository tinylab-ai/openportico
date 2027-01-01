// Navalu's site actions for the cargo planner. The runtime loads this module when it
// boots and calls registerActions. Both actions run Navalu's fixed, deterministic rules
// (no model) against the verdicts the partner organisations returned from their own
// sites in this mission; they never use a copy of partner data.
//
// The mission state lives on Navalu's page: site.js creates it and publishes it as
// globalThis.openporticoNavalu before the runtime boots. Source:
// packages/planner-schema (plan schema and validators) and porticos/navalu-neo/src/mission.ts.
export function registerActions(actions) {
  const mission = globalThis.openporticoNavalu;
  if (!mission) return; // Not on Navalu's own page: no mission, so no actions.

  actions.register({
    name: "validate_plan",
    description:
      "Check a cargo plan for consignment NV-031 against Navalu's fixed rules: capacity of the MV Tiare (14 t), " +
      "priority (medicine, then water, then food), every lot approved by its owner in this mission, donor conditions met. " +
      "Returns ok or the violations to fix. At most 3 rounds. Changes nothing.",
    effect: "read",
    inputSchema: mission.planSchema,
    execute: (plan) => mission.validate(plan),
  });

  actions.register({
    name: "show_plan",
    description:
      "Show a validated cargo plan on Navalu's page for the duty controller and the approvals. " +
      "Call it once validate_plan returns ok. It re-checks the plan and refuses one that fails.",
    effect: "write",
    inputSchema: mission.planSchema,
    execute: (plan) => mission.show(plan),
  });
}
