# OpenPortico

**Agents propose. People decide.**

OpenPortico lets independent organisations (emergency offices, NGOs, suppliers, shipping
lines) coordinate through AI agents without handing their systems to anyone. Each
organisation publishes a *portico*: a small static website that describes what its agents
can do and the rules it applies. A coordinator's browser loads verified partners' agents,
the agents work out a plan, fixed rules check every proposal, and **nothing is committed
until a named person at the owning organisation approves it, on that organisation's own
site, with a passkey.** Every organisation signs its part of a record that anyone can
verify offline.

It is open source (Apache-2.0) and built for disaster relief and other humanitarian work,
where no one can wait for a shared platform to be agreed, and no one should have to trust
one.

- **Live demo:** [op-navalu-neo.pages.dev](https://op-navalu-neo.pages.dev/) (fictional
  scenario). It works without an AI key (a guided replay with scripted model answers;
  everything else runs for real), or on any model with your own key.
- **Five-minute walkthrough:** [op-navalu-neo.pages.dev/judges](https://op-navalu-neo.pages.dev/judges)
- **Demo video (1:59, captioned):** [youtu.be/N5vME4AU2sI](https://youtu.be/N5vME4AU2sI)
- **System design primer:** [op-navalu-neo.pages.dev/primer.html](https://op-navalu-neo.pages.dev/primer.html)
  (source: [`docs/openportico_system_design.html`](docs/openportico_system_design.html)),
  written for computer science students; the best way to understand how it works.

> The demo scenario is fictional: Cyclone Kaimana, the Navalu atolls, every organisation,
> person and figure are invented.

## The demo in one paragraph

Three days after Cyclone Kaimana, the only ship to Navalu's northern atolls, the MV Tiare,
sails in nine days with 14 t of space. Medicines, food and the ship belong to four organisations. The
duty controller asks the coordinator to plan the consignment. With her consent it loads
MedBridge's and HarvestLine's agents. MedBridge's own rules refuse a lot that expires too
soon, and the agents propose a substitute. Medicines go first, and 4 t of food moves to the
next sailing. Coral Line joins in seconds, checked against Navalu's signed registry; a
look-alike site is blocked. The satellite link drops mid-booking, so the status is
`UNKNOWN` and nothing is retried. Five people approve their own parts with passkeys, the
record is sealed, the verifier passes it, and a tampered copy fails.

## How it works

| Idea | What it means |
|---|---|
| **Static porticos** | Each organisation publishes `agent-manifest.json`, its agent network and its approval page on ordinary HTTPS hosting. No servers to run, no platform to join. Follows Cognizant AI Lab's [Open Agentic Web MVP specification](https://github.com/cognizant-ai-labs/agentic-web) (Profile 0.3). |
| **The caller's model** | Partners' agents run in the coordinator's browser on the coordinator's chosen model, here Mozilla's Otari gateway in front of an open model on local hardware. A visitor's key goes only to the provider they chose, never to a partner. |
| **Verified partners only** | Before loading a partner, an origin gate checks four things: exact origin, entry in the host nation's signed registry, a valid manifest signature, a matching key fingerprint. Anything else is refused (`UNVERIFIED_ORIGIN`). |
| **Rules decide, not models** | Owners' rules (shelf life, essential medicines list, donor conditions, capacity) run as typed code on the owner's site. Every plan is validated; a failing plan goes back with the reason, at most three rounds. |
| **People commit** | The approval page runs on the owner's origin. The passkey signs the SHA-256 of the canonical commitment, so people sign exactly what they see. Single-use, expiring tokens; a two-person rule where the owner requires it. |
| **Unknown is reported, not guessed** | A booking whose outcome is unknown is never retried; an idempotency key resolves it once the link returns. |
| **Evidence over trust** | The record is signed part by part. `packages/verifier` checks it offline (CLI and web page) without trusting the authors. |

## How a new agency joins

1. **The host nation asks publicly.** For example a social-media post: what it needs, and
   "send us your portico URL". The post grants nothing: anyone can reply, including
   look-alikes and automated spam.
2. **The agency publishes its portico** on its own site and replies with its URL and its
   key fingerprint. Its private key never leaves the agency.
3. **The host nation checks the fingerprint over a channel it already had**: a known phone
   number, an existing agreement, a regional coordination contact. With that channel in
   place, it takes minutes, so a new partner can be added in the first hours of a response.
4. **The host nation adds the agency to its registry and signs it.**
5. **The coordinator loads the agency** only when all four checks pass, and only after the
   duty controller agrees.

Individuals do not need a portico. A doctor or a volunteer joins as an approver under an
organisation they already work with, by enrolling a passkey on their phone
(`/bridge/enroll.html`). An umbrella body can host porticos for its members: it can go
offline, but it cannot sign as them.

## Run it locally

Requires Node 24.

```sh
npm ci
npm test              # unit, conformance and security tests
npm run test:e2e      # the demo end to end in headless Chrome (starts its own servers)
npm run serve:local   # every portico on its own *.localhost origin, to try it yourself
```

With `serve:local` running, open `http://navalu.localhost:8100`. Without a model it runs the guided replay. To use
a real model, open "AI model settings" and enter any OpenAI-compatible endpoint and key, or
run Navalu's own gateway: see [`infra/otari/README.md`](infra/otari/README.md) (Otari and
llamafile in Docker, an NVIDIA GPU, a mission key with a request cap).

## Repository

```
porticos/       navalu-neo (coordinator), medbridge, harvestline, coralline
fixtures/       scenario data and the look-alike site
packages/
  runtime/      origin gate, consent, budgets; vendored Open Agentic Web runtime
  commit-gate/  passkey approval and enrolment pages, tokens, idempotency
  site-actions/ owners' typed rules
  planner-schema/ plan schema and validators
  verifier/     offline record verifier (CLI and page)
  demo-router/  the no-key guided replay
tests/          unit, conformance (spec §6 checks 1-7), security, e2e, integration
infra/otari/    Mozilla Otari + llamafile gateway (Docker)
scripts/        build, sign, assemble, serve, deploy, import approvers
```

## Status and limits

This is a working reference implementation, not yet a production service. Known gaps,
discussed in chapter 15 of the primer:

- Publishing a portico still needs a technical person (editing files, a signing script, a
  command-line deploy). Role templates and a browser-based builder are the next step.
- Key revocation and recovery are designed (remove and re-sign the registry; recover by a
  fresh check) but not yet written up as an operational procedure.
- On a small local model, a plan run sometimes stalls and needs a fresh start. The
  validators keep a wrong plan from ever being committed; they cannot make the model
  finish.
- The demo manifests allow labelled demo approvers so anyone can try the flow. A real
  deployment sets `commit_policy.demo_approvals` to `false`.

## Support

OpenPortico is maintained by **TinyLab.ai**. Humanitarian organisations that want to pilot
it and need more than this repository (hosting, setup, approver enrolment, a workshop
before the season) can ask for help by opening an issue. TinyLab.ai can contribute hosting
and support resources.

Security problems: please report privately, see [SECURITY.md](SECURITY.md). Contributions:
see [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Includes Cognizant AI Lab's
Open Agentic Web reference runtime (Apache-2.0), unmodified, in `packages/runtime/vendor/`.
