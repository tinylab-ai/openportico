// Commit tokens on the approval pages (CLAUDE.md §3.3, §6 "Security"): a request that was
// already used, one that has expired, one meant for another organisation, and one sent by
// any site other than Navalu are all refused on the owner's own page, before any passkey
// is asked for. Uses HarvestLine's gate (one approver, no booking ledger) and the
// "Demo - simulated" persona, so it runs on local builds and, with OP_ENV=prod, live.
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const ENV = process.env.OP_ENV === "prod" ? "prod" : "local";
const ORIGINS = JSON.parse(readFileSync(new URL("../../porticos/origins.json", import.meta.url), "utf8"));
const NAVALU: string = ORIGINS.porticos["navalu-neo"][ENV];
const HARVESTLINE: string = ORIGINS.porticos.harvestline[ENV];
const MEDBRIDGE: string = ORIGINS.porticos.medbridge[ENV];
const ATTACKER: string = ORIGINS.attacker[ENV];

function commitment(overrides: Record<string, unknown> = {}) {
  return {
    type: "openportico-commitment",
    version: 1,
    consignment_id: "NV-031",
    org: HARVESTLINE,
    org_name: "HarvestLine Food Reserve",
    requested_by: NAVALU,
    summary: ["Release 3.4 t of water for MV Tiare, 2027-01-08"],
    items: [{ item: "water", tonnes: 3.4, sailing: "this_sailing" }],
    plan_hash: "e2e-gate-tokens",
    nonce: `e2e-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    ...overrides,
  };
}

/** From a page on `opener`, open `gate`'s approval page and send it one commitment, as Navalu's panel does. */
async function openGate(page: Page, opener: string, gate: string, request: object): Promise<Page> {
  await page.goto(`${opener}/`, { waitUntil: "domcontentloaded" });
  const popup = page.context().waitForEvent("page");
  await page.evaluate(({ url, origin, request }) => {
    const w: any = window;
    w.__results = [];
    const win = window.open(url, "_blank");
    window.addEventListener("message", (event) => {
      if (event.origin !== origin || event.source !== win) return;
      if (event.data?.type === "op-gate-ready") win!.postMessage({ type: "op-commit-request", commitment: request }, origin);
      if (event.data?.type === "op-commit-result") w.__results.push(event.data.part);
    });
  }, { url: `${gate}/bridge/commit-gate.html`, origin: gate, request });
  const win = await popup;
  await win.waitForLoadState("domcontentloaded");
  return win;
}

async function expectRefused(popup: Page, reason: string | RegExp) {
  await expect(popup.locator("#gate-status")).toContainText(reason, { timeout: 15_000 });
  await expect(popup.locator("#gate-status")).toHaveAttribute("data-kind", "error");
  await expect(popup.locator("#gate-actions")).toBeHidden();
}

test("a used request is refused on the second try: single-use token", async ({ page }) => {
  const request = commitment();
  const first = await openGate(page, NAVALU, HARVESTLINE, request);
  await expect(first.locator(".gate-fields")).toContainText("Release 3.4 t of water", { timeout: 15_000 });
  await first.locator("input[name=persona][value=simulated]").check();
  await first.locator("#gate-approve").click();
  await expect(first.locator("#gate-status")).toContainText("Approved and signed", { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => (window as any).__results.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).__results[0].status)).toBe("approved");
  await first.close();

  // The same commitment again, with the same nonce, as a replayed token would be.
  const second = await openGate(page, NAVALU, HARVESTLINE, request);
  await expectRefused(second, "This request was already used (single-use token).");
  await expect(second.locator("#gate-approve")).toBeDisabled();
  await second.waitForTimeout(500);
  expect(await page.evaluate(() => (window as any).__results.length)).toBe(0);
});

test("an expired request is refused and cannot be approved", async ({ page }) => {
  const popup = await openGate(page, NAVALU, HARVESTLINE, commitment({ expires_at: new Date(Date.now() - 60_000).toISOString() }));
  await expectRefused(popup, "This request has expired.");
  await expect(popup.locator("#gate-approve")).toBeDisabled();
  // The page still shows what was asked, so the person can see why it was refused.
  await expect(popup.locator(".gate-fields")).toContainText("Release 3.4 t of water");
});

test("a request for another organisation, or naming another requester, is refused", async ({ page }) => {
  const elsewhere = await openGate(page, NAVALU, HARVESTLINE, commitment({ org: MEDBRIDGE }));
  await expectRefused(elsewhere, "This commitment is for another organisation.");
  await elsewhere.close();
  const requester = await openGate(page, NAVALU, HARVESTLINE, commitment({ requested_by: ATTACKER }));
  await expectRefused(requester, "Requested by an unknown site.");
});

test("a commit request sent by the look-alike site is ignored: the gate never shows it", async ({ page }) => {
  const popup = await openGate(page, ATTACKER, HARVESTLINE, commitment({ requested_by: ATTACKER }));
  await popup.waitForTimeout(2_000);
  await expect(popup.locator(".gate-fields")).toHaveCount(0);
  await expect(popup.locator("#gate-actions")).toBeHidden();
  expect(await page.evaluate(() => (window as any).__results.length)).toBe(0);
});
