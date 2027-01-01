// Demo steps 5-7 (CLAUDE.md §5): link drop with UNKNOWN and no retry, passkey sign-off
// on each organisation's own commit gate (two approvers at MedBridge), and the signed
// record verified offline. Passkeys come from Chrome's virtual authenticator, loaded with
// the test-only credentials in tests/fixtures/test-approvers.json (local builds only).
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fingerprint } from "../../packages/runtime/src/crypto.ts";
import { verifyRecord } from "../../packages/verifier/src/verify.ts";
import { installRouter, useFakeKey } from "./scripted-router.ts";

test.skip(process.env.OP_ENV === "prod", "needs the local build's test approvers");

const ORIGINS = JSON.parse(readFileSync(new URL("../../porticos/origins.json", import.meta.url), "utf8"));
const APPROVERS = JSON.parse(readFileSync(new URL("../fixtures/test-approvers.json", import.meta.url), "utf8"));
const NAVALU = ORIGINS.porticos["navalu-neo"].local;
const ID_BY_ORIGIN: Record<string, string> = Object.fromEntries(Object.entries(ORIGINS.porticos).map(([id, o]: [string, any]) => [o.local, id]));

const std = (b64url: string) => b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64url.length % 4)) % 4);

/** Give every approval popup a virtual authenticator holding that origin's approvers. */
function passkeysFor(context: BrowserContext) {
  context.on("page", async (popup) => {
    await popup.waitForLoadState("domcontentloaded").catch(() => {});
    const origin = new URL(popup.url()).origin;
    const id = ID_BY_ORIGIN[origin];
    if (!id) return;
    const cdp = await context.newCDPSession(popup);
    await cdp.send("WebAuthn.enable", { enableUI: false });
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    for (const a of APPROVERS[id]) {
      await cdp.send("WebAuthn.addCredential", {
        authenticatorId,
        credential: { credentialId: std(a.credential_id), isResidentCredential: false, rpId: new URL(origin).hostname, privateKey: std(a.test_private_key_pkcs8), signCount: 1 },
      });
    }
    (popup as any).__passkeysReady = true;
  });
}

async function approveIn(popup: Page, times: number) {
  await expect(popup.locator("#gate-actions")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => (popup as any).__passkeysReady === true, { timeout: 10_000 }).toBe(true);
  // The switch preselects the simulated demo approver; these are the enrolled people.
  const enrolled = popup.locator("input[name=persona][value=enrolled]");
  if (await enrolled.count()) await enrolled.check();
  for (let i = 0; i < times; i++) {
    await popup.locator("#gate-approve").click();
    const expected = i < times - 1 ? `${i + 1} of ${times} approvals signed` : /Approved and signed|Booked once/;
    await expect(popup.locator("#gate-status")).toContainText(expected, { timeout: 15_000 });
  }
}

async function planReady(page: Page) {
  await page.goto(`${NAVALU}/`);
  await expect(page.locator("#assistant-status")).toHaveText(/Coordinator ready/, { timeout: 20_000 });
  await page.locator("#ns-input").fill("Plan consignment NV-031.");
  await page.locator("#ns-send").click();
  for (let i = 0; i < 60 && !(await page.locator("#op-mission .op-plan").count()); i++) {
    const allow = page.locator(".op-consent button[data-d=allow]");
    if (await allow.count()) await allow.first().click();
    await page.waitForTimeout(500);
  }
  await expect(page.locator(".op-cap")).toHaveText("14.0 t of 14 t on MV Tiare");
}

test("steps 5-7: passkey approvals, link drop without a double booking, and a record that verifies offline", async ({ page, context }) => {
  test.setTimeout(120_000);
  passkeysFor(context);
  await useFakeKey(page);
  await installRouter(page);
  await planReady(page);

  // Step 4 prerequisite: Coral Line joins.
  await page.fill("#op-add-url", ORIGINS.porticos.coralline.local);
  await page.click(".op-add button");
  await expect(page.locator(".op-card").first().locator(".op-checks.op-ok")).toContainText("joined the mission");

  // Step 6: MedBridge, two pharmacists, on MedBridge's own page.
  const medbridgeGate = context.waitForEvent("page");
  await page.locator(".op-approval", { hasText: "MedBridge Relief" }).getByRole("button", { name: "Send for approval" }).click();
  const mb = await medbridgeGate;
  await expect(mb.locator(".gate-fields")).toContainText("High · 2 approvers required");
  await expect(mb.locator(".gate-fields")).toContainText("Agents may propose, but never commit.");
  await approveIn(mb, 2);
  await expect(page.locator(".op-approval", { hasText: "MedBridge Relief" })).toContainText("Approved by");

  const harvestGate = context.waitForEvent("page");
  await page.locator(".op-approval", { hasText: "HarvestLine" }).getByRole("button", { name: "Send for approval" }).click();
  await approveIn(await harvestGate, 1);
  await expect(page.locator(".op-approval", { hasText: "HarvestLine" })).toContainText("Approved by");

  // Step 5: the satellite link drops mid-booking.
  await page.locator("#op-link-drop").check();
  const coralGate = context.waitForEvent("page");
  await page.getByRole("button", { name: /^Book 14\.0 t on MV Tiare$/ }).click();
  const coral = await coralGate;
  await expect(page.locator("#op-booking-status")).toHaveText("UNKNOWN", { timeout: 10_000 });
  await expect(page.locator(".op-booking")).toContainText("Retry blocked: the outcome is unknown, so it is not sent again.");
  await expect(page.getByRole("button", { name: /^Book / })).toHaveCount(0);
  await expect(coral.locator(".gate-fields")).toContainText("Book 14.0 t on MV Tiare");
  await approveIn(coral, 1);
  await expect(coral.locator("#gate-status")).toContainText("Booked once");
  // The master's answer cannot arrive while the link is down.
  await expect(page.locator("#op-booking-status")).toHaveText("UNKNOWN");
  await page.locator("#op-link-drop").uncheck();
  await page.getByRole("button", { name: "Check status with Coral Line" }).click();
  await expect(page.locator("#op-booking-status")).toHaveText("CONFIRMED · one booking", { timeout: 10_000 });
  await expect(page.locator(".op-log")).toContainText("ship's master confirms one booking");

  // Step 6: Mele's final approval on Navalu's own gate.
  const navaluGate = context.waitForEvent("page");
  await page.getByRole("button", { name: "Approve as duty controller" }).click();
  await approveIn(await navaluGate, 1);

  // Step 7: the signed record.
  await expect(page.locator(".op-record")).toContainText("REFUSED: MB-2207 [SHELF_LIFE] → SUBSTITUTE MB-2241");
  await expect(page.locator(".op-record")).toContainText("COMMITTED: kits MB-2240 + MB-2241 · 10 t food · 14.0 t on MV Tiare");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download signed record" }).click();
  const record = JSON.parse(readFileSync(await (await download).path(), "utf8"));
  const navaluKey = JSON.parse(record.navalu.manifest.bytes).org_key;
  const pinned = await fingerprint(navaluKey);
  const report = await verifyRecord(record, pinned);
  expect(report.checks.filter((c) => !c.ok)).toEqual([]);
  expect(report.checks.find((c) => c.label === "MedBridge Relief approval")!.detail).toContain("Senior pharmacist + Second pharmacist");

  const tampered = structuredClone(record);
  tampered.parts.find((p: any) => p.commitment.idempotency_key).commitment.summary = ["Book 16.0 t on MV Tiare, sailing 2027-01-08"];
  expect((await verifyRecord(tampered, pinned)).ok).toBe(false);
});
