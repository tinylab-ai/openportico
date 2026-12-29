# Contributing

Thank you for helping. OpenPortico is meant to be used by emergency offices, NGOs,
suppliers and transport operators, so changes are judged by one question: does this keep
people in control and the system safe when things go wrong?

## Before you start

- Node 24 (`.node-version`). Run `npm ci`.
- `npm test` runs the unit, conformance and security tests, `npm run typecheck` checks
  types, `npm run check:networks` checks that each network matches its HOCON source, and
  `npm run test:e2e` runs the demo end to end in headless Chrome.
- CI runs all of these on every pull request and blocks the merge if one fails.

## Ground rules

- **People commit; agents never do.** No agent gets a tool that commits, approves or
  books. Commitments happen only on the owning organisation's approval page, with a
  passkey.
- **Fail closed.** When the gate, a validator or the verifier is unsure, it refuses.
- **Do not edit `packages/runtime/vendor/`.** It is a byte-for-byte copy, checked against
  `VENDOR.sha256`. Wrap it from `packages/runtime/src/` instead.
- **No secrets, ever.** No keys, `.env` files or model weights in commits. Private keys
  live in `keys/private/` (ignored by git).
- **Tests with every rule.** A new site-action rule or plan validator needs unit tests,
  including the boundary cases.
- **No emoji** in UI text, code, comments, docs or commit messages. Typographic marks
  (arrows, ✓) are fine.
- Keep the scenario fictional: invented names, places and figures only.

## Adding a partner

See "How a new agency joins" in the README. A generator for new porticos
(`porticos/_template`) is planned and is a good first contribution.
