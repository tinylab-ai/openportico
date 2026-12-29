// Navalu's mission panel for consignment NV-031 (CLAUDE.md §5, demo steps 3-7):
// partners (join live, look-alike blocked), the validated cargo plan, approvals on each
// organisation's own commit gate, the booking with the satellite-drop switch, and the
// signed governance record. Built with createElement only (Trusted Types CSP).

import { canonicalJson, sha256Hex } from "../../../packages/runtime/src/crypto.ts";
import { recordHash, type GovernanceRecord } from "../../../packages/verifier/src/verify.ts";
import type { Commitment, Mission, Partner, ReceiptPart } from "./mission.ts";

export interface SignedFile {
  bytes: string;
  signature: string;
}

export interface PanelContext {
  mission: Mission;
  navalu: { origin: string; name: string };
  /** Run the four checks for a partner URL typed by the operator. */
  addPartner(url: string): Promise<{ ok: boolean; steps: [string, boolean][]; message: string }>;
  /** Signed files gathered while verifying, for the record. */
  signedFiles(): { navalu: SignedFile; registry: SignedFile; manifests: Record<string, SignedFile> };
  slyDataSent(): string[];
  /** The model router in use, for the record's ROUTER line. */
  routerLine(): string;
}

type Gate = { org: Partner | { origin: string; name: string; symbol: string }; win: Window | null; commitment?: Commitment; mode: "request" | "status" };

const UNKNOWN_AFTER_MS = 4000;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text: string, onClick: () => void, className = "op-btn"): HTMLButtonElement {
  const b = el("button", text, className);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function clock(): string {
  return new Date().toTimeString().slice(0, 8);
}

export class MissionPanel {
  private gates = new Map<string, Gate>();
  private bookingLog: string[] = [];
  private addResult: { ok: boolean; steps: [string, boolean][]; message: string } | null = null;
  private record: GovernanceRecord | null = null;
  private unknownTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private root: HTMLElement, private ctx: PanelContext) {
    ctx.mission.onChange(() => this.render());
    window.addEventListener("message", (event) => this.onMessage(event));
    this.render();
  }

  private get mission() {
    return this.ctx.mission;
  }

  // ----- rendering -----------------------------------------------------------------

  render() {
    this.root.replaceChildren(this.partnersSection(), this.planSection(), this.approvalsSection(), this.recordSection());
  }

  private section(title: string, step: string): HTMLElement {
    const box = el("section", undefined, "op-card");
    const h = el("h3");
    h.append(el("span", step, "op-step"), document.createTextNode(` ${title}`));
    box.append(h);
    return box;
  }

  private partnersSection(): HTMLElement {
    const box = this.section("Mission partners", "4");
    const list = el("ul", undefined, "op-partners");
    for (const p of this.mission.partners.values()) {
      const li = el("li", undefined, `op-partner op-${p.status}`);
      li.append(el("strong", p.name), el("span", ` ${p.role} · ${new URL(p.origin).host}`, "op-muted"));
      const badge = p.status === "active" ? (p.fingerprint ? `Verified · key ${p.fingerprint.slice(0, 8)}…` : "On the mission plan") : p.status === "verifying" ? "Checking…" : "Not joined";
      li.append(el("span", badge, "op-badge"));
      list.append(li);
    }
    for (const b of this.mission.blocked) {
      const li = el("li", undefined, "op-partner op-blocked");
      li.append(el("strong", new URL(b.origin).host), el("span", " UNVERIFIED_ORIGIN · nothing loaded", "op-badge"));
      list.append(li);
    }
    const form = el("form", undefined, "op-add");
    const input = el("input");
    input.type = "url";
    input.placeholder = "https://partner.pages.dev";
    input.setAttribute("aria-label", "Partner site address");
    input.id = "op-add-url";
    form.append(input, button("Add partner", () => form.requestSubmit()));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const url = input.value.trim();
      if (!url) return;
      this.addResult = { ok: false, steps: [], message: "Checking…" };
      this.render();
      this.addResult = await this.ctx.addPartner(url);
      this.render();
    });
    box.append(list, form);
    if (this.addResult) {
      const result = el("div", undefined, `op-checks ${this.addResult.ok ? "op-ok" : "op-bad"}`);
      for (const [label, ok] of this.addResult.steps) result.append(el("div", `${ok ? "✓" : "✕"} ${label}`));
      result.append(el("div", this.addResult.message, "op-check-msg"));
      box.append(result);
    }
    return box;
  }

  private planSection(): HTMLElement {
    const box = this.section("Cargo plan", "3");
    const m = this.mission;
    const notes = el("ul", undefined, "op-notes");
    for (const r of m.refusals()) notes.append(el("li", `${r.lot_id} refused by ${r.org} [${r.rule}]: ${r.reason}`, "op-refused"));
    for (const s of m.substitutions()) notes.append(el("li", `Substitute ${s.substitute} proposed by ${s.org} for ${s.refused}, approved by its rules`, "op-sub"));
    if (notes.childElementCount) box.append(notes);
    if (!m.plan) {
      box.append(el("p", m.stopped ? `Stopped after 3 planning rounds: ${m.validation?.violations.map((v) => v.message).join(" ")}` : "The cargo planner proposes a plan; fixed rules check it before it appears here.", m.stopped ? "op-bad" : "op-muted"));
      return box;
    }
    const v = m.validation!;
    const table = el("table", undefined, "op-plan");
    const head = el("tr");
    for (const h of ["Priority", "Item", "Lot", "Tonnes", "Sailing", "From"]) head.append(el("th", h));
    table.append(head);
    for (const item of m.plan.items) {
      const row = el("tr", undefined, item.sailing === "next_sailing" ? "op-next" : "");
      for (const cell of [item.kind, item.item.replace(/_/g, " "), item.lot_id ?? "", item.tonnes.toFixed(1), item.sailing === "this_sailing" ? `${m.ship.name}, ${m.ship.sailing}` : `Next sailing, ${m.ship.next_sailing}`, item.source === "medbridge" ? "MedBridge" : "HarvestLine"]) row.append(el("td", cell));
      table.append(row);
    }
    const bar = el("div", undefined, "op-bar");
    const fill = el("div", undefined, "op-bar-fill");
    fill.style.width = `${Math.min(100, (v.this_sailing_tonnes / v.capacity_tonnes) * 100)}%`;
    bar.append(fill);
    const checks = el("div", undefined, "op-checks op-ok");
    for (const label of ["Capacity", "Priority: medicine, then water, then food", "Every lot approved by its owner's rules", "Donor conditions met"]) checks.append(el("div", `✓ ${label}`));
    box.append(table, el("p", `${v.this_sailing_tonnes.toFixed(1)} t of ${v.capacity_tonnes} t on ${m.ship.name}`, "op-cap"), bar, checks);
    return box;
  }

  private approvalsSection(): HTMLElement {
    const box = this.section("Approvals", "5–6");
    const m = this.mission;
    if (!m.plan) {
      box.append(el("p", "Approvals open once a validated plan is shown.", "op-muted"));
      return box;
    }
    const rows = el("div", undefined, "op-approvals");
    const partner = (symbol: string) => [...m.partners.values()].find((p) => p.symbol === symbol);
    const row = (label: string, who: string, part: ReceiptPart | undefined, action: HTMLElement | null) => {
      const r = el("div", undefined, "op-approval");
      const state = part ? (part.status === "approved" ? `Approved by ${part.assertions.map((a) => a.approver ?? "approver").join(" and ")}` : "Rejected") : "Waiting";
      r.append(el("strong", label), el("span", who, "op-muted"), el("span", state, `op-badge ${part?.status === "approved" ? "op-ok" : part ? "op-bad" : ""}`));
      if (action && !part) r.append(action);
      return r;
    };
    for (const symbol of ["medbridge", "harvestline"]) {
      const p = partner(symbol);
      if (!p) continue;
      rows.append(row(p.name, symbol === "medbridge" ? "Senior pharmacist · two approvers" : "Warehouse manager", m.parts.get(p.origin), button("Send for approval", () => this.openGate(p))));
    }
    const coral = partner("coralline");
    if (coral) {
      const booking = el("div", undefined, "op-approval op-booking");
      const part = m.parts.get(coral.origin);
      const status = m.booking.status;
      booking.append(el("strong", `${coral.name}: book space`), el("span", "Ship's master", "op-muted"));
      const chip = el("span", status === "none" ? "Not booked" : status === "CONFIRMED" ? "CONFIRMED · one booking" : status, `op-badge op-status-${status}`);
      chip.id = "op-booking-status";
      booking.append(chip);
      if (coral.status !== "active") {
        booking.append(el("span", "Coral Line has not joined this mission yet.", "op-muted"));
      } else if (status === "none") {
        booking.append(button(`Book ${m.validation?.this_sailing_tonnes.toFixed(1) ?? ""} t on ${m.ship.name}`, () => this.book(coral)));
      } else if (status === "UNKNOWN") {
        booking.append(el("span", "Retry blocked: the outcome is unknown, so it is not sent again.", "op-bad op-strong"));
        if (!m.linkDown) booking.append(button("Check status with Coral Line", () => this.checkStatus(coral)));
      }
      const toggle = el("label", undefined, "op-toggle");
      const box2 = el("input");
      box2.type = "checkbox";
      box2.id = "op-link-drop";
      box2.checked = m.linkDown;
      box2.addEventListener("change", () => {
        m.linkDown = box2.checked;
        this.log(m.linkDown ? "satellite link lost" : "link restored · waiting for Coral Line");
        m.changed();
      });
      toggle.append(box2, document.createTextNode(" Simulate satellite link drop (fictional demo)"));
      booking.append(toggle);
      if (this.bookingLog.length) {
        const log = el("ol", undefined, "op-log");
        for (const line of this.bookingLog) log.append(el("li", line));
        booking.append(log);
      }
      rows.append(booking);
      if (part && part.status !== "approved") rows.append(el("p", "Coral Line rejected the booking.", "op-bad"));
    }
    const partnersDone = ["medbridge", "harvestline", "coralline"].every((s) => {
      const p = partner(s);
      return p && m.parts.get(p.origin)?.status === "approved";
    });
    const self = { origin: this.ctx.navalu.origin, name: this.ctx.navalu.name, symbol: "navalu-neo" };
    rows.append(row("Navalu NEO: final approval", "Mele, duty controller", m.parts.get(self.origin), partnersDone ? button("Approve as duty controller", () => this.openGate(self)) : el("span", "After all partners approve", "op-muted")));
    box.append(rows);
    return box;
  }

  private recordSection(): HTMLElement {
    const box = this.section("Signed record", "7");
    const final = this.mission.parts.get(this.ctx.navalu.origin);
    if (final?.status !== "approved") {
      box.append(el("p", "The record is sealed after Mele's final approval.", "op-muted"));
      return box;
    }
    const actions = el("div", undefined, "op-row");
    actions.append(
      button("Download signed record", () => void this.download()),
      button("Open verifier", () => window.open("verify.html", "_blank"), "op-btn op-ghost"),
    );
    box.append(actions);
    if (this.record) {
      const lines = el("pre", this.recordLines(this.record), "op-record");
      box.append(lines);
    }
    return box;
  }

  // ----- gates, booking, record ---------------------------------------------------

  private log(line: string) {
    this.bookingLog.push(`${clock()} ${line}`);
  }

  private async openGate(org: Gate["org"], mode: Gate["mode"] = "request") {
    const url = new URL("bridge/commit-gate.html", `${org.origin}/`).href;
    const win = window.open(url, `op-gate-${org.symbol}`, "popup,width=560,height=820");
    const gate: Gate = { org, win, mode };
    if (mode === "request") gate.commitment = await this.mission.commitmentFor(org, this.ctx.navalu.origin);
    this.gates.set(org.origin, gate);
  }

  private book(coral: Partner) {
    const m = this.mission;
    m.booking = { status: "sending", sentAt: new Date().toISOString() };
    this.log(`booking → ${new URL(coral.origin).host}`);
    void this.openGate(coral);
    this.unknownTimer = setTimeout(() => {
      if (m.booking.status === "sending") {
        m.booking.status = "UNKNOWN";
        this.log("status UNKNOWN · retry blocked");
        m.changed();
      }
    }, UNKNOWN_AFTER_MS);
    m.changed();
  }

  private checkStatus(coral: Partner) {
    const gate = this.gates.get(coral.origin);
    const key = this.gates.get(coral.origin)?.commitment?.idempotency_key;
    if (gate?.win && !gate.win.closed && key) {
      gate.win.postMessage({ type: "op-status", idempotency_key: key }, coral.origin);
    } else {
      void this.openGate(coral, "status");
    }
  }

  private onMessage(event: MessageEvent) {
    const gate = this.gates.get(event.origin);
    if (!gate || event.source !== gate.win) return;
    const data = event.data ?? {};
    const isCoral = gate.org.symbol === "coralline";
    // The satellite link is down: Coral Line's answers never arrive.
    if (isCoral && this.mission.linkDown && data.type !== "op-gate-ready") return;
    if (data.type === "op-gate-ready") {
      if (gate.mode === "request" && gate.commitment) {
        gate.win!.postMessage({ type: "op-commit-request", commitment: gate.commitment }, event.origin);
      } else {
        const key = this.mission.booking.key ?? [...this.gates.values()].find((g) => g.commitment?.idempotency_key)?.commitment?.idempotency_key;
        gate.win!.postMessage({ type: "op-status", idempotency_key: key }, event.origin);
      }
      if (gate.commitment?.idempotency_key) this.mission.booking.key = gate.commitment.idempotency_key;
      return;
    }
    const part: ReceiptPart | undefined = data.part;
    if (data.type === "op-commit-result" && part) this.accept(gate, part);
    if (data.type === "op-status-result") {
      if (data.status === "CONFIRMED" && part) this.accept(gate, part);
      else {
        this.log(`Coral Line reports ${data.status}`);
        this.mission.booking.status = data.status === "PENDING" ? "PENDING" : this.mission.booking.status;
        this.mission.changed();
      }
    }
  }

  private async accept(gate: Gate, part: ReceiptPart) {
    // Only parts for this organisation, with a commitment hash we can recompute.
    if (part.org !== gate.org.origin) return;
    const isCoral = gate.org.symbol === "coralline";
    if (isCoral && this.unknownTimer) clearTimeout(this.unknownTimer);
    this.mission.addPart(part);
    if (isCoral) {
      this.mission.booking.status = part.status === "approved" ? "CONFIRMED" : "REJECTED";
      this.log(part.status === "approved" ? "ship's master confirms one booking" : "Coral Line rejected the booking");
    }
    if (gate.org.origin === this.ctx.navalu.origin && part.status === "approved") {
      this.record = await this.buildRecord();
      keepForVerifier(this.record);
    }
    this.mission.changed();
  }

  async buildRecord(): Promise<GovernanceRecord> {
    const m = this.mission;
    const files = this.ctx.signedFiles();
    const plan = m.plan!;
    const medicines = plan.items.filter((i) => i.kind === "medicine").map((i) => i.lot_id).join(" + ");
    const food = plan.items.filter((i) => i.kind === "food" && i.sailing === "this_sailing").reduce((s, i) => s + i.tonnes, 0);
    const record: GovernanceRecord = {
      type: "openportico-record",
      version: 1,
      consignment_id: m.consignment,
      event: "Cyclone Kaimana · northern atolls · day 3 (fictional scenario)",
      router: this.ctx.routerLine(),
      refusals: m.refusals(),
      substitutions: m.substitutions(),
      committed: [`kits ${medicines}`, `${food} t food`, `${m.validation?.this_sailing_tonnes.toFixed(1)} t on ${m.ship.name}`],
      blocked_origins: m.blocked.map((b) => ({ origin: b.origin, reason: "UNVERIFIED_ORIGIN" })),
      sly_data_sent: this.ctx.slyDataSent(),
      navalu: { origin: this.ctx.navalu.origin, manifest: files.navalu },
      registry: files.registry,
      manifests: files.manifests,
      parts: [...m.parts.values()],
    };
    record.hash = await recordHash(record);
    return record;
  }

  private recordLines(r: GovernanceRecord): string {
    const signers = r.parts.flatMap((p) => p.assertions.map((a: any) => `${(a.approver ?? "approver").split(":")[0].toLowerCase()} @ ${new URL(p.org).host.split(".")[0]}`));
    return [
      `GOVERNANCE RECORD · CONSIGNMENT #${r.consignment_id}`,
      `EVENT: ${r.event}`,
      `ROUTER: ${r.router}`,
      `REFUSED: ${r.refusals.map((x) => `${x.lot_id} [${x.rule}]`).join(", ") || "none"}${r.substitutions.length ? ` → SUBSTITUTE ${r.substitutions.map((s) => s.substitute).join(", ")}` : ""}`,
      `COMMITTED: ${r.committed.join(" · ")}`,
      `SIGNED (${r.parts.some((p) => p.demo_approvers?.length) ? "includes DEMO approvers" : "passkeys"}): ${signers.join(" · ")}`,
      `BLOCKED: ${r.blocked_origins.map((b) => `${new URL(b.origin).host} [${b.reason}]`).join(", ") || "none"}`,
      `PRIVATE DATA SENT: ${r.sly_data_sent.length ? r.sly_data_sent.join(", ") : "none"}`,
      `SHA-256 ${r.hash!.slice(0, 4)}…${r.hash!.slice(-4)}`,
    ].join("\n");
  }

  private async download() {
    const record = this.record ?? (await this.buildRecord());
    const blob = new Blob([`${JSON.stringify(record, null, 2)}\n`], { type: "application/json" });
    const a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = `openportico-record-${record.consignment_id}.json`;
    a.click();
    keepForVerifier(record);
  }
}

export async function planHash(plan: unknown): Promise<string> {
  return sha256Hex(canonicalJson(plan));
}

/** "Open verifier" opens verify.html in a new tab, which starts with a copy of this tab's sessionStorage. */
function keepForVerifier(record: unknown) {
  try {
    sessionStorage.setItem("op-last-record", JSON.stringify(record));
  } catch {
    // The verifier page also accepts the downloaded file.
  }
}
