// Cloudflare Pages Function for Navalu's /api/v1/*: the guided replay router.
// scripts/assemble.ts bundles it to functions/api/v1/[[path]].js next to Navalu's site.

import { handle } from "./replay.ts";

export const onRequest = (context: { request: Request }): Promise<Response> => handle(context.request);
