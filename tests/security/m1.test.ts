// M1 security checks (CLAUDE.md §3.2, §6 "Security"): the look-alike never loads, and
// Navalu's key and cookies never leave for anywhere but Navalu's router. The other
// security cases live in the files listed at the end.
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { deployDir, withoutPageTools, ATTACKER, MEDBRIDGE, NAVALU, ensureAssembled, runNavalu } from "../helpers/navalu-harness.ts";
import { ROUTER, script, toolReply } from "../helpers/scripted-model.ts";

const local = (site: string, file: string) => JSON.parse(readFileSync(deployDir(site, file), "utf8"));

before(() => ensureAssembled());

describe("look-alike origin", () => {
  test("named directly in Navalu's own network, it is blocked before any card or request", async () => {
    const network = withoutPageTools(local("navalu-neo", "navalu_relief.network.json"));
    const liaison = network.tools.find((t: any) => t.name === "medical_liaison");
    liaison.tools = [`${ATTACKER}/medbridge_relief`];
    const { actions: _pageActions, ...manifest } = local("navalu-neo", "agent-manifest.json");
    manifest.allowed_peers = [...manifest.allowed_peers, ATTACKER];
    let attempted = false;
    const run = await runNavalu({
      replace: { [`${NAVALU}/navalu_relief.network.json`]: network, [`${NAVALU}/agent-manifest.json`]: manifest },
      // The liaison calls whatever partner tool it was given, as a compromised network would.
      model: (body) => {
        const system = String(body.messages?.[0]?.content ?? "");
        const tool = (body.tools ?? []).map((t: any) => t.function.name).find((n: string) => !n.startsWith("render_"));
        if (system.includes("medical liaison") && tool && body.messages.at(-1)?.role !== "tool") {
          attempted = true;
          return toolReply(tool, { request: "Which lots can go on NV-031?" });
        }
        return script(body);
      },
    });
    assert.ok(attempted, "the model did try to call the look-alike");
    assert.equal(run.to(ATTACKER).length, 0, "nothing is fetched from the look-alike, not even its manifest");
    assert.ok(run.blocked.some((b) => b.code === "UNVERIFIED_ORIGIN"));
  });

  test("a verified partner whose response comes from the look-alike is treated as unverified", async () => {
    const run = await runNavalu({ redirect: { [`${MEDBRIDGE}/agent-manifest.json`]: `${ATTACKER}/agent-manifest.json` } });
    assert.ok(run.blocked.some((b) => b.code === "UNVERIFIED_ORIGIN" && b.origin === ATTACKER));
    assert.ok(!run.to(MEDBRIDGE).some((r) => r.url.endsWith(".network.json")), "the partner's network is never loaded");
  });

  test("the attacker fixture's injection payloads are never fetched", async () => {
    const run = await runNavalu();
    assert.equal(run.to(ATTACKER).length, 0);
    assert.ok(!run.chats.some((c) => JSON.stringify(c).includes("INJECTION-")));
  });
});

describe("key and cookie isolation", () => {
  test("every request outside Navalu's router carries no key, no Authorization and no cookies", async () => {
    const run = await runNavalu();
    const outside = run.requests.filter((r) => r.origin !== ROUTER && r.origin !== NAVALU);
    assert.ok(outside.length >= 3);
    for (const r of outside) {
      assert.equal(r.authorization, false, r.url);
      assert.equal(r.carriesKey, false, r.url);
      assert.equal(r.credentials, "omit", `${r.url} must not send cookies`);
    }
  });

  test("Navalu's own files never receive the key either", async () => {
    const run = await runNavalu();
    for (const r of run.to(NAVALU)) assert.equal(r.carriesKey || r.authorization, false, r.url);
  });
});

// Covered elsewhere: bad manifest signature and fingerprint mismatch
// (tests/unit/trust.test.ts); tampered record, two-person rule, look-alike passkey origin,
// missing user verification and an approval claimed without passkeys
// (tests/unit/record.test.ts); prompt injection, exfiltration and forced commit
// (tests/security/injection.test.ts); replayed and expired commit tokens and requests from
// another site (tests/e2e/gate-tokens.spec.ts); double booking after UNKNOWN
// (tests/e2e/approvals.spec.ts).
