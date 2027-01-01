// The judge's path (Devpost FAQ, 17 Dec): no key, the guided replay answers at
// Navalu's /api/v1, and every approval uses the labelled "Demo - simulated" persona.
// Runs against local builds, and with OP_ENV=prod against the live sites.
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fingerprint } from "../../packages/runtime/src/crypto.ts";
import { verifyRecord } from "../../packages/verifier/src/verify.ts";

const ENV = process.env.OP_ENV === "prod" ? "prod" : "local";
const ORIGINS = JSON.parse(readFileSync(new URL("../../porticos/origins.json", import.meta.url), "utf8"));
const NAVALU: string = ORIGINS.porticos["navalu-neo"][ENV];

async function approveSimulated(popup: Page, times: number) {
  await expect(popup.locator("#gate-persona")).toBeVisible({ timeout: 15_000 });
  // A judge who just clicks Approve must get the demo approver, never an enrolled passkey prompt.
  await expect(popup.locator("input[name=persona][value=simulated]")).toBeChecked();
  await popup.locator("input[name=persona][value=simulated]").check();
  for (let i = 0; i < times; i++) {
    await popup.locator("#gate-approve").click();
    await expect(popup.locator("#gate-status")).toContainText(i < times - 1 ? `${i + 1} of ${times} approvals signed (demo)` : /Approved and signed|Booked once/, { timeout: 15_000 });
  }
}

test("no key: the guided replay runs the whole flow, and demo approvals are labelled DEMO", async ({ page, context }) => {
  test.setTimeout(180_000);
  const keyed: string[] = [];
  page.on("request", (r) => {
    if (r.headers()["authorization"]) keyed.push(r.url());
  });
  await page.goto(`${NAVALU}/`);
  await expect(page.locator("#assistant-status")).toHaveText(/Coordinator ready/, { timeout: 30_000 });
  await expect(page.locator("#op-mode")).toContainText("Guided replay: scripted answers, no AI model.");

  await page.locator("#ns-input").fill("Plan consignment NV-031.");
  await page.locator("#ns-send").click();
  for (let i = 0; i < 120 && !(await page.locator("#op-mission .op-plan").count()); i++) {
    const allow = page.locator(".op-consent button[data-d=always]");
    if (await allow.count()) await allow.first().click();
    await page.waitForTimeout(500);
  }
  await expect(page.locator(".op-cap")).toHaveText("14.0 t of 14 t on MV Tiare");

  await page.fill("#op-add-url", ORIGINS.porticos.coralline[ENV]);
  await page.click(".op-add button");
  await expect(page.locator(".op-card").first().locator(".op-checks.op-ok")).toContainText("joined the mission");

  for (const [name, times] of [["MedBridge Relief", 2], ["HarvestLine", 1]] as const) {
    const gate = context.waitForEvent("page");
    await page.locator(".op-approval", { hasText: name }).getByRole("button", { name: "Send for approval" }).click();
    const popup = await gate;
    await expect(popup.locator("label", { hasText: "Demo - simulated approver" })).toBeVisible({ timeout: 15_000 });
    await approveSimulated(popup, times);
    await expect(page.locator(".op-approval", { hasText: name })).toContainText("(simulated)");
  }
  const coralGate = context.waitForEvent("page");
  await page.getByRole("button", { name: /^Book 14\.0 t on MV Tiare$/ }).click();
  await approveSimulated(await coralGate, 1);
  await expect(page.locator("#op-booking-status")).toHaveText("CONFIRMED · one booking", { timeout: 15_000 });

  const navaluGate = context.waitForEvent("page");
  await page.getByRole("button", { name: "Approve as duty controller" }).click();
  await approveSimulated(await navaluGate, 1);

  await expect(page.locator(".op-record")).toContainText("ROUTER: Guided replay (scripted answers, no AI model)");
  await expect(page.locator(".op-record")).toContainText("SIGNED (includes DEMO approvers)");

  // Beat 7 as filmed: "Open verifier" straight after the final approval, no download first.
  const verifierTab = context.waitForEvent("page");
  await page.getByRole("button", { name: "Open verifier" }).click();
  const verifier = await verifierTab;
  await expect(verifier.locator("#gate-status")).toContainText("Record from this session: VERIFIED", { timeout: 15_000 });
  await verifier.getByRole("button", { name: "Try a tampered copy" }).click();
  await expect(verifier.locator("#gate-status")).toContainText("Tampered copy: FAILED");
  await verifier.close();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download signed record" }).click();
  const record = JSON.parse(readFileSync(await (await download).path(), "utf8"));
  const pinned = await fingerprint(JSON.parse(record.navalu.manifest.bytes).org_key);
  const report = await verifyRecord(record, pinned);
  expect(report.checks.filter((c) => !c.ok)).toEqual([]);
  expect(report.demo).toBe(true);
  expect(keyed).toEqual([]);
});
