# Guided replay router

The no-key demo mode for Navalu's page. It answers the OpenAI Chat Completions requests
the browser runtime sends with a fixed script for consignment NV-031: no AI model, no key,
no cost. The runtime still runs the published networks, partner site actions, consent,
validators and approvals in the browser; only the model's answers are scripted.

- `src/replay.ts`: the script and an OpenAI-compatible `handle(Request)`.
- Served at `/api/v1` on Navalu's origin: a Cloudflare Pages Function in production
  (bundled by `scripts/assemble.ts`), and by `scripts/serve-local.ts` locally.

Visitors run the real agents by entering their own key (Otari first) in the page's AI model
settings. The key goes from their browser to that provider only.
