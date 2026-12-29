// Installs the shared scripted model (tests/helpers/scripted-model.ts) on Navalu's
// router origin with page.route, so the browser tests need no model.
import type { Page, Route } from "@playwright/test";

import { FAKE_KEY, ROUTER, script } from "../helpers/scripted-model.ts";

export { FAKE_KEY, ROUTER };

export interface RouterLog {
  /** Every chat request body the page sent. */
  chats: any[];
  /** Authorization header of each chat request. */
  auth: (string | undefined)[];
}

function cors(origin: string | undefined) {
  return {
    "Access-Control-Allow-Origin": origin ?? "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}

export async function installRouter(page: Page): Promise<RouterLog> {
  const log: RouterLog = { chats: [], auth: [] };
  await page.route(`${ROUTER}/**`, async (route: Route) => {
    const request = route.request();
    const headers = cors(request.headers()["origin"]);
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const url = new URL(request.url());
    if (url.pathname.endsWith("/models")) {
      return route.fulfill({ status: 200, headers, contentType: "application/json", body: JSON.stringify({ data: [{ id: "navalu-relief", type: "chat" }] }) });
    }
    if (url.pathname.endsWith("/chat/completions")) {
      const body = request.postDataJSON();
      log.chats.push(body);
      log.auth.push(request.headers()["authorization"]);
      return route.fulfill({ status: 200, headers, contentType: "text/event-stream", body: script(body) });
    }
    return route.fulfill({ status: 404, headers, body: "not found" });
  });
  return log;
}

/** Give the tab the mission key and Navalu's own Otari, as the duty controller types them in settings. */
export async function useFakeKey(page: Page) {
  await page.addInitScript(([key, router]) => {
    sessionStorage.setItem("nsweb-byok-tab-key", key);
    sessionStorage.setItem("nsweb-byok-router", router);
  }, [FAKE_KEY, `${ROUTER}/api/v1`]);
}
