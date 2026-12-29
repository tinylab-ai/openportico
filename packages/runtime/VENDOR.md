# Vendored: agentify-website runtime

`vendor/agentify-website/` is a byte-for-byte copy of the folders below. Do not edit it.
`tests/unit/vendor.test.ts` checks every file against `VENDOR.sha256`.

| | |
|---|---|
| Source | `github.com/cognizant-ai-labs/agentic-web`, `skills/agentify-website/` |
| Commit | `5aa9057dbef821083660eedae26ed507f7c16784` (2026-12-15) |
| Last runtime change | `0d81292` (2026-12-13), "Remove the visitor's key from a provider's error reply" |
| Licence | Apache-2.0 (`vendor/agentify-website/LICENSE`, repo root licence) |
| Copied | `runtime/`, `scripts/`, `templates/`, `SKILL.md`, `LICENSE` |

The runtime is itself an edited copy of `cognizant-ai-lab/nsdeploy`; its own
`runtime/README.md` lists those edits.

## Why these folders

- `runtime/` runs in every portico's page.
- `scripts/build_network.mjs` turns each `<network>.hocon` into `<network>.network.json`
  with the runtime's own parser, and checks it. It reads `../templates/network.hocon`
  for the partner rules, so `templates/` comes too.

## Edits

The vendored copy has none. OpenPortico's additions (origin gate, consent purpose,
budget errors) live in `packages/runtime/src/` and wrap the runtime without changing it.

## Publish-time patch: no emoji (2026-12-16)

The upstream UI renders pictographic emoji, which TinyLab.ai never ships. The copy of
`runtime/` that each portico publishes is made by `scripts/patch-vendor.ts`, which:

- replaces emoji with typographic marks or text (`RULES`): the warning sign becomes
  "Error: " or "Warning: ", the partner, service and site icons become the geometric
  marks U+25A0, U+25CB and U+25C6, the link icon becomes U+2197, the play triangle U+25B8,
  and the gear is dropped from labels such as "AI model settings";
- states an exact match count for every rule, so an upstream change fails loudly;
- leaves out `README.md`, which the browser never loads, and always keeps `LICENSE.txt`;
- fails if any emoji remains (`tests/unit/vendor-patch.test.ts`).

Worth offering upstream as a pull request: text marks instead of emoji in `ui.js`.

## Updating

1. Sparse-clone the source at the new commit.
2. Replace the five items above.
3. Regenerate the checksums from inside `vendor/agentify-website/`:
   `find . -type f -print0 | sort -z | xargs -0 sha256sum > ../../VENDOR.sha256`
4. Update the commit lines above and run `npm test`.
