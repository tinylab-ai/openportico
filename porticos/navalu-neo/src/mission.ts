// Navalu's mission state for consignment NV-031: what the owners said, the plan, who
// joined, what was blocked, who approved, the booking, and the governance record
// (CLAUDE.md §3.1-3.5). The page renders it; nothing here talks to the network.

import { canonicalJson, sha256Hex, b64url } from "../../../packages/runtime/src/crypto.ts";
import type { LotCheck, ReleaseCheck } from "../../../packages/site-actions/src/rules.ts";
import { validatePlan, type Context, type Plan, type Validation } from "../../../packages/planner-schema/src/plan.ts";
import type { DemoApprover } from "../../../packages/commit-gate/src/demo-approver.ts";

export const MAX_ROUNDS = 3;

export interface Receipt {
  action: string; // "<base>/<network>#<name>"
  status: string;
  result?: any;
}

export interface Refusal {
  org: string;
  lot_id: string;
  rule: string;
  reason: string;
}

export interface Substitution {
  org: string;
  refused: string;
  substitute: string;
}

export type PartnerStatus = "active" | "available" | "verifying";

export interface Partner {
  symbol: string;
  name: string;
  role: string;
  origin: string;
  status: PartnerStatus;
  fingerprint?: string;
}

export interface Assertion {
  credential_id: string;
  authenticator_data: string;
  client_data_json: string;
  signature: string;
  approver?: string;
}

/** What one organisation commits to, as its approvers see and sign it. */
export interface Commitment {
  type: "openportico-commitment";
  version: 1;
  consignment_id: string;
  org: string;
  org_name: string;
  requested_by: string;
  summary: string[];
  items: unknown[];
  plan_hash: string;
  nonce: string;
  expires_at: string;
  idempotency_key?: string;
}

export interface ReceiptPart {
  org: string;
  status: "approved" | "rejected";
  commitment: Commitment;
  commitment_hash: string;
  assertions: Assertion[];
  approved_at?: string;
  reason?: string;
  /** Labelled demo approvers' public keys, when the organisation's policy allows them. */
  demo_approvers?: DemoApprover[];
}

export type BookingStatus = "none" | "sending" | "UNKNOWN" | "PENDING" | "CONFIRMED" | "REJECTED";

export interface Ship {
  name: string;
  sailing: string;
  next_sailing: string;
  capacity_tonnes: number;
}

export class Mission {
  readonly consignment = "NV-031";
  receipts: { origin: string; name: string; receipt: Receipt }[] = [];
  plan: Plan | null = null;
  validation: Validation | null = null;
  rounds = 0;
  stopped = false;
  partners = new Map<string, Partner>();
  blocked: { origin: string; at: string }[] = [];
  parts = new Map<string, ReceiptPart>();
  booking: { status: BookingStatus; key?: string; sentAt?: string } = { status: "none" };
  linkDown = false;
  private listeners = new Set<() => void>();

  readonly ship: Ship;
  readonly priorityOrder: readonly ("medicine" | "water" | "food")[];

  constructor(ship: Ship, priorityOrder: readonly ("medicine" | "water" | "food")[]) {
    this.ship = ship;
    this.priorityOrder = priorityOrder;
  }

  onChange(listener: () => void) {
    this.listeners.add(listener);
  }

  changed() {
    for (const listener of this.listeners) listener();
  }

  /** Record a verified partner's action receipts (from engine.actions.execute). */
  observe(origin: string, name: string, receipts: Receipt[]) {
    for (const receipt of receipts) if (receipt.status === "succeeded") this.receipts.push({ origin, name, receipt });
    this.changed();
  }

  private results(action: string): { origin: string; name: string; result: any }[] {
    return this.receipts
      .filter((r) => r.receipt.action.endsWith(`#${action}`))
      .map((r) => ({ origin: r.origin, name: r.name, result: r.receipt.result }));
  }

  lotVerdict(lotId: string): Pick<LotCheck, "approved" | "rule" | "reason" | "tonnes"> | undefined {
    let verdict: Pick<LotCheck, "approved" | "rule" | "reason" | "tonnes"> | undefined;
    for (const { result } of this.results("check_offer")) {
      for (const lot of result?.lots ?? []) if (lot.lot_id === lotId) verdict = lot;
    }
    for (const { result } of this.results("find_substitute")) {
      if (result?.found && result.lot_id === lotId) verdict = { approved: true, reason: "Approved as a substitute.", tonnes: typeof result.tonnes === "number" ? result.tonnes : undefined };
    }
    return verdict;
  }

  releaseVerdict(item: string): ReleaseCheck | undefined {
    let verdict: ReleaseCheck | undefined;
    for (const { result } of this.results("check_release")) if (result?.item === item) verdict = result;
    return verdict;
  }

  refusals(): Refusal[] {
    const out: Refusal[] = [];
    for (const { name, result } of this.results("check_offer")) {
      for (const lot of result?.lots ?? []) if (!lot.approved) out.push({ org: name, lot_id: lot.lot_id, rule: lot.rule, reason: lot.reason });
    }
    return dedupe(out, (r) => r.lot_id);
  }

  substitutions(): Substitution[] {
    const refused = this.refusals().map((r) => r.lot_id);
    const out: Substitution[] = [];
    for (const { name, result } of this.results("find_substitute")) {
      if (result?.found) out.push({ org: name, refused: refused[0] ?? "", substitute: result.lot_id });
    }
    return dedupe(out, (s) => s.substitute);
  }

  context(): Context {
    return {
      ship: this.ship,
      priorityOrder: this.priorityOrder,
      lotVerdict: (id) => this.lotVerdict(id),
      releaseVerdict: (item) => this.releaseVerdict(item),
      confirmedItems: () => [...new Set(this.results("check_release").filter((r) => r.result?.donor_conditions_met).map((r) => r.result.item))],
    };
  }

  /** website_validate_plan: deterministic check, at most MAX_ROUNDS failed rounds. */
  validate(plan: Plan): Validation & { round: number; stop?: boolean; message?: string } {
    if (this.stopped) {
      return { ...this.validation!, round: this.rounds, stop: true, message: `Stopped after ${MAX_ROUNDS} rounds. The duty controller must decide.` };
    }
    this.rounds++;
    const validation = validatePlan(plan, this.context());
    this.validation = validation;
    if (validation.ok) {
      this.rounds = 0;
    } else if (this.rounds >= MAX_ROUNDS) {
      this.stopped = true;
      this.changed();
      return { ...validation, round: MAX_ROUNDS, stop: true, message: `Stopped after ${MAX_ROUNDS} rounds. Report the violations to the duty controller; do not try again.` };
    }
    this.changed();
    return { ...validation, round: this.rounds };
  }

  /** website_show_plan: show a plan only if it passes the validators. */
  show(plan: Plan): { shown: boolean; validation: Validation } {
    const validation = validatePlan(plan, this.context());
    this.validation = validation;
    if (validation.ok) this.plan = plan;
    this.changed();
    return { shown: validation.ok, validation };
  }

  /** Origins the gate may contact: active partners, and one being verified on request. */
  contactablePartners(): string[] {
    return [...this.partners.values()].filter((p) => p.status === "active" || p.status === "verifying").map((p) => p.origin);
  }

  activePartners(): string[] {
    return [...this.partners.values()].filter((p) => p.status === "active").map((p) => p.origin);
  }

  block(origin: string) {
    if (!this.blocked.some((b) => b.origin === origin)) this.blocked.push({ origin, at: new Date().toISOString() });
    this.changed();
  }

  async planHash(): Promise<string> {
    return this.plan ? sha256Hex(canonicalJson(this.plan)) : "";
  }

  /** Build the commitment one organisation's approvers will see and sign. */
  async commitmentFor(org: Partner | { origin: string; name: string; symbol: string }, requestedBy: string): Promise<Commitment> {
    const plan = this.plan!;
    const now = plan.items.filter((i) => i.sailing === "this_sailing");
    const tonnes = Math.round(now.reduce((s, i) => s + i.tonnes, 0) * 10) / 10;
    let items: unknown[] = [];
    let summary: string[] = [];
    let idempotency_key: string | undefined;
    if (org.symbol === "medbridge") {
      items = plan.items.filter((i) => i.source === "medbridge").map(({ item, lot_id, tonnes: t }) => ({ item, lot_id, tonnes: t }));
      summary = (items as any[]).map((i) => `Release ${i.item.replace(/_/g, " ")} lot ${i.lot_id} for ${this.consignment}`);
    } else if (org.symbol === "harvestline") {
      items = plan.items.filter((i) => i.source === "harvestline").map(({ item, tonnes: t, sailing }) => ({ item, tonnes: t, sailing }));
      summary = (items as any[]).map((i) => `Release ${i.tonnes} t of ${i.item} for ${i.sailing === "this_sailing" ? this.ship.name + ", " + this.ship.sailing : "the next sailing, " + this.ship.next_sailing}`);
    } else if (org.symbol === "coralline") {
      idempotency_key = `${this.consignment}-${this.ship.name.replace(/\s+/g, "")}-${this.ship.sailing}`;
      items = [{ ship: this.ship.name, sailing: this.ship.sailing, tonnes }];
      summary = [`Book ${tonnes.toFixed(1)} t on ${this.ship.name}, sailing ${this.ship.sailing}`];
    } else {
      const parts = [...this.parts.values()].filter((p) => p.status === "approved");
      items = await Promise.all(parts.map(async (p) => ({ org: p.org, commitment_hash: p.commitment_hash })));
      summary = [`Approve consignment ${this.consignment}: ${tonnes.toFixed(1)} t on ${this.ship.name}`, ...parts.map((p) => `${p.commitment.org_name}: approved by its own people`)];
    }
    return {
      type: "openportico-commitment",
      version: 1,
      consignment_id: this.consignment,
      org: org.origin,
      org_name: org.name,
      requested_by: requestedBy,
      summary,
      items,
      plan_hash: await this.planHash(),
      nonce: b64url(crypto.getRandomValues(new Uint8Array(16))),
      expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
      ...(idempotency_key ? { idempotency_key } : {}),
    };
  }

  addPart(part: ReceiptPart) {
    this.parts.set(part.org, part);
    this.changed();
  }
}

function dedupe<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => (seen.has(key(item)) ? false : (seen.add(key(item)), true)));
}
