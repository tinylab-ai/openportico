// Deterministic rules each organisation runs on its own site (CLAUDE.md §3.1).
// Every refusal comes from a fixed rule here, never from a model's judgement.
// Peers answer with predicates ("feasible: yes"), never raw stock or prices.

export interface Lot {
  lot_id: string;
  item: string;
  kind: "medicine" | "water" | "food";
  qty: number;
  tonnes: number;
  shelf_life_days: number;
}

export type LotRule = "SHELF_LIFE" | "NOT_ON_EML" | "UNKNOWN_LOT";

export interface LotCheck {
  lot_id: string;
  approved: boolean;
  rule?: LotRule;
  reason: string;
  item?: string;
  qty?: number;
  tonnes?: number;
}

export interface MedbridgeData {
  min_shelf_life_days: number;
  lots: Lot[];
}

/** MedBridge: may this lot be released to the destination? */
export function checkLot(data: MedbridgeData, essentialMedicines: readonly string[], lotId: string): LotCheck {
  const lot = data.lots.find((l) => l.lot_id === lotId);
  if (!lot) return { lot_id: lotId, approved: false, rule: "UNKNOWN_LOT", reason: `No lot ${lotId} at MedBridge.` };
  if (lot.shelf_life_days < data.min_shelf_life_days) {
    return {
      lot_id: lotId,
      approved: false,
      rule: "SHELF_LIFE",
      reason: `Refused: ${lot.shelf_life_days} days of shelf life left; at least ${data.min_shelf_life_days} are needed for remote atolls.`,
    };
  }
  if (!essentialMedicines.includes(lot.item)) {
    return { lot_id: lotId, approved: false, rule: "NOT_ON_EML", reason: `Refused: ${lot.item} is not on Navalu's essential medicines list.` };
  }
  return { lot_id: lotId, approved: true, reason: "Approved.", item: lot.item, qty: lot.qty, tonnes: lot.tonnes };
}

export interface Substitute {
  found: boolean;
  lot_id?: string;
  qty?: number;
  tonnes?: number;
  shelf_life_ok?: true;
  reason?: string;
}

/**
 * MedBridge: a substitute lot of the same kit type that passes the rules. Returns the
 * lot and quantity only, never stock levels. Lots already offered are skipped.
 */
export function findSubstitute(
  data: MedbridgeData,
  essentialMedicines: readonly string[],
  kitType: string,
  minShelfLifeDays: number,
  exclude: readonly string[] = [],
): Substitute {
  const floor = Math.max(minShelfLifeDays, data.min_shelf_life_days);
  const candidates = data.lots
    .filter((l) => l.item === kitType && !exclude.includes(l.lot_id) && l.shelf_life_days >= floor && essentialMedicines.includes(l.item))
    .sort((a, b) => a.shelf_life_days - b.shelf_life_days || a.lot_id.localeCompare(b.lot_id));
  // Prefer the shortest shelf life that still passes, so longer-dated stock is kept.
  const pick = candidates[0];
  if (!pick) return { found: false, reason: `No ${kitType} lot with at least ${floor} days of shelf life.` };
  return { found: true, lot_id: pick.lot_id, qty: pick.qty, tonnes: pick.tonnes, shelf_life_ok: true };
}

export interface HarvestlineData {
  donor_grant: string;
  grant_items: string[];
  grant_destinations: string[];
  stock_tonnes: Record<string, number>;
  ready_by: string;
}

export interface ReleaseCheck {
  item: string;
  tonnes: number;
  feasible: boolean;
  donor_conditions_met: boolean;
  ready_by?: string;
  reason: string;
}

/** HarvestLine: can this much be released for this destination? Predicates only. */
export function checkRelease(data: HarvestlineData, item: string, tonnes: number, destination: string): ReleaseCheck {
  const donor = data.grant_items.includes(item) && data.grant_destinations.includes(destination);
  const enough = (data.stock_tonnes[item] ?? 0) >= tonnes;
  const ok = donor && enough && tonnes > 0;
  let reason = "Feasible.";
  if (!donor) reason = `Not feasible: the ${data.donor_grant} does not cover ${item} for ${destination}.`;
  else if (!enough) reason = `Not feasible: HarvestLine cannot release ${tonnes} t of ${item}.`;
  else if (tonnes <= 0) reason = "Not feasible: ask for more than 0 t.";
  return { item, tonnes, feasible: ok, donor_conditions_met: donor, ...(ok ? { ready_by: data.ready_by } : {}), reason };
}

export interface ShipData {
  name: string;
  sailing: string;
  next_sailing: string;
  capacity_tonnes: number;
}

export interface SpaceQuote {
  ship: string;
  sailing: string;
  tonnes: number;
  fits: boolean;
  next_sailing: string;
  reason: string;
}

/** Coral Line: does this cargo fit the sailing? */
export function quoteSpace(ship: ShipData, tonnes: number): SpaceQuote {
  const fits = tonnes > 0 && tonnes <= ship.capacity_tonnes;
  return {
    ship: ship.name,
    sailing: ship.sailing,
    tonnes,
    fits,
    next_sailing: ship.next_sailing,
    reason: fits ? `Fits on ${ship.name}, sailing ${ship.sailing}.` : `Does not fit: ${ship.name} takes up to ${ship.capacity_tonnes} t.`,
  };
}
