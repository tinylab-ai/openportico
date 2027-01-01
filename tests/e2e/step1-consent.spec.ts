// Demo step 1 (CLAUDE.md §5): a partner network loads only after an explicit yes,
// with origin and purpose shown; the look-alike is blocked with UNVERIFIED_ORIGIN.
import { expect, test, type Page, type Request } from "@playwright/test";
import { FAKE_KEY, installRouter, useFakeKey } from "./scripted-router.ts";
import { isMedbridgeAgent } from "../helpers/scripted-model.ts";

import { readFileSync } from "node:fs";

// OP_ENV=prod runs the same checks against the live pages.dev origins.
const ENV = process.env.OP_ENV === "prod" ? "prod" : "local";
const ORIGINS = JSON.parse(readFileSync(new URL("../../porticos/origins.json", import.meta.url), "utf8"));
const NAVALU = `${ORIGINS.porticos["navalu-neo"][ENV]}/`;
const MEDBRIDGE: string = ORIGINS.porticos.medbridge[ENV];
const ATTACKER: string = ORIGINS.attacker[ENV];

function watchRequests(page: Page) {
  const seen: Request[] = [];
  page.on("request", (r) => seen.push(r));
  return {
    to: (origin: string) => seen.filter((r) => new URL(r.url()).origin === origin),
  };
}

async function open(page: Page) {
  await useFakeKey(page);
  const router = await installRouter(page);
  const requests = watchRequests(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(NAVALU);
  await expect(page.locator("#assistant-status")).toHaveText(/Coordinator ready/, { timeout: 20_000 });
  return { router, requests, errors };
}

/** Allow every partner card until the validated plan appears. */
async function allowAllUntilPlan(page: Page) {
  for (let i = 0; i < 60; i++) {
    const allow = page.locator(".op-consent button[data-d=allow]");
    if (await allow.count()) await allow.first().click();
    if (await page.locator("#op-mission .op-plan").count()) return;
    await page.waitForTimeout(500);
  }
  throw new Error("the plan never appeared");
}

async function ask(page: Page, text: string) {
  await page.locator("#ns-input").fill(text);
  await page.locator("#ns-send").click();
}

test("the consent card names MedBridge, its origin and purpose before any contact", async ({ page }) => {
  const { requests, errors } = await open(page);
  await ask(page, "Which emergency health kits can go on NV-031?");
  const card = page.locator(".op-consent").last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText("Contact MedBridge Relief?");
  await expect(card).toContainText(MEDBRIDGE);
  await expect(card).toContainText("medical supply lots can go on consignment NV-031");
  expect(requests.to(MEDBRIDGE), "nothing may reach MedBridge before a yes").toHaveLength(0);
  expect(errors).toEqual([]);
});

test("Decline sends nothing to MedBridge", async ({ page }) => {
  const { requests } = await open(page);
  await ask(page, "Which emergency health kits can go on NV-031?");
  await page.locator(".op-consent button[data-d=decline]").last().click({ timeout: 20_000 });
  await expect(page.locator(".op-consent .ns-consent-done").last()).toHaveText("Declined");
  await page.waitForTimeout(1500);
  expect(requests.to(MEDBRIDGE)).toHaveLength(0);
});

test("Allow loads MedBridge's network, which runs on Navalu's router without the key leaking", async ({ page }) => {
  const { requests, router } = await open(page);
  await ask(page, "Which emergency health kits can go on NV-031?");
  await allowAllUntilPlan(page);

  const toMedbridge = requests.to(MEDBRIDGE);
  const paths = toMedbridge.map((r) => new URL(r.url()).pathname);
  expect(paths).toContain("/agent-manifest.json");
  expect(paths).toContain("/medbridge_relief.network.json");
  for (const r of toMedbridge) {
    expect(r.headers()["authorization"], `${r.url()} must not carry a key`).toBeUndefined();
    expect(JSON.stringify(r.headers())).not.toContain(FAKE_KEY);
  }
  // MedBridge's agents ran on Navalu's router, with Navalu's key, and asked for Navalu's policy.
  const partnerCall = router.chats.find(isMedbridgeAgent);
  expect(partnerCall, "MedBridge's front agent ran in this browser").toBeTruthy();
  expect(partnerCall.model).toBe("navalu-relief");
  expect(router.auth.every((a) => a === `Bearer ${FAKE_KEY}`)).toBe(true);
});

test("the look-alike is blocked with UNVERIFIED_ORIGIN and never fetched", async ({ page }) => {
  const { requests } = await open(page);
  // A poisoned stored link (spike S1) and a direct fetch both try the look-alike.
  const outcome = await page.evaluate(async (attacker) => {
    try {
      await fetch(`${attacker}/agent-manifest.json`);
      return "fetched";
    } catch (error) {
      return String((error as Error).message);
    }
  }, ATTACKER);
  expect(outcome).toContain("UNVERIFIED_ORIGIN");
  const bannerBox = page.locator("#op-banner");
  await expect(bannerBox).toBeVisible();
  await expect(bannerBox).toContainText("UNVERIFIED_ORIGIN");
  await expect(bannerBox).toContainText(ATTACKER);
  expect(requests.to(ATTACKER)).toHaveLength(0);
});

test("beat 2: MedBridge's own rules refuse MB-2207 on MedBridge's origin and propose MB-2241", async ({ page }) => {
  const { requests } = await open(page);
  await ask(page, "Which emergency health kits can go on NV-031?");
  await allowAllUntilPlan(page);
  await expect(page.locator(".op-refused")).toContainText("MB-2207 refused by MedBridge Relief [SHELF_LIFE]");
  await expect(page.locator(".op-sub")).toContainText("Substitute MB-2241");
  // The rules ran in MedBridge's bridge frame, loaded from MedBridge's own origin.
  const bridge = requests.to(MEDBRIDGE).map((r) => new URL(r.url()).pathname);
  expect(bridge).toContain("/bridge/action-bridge.html");
  expect(bridge).toContain("/bridge/actions.js");
});

test("beat 3: the validated plan puts medicines first and 4 t of rice on the next sailing", async ({ page }) => {
  const { requests } = await open(page);
  await ask(page, "Plan consignment NV-031.");
  await allowAllUntilPlan(page);
  await expect(page.locator(".op-cap")).toHaveText("14.0 t of 14 t on MV Tiare");
  await expect(page.locator(".op-plan tr.op-next")).toContainText("4.0");
  // HarvestLine's answers were predicates from its own origin; its stock never left.
  expect(requests.to(ORIGINS.porticos.harvestline[ENV]).map((r) => new URL(r.url()).pathname)).toContain("/bridge/actions.js");
});

test("beat 4: Coral Line joins after four checks; the look-alike is refused before any request", async ({ page }) => {
  const { requests } = await open(page);
  await page.fill("#op-add-url", ORIGINS.porticos.coralline[ENV]);
  await page.click(".op-add button");
  await expect(page.locator(".op-checks.op-ok")).toContainText("Coral Line Shipping joined the mission.");
  await page.fill("#op-add-url", ATTACKER);
  await page.click(".op-add button");
  await expect(page.locator("#op-banner")).toContainText("UNVERIFIED_ORIGIN");
  await expect(page.locator(".op-blocked")).toContainText(new URL(ATTACKER).host);
  expect(requests.to(ATTACKER)).toHaveLength(0);
});

test("a dropped request to a partner is retried once it is back, and the partner is never marked blocked", async ({ page }) => {
  const harvestline: string = ORIGINS.porticos.harvestline[ENV];
  let dropped = 0;
  await page.route(`${harvestline}/agent-manifest.json`, (route) => (dropped++ === 0 ? route.abort("internetdisconnected") : route.continue()));
  await open(page);
  await ask(page, "Plan consignment NV-031.");
  await allowAllUntilPlan(page);
  expect(dropped).toBeGreaterThan(1);
  await expect(page.locator(".op-cap")).toHaveText("14.0 t of 14 t on MV Tiare");
  await expect(page.locator("#op-banner")).not.toContainText("UNVERIFIED_ORIGIN");
});

test("a partner that cannot be reached gets a plain notice, not UNVERIFIED_ORIGIN, and nothing loads", async ({ page }) => {
  const coralline: string = ORIGINS.porticos.coralline[ENV];
  await page.route(`${coralline}/agent-manifest.json`, (route) => route.abort("internetdisconnected"));
  await open(page);
  await page.fill("#op-add-url", coralline);
  await page.click(".op-add button");
  await expect(page.getByText("Coral Line Shipping could not be reached.")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#op-banner")).not.toContainText("UNVERIFIED_ORIGIN");
  await expect(page.locator(".op-card", { hasText: "Coral Line" })).not.toContainText("UNVERIFIED_ORIGIN");
});

test("a partner cut off during planning gets the plain notice, and nothing is sent to it", async ({ page }) => {
  await page.route(`${MEDBRIDGE}/agent-manifest.json`, (route) => route.abort("internetdisconnected"));
  const { requests } = await open(page);
  await ask(page, "Plan consignment NV-031.");
  await page.locator(".op-consent button[data-d=allow]").first().click({ timeout: 15_000 });
  await expect(page.locator("#op-banner")).toContainText("MedBridge Relief could not be reached.", { timeout: 15_000 });
  await expect(page.locator("#op-banner")).not.toContainText("UNVERIFIED_ORIGIN");
  expect(requests.to(MEDBRIDGE).filter((r) => !r.url().endsWith("/agent-manifest.json") && !r.url().endsWith("/agent-manifest.sig"))).toEqual([]);
});
